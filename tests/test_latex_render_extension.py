from __future__ import annotations

import os
from pathlib import Path

import pytest


def test_latex_render_extension_runtime_harness(run_node_harness, monkeypatch: pytest.MonkeyPatch) -> None:
    # Retain installed image-engine coverage without using the live profile as HOME.
    if not os.environ.get("PI_LATEX_RENDER_DEPS_DIR"):
        agent = Path(os.environ.get("PI_CODING_AGENT_DIR") or Path.home() / ".pi/agent")
        for deps in (
            agent / "cache/latex-render-deps",
            agent / "npm",
            Path.home() / ".pi/agent/cache/latex-render-deps",
            Path.home() / ".pi/agent/npm",
        ):
            if (deps / "node_modules/mathjax-full").is_dir() and (deps / "node_modules/@resvg/resvg-js").is_dir():
                monkeypatch.setenv("PI_LATEX_RENDER_DEPS_DIR", str(deps.resolve()))
                break
    run_node_harness("latex_render.test.mjs")
