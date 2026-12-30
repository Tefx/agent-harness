#!/usr/bin/env python3
"""Local admission policy for Vectl Plan-definition candidates.

Vectl owns the base and candidate files. This adapter reads both operands,
evaluates the candidate, and writes one digest-bound strict JSON verdict.
It never modifies either Plan.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import posixpath
import re
import shutil
import sys
from pathlib import Path
from typing import Any

try:
    import yaml
except ModuleNotFoundError:
    if __name__ == "__main__" and os.environ.get("_VECTL_ADMISSION_REEXEC") != "1":
        uv = shutil.which("uv")
        if uv is not None:
            os.environ["_VECTL_ADMISSION_REEXEC"] = "1"
            os.execv(uv, [
                uv, "run", "--no-project", "--with", "pyyaml", "python3",
                str(Path(__file__).resolve()), *sys.argv[1:],
            ])
    raise

VERDICT_SCHEMA = "vectl.plan-mutation-admission.v1"
_IMMUTABLE_STATUSES = frozenset({"done", "completed", "skipped", "rejected"})
_RETIRED_PERSONAS = frozenset(
    {
        "docs-editor",
        "spec-verifier",
        "spec-readiness-auditor",
        "plan-readiness-auditor",
        "project-guide",
        "conflict-resolver",
        "vectl-demolition-planner",
        "turing",
        "se-expert",
        "tech-cofounder",
        "python-engineer",
        "rust-engineer",
        "node-typescript-engineer",
        "golang-developer",
        "ios-developer",
        "python-senior",
        "rust-senior",
        "principal-engineer",
        "resolution-arbiter",
    }
)
_MAX_REASON_CODEPOINTS = 1024
_MAX_POST_GATE_REPAIR_DEPTH = 12
_MAX_POST_GATE_REPAIR_STEPS = 24
_MAX_STEP_CONCRETE_PROD_FILES = 18
_CONSOLIDATION_STEP_ID_RE = re.compile(
    r"(?:^|[._-])(?:consolidat|packag|bundle|sync[_-]bundle|stage[_-]clean|release)",
    re.IGNORECASE,
)
_PACKAGING_REFRESH_STEP_ID_RE = re.compile(
    r"(?:^|[._-])(?:packag|bundle|sync[_-]bundle|stage[_-]clean|release|refresh[_-]wheels?|wheels?(?:$|[_-]))",
    re.IGNORECASE,
)
_REPAIR_ACTION_STEP_ID_RE = re.compile(
    r"(?:^|[._-])(?:repair|fix|remediat)",
    re.IGNORECASE,
)
_DOC_ONLY_SUFFIXES = (".md", ".mdx", ".rst", ".txt")
_ACTIVE_READONLY_REVIEWERS = frozenset(
    {
        "gate-reviewer",
        "pathway-auditor",
        "structural-auditor",
        "doc-reviewer",
        "uiux-auditor",
        "integration-verifier",
    }
)
_RETIRED_READONLY_REVIEWERS = frozenset(
    {
        "spec-verifier",
        "spec-readiness-auditor",
        "plan-readiness-auditor",
    }
)
_READONLY_REVIEWER_AGENTS = _ACTIVE_READONLY_REVIEWERS | _RETIRED_READONLY_REVIEWERS
_NO_REPO_CHANGE_RE = re.compile(
    r"^\s*repo_change_policy\s*:\s*no_repo_change\s*$", re.MULTILINE
)
_RUNTIME_STATE_ONLY_RE = re.compile(
    r"^\s*repo_change_policy\s*:\s*runtime_state_only\s*$", re.MULTILINE
)
_STEP_TYPE_GATE_RE = re.compile(r"^\s*step_type\s*:\s*gate\s*$", re.MULTILINE)
_ALLOWED_PATHS_INLINE_RE = re.compile(r"allowed_paths\s*:\s*\[([^\]]+)\]")
_ALLOWED_PATHS_BLOCK_RE = re.compile(r"allowed_paths\s*:\s*\n((?:\s*-\s*[^\n]+\n?)+)")
_NON_PROD_SOURCE_SUFFIXES = (
    ".md", ".mdx", ".rst", ".txt", ".json", ".toml", ".yaml", ".yml", ".lock", ".png", ".svg",
)


def _explicit_allowed_paths(step: dict[str, Any]) -> list[str]:
    desc = _step_contract_text(step)
    if not desc:
        return []
    raw_items: list[str] = []
    for match in _ALLOWED_PATHS_INLINE_RE.finditer(desc):
        raw_items.extend(match.group(1).split(","))
    for match in _ALLOWED_PATHS_BLOCK_RE.finditer(desc):
        for line in match.group(1).splitlines():
            raw_items.append(re.sub(r"^\s*-\s*", "", line))
    cleaned: list[str] = []
    for raw in raw_items:
        trimmed = raw.strip().strip("'\"` ").replace("\\", "/")
        if not trimmed:
            continue
        trailing_slash = trimmed.endswith("/")
        norm = posixpath.normpath(trimmed)
        if norm.startswith("/"):
            norm = norm.lstrip("/")
        if not norm or norm == ".":
            continue
        if trailing_slash and not norm.endswith("/"):
            norm += "/"
        cleaned.append(norm)
    return cleaned


def _concrete_mutable_prod_files(step: dict[str, Any]) -> set[str]:
    result: set[str] = set()
    for norm in _explicit_allowed_paths(step):
        if norm.endswith("/") or any(ch in norm for ch in "*?[]{}<>"):
            continue
        low = norm.lower()
        name = low.rsplit("/", 1)[-1]
        if "." not in name or low.endswith(_NON_PROD_SOURCE_SUFFIXES):
            continue
        if (
            low.startswith(("tests/", "test/", "e2e/", "docs/", "doc/", "site/", "examples/", "benchmarks/"))
            or "/tests/" in low
            or "/test/" in low
            or "/e2e/" in low
            or name == "conftest.py"
            or name.startswith("test_")
            or any(tok in name for tok in ("_test.", ".test.", ".spec."))
        ):
            continue
        result.add(norm)
    return result


def _is_non_code_post_gate_refresh(step: dict[str, Any]) -> bool:
    """Return True for mechanical artifact/release refresh or pure-doc sync steps.

    Such steps still count toward _MAX_POST_GATE_REPAIR_STEPS (preventing unbounded
    loops) and preserve transitive DAG edges, while contributing weight 0 to
    code-repair wave depth so paired `repair_wK -> refresh_wheels_wK` waves do not
    double-count against the 12-wave code-repair ceiling.
    """
    raw_id = str(step.get("id") or "")
    if _PACKAGING_REFRESH_STEP_ID_RE.search(raw_id) and not _REPAIR_ACTION_STEP_ID_RE.search(raw_id):
        return True
    paths = _explicit_allowed_paths(step)
    if not paths:
        return False
    return all(
        not p.endswith("/")
        and not any(ch in p for ch in "*?[]{}<>")
        and p.lower().endswith(_DOC_ONLY_SUFFIXES)
        for p in paths
    )


def _concurrent_prod_file_collisions(
    phase_id: str, steps: list[dict[str, Any]]
) -> dict[tuple[str, str], list[str]]:
    refs = _phase_step_index_map(phase_id, steps)
    adj: dict[int, set[int]] = {i: set() for i in range(len(steps))}
    for idx, step in enumerate(steps):
        raw_deps = step.get("depends_on")
        if isinstance(raw_deps, list):
            for dep in raw_deps:
                if isinstance(dep, str) and dep in refs:
                    adj[refs[dep]].add(idx)
    reachable: dict[int, set[int]] = {}
    for i in range(len(steps)):
        seen: set[int] = set()
        stack = list(adj[i])
        while stack:
            cur = stack.pop()
            if cur not in seen:
                seen.add(cur)
                stack.extend(adj[cur])
        reachable[i] = seen

    live_writable: list[tuple[int, str, set[str]]] = []
    for idx, step in enumerate(steps):
        if step.get("status") in _IMMUTABLE_STATUSES or not _is_repo_modifying_step(step):
            continue
        prod_files = _concrete_mutable_prod_files(step)
        if prod_files:
            live_writable.append((idx, str(step["id"]), prod_files))

    collisions: dict[tuple[str, str], list[str]] = {}
    for pos_a in range(len(live_writable)):
        idx_a, id_a, files_a = live_writable[pos_a]
        for pos_b in range(pos_a + 1, len(live_writable)):
            idx_b, id_b, files_b = live_writable[pos_b]
            if idx_b in reachable[idx_a] or idx_a in reachable[idx_b]:
                continue
            shared = sorted(files_a & files_b)
            if shared:
                pair = (id_a, id_b) if id_a <= id_b else (id_b, id_a)
                collisions[pair] = shared
    return collisions


class AdmissionRejected(ValueError):
    """A candidate violates the local Plan mutation policy."""

    def __init__(self, reasons: str | list[str] | tuple[str, ...]) -> None:
        self.reasons = (reasons,) if isinstance(reasons, str) else tuple(reasons)
        super().__init__(self.reasons[0] if self.reasons else "candidate rejected")


def _candidate_sha256(data: bytes) -> str:
    return "sha256:" + hashlib.sha256(data).hexdigest()


def _load_plan(data: bytes, label: str) -> dict[str, Any]:
    try:
        decoded = data.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise AdmissionRejected(f"{label} Plan is not UTF-8") from exc
    try:
        loader = getattr(yaml, "CSafeLoader", yaml.SafeLoader)
        value = yaml.load(decoded, Loader=loader)
    except yaml.YAMLError as exc:
        raise AdmissionRejected(f"{label} Plan is invalid YAML") from exc
    if not isinstance(value, dict):
        raise AdmissionRejected(f"{label} Plan must be a YAML mapping")
    return value


def _steps_by_id(
    plan: dict[str, Any],
) -> dict[str, tuple[str, dict[str, Any]]]:
    # Vectl omits empty lists when serializing an empty Plan.
    phases = plan.get("phases", [])
    if not isinstance(phases, list):
        raise AdmissionRejected("Plan phases must be a list")
    result: dict[str, tuple[str, dict[str, Any]]] = {}
    for phase in phases:
        if not isinstance(phase, dict):
            raise AdmissionRejected("Plan phases must contain mappings")
        phase_id = phase.get("id")
        if not isinstance(phase_id, str) or not phase_id:
            raise AdmissionRejected("every Plan phase requires a non-empty id")
        steps = phase.get("steps", [])
        if not isinstance(steps, list):
            raise AdmissionRejected(f"phase {phase_id!r} steps must be a list")
        for step in steps:
            if not isinstance(step, dict):
                raise AdmissionRejected(f"phase {phase_id!r} steps must contain mappings")
            step_id = step.get("id")
            if not isinstance(step_id, str) or not step_id:
                raise AdmissionRejected(f"phase {phase_id!r} contains a step without an id")
            public_id = step_id if "." in step_id else f"{phase_id}.{step_id}"
            if public_id in result:
                raise AdmissionRejected(f"duplicate step id: {public_id}")
            result[public_id] = (phase_id, step)
    return result


def _snapshot(record: dict[str, Any]) -> dict[str, Any]:
    # Normalize record defaults emitted/omitted by Vectl's serializer without losing real evidence.
    normalized: dict[str, Any] = {}
    for key, value in record.items():
        if value is None or value == [] or value == {}:
            continue
        if key == "verification" and value == "":
            continue
        if key == "affinity_override" and value is False:
            continue
        if key == "rejection_history" and isinstance(value, list):
            items = [
                {k: v for k, v in item.items() if not (k == "reviewer" and (v is None or v == ""))}
                if isinstance(item, dict) else item
                for item in value
            ]
            if items:
                normalized[key] = items
            continue
        normalized[key] = value
    return normalized


def _phase_snapshot(phase: dict[str, Any]) -> dict[str, Any]:
    result = _snapshot(phase)
    if "steps" in result:
        result["steps"] = [_snapshot(step) for step in phase["steps"]]
    return result


def _has_rejection_audit(step: dict[str, Any]) -> bool:
    history = step.get("rejection_history")
    return bool(history) or step.get("rejection_reason") is not None


def _deduplicated_reasons(reasons: tuple[str, ...]) -> list[str]:
    result: list[str] = []
    seen: set[str] = set()
    for reason in reasons:
        normalized = " ".join(reason.split()).strip() or "candidate rejected"
        if normalized in seen:
            continue
        seen.add(normalized)
        result.append(normalized)
    return result


def _format_rejection(reasons: tuple[str, ...]) -> str:
    issues = _deduplicated_reasons(reasons) or ["candidate rejected"]
    total = len(issues)
    selected: list[str] = []
    content_truncated = False

    def render(values: list[str], truncated: bool) -> str:
        header = (
            f"candidate rejected: total={total}; shown={len(values)}; "
            f"truncated={str(truncated).lower()}; issues="
        )
        body = " | ".join(
            f"[{index}] {value}" for index, value in enumerate(values, start=1)
        )
        return header + body

    for issue in issues:
        trial = [*selected, issue]
        if len(render(trial, len(trial) < total)) <= _MAX_REASON_CODEPOINTS:
            selected = trial
            continue
        if not selected:
            header = (
                f"candidate rejected: total={total}; shown=1; truncated=true; issues=[1] "
            )
            available = max(1, _MAX_REASON_CODEPOINTS - len(header))
            selected = [issue[:available]]
            content_truncated = len(selected[0]) < len(issue)
        break

    truncated = content_truncated or len(selected) < total
    return render(selected, truncated)[:_MAX_REASON_CODEPOINTS]


def _step_contract_text(step: dict[str, Any]) -> str:
    parts = [
        value
        for key in ("description", "guidance")
        if isinstance((value := step.get(key)), str) and value
    ]
    return "\n".join(parts)


def _is_gate_step(step: dict[str, Any]) -> bool:
    if step.get("agent") == "gate-reviewer" or step.get("step_type") == "gate":
        return True
    text = _step_contract_text(step)
    return bool(text and _STEP_TYPE_GATE_RE.search(text))


def _is_writable_step(step: dict[str, Any]) -> bool:
    if step.get("agent") in _READONLY_REVIEWER_AGENTS:
        return False
    if step.get("repo_change_policy") == "no_repo_change":
        return False
    if step.get("step_type") in {"verification", "review", "gate"}:
        return False
    text = _step_contract_text(step)
    return not (text and _NO_REPO_CHANGE_RE.search(text))


def _is_repo_modifying_step(step: dict[str, Any]) -> bool:
    if not _is_writable_step(step):
        return False
    if step.get("repo_change_policy") == "runtime_state_only":
        return False
    text = _step_contract_text(step)
    return not (text and _RUNTIME_STATE_ONLY_RE.search(text))


def _phase_step_index_map(phase_id: str, steps: list[dict[str, Any]]) -> dict[str, int]:
    refs: dict[str, int] = {}
    prefix = f"{phase_id}."
    for idx, step in enumerate(steps):
        raw_id = step["id"]
        refs[raw_id] = idx
        if "." not in raw_id:
            refs[f"{prefix}{raw_id}"] = idx
        elif raw_id.startswith(prefix):
            refs.setdefault(raw_id[len(prefix) :], idx)
    return refs


def _writable_dag_depth(
    phase_id: str,
    steps: list[dict[str, Any]],
    *,
    included_indices: set[int] | None = None,
    strict_validation: bool = False,
) -> int:
    """Compute longest writable step count along same-phase dependency chains.

    Read-only observer steps contribute weight 0 without breaking transitive
    reachability (`writable_1 -> verifier -> writable_2` has depth 2).
    """
    if not steps:
        return 0
    refs = _phase_step_index_map(phase_id, steps)
    target_indices = (
        set(range(len(steps))) if included_indices is None else included_indices
    )
    if not target_indices:
        return 0

    memo: dict[int, int] = {}

    def visit(idx: int, active_stack: frozenset[int]) -> int:
        if idx in memo:
            return memo[idx]
        if idx in active_stack:
            if strict_validation:
                raise AdmissionRejected(
                    f"phase {phase_id!r} contains a dependency cycle involving step {steps[idx]['id']!r}"
                )
            return 0
        step = steps[idx]
        raw_deps = step.get("depends_on")
        if raw_deps is not None:
            if not isinstance(raw_deps, list) or any(
                not isinstance(item, str) or not item for item in raw_deps
            ):
                if strict_validation:
                    raise AdmissionRejected(
                        f"step {step['id']!r} in phase {phase_id!r} has invalid depends_on list"
                    )
                raw_deps = []
        dep_indices = [
            dep_idx
            for dep in (raw_deps or [])
            if (dep_idx := refs.get(dep)) is not None and dep_idx != idx
        ]
        is_post_gate_filter = included_indices is not None
        counts_for_depth = (
            idx in target_indices
            and _is_writable_step(step)
            and not (is_post_gate_filter and _is_non_code_post_gate_refresh(step))
        )
        weight = 1 if counts_for_depth else 0
        next_stack = active_stack | {idx}
        best_upstream = max((visit(dep_idx, next_stack) for dep_idx in dep_indices), default=0)
        total = weight + best_upstream
        memo[idx] = total
        return total

    return max((visit(idx, frozenset()) for idx in range(len(steps))), default=0)


def _post_gate_repair_indices(
    phase_id: str,
    steps: list[dict[str, Any]],
    base_phase: dict[str, Any] | None,
) -> set[int]:
    """Identify writable post-gate repair step indices independent of gate re-appending."""
    cand_gates = [idx for idx, step in enumerate(steps) if _is_gate_step(step)]
    base_steps = [
        s
        for s in ((base_phase or {}).get("steps") or [])
        if isinstance(s, dict) and isinstance(s.get("id"), str)
    ]
    base_gates = [idx for idx, step in enumerate(base_steps) if _is_gate_step(step)]
    if not cand_gates and not base_gates:
        return set()

    repair_indices: set[int] = set()
    if cand_gates:
        g_first = cand_gates[0]
        for idx in range(g_first + 1, len(steps)):
            if _is_writable_step(steps[idx]):
                repair_indices.add(idx)

    if base_gates:
        # Anchor against base's pre-gate step set so deleting/re-appending a pending
        # gate or inserting new steps before the gate cannot reset repair accounting.
        base_pre_gate_refs = set(
            _phase_step_index_map(phase_id, base_steps[: base_gates[0]]).keys()
        )
        has_started = any(
            s.get("status") in _IMMUTABLE_STATUSES or _has_rejection_audit(s)
            for s in base_steps
        )
        if has_started:
            for idx, step in enumerate(steps):
                raw_id = step["id"]
                qualified = raw_id if "." in raw_id else f"{phase_id}.{raw_id}"
                if (
                    raw_id not in base_pre_gate_refs
                    and qualified not in base_pre_gate_refs
                    and _is_writable_step(step)
                ):
                    repair_indices.add(idx)

    return repair_indices


def _same_phase_ancestors(
    phase_id: str, steps: list[dict[str, Any]]
) -> dict[int, set[int]]:
    refs = _phase_step_index_map(phase_id, steps)
    direct: dict[int, set[int]] = {i: set() for i in range(len(steps))}
    for idx, step in enumerate(steps):
        raw_deps = step.get("depends_on")
        if isinstance(raw_deps, list):
            for dep in raw_deps:
                if isinstance(dep, str) and (dep_idx := refs.get(dep)) is not None and dep_idx != idx:
                    direct[idx].add(dep_idx)
    ancestors: dict[int, set[int]] = {}
    for i in range(len(steps)):
        seen: set[int] = set()
        stack = list(direct[i])
        while stack:
            cur = stack.pop()
            if cur not in seen:
                seen.add(cur)
                stack.extend(direct[cur])
        ancestors[i] = seen
    return ancestors


def _validate_phase_repair_fuse(
    phase_id: str,
    cand_phase: dict[str, Any],
    base_phase: dict[str, Any] | None,
    reasons: list[str],
) -> None:
    if cand_phase.get("status") == "done":
        return
    cand_steps = [
        s for s in cand_phase.get("steps", []) if isinstance(s, dict) and isinstance(s.get("id"), str)
    ]
    base_steps = [
        s
        for s in ((base_phase or {}).get("steps") or [])
        if isinstance(s, dict) and isinstance(s.get("id"), str)
    ]

    base_gates = [idx for idx, s in enumerate(base_steps) if _is_gate_step(s)]
    cand_gates = [idx for idx, s in enumerate(cand_steps) if _is_gate_step(s)]
    if base_gates:
        post_gate_immutable_writable = set(
            _phase_step_index_map(
                phase_id,
                [
                    s
                    for s in base_steps[base_gates[0] + 1 :]
                    if (s.get("status") in _IMMUTABLE_STATUSES or _has_rejection_audit(s))
                    and _is_writable_step(s)
                ],
            ).keys()
        )
        if post_gate_immutable_writable:
            if not cand_gates:
                reasons.append(
                    f"phase {phase_id!r} cannot remove its last gate step after completed post-gate repairs"
                )
            else:
                for pre_step in cand_steps[: cand_gates[0]]:
                    raw_id = pre_step["id"]
                    qualified = raw_id if "." in raw_id else f"{phase_id}.{raw_id}"
                    if raw_id in post_gate_immutable_writable or qualified in post_gate_immutable_writable:
                        reasons.append(
                            f"phase {phase_id!r} cannot relocate gate behind completed post-gate repair step {raw_id!r}"
                        )
                        break

    # Always validate candidate depends_on structure, acyclicity, per-step monolith bounds,
    # and disjoint concurrent production files.
    _writable_dag_depth(phase_id, cand_steps, strict_validation=True)
    base_step_map = {
        key: base_steps[idx]
        for key, idx in _phase_step_index_map(phase_id, base_steps).items()
    }
    for step in cand_steps:
        if step.get("status") in _IMMUTABLE_STATUSES or not _is_repo_modifying_step(step):
            continue
        raw_id = str(step["id"])
        if _CONSOLIDATION_STEP_ID_RE.search(raw_id):
            continue
        cand_prod_files = _concrete_mutable_prod_files(step)
        if len(cand_prod_files) <= _MAX_STEP_CONCRETE_PROD_FILES:
            continue
        qualified_id = raw_id if "." in raw_id else f"{phase_id}.{raw_id}"
        prior_step = base_step_map.get(raw_id) or base_step_map.get(qualified_id)
        prior_count = len(_concrete_mutable_prod_files(prior_step)) if prior_step else 0
        if len(cand_prod_files) > max(_MAX_STEP_CONCRETE_PROD_FILES, prior_count):
            reasons.append(
                f"phase {phase_id!r} step {raw_id!r} declares {len(cand_prod_files)} "
                f"(> {_MAX_STEP_CONCRETE_PROD_FILES}) concrete mutable production files in allowed_paths; "
                "split only along genuine cross-stack boundaries or independent non-overlapping parallel tracks"
            )
    cand_collisions = _concurrent_prod_file_collisions(phase_id, cand_steps)
    if cand_collisions:
        base_collisions = _concurrent_prod_file_collisions(phase_id, base_steps)
        for pair, shared in sorted(cand_collisions.items()):
            new_shared = sorted(set(shared) - set(base_collisions.get(pair, ())))
            if new_shared:
                reasons.append(
                    f"phase {phase_id!r} schedules concurrent writable steps {pair[0]!r} and {pair[1]!r} "
                    f"with overlapping production allowed_paths {new_shared[:4]}; serialize via depends_on "
                    "or extract shared substrate changes into an upstream Wave 1 step"
                )

    cand_repairs = _post_gate_repair_indices(phase_id, cand_steps, base_phase)
    if not cand_repairs:
        return
    base_repairs = _post_gate_repair_indices(phase_id, base_steps, base_phase)
    cand_repair_depth = _writable_dag_depth(
        phase_id, cand_steps, included_indices=cand_repairs, strict_validation=True
    )
    base_repair_depth = _writable_dag_depth(
        phase_id, base_steps, included_indices=base_repairs, strict_validation=False
    )
    cand_repair_count = len(cand_repairs)
    base_repair_count = len(base_repairs)

    if cand_repair_depth > max(_MAX_POST_GATE_REPAIR_DEPTH, base_repair_depth):
        reasons.append(
            f"phase {phase_id!r} post-gate repair wave depth ({cand_repair_depth}) exceeds "
            f"runaway safety ceiling ({_MAX_POST_GATE_REPAIR_DEPTH}); consolidate remaining "
            "obligations or close out-of-envelope corners via SCOPE_BOUNDARY_CLOSE before appending further repair waves"
        )
    if cand_repair_count > max(_MAX_POST_GATE_REPAIR_STEPS, base_repair_count):
        reasons.append(
            f"phase {phase_id!r} post-gate writable repair step count ({cand_repair_count}) exceeds "
            f"runaway safety ceiling ({_MAX_POST_GATE_REPAIR_STEPS}); consolidate coupled repairs "
            "into cohesive steps rather than appending further fragmented repair steps"
        )

    # Prevent spoofing post-gate repair depth by anchoring newly added repair waves backward
    # to an older pre-gate or superseded post-gate step when all prior base repairs are settled.
    base_open_repairs = [
        idx for idx in base_repairs if base_steps[idx].get("status") not in _IMMUTABLE_STATUSES
    ]
    cand_done_repairs = {
        idx for idx in cand_repairs if cand_steps[idx].get("status") in _IMMUTABLE_STATUSES
    }
    if not base_open_repairs and cand_done_repairs:
        ancestors = _same_phase_ancestors(phase_id, cand_steps)
        frontier_done = {
            f
            for f in cand_done_repairs
            if not any(f in ancestors[g] for g in cand_done_repairs if g != f)
        }
        for idx in sorted(cand_repairs):
            step = cand_steps[idx]
            raw_id = str(step["id"])
            qualified_id = raw_id if "." in raw_id else f"{phase_id}.{raw_id}"
            if raw_id in base_step_map or qualified_id in base_step_map:
                continue
            if not (ancestors[idx] & frontier_done):
                frontier_ids = sorted(str(cand_steps[f]["id"]) for f in frontier_done)[:3]
                reasons.append(
                    f"phase {phase_id!r} new post-gate repair step {raw_id!r} bypasses completed "
                    f"post-gate repair frontier {frontier_ids}; anchor new repair waves to the latest "
                    "completed repair step rather than pointing backward to an earlier step"
                )


def _validate_post_gate_split_phase_outsourcing(
    phase_id: str,
    cand_phase: dict[str, Any],
    base_phase: dict[str, Any] | None,
    candidate_phases: dict[str, dict[str, Any]],
    reasons: list[str],
) -> None:
    """Reject outsourcing post-gate repairs of an active phase into a newly attached unfinished phase."""
    if base_phase is None or cand_phase.get("status") == "done" or base_phase.get("status") == "done":
        return
    base_steps = [
        s
        for s in (base_phase.get("steps") or [])
        if isinstance(s, dict) and isinstance(s.get("id"), str)
    ]
    base_started = any(s.get("status") in _IMMUTABLE_STATUSES for s in base_steps)
    if not base_started:
        return
    base_repairs = _post_gate_repair_indices(phase_id, base_steps, base_phase)
    base_gates = [s for s in base_steps if _is_gate_step(s)]
    gate_already_exercised = any(
        s.get("status") in _IMMUTABLE_STATUSES or _has_rejection_audit(s)
        for s in base_gates
    )
    if not base_repairs and not gate_already_exercised:
        return

    base_deps = {
        dep for dep in (base_phase.get("depends_on") or []) if isinstance(dep, str) and dep
    }
    cand_deps = [
        dep for dep in (cand_phase.get("depends_on") or []) if isinstance(dep, str) and dep
    ]
    for dep in cand_deps:
        if dep in base_deps:
            continue
        dep_phase = candidate_phases.get(dep)
        if dep_phase is not None and dep_phase.get("status") != "done":
            reasons.append(
                f"phase {phase_id!r} is already in post-gate repair and cannot add unfinished phase "
                f"{dep!r} to its depends_on to invert phase DAG order; keep bounded repairs inside "
                f"{phase_id!r} or schedule follow-up work after {phase_id!r}"
            )


def _validate_candidate(base: dict[str, Any], candidate: dict[str, Any]) -> None:
    base_steps = _steps_by_id(base)
    candidate_steps = _steps_by_id(candidate)
    base_phases = {
        phase["id"]: phase
        for phase in base.get("phases", [])
        if isinstance(phase, dict) and isinstance(phase.get("id"), str)
    }
    candidate_phases = {
        phase["id"]: phase
        for phase in candidate.get("phases", [])
        if isinstance(phase, dict) and isinstance(phase.get("id"), str)
    }
    reasons: list[str] = []

    for phase_id, base_phase in base_phases.items():
        if base_phase.get("status") == "done":
            candidate_phase = candidate_phases.get(phase_id)
            if (
                candidate_phase is None
                or _phase_snapshot(candidate_phase) != _phase_snapshot(base_phase)
            ):
                reasons.append(f"completed phase definition is immutable: {phase_id}")

    for step_id, (base_phase_id, base_step) in base_steps.items():
        candidate_record = candidate_steps.get(step_id)
        candidate_phase_id = candidate_record[0] if candidate_record else None
        candidate_step = candidate_record[1] if candidate_record else None
        if (
            base_step.get("status") in _IMMUTABLE_STATUSES
            or _has_rejection_audit(base_step)
        ):
            if (
                candidate_step is None
                or candidate_phase_id != base_phase_id
                or _snapshot(candidate_step) != _snapshot(base_step)
            ):
                reasons.append(
                    "terminal step definition, phase ownership, lifecycle, or evidence is immutable: "
                    f"{step_id} ({base_step.get('status')})"
                )

    for step_id, (_, candidate_step) in candidate_steps.items():
        if candidate_step.get("status") in _IMMUTABLE_STATUSES:
            continue
        agent = candidate_step.get("agent")
        base_agent = base_steps.get(step_id, (None, {}))[1].get("agent")
        if isinstance(agent, str) and agent in _RETIRED_PERSONAS and agent != base_agent:
            reasons.append(
                f"retired step.agent is not allowed for pending step {step_id}: {agent}"
            )

    for phase_id, cand_phase in candidate_phases.items():
        try:
            _validate_phase_repair_fuse(
                phase_id, cand_phase, base_phases.get(phase_id), reasons
            )
            _validate_post_gate_split_phase_outsourcing(
                phase_id,
                cand_phase,
                base_phases.get(phase_id),
                candidate_phases,
                reasons,
            )
        except AdmissionRejected as exc:
            reasons.extend(exc.reasons)

    if reasons:
        raise AdmissionRejected(reasons)


def _verdict(decision: str, candidate_sha256: str, reason: str | None = None) -> dict[str, str]:
    result = {
        "schema_version": VERDICT_SCHEMA,
        "decision": decision,
        "candidate_sha256": candidate_sha256,
    }
    if reason is not None:
        normalized = " ".join(reason.split()).strip()
        result["reason"] = (normalized or "candidate rejected")[:_MAX_REASON_CODEPOINTS]
    return result


def _write_verdict(path: Path, payload: dict[str, str]) -> None:
    encoded = json.dumps(
        payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False
    ).encode("utf-8") + b"\n"
    descriptor = os.open(path, os.O_WRONLY | os.O_TRUNC)
    try:
        os.write(descriptor, encoded)
    finally:
        os.close(descriptor)


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", type=Path, required=True)
    parser.add_argument("--candidate", type=Path, required=True)
    parser.add_argument("--verdict", type=Path, required=True)
    return parser


def main(argv: list[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    candidate_bytes = args.candidate.read_bytes()
    digest = _candidate_sha256(candidate_bytes)
    try:
        base = _load_plan(args.base.read_bytes(), "base")
        candidate = _load_plan(candidate_bytes, "candidate")
        _validate_candidate(base, candidate)
    except AdmissionRejected as exc:
        _write_verdict(
            args.verdict,
            _verdict("reject", digest, _format_rejection(exc.reasons)),
        )
        return 0
    _write_verdict(args.verdict, _verdict("approve", digest))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
