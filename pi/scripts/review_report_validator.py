#!/usr/bin/env python3
"""Validate canonical Gate and Verifier programmatic reports.

Purpose: enforce the machine-consumed report boundary owned by active reviewer
personas before the Orchestrator uses a report as lifecycle evidence.
Usage: review_report_validator.py [--kind KIND] (--binding PATH|--schema-only|--binding-only) [INPUT|-]
Effects: reads JSON inputs and writes one validation/disposition result to stdout.
Requires: Python 3.10+ standard library only.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Any, Sequence

MAX_REPORT_BYTES = 64 * 1024
GIT_IMMUTABLE_REF_RE = re.compile(r"^git:[0-9a-f]{7,64}$")
GATE_SCHEMA_VERSION = "gate.report.v2"
VERIFIER_SCHEMA_VERSION = "verifier.report.v2"
BINDING_SCHEMA_VERSION = "review.report.binding.v1"

GATE_ROOT_KEYS = frozenset(
    {
        "schema_version",
        "status",
        "reviewer",
        "target_ref",
        "review_kind",
        "review_mode",
        "phase_ids",
        "authority_refs",
        "scope",
        "requirements",
        "findings",
        "warnings",
        "evidence_refs",
    }
)
VERIFIER_ROOT_KEYS = frozenset(
    {
        "schema_version",
        "verifier_id",
        "target_ref",
        "scope",
        "authority_refs",
        "execution_status",
        "verification_outcome",
        "requirement_results",
        "evidence_refs",
        "findings",
        "warnings",
        "errors",
        "specialist_receipt",
    }
)
REQUIREMENT_KEYS = frozenset({"requirement_id", "status", "evidence_refs"})
VERIFIER_REQUIREMENT_KEYS = frozenset({"requirement_id", "outcome", "evidence_refs"})
GATE_BINDING_KEYS = frozenset(
    {
        "schema_version",
        "report_kind",
        "target_ref",
        "review_kind",
        "review_mode",
        "phase_ids",
        "scope",
        "authority_refs",
        "requirement_ids",
    }
)
VERIFIER_BINDING_KEYS = frozenset(
    {
        "schema_version",
        "report_kind",
        "verifier_id",
        "target_ref",
        "scope",
        "authority_refs",
        "requirement_ids",
    }
)
GATE_STATUSES = frozenset({"PASS", "FAIL", "BLOCKED", "INCONCLUSIVE"})
GATE_REQUIREMENT_STATUSES = frozenset({"PROVEN", "DISPROVEN", "UNPROVEN"})
REVIEW_KINDS = frozenset({"PHASE_GATE", "MILESTONE_GATE", "COMPLETION_REVIEW"})
REVIEW_MODES = frozenset({"FULL", "DELTA", "QUICK", "FOCUSED"})
EXECUTION_STATUSES = frozenset({"COMPLETED", "BLOCKED", "ERROR"})
VERIFICATION_OUTCOMES = frozenset({"PROVEN", "DISPROVEN", "UNPROVEN", "NOT_APPLICABLE"})


def _is_record(value: Any) -> bool:
    return isinstance(value, dict)


def _nonempty_string(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip()) and value == value.strip()


def _validate_target_ref(value: Any, label: str, errors: list[str]) -> None:
    if not _nonempty_string(value):
        errors.append(f"{label} must be a non-empty target reference")
    elif value.startswith("git:") and not GIT_IMMUTABLE_REF_RE.fullmatch(value):
        errors.append(f"{label} git: references must be an immutable hex commit OID")


def _string_array(value: Any, *, nonempty: bool = False) -> bool:
    return (
        isinstance(value, list)
        and (not nonempty or bool(value))
        and all(_nonempty_string(item) for item in value)
        and len(value) == len(set(value))
    )


def _object_array(value: Any, *, nonempty_records: bool = False) -> bool:
    return isinstance(value, list) and all(
        _is_record(item) and (not nonempty_records or bool(item)) for item in value
    )


def _exact_keys(value: dict[str, Any], expected: frozenset[str], label: str, errors: list[str]) -> None:
    actual = set(value)
    missing = sorted(expected - actual)
    extra = sorted(actual - expected, key=repr)
    if missing:
        errors.append(f"{label} missing keys: {', '.join(missing)}")
    if extra:
        errors.append(f"{label} unknown keys: {', '.join(map(str, extra))}")


def _enum(value: Any, choices: frozenset[str], label: str, errors: list[str]) -> bool:
    if not isinstance(value, str) or value not in choices:
        errors.append(f"{label} is not an allowed value")
        return False
    return True


def _validate_ref_array(value: Any, label: str, errors: list[str], *, nonempty: bool = False) -> set[str]:
    if not _string_array(value, nonempty=nonempty):
        errors.append(f"{label} must be a {'non-empty ' if nonempty else ''}unique string array")
        return set()
    return set(value)


def _validate_nested_item_evidence_refs(
    items: Any, field_name: str, root_evidence: set[str], errors: list[str]
) -> None:
    if not isinstance(items, list):
        return
    for index, item in enumerate(items):
        if not _is_record(item) or "evidence_refs" not in item:
            continue
        refs = _validate_ref_array(
            item["evidence_refs"], f"{field_name}[{index}].evidence_refs", errors
        )
        if not refs <= root_evidence:
            errors.append(
                f"{field_name}[{index}].evidence_refs must be included in root evidence_refs"
            )


def _validate_gate(report: dict[str, Any]) -> list[str]:
    errors: list[str] = []
    _exact_keys(report, GATE_ROOT_KEYS, "gate report", errors)
    if errors:
        return errors

    if report["schema_version"] != GATE_SCHEMA_VERSION:
        errors.append(f"schema_version must be {GATE_SCHEMA_VERSION}")
    if report["reviewer"] != "gate-reviewer":
        errors.append("reviewer must be gate-reviewer")
    _validate_target_ref(report["target_ref"], "target_ref", errors)
    _enum(report["status"], GATE_STATUSES, "status", errors)
    _enum(report["review_kind"], REVIEW_KINDS, "review_kind", errors)
    _enum(report["review_mode"], REVIEW_MODES, "review_mode", errors)

    phase_ids = report["phase_ids"]
    if not _string_array(phase_ids):
        errors.append("phase_ids must be a unique string array")
    elif report["review_kind"] == "PHASE_GATE" and len(phase_ids) != 1:
        errors.append("PHASE_GATE requires exactly one phase_id")
    elif report["review_kind"] == "MILESTONE_GATE" and not phase_ids:
        errors.append("MILESTONE_GATE requires at least one phase_id")
    elif report["review_kind"] == "COMPLETION_REVIEW" and phase_ids:
        errors.append("COMPLETION_REVIEW requires empty phase_ids")

    _validate_ref_array(report["authority_refs"], "authority_refs", errors, nonempty=True)
    if not _string_array(report["scope"], nonempty=True):
        errors.append("scope must be a non-empty unique string array")
    root_evidence = _validate_ref_array(report["evidence_refs"], "evidence_refs", errors)
    if not _object_array(report["findings"], nonempty_records=True):
        errors.append("findings must be an array of non-empty objects")
    else:
        _validate_nested_item_evidence_refs(report["findings"], "findings", root_evidence, errors)
    if not _object_array(report["warnings"], nonempty_records=True):
        errors.append("warnings must be an array of non-empty objects")
    else:
        _validate_nested_item_evidence_refs(report["warnings"], "warnings", root_evidence, errors)

    requirements = report["requirements"]
    statuses: list[str] = []
    requirement_ids: list[str] = []
    if not _object_array(requirements) or not requirements:
        errors.append("requirements must be a non-empty object array")
    else:
        for index, requirement in enumerate(requirements):
            label = f"requirements[{index}]"
            _exact_keys(requirement, REQUIREMENT_KEYS, label, errors)
            if set(requirement) != REQUIREMENT_KEYS:
                continue
            requirement_id = requirement["requirement_id"]
            status = requirement["status"]
            if not _nonempty_string(requirement_id):
                errors.append(f"{label}.requirement_id must be a non-empty string")
            else:
                requirement_ids.append(requirement_id)
            if _enum(status, GATE_REQUIREMENT_STATUSES, f"{label}.status", errors):
                statuses.append(status)
            refs = _validate_ref_array(
                requirement["evidence_refs"],
                f"{label}.evidence_refs",
                errors,
                nonempty=status in ("PROVEN", "DISPROVEN"),
            )
            if not refs <= root_evidence:
                errors.append(f"{label}.evidence_refs must be included in root evidence_refs")
    if len(requirement_ids) != len(set(requirement_ids)):
        errors.append("requirement_id values must be unique")

    status = report["status"]
    if status == "PASS":
        if statuses and any(value != "PROVEN" for value in statuses):
            errors.append("PASS requires every requirement PROVEN")
        if report["findings"]:
            errors.append("PASS requires empty findings")
    elif status == "FAIL":
        if "DISPROVEN" not in statuses:
            errors.append("FAIL requires at least one DISPROVEN requirement")
        if not report["findings"]:
            errors.append("FAIL requires at least one finding")
    elif status in ("BLOCKED", "INCONCLUSIVE"):
        if "UNPROVEN" not in statuses:
            errors.append(f"{status} requires at least one UNPROVEN requirement")
        if "DISPROVEN" in statuses:
            errors.append(f"{status} cannot hide a DISPROVEN requirement; use FAIL")
        if not report["findings"]:
            errors.append(f"{status} requires at least one finding that names the evidence gap")

    return errors


def _validate_verifier(report: dict[str, Any]) -> list[str]:
    errors: list[str] = []
    _exact_keys(report, VERIFIER_ROOT_KEYS, "verifier report", errors)
    if errors:
        return errors

    if report["schema_version"] != VERIFIER_SCHEMA_VERSION:
        errors.append(f"schema_version must be {VERIFIER_SCHEMA_VERSION}")
    if not _nonempty_string(report["verifier_id"]):
        errors.append("verifier_id must be a non-empty string")
    _validate_target_ref(report["target_ref"], "target_ref", errors)
    if not _string_array(report["scope"], nonempty=True):
        errors.append("scope must be a non-empty unique string array")
    _validate_ref_array(report["authority_refs"], "authority_refs", errors, nonempty=True)
    root_evidence = _validate_ref_array(report["evidence_refs"], "evidence_refs", errors)
    _enum(report["execution_status"], EXECUTION_STATUSES, "execution_status", errors)
    _enum(report["verification_outcome"], VERIFICATION_OUTCOMES, "verification_outcome", errors)
    if not _object_array(report["findings"], nonempty_records=True):
        errors.append("findings must be an array of non-empty objects")
    else:
        _validate_nested_item_evidence_refs(report["findings"], "findings", root_evidence, errors)
    if not _object_array(report["warnings"], nonempty_records=True):
        errors.append("warnings must be an array of non-empty objects")
    else:
        _validate_nested_item_evidence_refs(report["warnings"], "warnings", root_evidence, errors)
    if not _string_array(report["errors"]):
        errors.append("errors must be a unique string array")
    if not _is_record(report["specialist_receipt"]):
        errors.append("specialist_receipt must be an object")
    elif report["execution_status"] != "ERROR" and not report["specialist_receipt"]:
        errors.append("specialist_receipt must be non-empty unless execution_status is ERROR")

    results = report["requirement_results"]
    outcomes: list[str] = []
    requirement_ids: list[str] = []
    if not _object_array(results) or not results:
        errors.append("requirement_results must be a non-empty object array")
    else:
        for index, result in enumerate(results):
            label = f"requirement_results[{index}]"
            _exact_keys(result, VERIFIER_REQUIREMENT_KEYS, label, errors)
            if set(result) != VERIFIER_REQUIREMENT_KEYS:
                continue
            requirement_id = result["requirement_id"]
            outcome = result["outcome"]
            if not _nonempty_string(requirement_id):
                errors.append(f"{label}.requirement_id must be a non-empty string")
            else:
                requirement_ids.append(requirement_id)
            if _enum(outcome, VERIFICATION_OUTCOMES, f"{label}.outcome", errors):
                outcomes.append(outcome)
            refs = _validate_ref_array(
                result["evidence_refs"],
                f"{label}.evidence_refs",
                errors,
                nonempty=outcome in ("PROVEN", "DISPROVEN"),
            )
            if not refs <= root_evidence:
                errors.append(f"{label}.evidence_refs must be included in root evidence_refs")
    if len(requirement_ids) != len(set(requirement_ids)):
        errors.append("requirement_id values must be unique")

    execution = report["execution_status"]
    outcome = report["verification_outcome"]
    if execution in ("BLOCKED", "ERROR") and outcome != "UNPROVEN":
        errors.append(f"{execution} execution_status requires UNPROVEN verification_outcome")
    if execution == "ERROR" and not report["errors"]:
        errors.append("ERROR execution_status requires non-empty errors")
    if execution != "ERROR" and report["errors"]:
        errors.append("errors are allowed only for ERROR execution_status")
    if execution == "BLOCKED" and not report["findings"]:
        errors.append("BLOCKED execution_status requires at least one finding")

    if outcome == "PROVEN":
        if "PROVEN" not in outcomes or any(value not in {"PROVEN", "NOT_APPLICABLE"} for value in outcomes):
            errors.append("PROVEN aggregate requires at least one PROVEN result and no DISPROVEN or UNPROVEN result")
        if report["findings"]:
            errors.append("PROVEN aggregate requires empty findings")
    elif outcome == "DISPROVEN":
        if "DISPROVEN" not in outcomes:
            errors.append("DISPROVEN aggregate requires at least one DISPROVEN result")
        if not report["findings"]:
            errors.append("DISPROVEN aggregate requires at least one finding")
    elif outcome == "UNPROVEN":
        if "DISPROVEN" in outcomes or "UNPROVEN" not in outcomes:
            errors.append("UNPROVEN aggregate requires at least one UNPROVEN result and no DISPROVEN result")
        if execution != "ERROR" and not report["findings"]:
            errors.append("UNPROVEN aggregate requires a finding that names the evidence gap")
    elif outcome == "NOT_APPLICABLE" and outcomes and any(value != "NOT_APPLICABLE" for value in outcomes):
        errors.append("NOT_APPLICABLE aggregate requires every requirement result NOT_APPLICABLE")

    return errors


def _validate_binding_schema(binding: Any, expected_kind: str = "auto") -> tuple[str, list[str]]:
    if expected_kind not in {"auto", "gate", "verifier"}:
        raise ValueError("expected_kind must be auto, gate, or verifier")
    if not _is_record(binding):
        return "unknown", ["binding must be a JSON object"]

    inferred = binding.get("report_kind")
    if not isinstance(inferred, str) or inferred not in {"gate", "verifier"}:
        inferred = "unknown"
    kind = inferred if expected_kind == "auto" else expected_kind
    if inferred == "unknown" and expected_kind == "auto":
        return "unknown", ["binding.report_kind must be gate or verifier"]

    errors: list[str] = []
    expected_keys = GATE_BINDING_KEYS if kind == "gate" else VERIFIER_BINDING_KEYS
    _exact_keys(binding, expected_keys, "binding", errors)
    if errors:
        return kind, errors
    if binding["schema_version"] != BINDING_SCHEMA_VERSION:
        errors.append(f"binding.schema_version must be {BINDING_SCHEMA_VERSION}")
    if binding["report_kind"] != kind:
        errors.append(f"binding.report_kind must be {kind}")

    string_fields = ["target_ref"]
    array_fields = ["scope", "authority_refs", "requirement_ids"]
    if kind == "gate":
        string_fields.extend(["review_kind", "review_mode"])
        array_fields.append("phase_ids")
    else:
        string_fields.append("verifier_id")
    for field in string_fields:
        if field == "target_ref":
            _validate_target_ref(binding[field], "binding.target_ref", errors)
        elif not _nonempty_string(binding[field]):
            errors.append(f"binding.{field} must be a non-empty string")
    for field in array_fields:
        if not _string_array(binding[field], nonempty=field in {"scope", "authority_refs", "requirement_ids"}):
            errors.append(f"binding.{field} must be a unique string array")

    if kind == "gate" and not errors:
        _enum(binding["review_kind"], REVIEW_KINDS, "binding.review_kind", errors)
        _enum(binding["review_mode"], REVIEW_MODES, "binding.review_mode", errors)
        if binding["review_kind"] == "PHASE_GATE" and len(binding["phase_ids"]) != 1:
            errors.append("binding.phase_ids requires exactly one phase_id for PHASE_GATE")
        elif binding["review_kind"] == "MILESTONE_GATE" and not binding["phase_ids"]:
            errors.append("binding.phase_ids requires at least one phase_id for MILESTONE_GATE")
        elif binding["review_kind"] == "COMPLETION_REVIEW" and binding["phase_ids"]:
            errors.append("binding.phase_ids must be empty for COMPLETION_REVIEW")

    return kind, errors


def _validate_binding(report: dict[str, Any], kind: str, binding: Any) -> list[str]:
    _, errors = _validate_binding_schema(binding, kind)
    if errors:
        return errors

    report_requirement_key = "requirements" if kind == "gate" else "requirement_results"
    report_requirement_ids = [
        row.get("requirement_id")
        for row in report.get(report_requirement_key, [])
        if _is_record(row)
    ]
    compared_fields = ["target_ref", "scope", "authority_refs"]
    if kind == "gate":
        compared_fields.extend(["review_kind", "review_mode", "phase_ids"])
    else:
        compared_fields.append("verifier_id")
    for field in compared_fields:
        if report.get(field) != binding[field]:
            errors.append(f"report {field} does not match caller binding")
    if report_requirement_ids != binding["requirement_ids"]:
        errors.append("report requirement_ids do not match caller binding")
    return errors


def evidence_disposition(report: dict[str, Any], kind: str) -> str:
    """Map a validated report to evidence semantics, never lifecycle action."""
    if kind == "gate":
        if report["status"] == "PASS":
            return (
                "BOUNDED_POSITIVE_GATE_EVIDENCE"
                if report["review_mode"] in ("QUICK", "FOCUSED")
                else "POSITIVE_GATE_EVIDENCE"
            )
        return {
            "FAIL": "CONTRADICTION",
            "BLOCKED": "MISSING_OBSERVATION",
            "INCONCLUSIVE": "INCONCLUSIVE",
        }[report["status"]]
    return {
        ("COMPLETED", "PROVEN"): "POSITIVE_EVIDENCE",
        ("COMPLETED", "DISPROVEN"): "CONTRADICTION",
        ("BLOCKED", "UNPROVEN"): "MISSING_OBSERVATION",
        ("COMPLETED", "UNPROVEN"): "INCONCLUSIVE",
        ("ERROR", "UNPROVEN"): "VERIFIER_ERROR",
        ("COMPLETED", "NOT_APPLICABLE"): "INAPPLICABLE",
    }[(report["execution_status"], report["verification_outcome"])]


def validate_report(
    report: Any,
    expected_kind: str = "auto",
    binding: Any | None = None,
) -> tuple[str, list[str]]:
    if expected_kind not in {"auto", "gate", "verifier"}:
        raise ValueError("expected_kind must be auto, gate, or verifier")
    if not _is_record(report):
        return "unknown", ["report must be a JSON object"]

    version = report.get("schema_version")
    inferred = "gate" if version == GATE_SCHEMA_VERSION else "verifier" if version == VERIFIER_SCHEMA_VERSION else "unknown"
    kind = inferred if expected_kind == "auto" else expected_kind
    if inferred == "unknown":
        return kind, [f"unsupported schema_version: {version!r}"]
    if expected_kind != "auto" and inferred != expected_kind:
        return expected_kind, [f"expected {expected_kind} report, received {inferred} report"]
    errors = _validate_gate(report) if kind == "gate" else _validate_verifier(report)
    if binding is not None and not errors:
        errors.extend(_validate_binding(report, kind, binding))
    return kind, errors


def _extract_json_text(text: str) -> str:
    stripped = text.strip()
    if stripped.startswith("```"):
        lines = stripped.splitlines()
        end_idx = None
        for i in range(len(lines) - 1, 0, -1):
            if lines[i].strip() == "```":
                end_idx = i
                break
        if end_idx is not None:
            stripped = "\n".join(lines[1:end_idx]).strip()

    if not (stripped.startswith("{") and stripped.endswith("}")):
        first_brace = stripped.find("{")
        last_brace = stripped.rfind("}")
        if first_brace != -1 and last_brace > first_brace:
            stripped = stripped[first_brace : last_brace + 1].strip()

    return stripped


def _read_json(path: str, label: str) -> Any:
    if path == "-":
        raw = sys.stdin.buffer.read(MAX_REPORT_BYTES + 1)
    else:
        with Path(path).open("rb") as stream:
            raw = stream.read(MAX_REPORT_BYTES + 1)
    if len(raw) > MAX_REPORT_BYTES:
        raise ValueError(f"{label} exceeds {MAX_REPORT_BYTES} bytes")
    def strict_object(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
        value: dict[str, Any] = {}
        for key, child in pairs:
            if key in value:
                raise ValueError(f"duplicate JSON key: {key}")
            value[key] = child
        return value

    decoded = _extract_json_text(raw.decode("utf-8"))
    return json.loads(
        decoded,
        object_pairs_hook=strict_object,
        parse_constant=lambda value: (_ for _ in ()).throw(ValueError(f"invalid JSON constant {value}")),
    )


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", nargs="?", default="-", help="JSON report or binding path, or - for stdin")
    parser.add_argument("--kind", choices=("auto", "gate", "verifier"), default="auto")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--binding", help="caller binding JSON required for lifecycle evidence")
    mode.add_argument("--schema-only", action="store_true", help="lint report schema without caller binding")
    mode.add_argument("--binding-only", action="store_true", help="lint standalone caller binding JSON")
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    report: Any = None
    binding: Any = None
    binding_checked = False
    schema_version: Any = None
    try:
        if args.binding_only:
            binding = _read_json(args.input, "binding")
            kind, errors = _validate_binding_schema(binding, args.kind)
            schema_version = binding.get("schema_version") if _is_record(binding) else None
            binding_checked = not errors
        else:
            report = _read_json(args.input, "report")
            schema_version = report.get("schema_version") if _is_record(report) else None
            if args.binding is not None:
                binding = _read_json(args.binding, "binding")
            kind, errors = validate_report(report, args.kind)
            if not errors and args.binding is not None:
                errors.extend(_validate_binding(report, kind, binding))
                binding_checked = not errors
    except (OSError, UnicodeDecodeError, json.JSONDecodeError, ValueError) as exc:
        kind, errors = args.kind if args.kind != "auto" else "unknown", [str(exc)]
    except Exception as exc:  # Preserve the machine protocol at the executable boundary.
        kind = args.kind if args.kind != "auto" else "unknown"
        errors = [f"internal validator error: {type(exc).__name__}"]

    result = {
        "valid": not errors,
        "binding_checked": binding_checked,
        "kind": kind,
        "schema_version": schema_version,
        "evidence_disposition": (
            evidence_disposition(report, kind)
            if not args.binding_only and not errors and binding_checked and report is not None
            else None
        ),
        "errors": errors,
    }
    print(json.dumps(result, separators=(",", ":")))
    return 0 if not errors else 1


if __name__ == "__main__":
    raise SystemExit(main())
