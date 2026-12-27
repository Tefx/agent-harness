"""Unit and live integration tests for pi/scripts/ui_verify.mjs."""

from __future__ import annotations

import json
import os
import shutil
import stat
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "pi" / "scripts" / "ui_verify.mjs"
CACHE_PW = Path.home() / ".pi" / "agent" / "cache" / "ui-verify-deps" / "node_modules" / "playwright-core"


def _has_runtime() -> bool:
    if shutil.which("node") is None or not CACHE_PW.is_dir():
        return False
    if sys.platform == "darwin":
        return any(
            Path(p).exists()
            for p in (
                "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
                "/Applications/Chromium.app/Contents/MacOS/Chromium",
            )
        )
    return any(shutil.which(b) for b in ("chromium-browser", "chromium", "google-chrome"))


def _run_ui_verify(*args: str, ok: bool = True) -> subprocess.CompletedProcess:
    res = subprocess.run(
        ["node", str(SCRIPT), *args],
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert (res.returncode == 0) == ok, res.stdout + res.stderr
    return res


def test_build_installs_ui_verify_script_without_overlay(isolated_harness) -> None:
    root, _home, pi, env = isolated_harness
    res = subprocess.run(
        [sys.executable, str(root / "scripts" / "build.py"), "--no-overlay", "--install"],
        env=env,
        capture_output=True,
        text=True,
        timeout=15,
    )
    assert res.returncode == 0, res.stdout + res.stderr
    installed = pi / "scripts" / "ui_verify.mjs"
    assert installed.is_file()
    assert stat.S_IMODE(installed.stat().st_mode) == 0o755
    assert installed.read_bytes() == SCRIPT.read_bytes()


@pytest.mark.skipif(not _has_runtime(), reason="node, system Chromium, or cached playwright-core unavailable")
def test_ui_verify_probe_clean_vs_defective_pages_and_compare_filmstrip_tui(tmp_path: Path) -> None:
    clean_html = tmp_path / "clean.html"
    clean_html.write_text(
        """<!doctype html>
<html><head><meta charset="utf-8"><style>
  body { margin: 0; font-family: sans-serif; background: #f8fafc; color: #0f172a; }
  .shell { display: grid; grid-template-columns: 220px 1fr; height: 100vh; position: relative; }
  aside { border-right: 1px solid #cbd5e1; padding: 12px; }
  main { padding: 16px; }
  .btn-primary { background: #1d4ed8; color: #fff; border: none; border-radius: 6px; padding: 6px 12px; font-weight: 600; }
  .btn-secondary { background: #fff; color: #0f172a; border: 1px solid #94a3b8; border-radius: 6px; padding: 6px 12px; }
  .btn-ghost { background: transparent; color: #334155; border: none; border-radius: 4px; padding: 6px 8px; }
  .drawer { position: fixed; right: 0; top: 0; bottom: 0; width: 280px; background: #fff; border-left: 1px solid #cbd5e1; display: none; }
  .drawer.open { display: block; }
</style></head>
<body>
  <div class="shell">
    <aside id="sidebar">Sidebar Outline</aside>
    <main id="main-area">
      <div id="toolbar">
        <button id="toggle-btn" class="btn-primary">Inspector</button>
        <button class="btn-secondary">Export</button>
        <button class="btn-ghost">Reset</button>
      </div>
      <canvas id="plot" width="400" height="200" style="width:400px;height:200px;display:block;margin-top:12px;"></canvas>
    </main>
    <div id="drawer" class="drawer">Floating Inspector</div>
  </div>
  <script>
    const ctx = document.getElementById("plot").getContext("2d");
    ctx.fillStyle = "#e2e8f0"; ctx.fillRect(0, 0, 400, 200);
    ctx.strokeStyle = "#2563eb"; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(10, 160); ctx.lineTo(150, 40); ctx.lineTo(380, 120); ctx.stroke();
    document.getElementById("toggle-btn").addEventListener("click", () => {
      document.getElementById("drawer").classList.toggle("open");
    });
  </script>
</body></html>
""",
        encoding="utf-8",
    )

    clean_png = tmp_path / "clean.png"
    res_clean = _run_ui_verify(
        "probe",
        str(clean_html),
        "--viewport",
        "1280x800",
        "--dpr",
        "2",
        "--expect-visible",
        "#sidebar,#toggle-btn",
        "--toggle-selector",
        "#toggle-btn",
        "--canvas-selector",
        "#plot",
        "--dblclick-selector",
        "#plot",
        "--idle-ms",
        "300",
        "--screenshot",
        str(clean_png),
        "--crop",
        "toolbar:#toolbar",
        "--out-dir",
        str(tmp_path),
        "--strict",
    )
    payload_clean = json.loads(res_clean.stdout)
    assert payload_clean["ok"] is True
    assert payload_clean["issues"] == []
    vp = payload_clean["viewports"][0]
    assert vp["overflow_x"] == 0
    assert vp["control_tier_count"] >= 3
    assert vp["canvas_liveness"][0]["looks_blank"] is False
    assert vp["dynamic"]["reflow_delta_px"]["dx"] == 0
    assert vp["dynamic"]["reflow_delta_px"]["dw"] == 0
    assert vp["dynamic"]["dblclick"]["dispatched"] is True
    assert clean_png.is_file() and clean_png.stat().st_size > 1000
    assert Path(vp["crops"]["toolbar"]).is_file()

    # Defective page: overflow, occluded button, blank canvas, broken img, 332px grid reflow, missing sidebar, console error
    bad_html = tmp_path / "bad.html"
    bad_html.write_text(
        """<!doctype html>
<html><head><meta charset="utf-8"><style>
  body { margin: 0; font-family: sans-serif; }
  .grid { display: grid; grid-template-columns: 1fr; width: 1450px; }
  .grid.dock-open { grid-template-columns: 1fr 332px; }
  .sticky-blocker { position: fixed; top: 0; left: 0; width: 400px; height: 80px; background: rgba(0,0,0,0.4); z-index: 99; }
  #sidebar { display: none; }
</style></head>
<body>
  <div class="sticky-blocker"></div>
  <div id="grid" class="grid">
    <aside id="sidebar">Hidden</aside>
    <main id="main-area">
      <button id="covered-btn" style="position:fixed;top:10px;left:10px;">Covered</button>
      <button id="toggle-btn" style="margin-top:100px;">Open Dock</button>
      <img src="does-not-exist.png" width="40" height="40" style="display:block;" />
      <canvas id="blank-canvas" width="300" height="150" style="display:block;margin-top:16px;width:300px;height:150px;background:#f8fafc;"></canvas>
    </main>
  </div>
  <script>
    console.error("synthetic failure");
    document.getElementById("toggle-btn").addEventListener("click", () => {
      document.getElementById("grid").classList.toggle("dock-open");
    });
  </script>
</body></html>
""",
        encoding="utf-8",
    )

    bad_png = tmp_path / "bad.png"
    res_bad = _run_ui_verify(
        "probe",
        str(bad_html),
        "--viewport",
        "1280x800",
        "--dpr",
        "1",
        "--expect-visible",
        "#sidebar",
        "--toggle-selector",
        "#toggle-btn",
        "--canvas-selector",
        "#main-area",
        "--idle-ms",
        "200",
        "--screenshot",
        str(bad_png),
        "--strict",
        ok=False,
    )
    payload_bad = json.loads(res_bad.stdout)
    assert payload_bad["ok"] is False
    joined = " | ".join(payload_bad["issues"])
    for expected_tag in (
        "console_errors",
        "overflow_x",
        "broken_media",
        "occluded_controls",
        "expected_visible_failed(#sidebar)",
        "reflow_jump",
    ):
        assert expected_tag in joined, f"Missing {expected_tag} in {joined}"
    # Also verify blank canvas detection when canvas selector targets <canvas>
    res_blank = _run_ui_verify(
        "probe",
        str(bad_html),
        "--viewport",
        "1280x800",
        "--dpr",
        "1",
        "--canvas-selector",
        "#blank-canvas",
        "--idle-ms",
        "100",
    )
    blank_payload = json.loads(res_blank.stdout)
    assert blank_payload["viewports"][0]["canvas_liveness"][0]["looks_blank"] is True

    # Compare: 3-way side-by-side sheet + identical self-diff == 0
    sheet_png = tmp_path / "compare.png"
    res_cmp = _run_ui_verify(
        "compare",
        "--baseline",
        str(bad_png),
        "--target",
        str(clean_png),
        "--live",
        str(clean_png),
        "--out",
        str(sheet_png),
    )
    cmp_data = json.loads(res_cmp.stdout)
    assert cmp_data["ok"] is True
    assert sheet_png.is_file() and sheet_png.stat().st_size > 2000
    assert len(cmp_data["panels"]) == 3
    assert cmp_data["live_vs_target_diff"]["mean_abs_rgb_diff"] == 0

    # Filmstrip: 4 frames across toggle click
    strip_png = tmp_path / "strip.png"
    res_strip = _run_ui_verify(
        "filmstrip",
        str(clean_html),
        "--click",
        "#toggle-btn",
        "--frames",
        "4",
        "--interval-ms",
        "50",
        "--out",
        str(strip_png),
    )
    strip_data = json.loads(res_strip.stdout)
    assert strip_data["ok"] is True and strip_data["frames"] == 4
    assert strip_png.is_file() and strip_png.stat().st_size > 2000

    # TUI: real PTY capture with ANSI color + CJK wide chars + intentional overflow line
    tui_png = tmp_path / "tui.png"
    tui_cmd = (
        "printf '\\033[1;36m状态总览\\033[0m  OK\\n"
        + "中文宽字符测试" * 10
        + "\\n'"
    )
    res_tui = _run_ui_verify(
        "tui",
        "--cmd",
        tui_cmd,
        "--cols",
        "80",
        "--rows",
        "24",
        "--theme",
        "dark",
        "--out",
        str(tui_png),
    )
    tui_data = json.loads(res_tui.stdout)
    assert tui_data["ok"] is True
    assert tui_data["exit_code"] == 0
    assert tui_data["max_display_width"] == 140  # 7 CJK chars * 2 cols * 10
    assert tui_data["wrapped_lines"] == 1
    assert tui_png.is_file() and tui_png.stat().st_size > 1000
