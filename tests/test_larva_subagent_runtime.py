"""Validate child extension declarations without freezing operator selections."""
import json
import os
import subprocess
from pathlib import Path

import pytest

from scripts.build import NPM_PACKAGE, convert_mcp_servers_to_pi


ROOT = Path(__file__).resolve().parents[1]
CONFIG = ROOT / "pi" / "larva" / "subagent-runtime.json"


def _package_name(entry: str | dict) -> str | None:
    source = entry if isinstance(entry, str) else entry.get("source")
    if not isinstance(source, str):
        return None
    match = NPM_PACKAGE.fullmatch(source)
    return match.group(1) if match else source


def test_subagent_runtime_sources_have_valid_shape_and_activation():
    config = json.loads(CONFIG.read_text(encoding="utf-8"))
    allowed_keys = {
        "schema_version",
        "extension_sources",
        "root_session_spawn",
        "max_depth",
        "max_active_runs",
    }
    assert {"schema_version", "extension_sources"} <= set(config) <= allowed_keys
    assert config["schema_version"] == 1
    if "root_session_spawn" in config:
        assert config["root_session_spawn"] in {"persona", "allow"}
    for limit_key in ("max_depth", "max_active_runs"):
        if limit_key in config:
            val = config[limit_key]
            assert isinstance(val, int) and not isinstance(val, bool) and 1 <= val <= 100
    sources = config["extension_sources"]
    assert isinstance(sources, list)
    assert all(isinstance(source, str) and source.strip() == source and source for source in sources)
    assert len(sources) == len(set(sources))
    assert {"pi-agent:extensions/required-skill-router", "pi-agent:extensions/provider-resilience"} <= set(sources)

    settings = json.loads((ROOT / "pi" / "profile" / "settings.base.json").read_text(encoding="utf-8"))
    raw_packages = {
        item if isinstance(item, str) else item["source"]
        for item in settings.get("packages", [])
    }
    npm_packages = {
        name for item in raw_packages if (name := _package_name(item)) is not None
    }
    for source in sources:
        if source.startswith("builtin:"):
            assert source in {"builtin:mcp", "builtin:codemode", "builtin:tool-search"}
        elif source.startswith("pi-agent:npm/node_modules/"):
            package = source.removeprefix("pi-agent:npm/node_modules/")
            assert package and package in npm_packages
        elif source.startswith("pi-agent:extensions/"):
            extension = ROOT / "pi" / source.removeprefix("pi-agent:")
            assert (extension / "index.ts").is_file() or extension.with_suffix(".ts").is_file()
        elif not Path(source).is_absolute():
            extension = (CONFIG.parent / source).resolve()
            assert extension.is_relative_to(ROOT)
            assert (extension / "index.ts").is_file()
        else:
            # External packages are operator-owned; do not inspect the live host.
            assert source in raw_packages


def test_native_conversion_preserves_explicit_exposure_and_exclusions():
    source = {
        "docs": {"command": "fixture", "excludeTools": ["doc_*"]},
        "custom": {"url": "https://example.invalid/mcp", "exposure": "hidden", "toolExposure": {"query": "direct"}, "enabled": False},
    }
    converted = convert_mcp_servers_to_pi(source)
    assert converted["docs"]["exposure"] == "deferred"
    assert converted["docs"]["toolExposure"] == {"doc_*": "hidden"}
    assert converted["custom"] == source["custom"]
    assert source["docs"] == {"command": "fixture", "excludeTools": ["doc_*"]}
    with pytest.raises(ValueError, match="unsupported transport|Unsupported MCP transport"):
        convert_mcp_servers_to_pi({"unsupported": {"type": "sse", "url": "https://example.invalid/sse"}})


@pytest.mark.parametrize("mode", ["main", "child"])
def test_managed_sources_load_native_pi_and_nunc_without_models(
    tmp_path, mode, node, native_pi, installed_npm_package, request,
):
    harness = ROOT / "tests/harnesses/native_mcp_loading.mjs"
    installed_nunc = installed_npm_package("pi-nunc", "dist/src/index.js")
    if installed_nunc is None:
        pytest.skip("installed npm:pi-nunc package required for executable loading fixture")
    home = tmp_path / "home"
    agent = home / ".pi/agent"
    fixture_nm = agent / "npm/node_modules"
    fixture_nm.mkdir(parents=True)
    (fixture_nm / "pi-nunc").symlink_to(installed_nunc.resolve())
    fixture_ext = agent / "extensions"
    fixture_ext.mkdir(parents=True)
    for source in json.loads(CONFIG.read_text())["extension_sources"]:
        if source.startswith("pi-agent:extensions/"):
            ext_entry = ROOT / "pi" / source.removeprefix("pi-agent:")
            (fixture_ext / ext_entry.name).symlink_to(ext_entry)
    native = convert_mcp_servers_to_pi({
        "alpha": {
            "command": node,
            "args": [str(harness), "--server"],
            "directTools": ["direct_query"],
            "excludeTools": ["hidden_*"],
        },
        "beta": {
            "command": node,
            "args": [str(harness), "--server"],
            "toolExposure": {"direct_query": "direct"},
        },
    })
    (agent / "mcp.json").write_text(json.dumps({"mcpServers": native}))
    command = [node, "--experimental-strip-types", str(harness), str(native_pi), str(tmp_path),
               str(CONFIG), str(ROOT / "pi/profile/settings.base.json"), mode]
    if mode == "child":
        command.append(str(request.getfixturevalue("larva_extension")))
    result = subprocess.run(
        command, cwd=tmp_path,
        env={**os.environ, "HOME": str(home), "PI_CODING_AGENT_DIR": str(agent), "PI_OFFLINE": "1"},
        text=True, capture_output=True, timeout=60,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    report = json.loads(result.stdout.strip().splitlines()[-1])
    assert report["status"] == "PASS"
    assert report["mode"] == mode
    assert "Nunc loads once" in report["observations"]
    assert "session-local memory CRUD and stale revision rejection" in report["observations"]
    assert "ordinary resource read" in report["observations"]
    print(result.stdout.strip())
