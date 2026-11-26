from __future__ import annotations

import json
import os
from pathlib import Path

import pytest

from scripts.build import ensure_pi_latex_render_dependencies

def test_latex_render_extension_runtime_harness(run_node_harness, monkeypatch: pytest.MonkeyPatch) -> None:
    # Retain installed image-engine coverage without using the live profile as HOME.
    if not os.environ.get("PI_LATEX_RENDER_DEPS_DIR"):
        agent = Path(os.environ.get("PI_CODING_AGENT_DIR") or Path.home() / ".pi/agent")
        for deps in (agent / "cache/latex-render-deps", Path.home() / ".pi/agent/cache/latex-render-deps",
                     Path.home() / ".pi/agent/npm"):
            if (deps / "node_modules/mathjax-full").is_dir() and (deps / "node_modules/@resvg/resvg-js").is_dir():
                monkeypatch.setenv("PI_LATEX_RENDER_DEPS_DIR", str(deps.resolve()))
                break
    run_node_harness("latex_render.test.mjs")


def test_ensure_pi_latex_render_dependencies_idempotent(tmp_path: Path) -> None:
    pi_dir = tmp_path / "agent"
    first = ensure_pi_latex_render_dependencies(pi_dir, run_npm_install=False)
    assert first["status"] == "manifest_ready"
    manifest_path = pi_dir / "cache" / "latex-render-deps" / "package.json"
    assert manifest_path.is_file()
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    assert manifest["dependencies"] == {
        "@resvg/resvg-js": "^2.6.2",
        "mathjax-full": "^3.2.2",
    }

    (pi_dir / "cache" / "latex-render-deps" / "node_modules" / "mathjax-full").mkdir(
        parents=True
    )
    (
        pi_dir
        / "cache"
        / "latex-render-deps"
        / "node_modules"
        / "@resvg"
        / "resvg-js"
    ).mkdir(parents=True)
    second = ensure_pi_latex_render_dependencies(pi_dir, run_npm_install=False)
    assert second["status"] == "cached"
