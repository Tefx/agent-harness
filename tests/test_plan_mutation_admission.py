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
