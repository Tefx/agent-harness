from __future__ import annotations

import os
from pathlib import Path

import pytest


def _clear_ambient_latex_env(monkeypatch: pytest.MonkeyPatch) -> None:
    for var in ("TMUX", "STY", "PI_LATEX_RENDER_MODE", "PI_LATEX_RENDER_EXPECT_NO_IMAGE_ENGINE", "PI_LATEX_RENDER_REQUIRE_IMAGE_ENGINE"):
        monkeypatch.delenv(var, raising=False)


def test_latex_render_extension_missing_deps_fallback(run_node_harness, monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    _clear_ambient_latex_env(monkeypatch)
    empty_deps = tmp_path / "empty-latex-deps"
    empty_deps.mkdir()
    monkeypatch.setenv("PI_LATEX_RENDER_DEPS_DIR", str(empty_deps))
    monkeypatch.setenv("PI_LATEX_RENDER_EXPECT_NO_IMAGE_ENGINE", "1")
    run_node_harness("latex_render.test.mjs")


def test_latex_render_extension_runtime_harness(run_node_harness, monkeypatch: pytest.MonkeyPatch) -> None:
    _clear_ambient_latex_env(monkeypatch)
    # Retain installed image-engine coverage without using the live profile as HOME.
    deps_dir = os.environ.get("PI_LATEX_RENDER_DEPS_DIR")
    if not deps_dir:
        agent = Path(os.environ.get("PI_CODING_AGENT_DIR") or Path.home() / ".pi/agent")
        for deps in (
            agent / "cache/latex-render-deps",
            agent / "npm",
            Path.home() / ".pi/agent/cache/latex-render-deps",
            Path.home() / ".pi/agent/npm",
        ):
            if (deps / "node_modules/mathjax-full").is_dir() and (deps / "node_modules/@resvg/resvg-js").is_dir():
                deps_dir = str(deps.resolve())
                monkeypatch.setenv("PI_LATEX_RENDER_DEPS_DIR", deps_dir)
                break
    if deps_dir:
        monkeypatch.setenv("PI_LATEX_RENDER_REQUIRE_IMAGE_ENGINE", "1")
    run_node_harness("latex_render.test.mjs")
