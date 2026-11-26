from __future__ import annotations

import subprocess
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
HARNESS = ROOT / "tests" / "harnesses" / "conversation_md_export.py"


def test_conversation_export_acceptance_harness() -> None:
    result = subprocess.run(
        [sys.executable, str(HARNESS), "--case", "all", "--quiet"],
        cwd=ROOT,
        capture_output=True,
        text=True,
        timeout=120,
    )

    assert result.returncode == 0, result.stdout + result.stderr
    assert "status=RUNTIME_PROVEN" in result.stdout
    assert "summary=runtime probes passed" in result.stdout
