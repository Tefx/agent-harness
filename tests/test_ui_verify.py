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


def _find_playwright_module() -> Path | None:
    candidates: list[Path] = []
    for var in ("UI_VERIFY_PLAYWRIGHT_PATH", "PI_UI_VERIFY_DEPS_DIR"):
        raw = (os.environ.get(var) or "").strip()
        if raw:
            candidates.append(Path(raw))
    node_path = (os.environ.get("NODE_PATH") or "").strip()
    if node_path:
        candidates.extend(Path(part) for part in node_path.split(os.pathsep) if part)
    pi_dir = (os.environ.get("PI_CODING_AGENT_DIR") or "").strip()
    if pi_dir:
        candidates.append(Path(pi_dir) / "cache" / "ui-verify-deps" / "node_modules")
    candidates.extend(
        (
            Path.home() / ".pi" / "agent" / "cache" / "ui-verify-deps" / "node_modules",
            Path.cwd() / "node_modules",
        )
    )
    for base in candidates:
        for pkg in ("playwright-core", "playwright"):
            targets = (
                (base,)
                if base.name == pkg
                else (base / pkg, base / "node_modules" / pkg)
            )
            for target in targets:
                if target.is_dir():
                    return target.resolve()
    return None


def _has_playwright() -> bool:
    return _find_playwright_module() is not None


def _has_browser() -> bool:
    env_bin = (os.environ.get("UI_VERIFY_BROWSER") or "").strip()
    if env_bin and Path(env_bin).exists():
        return True
    if sys.platform == "darwin":
        return any(
            Path(p).exists()
            for p in (
                "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
                "/Applications/Chromium.app/Contents/MacOS/Chromium",
                "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
                "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
            )
        )
    return any(
        Path(f"/usr/bin/{b}").exists() or shutil.which(b)
        for b in ("chromium-browser", "chromium", "google-chrome", "google-chrome-stable")
    )


def _has_runtime() -> bool:
    return shutil.which("node") is not None and _has_playwright() and _has_browser()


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


def test_ui_verify_isolated_deps_env_and_missing_playwright_diagnostic(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    if shutil.which("node") is None:
        pytest.skip("node unavailable")
    pw_mod = _find_playwright_module()

    empty_home = tmp_path / "empty-home"
    empty_home.mkdir()
    isolated_env = {
        k: v
        for k, v in os.environ.items()
        if k not in ("UI_VERIFY_PLAYWRIGHT_PATH", "PI_UI_VERIFY_DEPS_DIR", "NODE_PATH", "PI_CODING_AGENT_DIR")
    }
    isolated_env["HOME"] = str(empty_home)

    # Without cached playwright-core in HOME or env, doctor reports actionable standalone install hint.
    missing = subprocess.run(
        ["node", str(SCRIPT), "doctor"],
        cwd=tmp_path,
        env=isolated_env,
        capture_output=True,
        text=True,
        timeout=15,
    )
    assert missing.returncode != 0
    missing_report = json.loads(missing.stdout)
    assert missing_report["ok"] is False
    err_joined = " | ".join(missing_report["errors"])
    assert "playwright-core not found" in err_joined
    assert "PI_UI_VERIFY_DEPS_DIR" in err_joined
    assert "Run ./install.sh" not in err_joined

    if pw_mod is None or not _has_browser():
        pytest.skip("system Chromium or cached playwright-core unavailable")

    # Pointing PI_UI_VERIFY_DEPS_DIR at an isolated prefix root (containing node_modules/playwright-core)
    # and UI_VERIFY_NO_SANDBOX=1 resolves cleanly even with an empty HOME.
    isolated_deps = tmp_path / "ci-ui-deps"
    (isolated_deps / "node_modules").mkdir(parents=True)
    (isolated_deps / "node_modules" / "playwright-core").symlink_to(pw_mod)
    monkeypatch.setenv("HOME", str(empty_home))
    monkeypatch.delenv("UI_VERIFY_PLAYWRIGHT_PATH", raising=False)
    monkeypatch.delenv("NODE_PATH", raising=False)
    monkeypatch.delenv("PI_CODING_AGENT_DIR", raising=False)
    monkeypatch.setenv("PI_UI_VERIFY_DEPS_DIR", str(isolated_deps))
    assert _has_runtime() is True

    doc_res = subprocess.run(
        ["node", str(SCRIPT), "doctor"],
        cwd=tmp_path,
        env={**isolated_env, "PI_UI_VERIFY_DEPS_DIR": str(isolated_deps), "UI_VERIFY_NO_SANDBOX": "1"},
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert doc_res.returncode == 0, doc_res.stdout + doc_res.stderr
    doc_payload = json.loads(doc_res.stdout)
    assert doc_payload["ok"] is True
    assert all(p["sandbox"] is False for p in doc_payload["webgl2_profiles"].values())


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


def test_ui_verify_plugin_lifecycle_hooks_and_symlink_rejection(tmp_path: Path) -> None:
    """Verify ui_verify.*.mjs plugin hooks (prepare, captureViewport, publish), symlink rejection, and TUI exit status."""
    html_file = tmp_path / "page.html"
    html_file.write_text(
        "<!doctype html><html><body style='margin:0;background:#fff;color:#111'><button id='ok'>Save</button></body></html>",
        encoding="utf-8",
    )

    plugin_dir = tmp_path / "plugins"
    plugin_dir.mkdir()
    plugin_file = plugin_dir / "ui_verify.mockpub.mjs"
    plugin_file.write_text(
        """
export function help(subcommand) {
  if (!subcommand || subcommand === "probe" || subcommand === "tui") {
    return "Plugin options (mockpub):\\n  --mock-publish <target>  Publish capture to mockpub";
  }
  return "";
}

export function prepare(subcommand, flags, defaults) {
  if (!flags["mock-publish"]) return null;
  if (flags["mock-publish"] === "BAD") {
    throw new Error("invalid --mock-publish value");
  }
  return { target: flags["mock-publish"], summary: defaults.defaultSummary, subcommand };
}

export async function captureViewport(session, { page, vpTag }) {
  const btnText = await page.evaluate(() => document.querySelector("#ok")?.textContent || "");
  return { vpTag, btnText };
}

export async function publish(session, payload) {
  if (payload.subcommand === "probe") {
    return {
      outputKey: "mockpub",
      value: {
        target: session.target,
        summary: session.summary,
        count: payload.capturedPngs.length,
        pngBytes: payload.capturedPngs[0].buffer.length,
        viewportData: payload.capturedPngs[0].data,
      },
    };
  }
  return {
    outputKey: "mockpub",
    value: {
      target: session.target,
      exitCode: payload.exitCode,
      pngBytes: payload.pngBuffer.length,
    },
  };
}
""".lstrip(),
        encoding="utf-8",
    )
    # Symlinked plugins must be ignored cleanly.
    ext_plugin = tmp_path / "external_plugin.mjs"
    ext_plugin.write_text("export function prepare() { throw new Error('symlink plugin must not run'); }\n", encoding="utf-8")
    (plugin_dir / "ui_verify.symlink.mjs").symlink_to(ext_plugin)

    env_with_plugins = {**os.environ, "UI_VERIFY_PLUGINS_DIR": str(plugin_dir)}

    # 0) --help and <subcommand> --help exit 0 and surface plugin help without invoking symlinked plugins.
    help_probe = subprocess.run(
        ["node", str(SCRIPT), "probe", "--help"],
        env=env_with_plugins,
        capture_output=True,
        text=True,
        timeout=15,
    )
    assert help_probe.returncode == 0, help_probe.stdout + help_probe.stderr
    assert "--viewport" in help_probe.stdout
    assert "--strict" in help_probe.stdout
    assert "--mock-publish" in help_probe.stdout

    # 1) prepare() fails closed BEFORE launching Chromium.
    bad = subprocess.run(
        ["node", str(SCRIPT), "probe", str(html_file), "--mock-publish", "BAD"],
        env=env_with_plugins,
        capture_output=True,
        text=True,
        timeout=15,
    )
    assert bad.returncode != 0
    assert "invalid --mock-publish value" in (bad.stderr + bad.stdout)

    if not _has_runtime():
        pytest.skip("node, system Chromium, or cached playwright-core unavailable")

    # 2) probe invokes prepare -> captureViewport -> publish and ignores symlinked plugin.
    r1 = subprocess.run(
        [
            "node",
            str(SCRIPT),
            "probe",
            str(html_file),
            "--viewport",
            "800x600",
            "--dpr",
            "2",
            "--idle-ms",
            "50",
            "--mock-publish",
            "demo-target",
        ],
        env=env_with_plugins,
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert r1.returncode == 0, r1.stdout + r1.stderr
    p1 = json.loads(r1.stdout)
    assert p1["mockpub"]["target"] == "demo-target"
    assert p1["mockpub"]["count"] == 1
    assert p1["mockpub"]["pngBytes"] > 500
    assert p1["mockpub"]["viewportData"] == {"vpTag": "800x600", "btnText": "Save"}

    # 3) tui invokes plugin publish and reports non-zero exit code as ok=False honestly.
    fail_png = tmp_path / "tui-fail.png"
    res_tui_fail = subprocess.run(
        [
            "node",
            str(SCRIPT),
            "tui",
            "--cmd",
            "printf 'boom\\n'; exit 7",
            "--cols",
            "80",
            "--rows",
            "24",
            "--out",
            str(fail_png),
            "--mock-publish",
            "tui-target",
        ],
        env=env_with_plugins,
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert res_tui_fail.returncode == 0, res_tui_fail.stdout + res_tui_fail.stderr
    tui_fail = json.loads(res_tui_fail.stdout)
    assert tui_fail["exit_code"] == 7
    assert tui_fail["ok"] is False
    assert tui_fail["mockpub"]["target"] == "tui-target"
    assert tui_fail["mockpub"]["exitCode"] == 7
    assert tui_fail["mockpub"]["pngBytes"] > 500
