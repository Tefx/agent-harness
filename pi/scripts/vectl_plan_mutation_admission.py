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
        "project-guide",
        "conflict-resolver",
        "jira-complexity-scorer",
        "vectl-demolition-planner",
        "dc-ops-expert",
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
        "spec-readiness-auditor",
        "homeassistant-expert",
        "resolution-arbiter",
        "vernier-drift-reviewer",
        "vernier-stall-reviewer",
    }
)
_MAX_REASON_CODEPOINTS = 1024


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
        value = yaml.safe_load(decoded)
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
    # Normalize record defaults, not nested evidence or arbitrary metadata.
    return {key: value for key, value in record.items() if value is not None and value != [] and value != {}}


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
