from __future__ import annotations

import copy
import importlib.util
import json
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "pi/scripts/review_report_validator.py"


def _load_module():
    spec = importlib.util.spec_from_file_location("review_report_validator", SCRIPT)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def gate_report() -> dict:
    return {
        "schema_version": "gate.report.v2",
        "status": "PASS",
        "reviewer": "gate-reviewer",
        "target_ref": "git:0123456789abcdef",
        "review_kind": "PHASE_GATE",
        "review_mode": "FULL",
        "phase_ids": ["phase-a"],
        "authority_refs": ["requirement:REQ-1"],
        "scope": ["phase-a integrated outcome"],
        "requirements": [
            {
                "requirement_id": "REQ-1",
                "status": "PROVEN",
                "evidence_refs": ["receipt:req-1"],
            }
        ],
        "findings": [],
        "warnings": [],
        "evidence_refs": ["receipt:req-1"],
    }


def gate_binding() -> dict:
    return {
        "schema_version": "review.report.binding.v1",
        "report_kind": "gate",
        "target_ref": "git:0123456789abcdef",
        "review_kind": "PHASE_GATE",
        "review_mode": "FULL",
        "phase_ids": ["phase-a"],
        "scope": ["phase-a integrated outcome"],
        "authority_refs": ["requirement:REQ-1"],
        "requirement_ids": ["REQ-1"],
    }


def verifier_report() -> dict:
    return {
        "schema_version": "verifier.report.v2",
        "verifier_id": "integration-verifier",
        "target_ref": "git:0123456789abcdef",
        "scope": ["real persistence seam"],
        "authority_refs": ["requirement:REQ-1"],
        "execution_status": "COMPLETED",
        "verification_outcome": "PROVEN",
        "requirement_results": [
            {
                "requirement_id": "REQ-1",
                "outcome": "PROVEN",
                "evidence_refs": ["receipt:req-1"],
            }
        ],
        "evidence_refs": ["receipt:req-1"],
        "findings": [],
        "warnings": [],
        "errors": [],
        "specialist_receipt": {"mode": "Seam Scan"},
    }


def verifier_binding() -> dict:
    return {
        "schema_version": "review.report.binding.v1",
        "report_kind": "verifier",
        "verifier_id": "integration-verifier",
        "target_ref": "git:0123456789abcdef",
        "scope": ["real persistence seam"],
        "authority_refs": ["requirement:REQ-1"],
        "requirement_ids": ["REQ-1"],
    }


def test_gate_report_accepts_bound_full_pass() -> None:
    module = _load_module()
    assert module.validate_report(gate_report(), "gate") == ("gate", [])


def test_gate_report_rejects_pass_with_unproven_requirement() -> None:
    module = _load_module()
    report = gate_report()
    report["requirements"][0]["status"] = "UNPROVEN"
    report["requirements"][0]["evidence_refs"] = []

    _, errors = module.validate_report(report, "gate")

    assert "PASS requires every requirement PROVEN" in errors


def test_gate_report_accepts_quick_pass_as_bounded_evidence() -> None:
    module = _load_module()
    quick = gate_report()
    quick["review_mode"] = "QUICK"
    assert module.validate_report(quick, "gate") == ("gate", [])
    assert module.evidence_disposition(quick, "gate") == "BOUNDED_POSITIVE_GATE_EVIDENCE"


def test_gate_report_rejects_retired_action_field() -> None:
    module = _load_module()
    retired = gate_report()
    retired["action"] = "COMPLETE"
    _, retired_errors = module.validate_report(retired, "gate")
    assert "gate report unknown keys: action" in retired_errors


def test_binding_rejects_target_scope_mode_and_requirement_drift() -> None:
    module = _load_module()
    report = gate_report()
    binding = gate_binding()
    report["target_ref"] = "git:fedcba9876543210"
    report["review_mode"] = "DELTA"
    report["scope"] = ["narrowed outcome"]
    report["requirements"][0]["requirement_id"] = "REQ-OTHER"

    _, errors = module.validate_report(report, "gate", binding)

    assert "report target_ref does not match caller binding" in errors
    assert "report review_mode does not match caller binding" in errors
    assert "report scope does not match caller binding" in errors
    assert "report requirement_ids do not match caller binding" in errors


def test_gate_report_accepts_definitive_failure() -> None:
    module = _load_module()
    report = gate_report()
    report["status"] = "FAIL"
    report["requirements"][0]["status"] = "DISPROVEN"
    report["findings"] = [{"contradiction": "Observed output contradicts REQ-1."}]

    assert module.validate_report(report, "gate") == ("gate", [])


def test_gate_report_rejects_empty_finding_object() -> None:
    module = _load_module()
    report = gate_report()
    report["status"] = "FAIL"
    report["requirements"][0]["status"] = "DISPROVEN"
    report["findings"] = [{}]

    _, errors = module.validate_report(report, "gate")

    assert "findings must be an array of non-empty objects" in errors


def test_gate_blocked_cannot_hide_failure_or_omit_gap() -> None:
    module = _load_module()
    report = gate_report()
    report["status"] = "BLOCKED"
    report["requirements"].append(
        {"requirement_id": "REQ-2", "status": "UNPROVEN", "evidence_refs": []}
    )
    report["requirements"][0]["status"] = "DISPROVEN"

    _, errors = module.validate_report(report, "gate")

    assert "BLOCKED cannot hide a DISPROVEN requirement; use FAIL" in errors
    assert "BLOCKED requires at least one finding that names the evidence gap" in errors


def test_verifier_report_accepts_each_meaningful_outcome_tuple() -> None:
    module = _load_module()
    proven = verifier_report()
    assert module.validate_report(proven, "verifier") == ("verifier", [])

    disproven = copy.deepcopy(proven)
    disproven["verification_outcome"] = "DISPROVEN"
    disproven["requirement_results"][0]["outcome"] = "DISPROVEN"
    disproven["findings"] = [{"contradiction": "Real seam returned the wrong state."}]
    assert module.validate_report(disproven, "verifier") == ("verifier", [])

    blocked = copy.deepcopy(proven)
    blocked["execution_status"] = "BLOCKED"
    blocked["verification_outcome"] = "UNPROVEN"
    blocked["requirement_results"][0]["outcome"] = "UNPROVEN"
    blocked["requirement_results"][0]["evidence_refs"] = []
    blocked["evidence_refs"] = []
    blocked["findings"] = [{"gap": "Required simulator is unavailable."}]
    assert module.validate_report(blocked, "verifier") == ("verifier", [])

    inconclusive = copy.deepcopy(blocked)
    inconclusive["execution_status"] = "COMPLETED"
    assert module.validate_report(inconclusive, "verifier") == ("verifier", [])

    errored = copy.deepcopy(blocked)
    errored["execution_status"] = "ERROR"
    errored["errors"] = ["Verifier command runner failed before observation."]
    assert module.validate_report(errored, "verifier") == ("verifier", [])

    not_applicable = copy.deepcopy(proven)
    not_applicable["verification_outcome"] = "NOT_APPLICABLE"
    not_applicable["requirement_results"][0]["outcome"] = "NOT_APPLICABLE"
    not_applicable["requirement_results"][0]["evidence_refs"] = []
    not_applicable["evidence_refs"] = []
    assert module.validate_report(not_applicable, "verifier") == ("verifier", [])


def test_verifier_requires_nonempty_receipt_except_for_execution_error() -> None:
    module = _load_module()
    report = verifier_report()
    report["specialist_receipt"] = {}

    _, errors = module.validate_report(report, "verifier")

    assert "specialist_receipt must be non-empty unless execution_status is ERROR" in errors

    report["execution_status"] = "ERROR"
    report["verification_outcome"] = "UNPROVEN"
    report["requirement_results"][0]["outcome"] = "UNPROVEN"
    report["requirement_results"][0]["evidence_refs"] = []
    report["evidence_refs"] = []
    report["errors"] = ["Verifier failed before producing a receipt."]
    assert module.validate_report(report, "verifier") == ("verifier", [])


def test_evidence_disposition_is_not_a_lifecycle_action() -> None:
    module = _load_module()

    gate = gate_report()
    assert module.evidence_disposition(gate, "gate") == "POSITIVE_GATE_EVIDENCE"
    for status, disposition in (
        ("FAIL", "CONTRADICTION"),
        ("BLOCKED", "MISSING_OBSERVATION"),
        ("INCONCLUSIVE", "INCONCLUSIVE"),
    ):
        candidate = gate_report()
        candidate["status"] = status
        candidate["requirements"][0]["status"] = (
            "DISPROVEN" if status == "FAIL" else "UNPROVEN"
        )
        if status != "FAIL":
            candidate["requirements"][0]["evidence_refs"] = []
            candidate["evidence_refs"] = []
        candidate["findings"] = [
            {"contradiction": "Wrong output."}
            if status == "FAIL"
            else {"gap": "Observation unavailable."}
        ]
        assert module.validate_report(candidate, "gate") == ("gate", [])
        assert module.evidence_disposition(candidate, "gate") == disposition

    verifier = verifier_report()
    assert module.evidence_disposition(verifier, "verifier") == "POSITIVE_EVIDENCE"
    for execution, outcome, disposition in (
        ("COMPLETED", "DISPROVEN", "CONTRADICTION"),
        ("BLOCKED", "UNPROVEN", "MISSING_OBSERVATION"),
        ("COMPLETED", "UNPROVEN", "INCONCLUSIVE"),
        ("ERROR", "UNPROVEN", "VERIFIER_ERROR"),
        ("COMPLETED", "NOT_APPLICABLE", "INAPPLICABLE"),
    ):
        candidate = copy.deepcopy(verifier)
        candidate["execution_status"] = execution
        candidate["verification_outcome"] = outcome
        candidate["requirement_results"][0]["outcome"] = outcome
        if outcome not in {"PROVEN", "DISPROVEN"}:
            candidate["requirement_results"][0]["evidence_refs"] = []
            candidate["evidence_refs"] = []
        if outcome == "DISPROVEN":
            candidate["findings"] = [{"contradiction": "Wrong output."}]
        elif outcome == "UNPROVEN" and execution != "ERROR":
            candidate["findings"] = [{"gap": "Observation unavailable."}]
        if execution == "ERROR":
            candidate["errors"] = ["Verifier runner failed."]
        assert module.validate_report(candidate, "verifier") == ("verifier", [])
        assert module.evidence_disposition(candidate, "verifier") == disposition


def test_verifier_report_rejects_ambiguous_and_retired_controls() -> None:
    module = _load_module()
    report = verifier_report()
    report["execution_status"] = "BLOCKED"
    report["blocking_status"] = "CLOSED"
    report["step_id"] = "retired-step"

    _, errors = module.validate_report(report, "verifier")

    assert "verifier report unknown keys: blocking_status, step_id" in errors


def test_verifier_report_rejects_invalid_tuple_and_aggregate() -> None:
    module = _load_module()
    report = verifier_report()
    report["execution_status"] = "BLOCKED"
    report["findings"] = [{"gap": "Environment missing."}]

    _, errors = module.validate_report(report, "verifier")

    assert "BLOCKED execution_status requires UNPROVEN verification_outcome" in errors


def test_verifier_report_rejects_decorated_evidence_reference() -> None:
    module = _load_module()
    report = verifier_report()
    report["evidence_refs"] = ["receipt:req-1:observed-output"]

    _, errors = module.validate_report(report, "verifier")

    assert (
        "requirement_results[0].evidence_refs must be included in root evidence_refs"
        in errors
    )


def test_findings_and_warnings_evidence_refs_must_resolve_to_root_evidence() -> None:
    module = _load_module()

    gate_warn = gate_report()
    gate_warn["warnings"] = [{"note": "Non-blocking edge", "evidence_refs": ["receipt:missing"]}]
    _, gate_warn_errors = module.validate_report(gate_warn, "gate", gate_binding())
    assert "warnings[0].evidence_refs must be included in root evidence_refs" in gate_warn_errors

    gate_warn["warnings"] = [{"note": "Non-blocking edge", "evidence_refs": ["receipt:req-1"]}]
    assert module.validate_report(gate_warn, "gate", gate_binding()) == ("gate", [])

    ver_fail = verifier_report()
    ver_fail["verification_outcome"] = "DISPROVEN"
    ver_fail["requirement_results"][0]["outcome"] = "DISPROVEN"
    ver_fail["findings"] = [{"contradiction": "Mismatch", "evidence_refs": ["receipt:dangling"]}]
    _, ver_errors = module.validate_report(ver_fail, "verifier", verifier_binding())
    assert "findings[0].evidence_refs must be included in root evidence_refs" in ver_errors


def test_invalid_enum_types_fail_closed_without_exception() -> None:
    module = _load_module()

    gate = gate_report()
    gate["status"] = []
    _, gate_errors = module.validate_report(gate, "gate")
    assert "status is not an allowed value" in gate_errors

    verifier = verifier_report()
    verifier["execution_status"] = {}
    verifier["requirement_results"][0]["outcome"] = []
    _, verifier_errors = module.validate_report(verifier, "verifier")
    assert "execution_status is not an allowed value" in verifier_errors
    assert "requirement_results[0].outcome is not an allowed value" in verifier_errors


def test_validation_is_total_for_representative_json_values() -> None:
    module = _load_module()
    values = [None, False, 0, 1.5, "", [], {}, [None], {"nested": []}]

    for report, kind, binding in (
        (gate_report(), "gate", gate_binding()),
        (verifier_report(), "verifier", verifier_binding()),
    ):
        for field in report:
            for value in values:
                candidate = copy.deepcopy(report)
                candidate[field] = value
                result_kind, errors = module.validate_report(candidate, kind, binding)
                assert result_kind == kind
                assert isinstance(errors, list)
        for field in binding:
            for value in values:
                candidate = copy.deepcopy(binding)
                candidate[field] = value
                result_kind, errors = module.validate_report(report, kind, candidate)
                assert result_kind == kind
                assert isinstance(errors, list)


def test_v1_report_is_rejected_as_unsupported() -> None:
    module = _load_module()
    kind, errors = module.validate_report(
        {"schema_version": "verifier.report.v1", "verdict": "PASS"}, "auto"
    )
    assert kind == "unknown"
    assert errors == ["unsupported schema_version: 'verifier.report.v1'"]


def test_cli_validates_exact_file_and_caller_binding(tmp_path: Path) -> None:
    path = tmp_path / "report.json"
    binding_path = tmp_path / "binding.json"
    path.write_text(json.dumps(verifier_report()))
    binding_path.write_text(json.dumps(verifier_binding()))

    process = subprocess.run(
        [
            "python3",
            str(SCRIPT),
            "--kind",
            "verifier",
            "--binding",
            str(binding_path),
            str(path),
        ],
        capture_output=True,
        text=True,
        check=False,
    )

    assert process.returncode == 0
    assert json.loads(process.stdout) == {
        "valid": True,
        "binding_checked": True,
        "kind": "verifier",
        "schema_version": "verifier.report.v2",
        "evidence_disposition": "POSITIVE_EVIDENCE",
        "errors": [],
    }


def test_cli_schema_only_mode_is_explicit(tmp_path: Path) -> None:
    path = tmp_path / "report.json"
    path.write_text(json.dumps(verifier_report()))

    process = subprocess.run(
        ["python3", str(SCRIPT), "--schema-only", str(path)],
        capture_output=True,
        text=True,
        check=False,
    )

    assert process.returncode == 0
    assert json.loads(process.stdout) == {
        "valid": True,
        "binding_checked": False,
        "kind": "verifier",
        "schema_version": "verifier.report.v2",
        "evidence_disposition": None,
        "errors": [],
    }


def test_cli_malformed_report_fails_closed_before_binding_comparison(tmp_path: Path) -> None:
    path = tmp_path / "report.json"
    binding_path = tmp_path / "binding.json"
    report = gate_report()
    report["requirements"] = None
    path.write_text(json.dumps(report))
    binding_path.write_text(json.dumps(gate_binding()))

    process = subprocess.run(
        [
            "python3",
            str(SCRIPT),
            "--kind",
            "gate",
            "--binding",
            str(binding_path),
            str(path),
        ],
        capture_output=True,
        text=True,
        check=False,
    )

    assert process.returncode == 1
    assert process.stderr == ""
    result = json.loads(process.stdout)
    assert result["valid"] is False
    assert result["binding_checked"] is False
    assert result["evidence_disposition"] is None
    assert result["errors"] == ["requirements must be a non-empty object array"]


def test_cli_rejects_duplicate_json_keys(tmp_path: Path) -> None:
    path = tmp_path / "duplicate.json"
    path.write_text(
        '{"schema_version":"gate.report.v2","schema_version":"gate.report.v2"}'
    )

    process = subprocess.run(
        ["python3", str(SCRIPT), "--schema-only", str(path)],
        capture_output=True,
        text=True,
        check=False,
    )

    assert process.returncode == 1
    result = json.loads(process.stdout)
    assert result["valid"] is False
    assert result["errors"] == ["duplicate JSON key: schema_version"]


def test_cli_fails_closed_for_oversized_input(tmp_path: Path) -> None:
    path = tmp_path / "oversized.json"
    path.write_text(" " * (64 * 1024 + 1))

    process = subprocess.run(
        ["python3", str(SCRIPT), "--schema-only", str(path)],
        capture_output=True,
        text=True,
        check=False,
    )

    assert process.returncode == 1
    result = json.loads(process.stdout)
    assert result["valid"] is False
    assert result["errors"] == ["report exceeds 65536 bytes"]


def test_main_preserves_machine_protocol_on_internal_error(monkeypatch, capsys) -> None:
    module = _load_module()

    def fail_read(*_args):
        raise RuntimeError("unexpected internal failure")

    monkeypatch.setattr(module, "_read_json", fail_read)

    assert module.main(["--schema-only", "-"]) == 1
    assert capsys.readouterr().out == (
        '{"valid":false,"binding_checked":false,"kind":"unknown",'
        '"schema_version":null,"evidence_disposition":null,'
        '"errors":["internal validator error: RuntimeError"]}\n'
    )


def test_cli_accepts_markdown_code_fences_and_surrounding_prose(tmp_path: Path) -> None:
    path = tmp_path / "fenced.json"
    report = gate_report()
    path.write_text(f"Here is the report:\n```json\n{json.dumps(report)}\n```\nHope this helps.\n")

    process = subprocess.run(
        ["python3", str(SCRIPT), "--schema-only", str(path)],
        capture_output=True,
        text=True,
        check=False,
    )

    assert process.returncode == 0
    result = json.loads(process.stdout)
    assert result["valid"] is True
    assert result["errors"] == []


def test_cli_binding_only_validates_gate_and_verifier_bindings(tmp_path: Path) -> None:
    gate_path = tmp_path / "gate-binding.json"
    gate_binding = {
        "schema_version": "review.report.binding.v1",
        "report_kind": "gate",
        "target_ref": "git:" + ("a" * 40),
        "review_kind": "PHASE_GATE",
        "review_mode": "FULL",
        "phase_ids": ["v42"],
        "scope": ["src/core/daemon/mod.rs"],
        "authority_refs": ["docs/DESIGN.md"],
        "requirement_ids": ["REQ-1"],
    }
    gate_path.write_text(json.dumps(gate_binding))

    ok_gate = subprocess.run(
        ["python3", str(SCRIPT), "--kind", "gate", "--binding-only", str(gate_path)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert ok_gate.returncode == 0
    gate_res = json.loads(ok_gate.stdout)
    assert gate_res == {
        "valid": True,
        "binding_checked": True,
        "kind": "gate",
        "schema_version": "review.report.binding.v1",
        "evidence_disposition": None,
        "errors": [],
    }

    verifier_path = tmp_path / "verifier-binding.json"
    verifier_binding = {
        "schema_version": "review.report.binding.v1",
        "report_kind": "verifier",
        "verifier_id": "pathway-auditor",
        "target_ref": "git:" + ("b" * 40),
        "scope": ["src/app.py"],
        "authority_refs": ["SPEC.md"],
        "requirement_ids": ["R1"],
    }
    verifier_path.write_text(json.dumps(verifier_binding))
    ok_verifier = subprocess.run(
        ["python3", str(SCRIPT), "--binding-only", str(verifier_path)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert ok_verifier.returncode == 0
    assert json.loads(ok_verifier.stdout)["kind"] == "verifier"

    bad_path = tmp_path / "bad-binding.json"
    bad_binding = {
        "schema_version": "review.report.binding.v1",
        "report_kind": "gate",
        "target": "git:" + ("c" * 40),
        "review_mode": "FULL",
        "phase_ids": [],
        "scope": ["a.py"],
        "authority_refs": ["SPEC.md"],
        "requirement_ids": ["R1"],
    }
    bad_path.write_text(json.dumps(bad_binding))
    bad = subprocess.run(
        ["python3", str(SCRIPT), "--kind", "gate", "--binding-only", str(bad_path)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert bad.returncode == 1
    bad_res = json.loads(bad.stdout)
    assert bad_res["valid"] is False
    assert bad_res["binding_checked"] is False
    assert any("missing keys" in err for err in bad_res["errors"])


@pytest.mark.parametrize("raw_binding", ["null", "[]", '"str"', "123", "false"])
def test_cli_rejects_explicit_null_or_non_object_binding(
    tmp_path: Path, raw_binding: str
) -> None:
    report_path = tmp_path / "report.json"
    binding_path = tmp_path / "binding.json"
    report_path.write_text(json.dumps(gate_report()))
    binding_path.write_text(raw_binding)

    process = subprocess.run(
        [
            "python3",
            str(SCRIPT),
            "--kind",
            "gate",
            "--binding",
            str(binding_path),
            str(report_path),
        ],
        capture_output=True,
        text=True,
        check=False,
    )

    assert process.returncode == 1
    result = json.loads(process.stdout)
    assert result == {
        "valid": False,
        "binding_checked": False,
        "kind": "gate",
        "schema_version": "gate.report.v2",
        "evidence_disposition": None,
        "errors": ["binding must be a JSON object"],
    }


def test_project_harness_gap_objects_validate_cleanly_in_findings_and_warnings() -> None:
    module = _load_module()

    v_bind = verifier_binding()
    v_rep = verifier_report()
    v_rep["execution_status"] = "COMPLETED"
    v_rep["verification_outcome"] = "DISPROVEN"
    v_rep["requirement_results"][0]["outcome"] = "DISPROVEN"
    v_rep["findings"] = [
        {
            "kind": "project_harness_gap",
            "requirement_id": "REQ-1",
            "surface": "web editor UI",
            "gap": "Repository UI tests run only in synthetic vm.runInContext stubs without a real browser DOM smoke check.",
            "recommended_target": "tests/ and AGENTS.md#verification",
            "evidence_refs": ["receipt:req-1"],
        }
    ]
    assert module.validate_report(v_rep, "verifier", v_bind) == ("verifier", [])
    assert module.evidence_disposition(v_rep, "verifier") == "CONTRADICTION"

    g_bind = gate_binding()
    g_rep = gate_report()
    g_rep["warnings"] = [
        {
            "kind": "project_harness_gap",
            "surface": "pytest inner loop",
            "gap": "AGENTS.md omits parallel pytest -n guidance for slow suites.",
            "recommended_target": "AGENTS.md",
            "evidence_refs": ["receipt:req-1"],
        }
    ]
    assert module.validate_report(g_rep, "gate", g_bind) == ("gate", [])

    # Reject empty-object warnings and mutable git: branch names in bindings.
    bad_warn = gate_report()
    bad_warn["warnings"] = [{}]
    _, warn_errs = module.validate_report(bad_warn, "gate", g_bind)
    assert any("warnings" in e for e in warn_errs)

    mutable_bind = gate_binding()
    mutable_bind["target_ref"] = "git:main"
    mutable_rep = gate_report()
    mutable_rep["target_ref"] = "git:main"
    _, ref_errs = module.validate_report(mutable_rep, "gate", mutable_bind)
    assert any("immutable hex commit OID" in e for e in ref_errs)

    # Schema-only validation must also reject mutable git: refs on both gate and verifier reports.
    _, g_schema_errs = module.validate_report(mutable_rep, "gate", None)
    assert any("immutable hex commit OID" in e for e in g_schema_errs)
    mutable_v = verifier_report()
    mutable_v["target_ref"] = "git:HEAD"
    _, v_schema_errs = module.validate_report(mutable_v, "verifier", None)
    assert any("immutable hex commit OID" in e for e in v_schema_errs)


