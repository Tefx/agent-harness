from __future__ import annotations

import hashlib
import json
import os
import stat
import subprocess
import sys
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[1]
ADAPTER = ROOT / "pi/scripts/vectl_plan_mutation_admission.py"


def _description() -> str:
    return """step_type: implementation
repo_change_policy: modifies_repo
Deliver: change the admitted local files.
Boundary: no protected-path writes.
Admit: current owner and focused checks.
Recovery: stop without external effects.
"""


def _runtime_description() -> str:
    return """step_type: implementation
repo_change_policy: runtime_state_only
Deliver: inspect the declared runtime target without repository mutation.
Boundary: read-only runtime observation.
Admit: current literal references and declared owner.
Recovery: stop without target effects on any failed precondition.
"""


def _plan() -> dict[str, object]:
    return {
        "version": 1,
        "project": "admission-fixture",
        "phases": [
            {
                "id": "history",
                "name": "History",
                "status": "done",
                "steps": [
                    {
                        "id": "completed",
                        "name": "Completed",
                        "status": "done",
                        "description": "historical definition",
                        "evidence": "immutable proof",
                        "agent": "python-executor",
                    }
                ],
            },
            {
                "id": "phase",
                "name": "Active",
                "status": "in_progress",
                "steps": [
                    {
                        "id": "active",
                        "name": "Active",
                        "status": "pending",
                        "description": _description(),
                        "agent": "python-executor",
                    }
                ],
            },
        ],
    }


def _dump(path: Path, value: dict[str, object]) -> bytes:
    data = yaml.safe_dump(value, sort_keys=False).encode()
    path.write_bytes(data)
    return data


def _run_adapter(
    tmp_path: Path,
    base: dict[str, object],
    candidate: dict[str, object],
):
    base_path = tmp_path / "base.yaml"
    candidate_path = tmp_path / "candidate.yaml"
    verdict_path = tmp_path / "verdict.json"
    _dump(base_path, base)
    candidate_bytes = _dump(candidate_path, candidate)
    verdict_path.touch(mode=0o600)
    result = subprocess.run(
        [
            sys.executable,
            str(ADAPTER),
            "--base",
            str(base_path),
            "--candidate",
            str(candidate_path),
            "--verdict",
            str(verdict_path),
        ],
        cwd=tmp_path,
        capture_output=True,
        text=True,
        check=False,
    )
    return result, json.loads(verdict_path.read_text()), candidate_bytes, base_path, candidate_path


def _active(plan: dict[str, object]) -> dict[str, object]:
    return plan["phases"][1]["steps"][0]  # type: ignore[index,return-value]


def _completed(plan: dict[str, object]) -> dict[str, object]:
    return plan["phases"][0]["steps"][0]  # type: ignore[index,return-value]


def test_legal_candidate_is_approved_and_bound_to_exact_bytes(tmp_path: Path) -> None:
    base = _plan()
    candidate = _plan()
    _active(candidate)["name"] = "Legally renamed active step"

    result, verdict, candidate_bytes, base_path, candidate_path = _run_adapter(
        tmp_path, base, candidate
    )

    assert result.returncode == 0, result.stderr
    assert result.stdout == ""
    assert verdict == {
        "schema_version": "vectl.plan-mutation-admission.v1",
        "decision": "approve",
        "candidate_sha256": "sha256:" + hashlib.sha256(candidate_bytes).hexdigest(),
    }
    assert yaml.safe_load(base_path.read_text()) == base
    assert yaml.safe_load(candidate_path.read_text()) == candidate


@pytest.mark.parametrize("yaml_available_after_reexec", [True, False])
def test_standalone_admission_reexecs_once_without_yaml(
    tmp_path: Path, yaml_available_after_reexec: bool,
) -> None:
    base_path = tmp_path / "base plan.yaml"
    candidate_path = tmp_path / "candidate plan.yaml"
    verdict_path = tmp_path / "verdict.json"
    _dump(base_path, _plan())
    candidate_bytes = _dump(candidate_path, _plan())
    verdict_path.touch(mode=0o600)
    cli_args = ["--base", str(base_path), "--candidate", str(candidate_path), "--verdict", str(verdict_path)]

    # Exercise the real exec boundary without consulting a package index or cache.
    # The first interpreter always skips site-packages. The stub either supplies
    # the test interpreter's PyYAML or re-enters with site-packages still disabled.
    uv = tmp_path / "uv"
    uv.write_text(
        '#!/bin/sh\n'
        'printf "%s\\n" "$_VECTL_ADMISSION_REEXEC" "$@" >> uv-invocations\n'
        'shift 5\n'
        + ('exec "$TEST_PYTHON" -I "$@"\n' if yaml_available_after_reexec
           else 'exec "$TEST_PYTHON" -I -S "$@"\n')
    )
    uv.chmod(0o700)
    env = {**os.environ, "PATH": str(tmp_path), "TEST_PYTHON": sys.executable}
    env.pop("_VECTL_ADMISSION_REEXEC", None)
    result = subprocess.run(
        [sys.executable, "-I", "-S", str(ADAPTER), *cli_args], cwd=tmp_path, env=env,
        capture_output=True, text=True, timeout=5,
    )

    assert (tmp_path / "uv-invocations").read_text().splitlines() == [
        "1", "run", "--no-project", "--with", "pyyaml", "python3", str(ADAPTER.resolve()), *cli_args,
    ]
    assert result.stdout == ""
    if yaml_available_after_reexec:
        assert result.returncode == 0, result.stderr
        assert json.loads(verdict_path.read_text()) == {
            "schema_version": "vectl.plan-mutation-admission.v1",
            "decision": "approve",
            "candidate_sha256": "sha256:" + hashlib.sha256(candidate_bytes).hexdigest(),
        }
    else:
        assert result.returncode != 0
        assert "ModuleNotFoundError: No module named 'yaml'" in result.stderr
        assert verdict_path.read_bytes() == b""


@pytest.mark.parametrize("empty_phases", [{}, {"phases": []}], ids=["omitted", "explicit"])
@pytest.mark.parametrize("direction", ["add-first-phase", "remove-last-pending-phase"])
def test_empty_plan_transitions_are_approved(
    tmp_path: Path, empty_phases: dict[str, object], direction: str
) -> None:
    empty = {"version": 1, "project": "admission-fixture", **empty_phases}
    populated = _plan()
    populated["phases"] = [populated["phases"][1]]
    base, candidate = (
        (empty, populated) if direction == "add-first-phase" else (populated, empty)
    )

    result, verdict, _, base_path, candidate_path = _run_adapter(tmp_path, base, candidate)

    assert result.returncode == 0, result.stderr
    assert verdict["decision"] == "approve"
    assert yaml.safe_load(base_path.read_text()) == base
    assert yaml.safe_load(candidate_path.read_text()) == candidate


@pytest.mark.parametrize("operand", ["base", "candidate"])
@pytest.mark.parametrize("invalid_phases", [None, {}, "", 0, False])
def test_explicit_non_list_phases_are_rejected(
    tmp_path: Path, operand: str, invalid_phases: object
) -> None:
    base = _plan()
    candidate = _plan()
    (base if operand == "base" else candidate)["phases"] = invalid_phases

    result, verdict, _, _, _ = _run_adapter(tmp_path, base, candidate)

    assert result.returncode == 0, result.stderr
    assert verdict["decision"] == "reject"
    assert "Plan phases must be a list" in verdict["reason"]


def test_omitted_candidate_phases_cannot_erase_terminal_history(tmp_path: Path) -> None:
    base = _plan()
    candidate = {"version": 1, "project": "admission-fixture"}

    result, verdict, _, _, _ = _run_adapter(tmp_path, base, candidate)

    assert result.returncode == 0, result.stderr
    assert verdict["decision"] == "reject"
    assert "history.completed" in verdict["reason"]
    assert "completed phase definition is immutable: history" in verdict["reason"]


def test_pending_step_may_drop_legacy_contract_text(tmp_path: Path) -> None:
    base = _plan()
    candidate = _plan()
    _active(candidate)["description"] = (
        "step_type: implementation\nrepo_change_policy: modifies_repo\nremoved"
    )

    result, verdict, _, _, _ = _run_adapter(tmp_path, base, candidate)

    assert result.returncode == 0
    assert verdict["decision"] == "approve"


def test_retired_persona_is_rejected_on_new_or_updated_pending_step(tmp_path: Path) -> None:
    base = _plan()
    candidate = _plan()
    _active(candidate)["agent"] = "docs-editor"

    result, verdict, _, _, _ = _run_adapter(tmp_path, base, candidate)

    assert result.returncode == 0
    assert verdict["decision"] == "reject"
    assert "retired step.agent is not allowed for pending step phase.active: docs-editor" in verdict["reason"]


def test_candidate_rejection_keeps_history_reasons(tmp_path: Path) -> None:
    base = _plan()
    candidate = _plan()
    _completed(candidate)["name"] = "rewritten history"

    _, verdict, _, _, _ = _run_adapter(tmp_path, base, candidate)

    assert verdict["decision"] == "reject"
    assert "total=" in verdict["reason"]
    assert (
        "terminal step definition, phase ownership, lifecycle, or evidence is immutable"
        in verdict["reason"]
    )


@pytest.mark.parametrize(
    "mutate",
    [
        lambda step: step.__setitem__("name", "rewritten"),
        lambda step: step.__setitem__("evidence", "rewritten proof"),
        lambda step: step.__setitem__("status", "pending"),
    ],
)
def test_completed_step_definition_evidence_and_lifecycle_are_immutable(
    tmp_path: Path, mutate
) -> None:
    base = _plan()
    candidate = _plan()
    mutate(_completed(candidate))

    _, verdict, _, _, _ = _run_adapter(tmp_path, base, candidate)

    assert verdict["decision"] == "reject"
    assert (
        "terminal step definition, phase ownership, lifecycle, or evidence is immutable"
        in verdict["reason"]
    )


@pytest.mark.parametrize("status", ["done", "completed", "skipped", "rejected"])
def test_all_terminal_history_is_immutable(tmp_path: Path, status: str) -> None:
    base = _plan()
    candidate = _plan()
    _completed(base)["status"] = status
    _completed(candidate)["status"] = status
    _completed(candidate)["name"] = "rewritten"

    _, verdict, _, _, _ = _run_adapter(tmp_path, base, candidate)

    assert verdict["decision"] == "reject"
    assert f"history.completed ({status})" in verdict["reason"]


@pytest.mark.parametrize(
    "mutate",
    [
        lambda step: step.__setitem__("name", "rewritten after rejection"),
        lambda step: step.__setitem__("rejection_history", []),
    ],
)
def test_rejection_audit_keeps_definition_and_history_immutable(
    tmp_path: Path, mutate
) -> None:
    base = _plan()
    candidate = _plan()
    audit = [
        {
            "reason": "prior semantic rejection",
            "timestamp": "2026-08-24T00:00:00Z",
            "reviewer": "integration-verifier",
        }
    ]
    for plan in (base, candidate):
        _active(plan)["rejection_reason"] = "prior semantic rejection"
        _active(plan)["rejection_history"] = audit.copy()
    mutate(_active(candidate))

    _, verdict, _, _, _ = _run_adapter(tmp_path, base, candidate)

    assert verdict["decision"] == "reject"
    assert "phase.active (pending)" in verdict["reason"]


def test_qualified_terminal_step_cannot_move_between_phases(tmp_path: Path) -> None:
    base = _plan()
    candidate = _plan()
    _completed(base)["id"] = "history.completed"
    _completed(candidate)["id"] = "history.completed"
    moved = candidate["phases"][0]["steps"].pop()  # type: ignore[index]
    candidate["phases"][1]["steps"].append(moved)  # type: ignore[index]

    _, verdict, _, _, _ = _run_adapter(tmp_path, base, candidate)

    assert verdict["decision"] == "reject"
    assert "phase ownership" in verdict["reason"]
    assert "history.completed" in verdict["reason"]


def test_completed_phase_metadata_is_immutable(tmp_path: Path) -> None:
    base = _plan()
    candidate = _plan()
    candidate["phases"][0]["name"] = "Rewritten completed phase"  # type: ignore[index]

    _, verdict, _, _, _ = _run_adapter(tmp_path, base, candidate)

    assert verdict["decision"] == "reject"
    assert "completed phase definition is immutable: history" in verdict["reason"]


def test_runtime_pending_step_rename_is_approved(tmp_path: Path) -> None:
    base = _plan()
    candidate = _plan()
    for plan in (base, candidate):
        _active(plan)["description"] = _runtime_description()
        _active(plan)["refs"] = ["README.md"]
    _active(candidate)["name"] = "Changed runtime step"

    _, verdict, _, _, _ = _run_adapter(tmp_path, base, candidate)

    assert verdict["decision"] == "approve"


def test_rejection_reason_is_counted_and_bounded(tmp_path: Path) -> None:
    base = _plan()
    candidate = _plan()
    base_history = base["phases"][0]["steps"]  # type: ignore[index]
    candidate_history = candidate["phases"][0]["steps"]  # type: ignore[index]
    for index in range(40):
        base_history.append(
            {
                "id": f"terminal-{index}",
                "name": f"Immutable terminal definition {index}",
                "status": "done",
                "description": "historical definition",
                "evidence": f"immutable proof {index}",
                "agent": "python-executor",
            }
        )
        candidate_history.append(
            {
                "id": f"terminal-{index}",
                "name": f"Illegally rewritten terminal definition {index}",
                "status": "done",
                "description": "historical definition",
                "evidence": f"immutable proof {index}",
                "agent": "python-executor",
            }
        )

    _, verdict, _, _, _ = _run_adapter(tmp_path, base, candidate)

    assert verdict["decision"] == "reject"
    assert len(verdict["reason"]) <= 1024
    assert "total=41" in verdict["reason"]
    assert "truncated=true" in verdict["reason"]


def test_omitted_and_empty_defaults_canonicalize_without_changing_raw_digest(
    tmp_path: Path,
) -> None:
    base = _plan()
    candidate = _plan()
    base["phases"][0]["description"] = None  # type: ignore[index]
    _completed(base)["refs"] = []
    _completed(base)["depends_on"] = []
    _completed(base)["rejection_reason"] = None
    _completed(candidate)["notes"] = {}
    candidate["phases"].append({"id": "new", "status": "pending", "steps": [
        {"id": "new-task", "status": "pending", "agent": "executor"},
    ]})  # type: ignore[union-attr]

    result, verdict, candidate_bytes, _, _ = _run_adapter(tmp_path, base, candidate)

    assert result.returncode == 0, result.stderr
    assert verdict == {
        "schema_version": "vectl.plan-mutation-admission.v1",
        "decision": "approve",
        "candidate_sha256": "sha256:" + hashlib.sha256(candidate_bytes).hexdigest(),
    }


def test_nonempty_terminal_field_cleared_to_empty_default_is_rejected(
    tmp_path: Path,
) -> None:
    base = _plan()
    candidate = _plan()
    _completed(base)["refs"] = ["README.md"]
    _completed(candidate)["refs"] = []

    _, verdict, _, _, _ = _run_adapter(tmp_path, base, candidate)

    assert verdict["decision"] == "reject"
    assert "history.completed (done)" in verdict["reason"]


def test_empty_nested_evidence_is_not_normalized_away(tmp_path: Path) -> None:
    base = _plan()
    candidate = _plan()
    _completed(base)["evidence"] = {"checks": [], "summary": "Verified"}
    _completed(candidate)["evidence"] = {"summary": "Verified"}

    _, verdict, _, _, _ = _run_adapter(tmp_path, base, candidate)

    assert verdict["decision"] == "reject"
    assert "history.completed (done)" in verdict["reason"]


def test_generated_mcp_tuple_is_complete_and_matches_adapter_bytes(tmp_path: Path) -> None:
    from scripts.build import _build_mcp

    pi_dir = tmp_path / "explicit-pi-dir"
    config = _build_mcp(ROOT, None, tmp_path, pi_dir)
    env = config["mcpServers"]["vectl"]["env"]

    assert set(env) == {
        "VECTL_PLAN_ADMISSION_EXECUTABLE",
        "VECTL_PLAN_ADMISSION_EXECUTABLE_SHA256",
        "VECTL_PLAN_ADMISSION_TIMEOUT_SECONDS",
    }
    assert Path(env["VECTL_PLAN_ADMISSION_EXECUTABLE"]) == pi_dir / "scripts" / ADAPTER.name
    assert env["VECTL_PLAN_ADMISSION_EXECUTABLE_SHA256"] == (
        "sha256:" + hashlib.sha256(ADAPTER.read_bytes()).hexdigest()
    )
    assert env["VECTL_PLAN_ADMISSION_TIMEOUT_SECONDS"] == "30"
    assert ADAPTER.stat().st_mode & stat.S_IXUSR


def _gated_phase_plan(repair_waves: int, *, interleave_observers: bool = False) -> dict[str, object]:
    steps: list[dict[str, object]] = [
        {"id": "p.impl", "status": "done", "agent": "software-engineer", "description": _description()},
        {"id": "p.gate", "status": "pending", "agent": "gate-reviewer"},
    ]
    prev = "p.impl"
    for w in range(1, repair_waves + 1):
        fix_id = f"p.fix-w{w}"
        steps.append(
            {
                "id": fix_id,
                "status": "done" if w < repair_waves else "pending",
                "agent": "frontend-engineer",
                "depends_on": [prev],
                "description": _description(),
            }
        )
        prev = fix_id
        if interleave_observers and w < repair_waves:
            obs_id = f"p.obs-w{w}"
            steps.append(
                {
                    "id": obs_id,
                    "status": "done",
                    "agent": "uiux-auditor",
                    "depends_on": [fix_id],
                }
            )
            prev = obs_id
    steps[1]["depends_on"] = [prev]
    return {
        "version": 1,
        "project": "fuse-fixture",
        "phases": [{"id": "p", "name": "Phase P", "status": "in_progress", "steps": steps}],
    }


def test_post_gate_repair_ceiling_allows_twelve_waves_and_parallel_siblings_but_rejects_thirteenth_and_twentyfifth_step(
    tmp_path: Path,
) -> None:
    # Up to 12 serial repair waves (including 6+ multi-subsystem convergence + clean-slate rebuild waves and parallel siblings) pass.
    base_5 = _gated_phase_plan(5)
    cand_6 = _gated_phase_plan(6)
    _, verdict_6_ok, _, _, _ = _run_adapter(tmp_path, base_5, cand_6)
    assert verdict_6_ok["decision"] == "approve", verdict_6_ok

    base_11 = _gated_phase_plan(11)
    cand_12 = _gated_phase_plan(12)
    cand_12["phases"][0]["steps"].extend(  # type: ignore[index]
        [
            {
                "id": "p.fix-w12-sibling",
                "status": "pending",
                "agent": "software-engineer",
                "depends_on": ["p.fix-w11"],
                "description": _description(),
            },
            {
                "id": "p.blind-ro",
                "status": "pending",
                "agent": "blind-tester",
                "depends_on": ["p.fix-w12"],
                "description": "step_type: verification\nrepo_change_policy: no_repo_change\n",
            },
        ]
    )
    _, verdict_12, _, _, _ = _run_adapter(tmp_path, base_11, cand_12)
    assert verdict_12["decision"] == "approve", verdict_12

    # 13th serial repair wave (including interleaved read-only observers and prose-only 'no_repo_change' mentions) is rejected.
    base_12 = _gated_phase_plan(12, interleave_observers=True)
    for s in base_12["phases"][0]["steps"]:  # type: ignore[index]
        if str(s["id"]).startswith("p.fix-"):
            s["status"] = "done"
    cand_13 = yaml.safe_load(yaml.safe_dump(base_12))
    cand_13["phases"][0]["steps"].append(
        {
            "id": "fix-w13",
            "status": "pending",
            "agent": "blind-tester",
            "depends_on": ["p.fix-w12"],
            "description": "step_type: implementation\nrepo_change_policy: modifies_repo\nNote: do not confuse with repo_change_policy: no_repo_change in docs.",
        }
    )
    _, verdict_13, _, _, _ = _run_adapter(tmp_path, base_12, cand_13)
    assert verdict_13["decision"] == "reject"
    assert "runaway safety ceiling" in verdict_13["reason"]

    # Step-count ceiling (> 24 post-gate writable repair steps, even at depth 1) is rejected.
    base_1 = _gated_phase_plan(1)
    base_1["phases"][0]["steps"][-1]["status"] = "done"  # type: ignore[index]
    cand_25_steps = yaml.safe_load(yaml.safe_dump(base_1))
    cand_25_steps["phases"][0]["steps"].extend(
        [
            {
                "id": f"p.fix-par-{idx}",
                "status": "pending",
                "agent": "software-engineer",
                "depends_on": ["p.impl"],
                "description": _description(),
            }
            for idx in range(24)
        ]
    )
    _, verdict_25, _, _, _ = _run_adapter(tmp_path, base_1, cand_25_steps)
    assert verdict_25["decision"] == "reject"
    assert "repair step count (25) exceeds runaway safety ceiling (24)" in verdict_25["reason"]


def test_post_gate_fuse_blocks_gate_reappend_second_gate_and_pre_gate_insertion_bypasses(
    tmp_path: Path,
) -> None:
    base_12 = _gated_phase_plan(12)
    for s in base_12["phases"][0]["steps"]:  # type: ignore[index]
        if str(s["id"]).startswith("p.fix-"):
            s["status"] = "done"

    # Bypass attempt 1: delete pending gate, append 13th repair, re-append gate at the very end.
    reappended = yaml.safe_load(yaml.safe_dump(base_12))
    steps = reappended["phases"][0]["steps"]
    gate = steps.pop(1)
    steps.append({"id": "p.fix-w13", "status": "pending", "agent": "software-engineer", "depends_on": ["p.fix-w12"]})
    gate["depends_on"] = ["p.fix-w13"]
    steps.append(gate)
    _, verdict_reappend, _, _, _ = _run_adapter(tmp_path, base_12, reappended)
    assert verdict_reappend["decision"] == "reject"
    assert "runaway safety ceiling" in verdict_reappend["reason"]

    # Bypass attempt 2: append a second gate2 followed by fix-w13, or insert fix-w13 before p.gate.
    second_gate = yaml.safe_load(yaml.safe_dump(base_12))
    second_gate["phases"][0]["steps"].extend(
        [
            {"id": "p.gate2", "status": "pending", "agent": "gate-reviewer", "depends_on": ["p.fix-w12"]},
            {"id": "p.fix-w13", "status": "pending", "agent": "software-engineer", "depends_on": ["p.fix-w12"]},
        ]
    )
    _, verdict_g2, _, _, _ = _run_adapter(tmp_path, base_12, second_gate)
    assert verdict_g2["decision"] == "reject"

    pre_insert = yaml.safe_load(yaml.safe_dump(base_12))
    pre_insert["phases"][0]["steps"].insert(
        1,
        {"id": "p.fix-w13", "status": "pending", "agent": "software-engineer", "depends_on": ["p.fix-w12"]},
    )
    _, verdict_pre, _, _, _ = _run_adapter(tmp_path, base_12, pre_insert)
    assert verdict_pre["decision"] == "reject"

    # Two-transaction gate relocation bypass: moving pending p.gate behind completed post-gate repairs is rejected in Tx1.
    tx1_relocate = yaml.safe_load(yaml.safe_dump(base_12))
    tx1_steps = tx1_relocate["phases"][0]["steps"]
    moved_gate = tx1_steps.pop(1)
    tx1_steps.append(moved_gate)
    _, verdict_tx1, _, _, _ = _run_adapter(tmp_path, base_12, tx1_relocate)
    assert verdict_tx1["decision"] == "reject"
    assert "cannot relocate gate behind completed post-gate repair" in verdict_tx1["reason"]

    # Unstarted phase with a pending terminal gate may freely add >15 parallel upfront steps before the gate.
    unstarted_base = {
        "version": 1,
        "project": "upfront-fixture",
        "phases": [
            {
                "id": "p0",
                "status": "pending",
                "steps": [
                    {"id": "p0.seed", "status": "pending", "agent": "software-engineer"},
                    {"id": "p0.gate", "status": "pending", "agent": "gate-reviewer", "depends_on": ["p0.seed"]},
                ],
            }
        ],
    }
    unstarted_cand = {
        "version": 1,
        "project": "upfront-fixture",
        "phases": [
            {
                "id": "p0",
                "status": "pending",
                "steps": [
                    *[
                        {"id": f"p0.w{i}", "status": "pending", "agent": "software-engineer"}
                        for i in range(18)
                    ],
                    {
                        "id": "p0.gate",
                        "status": "pending",
                        "agent": "gate-reviewer",
                        "depends_on": [f"p0.w{i}" for i in range(18)],
                    },
                ],
            }
        ],
    }
    _, verdict_upfront, _, _, _ = _run_adapter(tmp_path, unstarted_base, unstarted_cand)
    assert verdict_upfront["decision"] == "approve", verdict_upfront


def test_post_gate_fuse_preserves_recovery_on_cyclic_or_over_limit_bases_and_rejects_new_cycles(
    tmp_path: Path,
) -> None:
    # Candidate introducing a cycle is rejected cleanly.
    base = _plan()
    cyclic_cand = _plan()
    cyclic_cand["phases"][1]["steps"].append(  # type: ignore[index]
        {"id": "peer", "status": "pending", "agent": "executor", "depends_on": ["active"]}
    )
    _active(cyclic_cand)["depends_on"] = ["peer"]
    _, verdict_cyc, _, _, _ = _run_adapter(tmp_path, base, cyclic_cand)
    assert verdict_cyc["decision"] == "reject"
    assert "dependency cycle" in verdict_cyc["reason"]

    # Historical cyclic base recovering by deleting the cycle edge is approved.
    _, verdict_recover, _, _, _ = _run_adapter(tmp_path, cyclic_cand, base)
    assert verdict_recover["decision"] == "approve", verdict_recover

    # Historical over-limit phase (e.g. 15 waves) can still add a new follow-up phase or edit pending metadata without deadlocking.
    over_base = _gated_phase_plan(15)
    over_cand = yaml.safe_load(yaml.safe_dump(over_base))
    over_cand["phases"].append(
        {"id": "p_followup", "status": "pending", "steps": [{"id": "s1", "status": "pending", "agent": "software-engineer"}]}
    )
    _, verdict_grandfathered, _, _, _ = _run_adapter(tmp_path, over_base, over_cand)
    assert verdict_grandfathered["decision"] == "approve", verdict_grandfathered


def test_concurrent_writable_steps_with_overlapping_prod_allowed_paths_rejected_unless_serialized_or_done(
    tmp_path: Path,
) -> None:
    base = {
        "version": 1,
        "project": "collision-fixture",
        "phases": [{"id": "v85", "status": "pending", "steps": []}],
    }
    colliding = {
        "version": 1,
        "project": "collision-fixture",
        "phases": [
            {
                "id": "v85",
                "status": "pending",
                "steps": [
                    {
                        "id": "track-2a",
                        "status": "pending",
                        "agent": "software-engineer",
                        "description": 'step_type: implementation\nrepo_change_policy: modifies_repo\nallowed_paths: ["crates/core/daemon/http_actions.rs", "docs/DESIGN.md", "tests/test_a.rs"]',
                    },
                    {
                        "id": "track-2b",
                        "status": "pending",
                        "agent": "software-engineer",
                        "description": 'step_type: implementation\nrepo_change_policy: modifies_repo\nallowed_paths:\n  - crates/core/daemon/http_actions.rs\n  - tests/test_b.rs',
                    },
                ],
            }
        ],
    }
    _, verdict_bad, _, _, _ = _run_adapter(tmp_path, base, colliding)
    assert verdict_bad["decision"] == "reject"
    assert "http_actions.rs" in verdict_bad["reason"]

    # Adding depends_on serializes the wave and approves cleanly.
    serialized = yaml.safe_load(yaml.safe_dump(colliding))
    serialized["phases"][0]["steps"][1]["depends_on"] = ["track-2a"]
    _, verdict_serial, _, _, _ = _run_adapter(tmp_path, base, serialized)
    assert verdict_serial["decision"] == "approve", verdict_serial

    # When track-2a is already done, appending a pending post-gate repair touching the same file without depends_on is allowed.
    done_base = yaml.safe_load(yaml.safe_dump(colliding))
    done_base["phases"][0]["status"] = "in_progress"
    done_base["phases"][0]["steps"] = [done_base["phases"][0]["steps"][0]]
    done_base["phases"][0]["steps"][0]["status"] = "done"
    post_repair = yaml.safe_load(yaml.safe_dump(colliding))
    post_repair["phases"][0]["status"] = "in_progress"
    post_repair["phases"][0]["steps"][0]["status"] = "done"
    _, verdict_post_done, _, _, _ = _run_adapter(tmp_path, done_base, post_repair)
    assert verdict_post_done["decision"] == "approve", verdict_post_done

    # Guidance-carried allowed_paths and newly added overlapping files on a grandfathered pair are rejected,
    # while runtime_state_only steps do not collide with repository writers.
    guidance_cand = yaml.safe_load(yaml.safe_dump(base))
    guidance_cand["phases"][0]["steps"] = [
        {
            "id": "g-a",
            "status": "pending",
            "agent": "software-engineer",
            "guidance": 'allowed_paths: ["src/shared.py"]',
        },
        {
            "id": "g-b",
            "status": "pending",
            "agent": "software-engineer",
            "guidance": 'allowed_paths: ["src/shared.py"]',
        },
    ]
    _, verdict_guidance, _, _, _ = _run_adapter(tmp_path, base, guidance_cand)
    assert verdict_guidance["decision"] == "reject"
    assert "src/shared.py" in verdict_guidance["reason"]

    grandfathered_more = yaml.safe_load(yaml.safe_dump(colliding))
    grandfathered_more["phases"][0]["steps"][0]["description"] += '\nallowed_paths: ["crates/core/new_hub.rs"]'
    grandfathered_more["phases"][0]["steps"][1]["description"] += '\nallowed_paths: ["crates/core/new_hub.rs"]'
    _, verdict_more, _, _, _ = _run_adapter(tmp_path, colliding, grandfathered_more)
    assert verdict_more["decision"] == "reject"
    assert "new_hub.rs" in verdict_more["reason"]

    runtime_only = yaml.safe_load(yaml.safe_dump(colliding))
    runtime_only["phases"][0]["steps"][1]["repo_change_policy"] = "runtime_state_only"
    _, verdict_runtime_only, _, _, _ = _run_adapter(tmp_path, base, runtime_only)
    assert verdict_runtime_only["decision"] == "approve", verdict_runtime_only


def test_oversized_single_step_monolith_is_rejected_while_bounded_consolidate_and_grandfathered_pass(
    tmp_path: Path,
) -> None:
    base = {
        "version": 1,
        "project": "monolith-fixture",
        "phases": [{"id": "v1", "status": "pending", "steps": []}],
    }
    eighteen_files = [f"src/mod_{i}.py" for i in range(18)] + ["tests/test_mod.py", "docs/SPEC.md"]
    nineteen_files = [f"src/mod_{i}.py" for i in range(19)]

    bounded_18 = yaml.safe_load(yaml.safe_dump(base))
    bounded_18["phases"][0]["steps"] = [
        {
            "id": "v1.impl",
            "status": "pending",
            "agent": "software-engineer",
            "description": f"step_type: implementation\nrepo_change_policy: modifies_repo\nallowed_paths: {json.dumps(eighteen_files)}",
        }
    ]
    _, verdict_18, _, _, _ = _run_adapter(tmp_path, base, bounded_18)
    assert verdict_18["decision"] == "approve", verdict_18

    monolith_19 = yaml.safe_load(yaml.safe_dump(base))
    monolith_19["phases"][0]["steps"] = [
        {
            "id": "v1.monolith",
            "status": "pending",
            "agent": "software-engineer",
            "description": f"step_type: implementation\nrepo_change_policy: modifies_repo\nallowed_paths: {json.dumps(nineteen_files)}",
        }
    ]
    _, verdict_19, _, _, _ = _run_adapter(tmp_path, base, monolith_19)
    assert verdict_19["decision"] == "reject"
    assert "declares 19 (> 18) concrete mutable production files" in verdict_19["reason"]
    assert "<= 6 mutable production files" not in verdict_19["reason"]

    # Post-merge consolidation / packaging steps remain exempt for broad caller-import sweeps.
    consolidate_cand = yaml.safe_load(yaml.safe_dump(base))
    consolidate_cand["phases"][0]["steps"] = [
        {
            "id": "v1.consolidate",
            "status": "pending",
            "agent": "software-engineer",
            "description": f"step_type: implementation\nrepo_change_policy: modifies_repo\nallowed_paths: {json.dumps(nineteen_files)}",
        }
    ]
    _, verdict_cons, _, _, _ = _run_adapter(tmp_path, base, consolidate_cand)
    assert verdict_cons["decision"] == "approve", verdict_cons

    # Existing over-limit step in base is grandfathered for shrink/rename without deadlocking,
    # unless expanded further.
    shrunk = yaml.safe_load(yaml.safe_dump(monolith_19))
    shrunk["phases"][0]["steps"][0]["name"] = "Shrinking legacy monolith"
    _, verdict_grand, _, _, _ = _run_adapter(tmp_path, monolith_19, shrunk)
    assert verdict_grand["decision"] == "approve", verdict_grand

    expanded = yaml.safe_load(yaml.safe_dump(monolith_19))
    expanded["phases"][0]["steps"][0]["description"] = (
        f"step_type: implementation\nrepo_change_policy: modifies_repo\nallowed_paths: {json.dumps([*nineteen_files, 'src/mod_19.py'])}"
    )
    _, verdict_exp, _, _, _ = _run_adapter(tmp_path, monolith_19, expanded)
    assert verdict_exp["decision"] == "reject"


def test_deep_upfront_phase_allows_honest_post_gate_repairs_and_rejects_backward_frontier_bypass(
    tmp_path: Path,
) -> None:
    # A deep upfront multi-wave phase (14 serial writable steps before gate) may still append
    # honest post-gate repair waves up to _MAX_POST_GATE_REPAIR_DEPTH (previously blocked at 14 + 7 = 21 > 20).
    upfront_steps: list[dict[str, object]] = []
    prev: str | None = None
    for idx in range(1, 15):
        sid = f"c1.m{idx}"
        step: dict[str, object] = {
            "id": sid,
            "status": "done",
            "agent": "software-engineer",
            "description": _description(),
        }
        if prev is not None:
            step["depends_on"] = [prev]
        upfront_steps.append(step)
        prev = sid
    upfront_steps.append(
        {"id": "c1.gate", "status": "pending", "agent": "gate-reviewer", "depends_on": [prev]}
    )

    for w in range(1, 9):
        rid = f"c1.r{w}"
        upfront_steps.append(
            {
                "id": rid,
                "status": "done",
                "agent": "senior-engineer",
                "depends_on": [prev],
                "description": _description(),
            }
        )
        prev = rid

    base = {
        "version": 1,
        "project": "deep-upfront-fixture",
        "phases": [{"id": "c1", "status": "in_progress", "steps": upfront_steps}],
    }

    # Honest 9th post-gate repair wave (total chain depth 14 + 9 = 23, post-gate depth 9 <= 12) is approved.
    honest_cand = yaml.safe_load(yaml.safe_dump(base))
    honest_cand["phases"][0]["steps"].append(
        {
            "id": "c1.r9",
            "status": "pending",
            "agent": "senior-engineer",
            "depends_on": ["c1.r8"],
            "description": _description(),
        }
    )
    honest_cand["phases"][0]["steps"][14]["depends_on"] = ["c1.r9"]
    _, verdict_honest, _, _, _ = _run_adapter(tmp_path, base, honest_cand)
    assert verdict_honest["decision"] == "approve", verdict_honest

    # Backward-anchoring r9 to superseded c1.r3 to spoof post-gate repair depth is rejected.
    spoof_cand = yaml.safe_load(yaml.safe_dump(base))
    spoof_cand["phases"][0]["steps"].append(
        {
            "id": "c1.r9_spoof",
            "status": "pending",
            "agent": "senior-engineer",
            "depends_on": ["c1.r3"],
            "description": _description(),
        }
    )
    _, verdict_spoof, _, _, _ = _run_adapter(tmp_path, base, spoof_cand)
    assert verdict_spoof["decision"] == "reject"
    assert "bypasses completed post-gate repair frontier" in verdict_spoof["reason"]
    assert "c1.r8" in verdict_spoof["reason"]


def test_post_gate_split_phase_outsourcing_is_rejected_while_prerequisite_and_followup_phases_pass(
    tmp_path: Path,
) -> None:
    # Base: v1 done, v2 in_progress with completed initial work + post-gate repair
    base = {
        "version": 1,
        "project": "split-fuse-fixture",
        "phases": [
            {"id": "v1", "status": "done", "steps": [{"id": "v1.s1", "status": "done"}]},
            {
                "id": "v2",
                "status": "in_progress",
                "depends_on": ["v1"],
                "steps": [
                    {"id": "v2.impl", "status": "done", "agent": "software-engineer", "description": _description()},
                    {"id": "v2.gate", "status": "pending", "agent": "gate-reviewer", "description": "step_type: gate\nrepo_change_policy: no_repo_change"},
                    {"id": "v2.fix1", "status": "done", "agent": "software-engineer", "description": _description()},
                ],
            },
            {
                "id": "v3",
                "status": "pending",
                "depends_on": ["v2"],
                "steps": [{"id": "v3.impl", "status": "pending", "agent": "software-engineer", "description": _description()}],
            },
        ],
    }

    # Known-bad: v2 adds newly created unfinished phase v2_extra to v2.depends_on to outsource post-gate repairs
    outsourced = yaml.safe_load(yaml.safe_dump(base))
    outsourced["phases"].append(
        {
            "id": "v2_extra",
            "status": "pending",
            "depends_on": ["v1"],
            "steps": [{"id": "v2_extra.fix", "status": "pending", "agent": "software-engineer", "description": _description()}],
        }
    )
    outsourced["phases"][1]["depends_on"] = ["v1", "v2_extra"]
    _, verdict_bad, _, _, _ = _run_adapter(tmp_path, base, outsourced)
    assert verdict_bad["decision"] == "reject"
    assert "post-gate repair" in verdict_bad["reason"]
    assert "v2_extra" in verdict_bad["reason"]

    # Grandfathering: if base ALREADY has v2.depends_on: ["v1", "v2_extra"], benign edits to v2_extra remain approved
    benign_on_grandfathered = yaml.safe_load(yaml.safe_dump(outsourced))
    benign_on_grandfathered["phases"][3]["steps"][0]["name"] = "Updated title"
    _, verdict_grand, _, _, _ = _run_adapter(tmp_path, outsourced, benign_on_grandfathered)
    assert verdict_grand["decision"] == "approve", verdict_grand

    # Known-good 1: adding a normal follow-up phase v4 (`v4.depends_on: ["v2"]`) without mutating v2.depends_on
    followup = yaml.safe_load(yaml.safe_dump(base))
    followup["phases"].append(
        {
            "id": "v4",
            "status": "pending",
            "depends_on": ["v2"],
            "steps": [{"id": "v4.impl", "status": "pending", "agent": "software-engineer", "description": _description()}],
        }
    )
    _, verdict_followup, _, _, _ = _run_adapter(tmp_path, base, followup)
    assert verdict_followup["decision"] == "approve", verdict_followup

    # Known-good 2: inserting a prerequisite phase before an UNSTARTED pending phase v3 (`v3.depends_on: ["v2", "v2b"]`)
    prereq = yaml.safe_load(yaml.safe_dump(base))
    prereq["phases"].insert(
        2,
        {
            "id": "v2b",
            "status": "pending",
            "depends_on": ["v1"],
            "steps": [{"id": "v2b.impl", "status": "pending", "agent": "software-engineer", "description": _description()}],
        },
    )
    prereq["phases"][3]["depends_on"] = ["v2", "v2b"]
    _, verdict_prereq, _, _, _ = _run_adapter(tmp_path, base, prereq)
    assert verdict_prereq["decision"] == "approve", verdict_prereq


def test_post_gate_mechanical_packaging_refresh_and_doc_sync_do_not_double_count_repair_depth_while_total_step_cap_holds(
    tmp_path: Path,
) -> None:
    steps: list[dict[str, object]] = [
        {"id": "p.impl", "status": "done", "agent": "software-engineer", "description": _description()},
        {"id": "p.gate", "status": "pending", "agent": "gate-reviewer"},
    ]
    prev = "p.impl"
    # 9 paired (code repair -> wheel refresh) waves + 1 doc-only sync = 19 post-gate writable steps,
    # 9 code-repair waves (<= 12), previously rejected because 9 + 9 + 1 = 19 > 12.
    for w in range(1, 10):
        fix_id = f"p.r{w}_code"
        whl_id = f"p.r{w}_refresh_wheels"
        steps.append(
            {
                "id": fix_id,
                "status": "done",
                "agent": "software-engineer",
                "depends_on": [prev],
                "description": _description(),
            }
        )
        steps.append(
            {
                "id": whl_id,
                "status": "done",
                "agent": "devops-engineer",
                "depends_on": [fix_id],
                "description": _description(),
            }
        )
        prev = whl_id
    steps.append(
        {
            "id": "p.r10_repair_docs",
            "status": "done",
            "agent": "software-engineer",
            "depends_on": [prev],
            "description": 'step_type: implementation\nrepo_change_policy: modifies_repo\nallowed_paths: ["docs/specs/check.md", "docs/specs/check.zh-CN.md"]',
        }
    )
    prev = "p.r10_repair_docs"
    steps[1]["depends_on"] = [prev]

    base = {
        "version": 1,
        "project": "paired-refresh-fixture",
        "phases": [{"id": "p", "status": "in_progress", "steps": steps}],
    }
    cand_ok = yaml.safe_load(yaml.safe_dump(base))
    cand_ok["phases"][0]["steps"].extend(
        [
            {
                "id": "p.r11_code",
                "status": "pending",
                "agent": "software-engineer",
                "depends_on": [prev],
                "description": _description(),
            },
            {
                "id": "p.r11_release_and_full_checks",
                "status": "pending",
                "agent": "devops-engineer",
                "depends_on": ["p.r11_code"],
                "description": _description(),
            },
        ]
    )
    cand_ok["phases"][0]["steps"][1]["depends_on"] = ["p.r11_release_and_full_checks"]
    _, verdict_ok, _, _, _ = _run_adapter(tmp_path, base, cand_ok)
    assert verdict_ok["decision"] == "approve", verdict_ok

    # Spoofing a code repair step as `repair_release` still counts as code-repair depth,
    # and > 24 total post-gate steps (even all refresh_wheels) is still rejected by step ceiling.
    cand_25_refresh = yaml.safe_load(yaml.safe_dump(base))
    p_steps = cand_25_refresh["phases"][0]["steps"]
    cur = prev
    for idx in range(6):
        sid = f"p.extra_{idx}_refresh_wheels"
        p_steps.append(
            {
                "id": sid,
                "status": "pending",
                "agent": "devops-engineer",
                "depends_on": [cur],
                "description": _description(),
            }
        )
        cur = sid
    _, verdict_cap, _, _, _ = _run_adapter(tmp_path, base, cand_25_refresh)
    assert verdict_cap["decision"] == "reject"
    assert "repair step count (25) exceeds runaway safety ceiling (24)" in verdict_cap["reason"]


def test_admission_canonicalizes_paths_normalizes_vectl_defaults_and_blocks_gate_wipe(
    tmp_path: Path,
) -> None:
    def _desc_with_path(path: str) -> str:
        return f"{_description()}allowed_paths: [{path}]\n"

    # 1. Canonical path collision: src/shared.py vs src//shared.py
    base_col = {
        "project": "demo",
        "phases": [
            {
                "id": "p",
                "status": "active",
                "steps": [
                    {"id": "p.a", "status": "pending", "agent": "software-engineer", "description": _desc_with_path("src/shared.py")},
                    {"id": "p.b", "status": "pending", "agent": "software-engineer", "description": _desc_with_path("src//shared.py")},
                ],
            }
        ],
    }
    _, v_col, _, _, _ = _run_adapter(tmp_path, {"project": "demo", "phases": []}, base_col)
    assert v_col["decision"] == "reject"
    assert "src/shared.py" in v_col["reason"]

    # 2. Vectl serializer dropping empty verification/affinity_override/reviewer does not fail history check
    base_hist = {
        "project": "demo",
        "phases": [
            {
                "id": "p",
                "status": "active",
                "steps": [
                    {
                        "id": "p.done1",
                        "status": "done",
                        "agent": "software-engineer",
                        "verification": "",
                        "affinity_override": False,
                        "rejection_history": [{"reason": "r", "reviewer": ""}],
                        "description": _desc_with_path("src/a.py"),
                    },
                    {"id": "p.gate", "status": "pending", "agent": "gate-reviewer", "description": "step_type: gate\nrepo_change_policy: no_repo_change\n"},
                    {"id": "p.fix1", "status": "done", "agent": "software-engineer", "depends_on": ["p.done1"], "description": _desc_with_path("src/b.py")},
                    {"id": "p.next", "status": "pending", "agent": "software-engineer", "description": _desc_with_path("src/c.py")},
                ],
            }
        ],
    }
    cand_ser = yaml.safe_load(yaml.safe_dump(base_hist))
    cand_ser["phases"][0]["steps"][0].pop("verification")
    cand_ser["phases"][0]["steps"][0].pop("affinity_override")
    cand_ser["phases"][0]["steps"][0]["rejection_history"] = [{"reason": "r"}]
    cand_ser["phases"][0]["steps"][3]["description"] = _desc_with_path("src/d.py")
    _, v_ser, _, _, _ = _run_adapter(tmp_path, base_hist, cand_ser)
    assert v_ser["decision"] == "approve"

    # 3. Removing the last gate after completed post-gate repairs is rejected
    cand_no_gate = yaml.safe_load(yaml.safe_dump(base_hist))
    cand_no_gate["phases"][0]["steps"] = [s for s in cand_no_gate["phases"][0]["steps"] if s["id"] != "p.gate"]
    _, v_nogate, _, _, _ = _run_adapter(tmp_path, base_hist, cand_no_gate)
    assert v_nogate["decision"] == "reject"
    assert "cannot remove its last gate step" in v_nogate["reason"]

    # 4. Dot-prefixed directories retain identity (.config/tool.py != config/tool.py)
    cand_dot = {
        "project": "demo",
        "phases": [
            {
                "id": "p",
                "status": "active",
                "steps": [
                    {"id": "p.a", "status": "pending", "agent": "software-engineer", "description": _desc_with_path(".config/tool.py")},
                    {"id": "p.b", "status": "pending", "agent": "software-engineer", "description": _desc_with_path("config/tool.py")},
                ],
            }
        ],
    }
    _, v_dot, _, _, _ = _run_adapter(tmp_path, {"project": "demo", "phases": []}, cand_dot)
    assert v_dot["decision"] == "approve"

    # 5. Removing the last gate after a rejected pending post-gate repair is also rejected
    base_rej_repair = {
        "project": "demo",
        "phases": [
            {
                "id": "p",
                "status": "active",
                "steps": [
                    {"id": "p.done1", "status": "done", "agent": "software-engineer", "description": _desc_with_path("src/a.py")},
                    {"id": "p.gate", "status": "pending", "agent": "gate-reviewer", "description": "step_type: gate\nrepo_change_policy: no_repo_change\n"},
                    {
                        "id": "p.fix_rej",
                        "status": "pending",
                        "agent": "software-engineer",
                        "depends_on": ["p.done1"],
                        "rejection_history": [{"reason": "failed test"}],
                        "description": _desc_with_path("src/b.py"),
                    },
                ],
            }
        ],
    }
    cand_rej_no_gate = yaml.safe_load(yaml.safe_dump(base_rej_repair))
    cand_rej_no_gate["phases"][0]["steps"] = [s for s in cand_rej_no_gate["phases"][0]["steps"] if s["id"] != "p.gate"]
    _, v_rej_nogate, _, _, _ = _run_adapter(tmp_path, base_rej_repair, cand_rej_no_gate)
    assert v_rej_nogate["decision"] == "reject"
    assert "cannot remove its last gate step" in v_rej_nogate["reason"]




