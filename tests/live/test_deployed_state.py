"""Opt-in parity checks against the current installation; never install or update it."""

import hashlib
import os
import stat
import subprocess
import sys
from pathlib import Path

import pytest

from scripts.build import (
    ADAPTER, ENV_REF, desired_assets, npm_package_needs_update, read_json, render,
    resolve_larva_home,
)
from scripts.sync_larva import resolve_host_id, resolve_overlay, resolve_pi_dir

ROOT = Path(__file__).resolve().parents[2]
HOME = Path.home()
PI_DIR = resolve_pi_dir(HOME)
LARVA_DIR = resolve_larva_home(HOME)


@pytest.fixture(scope="module")
def overlay() -> Path | None:
    return resolve_overlay(ROOT, None, False)


@pytest.fixture(scope="module")
def expected(tmp_path_factory, overlay: Path | None) -> Path:
    # Render current sources off-repo; stale build artifacts cannot govern parity.
    root = tmp_path_factory.mktemp("deployment-reference")
    for name in ("agents", "pi", "mcp", "skills", "agents.yaml", "models.yaml"):
        (root / name).symlink_to(ROOT / name)
    return render(root, overlay, HOME, PI_DIR)


def _regular(path: Path) -> Path:
    assert path.exists() and stat.S_ISREG(path.lstat().st_mode), path
    return path


def _assert_link(link: Path, target: Path) -> None:
    assert link.is_symlink(), link
    assert link.resolve(strict=True) == target.resolve(strict=True), (link, target)


def test_installed_pi_rendered_files(expected: Path) -> None:
    for name in ("AGENTS.md", "models.json"):
        actual_hash = hashlib.sha256(_regular(PI_DIR / name).read_bytes()).hexdigest()
        expected_hash = hashlib.sha256((expected / name).read_bytes()).hexdigest()
        assert actual_hash == expected_hash, f"{name} differs from rendered source"
    if (expected / "skills").is_dir():
        for skill_dir in sorted((expected / "skills").iterdir()):
            assert (PI_DIR / "skills" / skill_dir.name / "SKILL.md").read_bytes() == (
                skill_dir / "SKILL.md"
            ).read_bytes(), skill_dir.name
    if (expected / "prompts").is_dir():
        for prompt_file in sorted((expected / "prompts").glob("*.md")):
            assert (PI_DIR / "prompts" / prompt_file.name).read_bytes() == prompt_file.read_bytes(), prompt_file.name


def test_native_mcp_matches_managed_servers(expected: Path) -> None:
    installed = read_json(_regular(PI_DIR / "mcp.json"))
    desired = read_json(expected / "mcp.json")
    assert desired.keys() <= installed.keys()
    for server, source in desired["mcpServers"].items():
        assert server in installed["mcpServers"]
        actual = installed["mcpServers"][server]
        assert set(actual) == set(source), server
        for key, value in source.items():
            if key not in {"env", "headers"}:
                if actual[key] != value:
                    pytest.fail(f"MCP configuration mismatch: {server}.{key}", pytrace=False)
                continue
            assert set(actual[key]) == set(value), (server, key)
            for field, template in value.items():
                placeholder = ENV_REF.fullmatch(template)
                if placeholder is None:
                    valid = actual[key][field] == template
                else:
                    # Verification may run without the install-time secret environment.
                    secret = os.environ.get(placeholder[1])
                    actual_val = actual[key][field]
                    valid = isinstance(actual_val, str) and (
                        (bool(actual_val) and ENV_REF.fullmatch(actual_val) is None)
                        if secret is None else actual_val == secret
                    )
                if not valid:
                    pytest.fail(f"MCP value mismatch: {server}.{key}.{field}", pytrace=False)


def test_installed_settings_and_npm_minimums(expected: Path) -> None:
    template = read_json(expected / "settings.base.merged.json")
    installed = read_json(_regular(PI_DIR / "settings.json"))
    for key in template:
        if key not in installed or installed[key] != template[key]:
            pytest.fail(f"Missing or stale declarative setting: {key}", pytrace=False)
    for package in template.get("packages", []):
        spec = package if isinstance(package, str) else package["source"]
        assert not npm_package_needs_update(PI_DIR / "npm/node_modules", spec), spec


def test_installed_larva_artifacts(expected: Path) -> None:
    for config in ("config", "model-map", "model-map.codex", "model-map.openrouter"):
        name = f"{config}.json"
        assert _regular(LARVA_DIR / name).read_bytes() == (expected / "larva" / name).read_bytes(), name


def test_larva_registry_matches_active_source_specs(overlay: Path | None) -> None:
    flags = ["--overlay", str(overlay)] if overlay is not None else ["--no-overlay"]
    subprocess.run([sys.executable, str(ROOT / "scripts/sync_larva.py"), "--check", *flags],
                   cwd=ROOT, check=True, timeout=60)


def test_installed_validator_and_admission_executable(expected: Path) -> None:
    for name in (ADAPTER, "review_report_validator.py", "ui_verify.mjs"):
        installed = _regular(PI_DIR / "scripts" / name)
        assert installed.read_bytes() == (ROOT / "pi/scripts" / name).read_bytes(), name
        assert installed.stat().st_mode & stat.S_IXUSR, installed
    if (expected / "scripts").is_dir():
        for overlay_script in sorted((expected / "scripts").iterdir()):
            installed = _regular(PI_DIR / "scripts" / overlay_script.name)
            assert installed.read_bytes() == overlay_script.read_bytes(), overlay_script.name
            assert installed.stat().st_mode & stat.S_IXUSR, installed
    adapter = PI_DIR / "scripts" / ADAPTER
    env = read_json(_regular(PI_DIR / "mcp.json"))["mcpServers"]["vectl"]["env"]
    assert env["VECTL_PLAN_ADMISSION_EXECUTABLE"] == str(adapter)
    assert env["VECTL_PLAN_ADMISSION_EXECUTABLE_SHA256"] == "sha256:" + hashlib.sha256(adapter.read_bytes()).hexdigest()
    assert env["VECTL_PLAN_ADMISSION_TIMEOUT_SECONDS"] == "30"


def test_managed_assets_are_symlinks_to_current_sources(overlay: Path | None) -> None:
    rendered_root = PI_DIR / ".rendered"
    by_kind = desired_assets(ROOT, overlay, host_id=resolve_host_id(PI_DIR), rendered_root=rendered_root)
    assets: list[tuple[Path, str, dict[str, Path]]] = [
        (PI_DIR / "skills", "skills", by_kind["skills"]),
        (PI_DIR / "extensions", "pi/extensions", by_kind["extensions"]),
        (PI_DIR / "prompts", "pi/prompts", by_kind["prompts"]),
    ]
    roots = (ROOT,) if overlay is None else (ROOT, overlay)
    for dest, relative, desired in assets:
        for name, target in desired.items():
            _assert_link(dest / name, target)
        if dest.is_dir():
            for entry in dest.iterdir():
                if entry.is_symlink():
                    assert entry.exists(), f"Dangling symlink: {entry}"
                    resolved = entry.resolve()
                    if any(resolved.is_relative_to(root / relative) for root in roots) or resolved.is_relative_to(rendered_root):
                        assert entry.name in desired, f"Stale managed link: {entry}"
