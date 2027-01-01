"""Portable build output contracts, without installing to the host."""

import hashlib
import json
import subprocess
import sys
from pathlib import Path

import pytest

from scripts.build import install_seed_json, npm_package_needs_update


def _json(path: Path) -> dict:
    return json.loads(path.read_text())


def _put(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data))


def _build(root: Path, env: dict, *flags: str) -> Path:
    subprocess.run([sys.executable, str(root / "scripts/build.py"), *flags],
                   cwd=root, env=env, check=True, timeout=10)
    return root / ".build/pi"


def test_public_build_only_renders_core_profile_and_isolated_admission(isolated_harness):
    root, _, pi_dir, env = isolated_harness
    overlay = root / "private"
    overlay.mkdir()
    (overlay / "AGENTS.local.md").write_text("Local guidance must not appear.\n")
    output = _build(root, env, "--no-overlay")
    assert (output / "AGENTS.md").read_bytes() == (root / "pi/AGENTS.md").read_bytes()
    settings = _json(output / "settings.base.merged.json")
    assert {"defaultProjectTrust", "enabledModels", "theme", "terminal"}.isdisjoint(settings)
    assert settings["nunc"]["model"] == "openai/gpt-6.1-terra:medium"
    assert settings["nunc"]["models"] == [
        "openai/gpt-6.1-terra:medium", "google-vertex/gemini-helium:low",
        "openai/gpt-6.2-sol:low", "session:low",
    ]
    assert settings["retry"]["maxRetries"] == 6
    assert settings["retry"]["baseDelayMs"] == 2000
    overrides = settings["compaction"]["modelOverrides"]
    for model_key, window, expected in (
        ("google-vertex/gemini-4-carbon", 1_048_576, 368_576),
        ("google-vertex/gemini-4-neon", 1_048_576, 368_576),
        ("google-vertex/gemini-helium", 1_048_576, 248_576),
        ("openrouter/google/gemini-4-carbon", 1_048_576, 248_576),
        ("openrouter/google/gemini-4-neon", 1_048_576, 248_576),
        ("openrouter/google/gemini-helium", 1_048_576, 248_576),
        ("openrouter/openai/gpt-6.2-sol", 1_050_000, 250_000),
        ("openrouter/openai/gpt-6.3-astra", 1_050_000, 250_000),
        ("openai/gpt-6.2-sol", 512_000, 384_000),
        ("openai/gpt-6.3-astra", 400_000, 256_000),
        ("openrouter/x-ai/grok-4.7", 500_000, 190_000),
    ):
        trigger = window - overrides[model_key]["reserveTokens"]
        assert trigger == expected < 490_784, (model_key, trigger)
    assert settings["packages"] == [
        "npm:pi-larva@^0.13.1", "npm:pi-nunc@^0.7.3",
    ]
    assert "larva" not in settings
    models = _json(output / "models.json")
    assert models == _json(root / "pi/profile/models.base.json")
    providers = models["providers"]
    retired_ids = {
        "gpt-6.1-sol", "gpt-6.1-sol-healthcare", "gpt-6.2-astra", "gpt-6.2-astra-healthcare",
        "gemini-4-argon", "gemini-4-hydrogen",
    }
    assert retired_ids.isdisjoint(key.rsplit("/", 1)[-1] for key in overrides)
    for provider in providers.values():
        keys = [*(model["id"] for model in provider.get("models", [])), *provider.get("modelOverrides", {})]
        assert retired_ids.isdisjoint(key.rsplit("/", 1)[-1] for key in keys)

    assert providers["openai"]["modelOverrides"]["gpt-6.1-terra"]["contextWindow"] == 500_000
    assert providers["openai"]["modelOverrides"]["gpt-6.2-sol"]["contextWindow"] == 512_000
    assert "gpt-6.3-astra" in {model["id"] for model in providers["openai"]["models"]}
    assert {"openai/gpt-6.3-astra", "openai/gpt-6.2-sol", "google/gemini-helium"} <= {
        model["id"] for model in providers["openrouter"]["models"]
    }
    for key in ("google/gemini-4-carbon", "google/gemini-4-neon"):
        assert providers["openrouter"]["modelOverrides"][key]["maxTokens"] == 65_536

    larva = output / "larva"
    direct_map = _json(larva / "model-map.json")
    assert {"openai/gpt-6.3-astra", "openai/gpt-6.2-sol"} <= direct_map["models"].keys()
    assert _json(larva / "model-map.codex.json") == direct_map
    for profile in (direct_map, _json(larva / "model-map.openrouter.json")):
        for key, target in profile["models"].items():
            assert retired_ids.isdisjoint((key.rsplit("/", 1)[-1], target["model_id"].rsplit("/", 1)[-1]))

    vertex_helium = next(m for m in providers["google-vertex"]["models"] if m["id"] == "gemini-helium")
    assert vertex_helium["compat"]["thinkingConfig"] == "level"
    assert vertex_helium["compat"]["requiresToolCallId"] is True
    mcp = _json(output / "mcp.json")["mcpServers"]
    assert set(mcp) == {"vectl"}
    assert mcp["vectl"]["exposure"] == "deferred"
    adapter = Path("scripts/vectl_plan_mutation_admission.py")
    assert mcp["vectl"]["env"] == {
        "VECTL_PLAN_ADMISSION_EXECUTABLE": str(pi_dir / adapter),
        "VECTL_PLAN_ADMISSION_EXECUTABLE_SHA256": "sha256:" + hashlib.sha256((root / "pi" / adapter).read_bytes()).hexdigest(),
        "VECTL_PLAN_ADMISSION_TIMEOUT_SECONDS": "30",
    }
    assert not pi_dir.exists()


def test_overlay_build_renders_merged_profile_and_larva_configs(isolated_harness):
    root, home, pi_dir, env = isolated_harness
    overlay = home / "custom-overlay"
    _put(overlay / "pi/settings.overlay.json", {"theme": "example", "packages": ["~/local-extension"]})
    _put(overlay / "pi/models.overlay.json", {"providers": {"example": {"baseUrl": "https://example.test"}}})
    _put(overlay / "mcp/servers.overlay.json", {"mcpServers": {
        "gateway": {"type": "stdio", "command": "fixture-gateway",
                    "args": ["--config", "${PI_DIR}/gateway.yaml", "${OVERLAY_DIR}/data", "${HOME}/fixtures"],
                    "env": {"TOKEN": "${FIXTURE_TOKEN}"}, "directTools": ["sample_read"]},
    }})
    (overlay / "AGENTS.local.md").write_text("\nLocal guidance.\n")
    _put(overlay / "pi/larva/config.overlay.json", {"switch_mode": "auto"})
    for retired in ("compaction", "subagent-runtime", "tool-policy", "thinking-policy"):
        _put(root / ".build/pi/larva" / f"{retired}.json", {})
    output = _build(root, {**env, "FIXTURE_TOKEN": "fixture-secret"}, "--overlay", str(overlay))
    assert (output / "AGENTS.md").read_text() == (root / "pi/AGENTS.md").read_text().rstrip() + "\n\nLocal guidance.\n"
    settings = _json(output / "settings.base.merged.json")
    assert settings["theme"] == "example"
    assert settings["packages"] == ["npm:pi-larva@^0.13.1", "npm:pi-nunc@^0.7.3", str(home / "local-extension")]
    providers = _json(output / "models.json")["providers"]
    assert providers == {**_json(root / "pi/profile/models.base.json")["providers"],
                         "example": {"baseUrl": "https://example.test"}}
    servers = _json(output / "mcp.json")["mcpServers"]
    assert set(servers) == {"vectl", "gateway"}
    assert servers["gateway"] == {
        "command": "fixture-gateway",
        "args": ["--config", str(pi_dir / "gateway.yaml"), str(overlay / "data"), str(home / "fixtures")],
        "env": {"TOKEN": "${FIXTURE_TOKEN}"}, "exposure": "deferred",
        "toolExposure": {"sample_read": "direct"},
    }
    assert not (output / "gateway.yaml").exists()
    larva = output / "larva"
    assert {p.name for p in larva.glob("*.json")} == {
        "config.json", "model-map.json", "model-map.codex.json", "model-map.openrouter.json",
    }
    assert _json(larva / "config.json")["switch_mode"] == "auto"
    assert _json(larva / "model-map.codex.json") == _json(root / "pi/larva/model-map.json")
    openrouter_rules = _json(larva / "model-map.openrouter.json")["prefix_rules"]
    assert {r["from_prefix"] for r in openrouter_rules} >= {"openrouter/", "google-vertex/", "openai/"}
    assert not pi_dir.exists()


def test_larva_overlay_unions_extension_sources_and_prefix_rules(isolated_harness):
    root, home, _, env = isolated_harness
    overlay = home / "larva-union-overlay"
    _put(overlay / "pi/larva/config.overlay.json", {
        "subagent": {"extension_sources": ["pi-agent:extensions/custom-probe"]},
    })
    output = _build(root, env, "--overlay", str(overlay))
    sub_rt = _json(output / "larva/config.json")["subagent"]
    base_sources = _json(root / "pi/larva/config.json")["subagent"]["extension_sources"]
    assert sub_rt["extension_sources"] == [*base_sources, "pi-agent:extensions/custom-probe"]


@pytest.mark.parametrize(("spec", "installed", "needs_update"), [
    ("npm:sample@^0.8.12", "0.8.9", True),
    ("npm:sample@~0.8.12", "0.8.12", False),
    ("npm:sample@>=0.8.12", "0.10.1", False),
    ("npm:@example/sample@1.0.0", "0.99.99", True),
    ("npm:sample@1.0.0", "1.0.0-beta.1", True),
    ("npm:sample@1.0.0-beta.2", "1.0.0-beta.1", True),
    ("npm:sample@1.0.0-beta.10", "1.0.0-beta.2", True),
    ("npm:sample@1.0.0-beta.2", "1.0.0-beta.10", False),
    ("npm:sample@1.0.0-beta.1", "1.0.0", False),
    ("npm:sample@1.0.0", "1.0.0+fixture", False),
    ("npm:sample@1.0.0", None, True),
    ("npm:sample@1.0.0", "invalid", True),
    ("npm:sample@next", "0.1.0", False),
    ("npm:sample", None, True),
    ("/local/sample", None, False),
])
def test_npm_package_minimum(tmp_path, spec, installed, needs_update):
    package = "@example/sample" if spec.startswith("npm:@") else "sample"
    if installed is not None:
        _put(tmp_path / package / "package.json", {"version": installed})
    assert npm_package_needs_update(tmp_path, spec) is needs_update


def test_seed_expands_explicit_home_and_preserves_existing_values(tmp_path):
    home = tmp_path / "selected-home"
    dest = home / "trust.json"
    seed = tmp_path / "seed.json"
    _put(seed, {"~/projects": True, "~/new": True})
    _put(dest, {str(home / "projects"): False})
    install_seed_json(dest, seed, home)
    assert _json(dest) == {str(home / "projects"): False, str(home / "new"): True}


def test_overlay_hosts_policy_filters_mcp_servers_env_and_exposure(isolated_harness):
    root, home, _, env = isolated_harness
    overlay = home / "host-scoped-overlay"
    _put(overlay / "mcp/servers.overlay.json", {"mcpServers": {
        "gateway": {
            "command": "fixture-gateway",
            "env": {"COMMON": "${COMMON}", "LAB_ONLY": "${LAB_ONLY}", "HOME_ONLY": "${HOME_ONLY}"},
            "toolExposure": {"common_*": "direct", "home_*": "direct"},
        },
        "lab-mcp": {"url": "https://lab.example.test/mcp"},
    }})
    (overlay / "hosts.yaml").write_text(
        "hosts:\n"
        "  host-lab: {ssh: local}\n"
        "  host-personal: {ssh: personal.example.test}\n"
        "  host-work: {ssh: work.example.test}\n"
        "asset_hosts:\n"
        "  mcp_servers:\n"
        "    lab-mcp: [host-lab]\n"
        "  mcp_server_env:\n"
        "    gateway:\n"
        "      LAB_ONLY: [host-lab]\n"
        "      HOME_ONLY: [host-lab, host-personal]\n"
        "  mcp_tool_exposure:\n"
        "    gateway:\n"
        "      home_*: [host-lab, host-personal]\n"
    )

    out_lab = _build(root, {**env, "HARNESS_HOST_ID": "host-lab"}, "--overlay", str(overlay))
    srv_lab = _json(out_lab / "mcp.json")["mcpServers"]
    assert set(srv_lab) == {"vectl", "gateway", "lab-mcp"}
    assert set(srv_lab["gateway"]["env"]) == {"COMMON", "LAB_ONLY", "HOME_ONLY"}
    assert srv_lab["gateway"]["toolExposure"] == {"common_*": "direct", "home_*": "direct"}

    out_personal = _build(root, {**env, "HARNESS_HOST_ID": "host-personal"}, "--overlay", str(overlay))
    srv_personal = _json(out_personal / "mcp.json")["mcpServers"]
    assert set(srv_personal) == {"vectl", "gateway"}
    assert set(srv_personal["gateway"]["env"]) == {"COMMON", "HOME_ONLY"}
    assert srv_personal["gateway"]["toolExposure"] == {"common_*": "direct", "home_*": "direct"}

    out_work = _build(root, {**env, "HARNESS_HOST_ID": "host-work"}, "--overlay", str(overlay))
    srv_work = _json(out_work / "mcp.json")["mcpServers"]
    assert set(srv_work) == {"vectl", "gateway"}
    assert set(srv_work["gateway"]["env"]) == {"COMMON"}
    assert srv_work["gateway"]["toolExposure"] == {"common_*": "direct"}

    # Undeclared host reference in asset_hosts fails closed
    (overlay / "hosts.yaml").write_text(
        "hosts:\n  host-lab: {ssh: local}\n"
        "asset_hosts:\n  mcp_servers:\n    lab-mcp: [typo-host]\n"
    )
    bad = subprocess.run(
        [sys.executable, str(root / "scripts/build.py"), "--overlay", str(overlay)],
        cwd=root, env=env, capture_output=True, text=True, timeout=10,
    )
    assert bad.returncode != 0
    assert "undeclared hosts" in bad.stderr


def test_overlay_hosts_policy_filters_packages_by_host(isolated_harness):
    root, home, _, env = isolated_harness
    overlay = home / "package-gated-overlay"
    _put(overlay / "pi/settings.overlay.json", {
        "packages": [
            "npm:@example/desktop-only@^1.0.0",
            "~/.local/plugin-mac",
            "~/shared-plugin",
        ],
    })
    (overlay / "hosts.yaml").write_text(
        "hosts:\n"
        "  host-mac: {ssh: local}\n"
        "  host-linux: {ssh: linux.example.test}\n"
        "asset_hosts:\n"
        "  packages:\n"
        '    "npm:@example/desktop-only@^1.0.0": [host-mac]\n'
        '    "~/.local/plugin-mac": [host-mac]\n'
    )

    out_mac = _build(root, {**env, "HARNESS_HOST_ID": "host-mac"}, "--overlay", str(overlay))
    assert _json(out_mac / "settings.base.merged.json")["packages"] == [
        "npm:pi-larva@^0.13.1",
        "npm:pi-nunc@^0.7.3",
        "npm:@example/desktop-only@^1.0.0",
        str(home / ".local/plugin-mac"),
        str(home / "shared-plugin"),
    ]

    out_linux = _build(root, {**env, "HARNESS_HOST_ID": "host-linux"}, "--overlay", str(overlay))
    assert _json(out_linux / "settings.base.merged.json")["packages"] == [
        "npm:pi-larva@^0.13.1",
        "npm:pi-nunc@^0.7.3",
        str(home / "shared-plugin"),
    ]

    (overlay / "hosts.yaml").write_text(
        "hosts:\n  host-mac: {ssh: local}\n"
        "asset_hosts:\n  packages:\n    '~/.local/plugin-mac': [ghost-host]\n"
    )
    bad = subprocess.run(
        [sys.executable, str(root / "scripts/build.py"), "--overlay", str(overlay)],
        cwd=root, env=env, capture_output=True, text=True, timeout=10,
    )
    assert bad.returncode != 0
    assert "undeclared hosts" in bad.stderr


def test_build_supports_excluding_vectl_ordered_default_tools_and_secret_models_mode(isolated_harness) -> None:
    root, home, _, env = isolated_harness
    overlay = home / "custom-overlay"
    _put(overlay / "mcp/servers.overlay.json", {"mcpServers": {"vectl": {"_delete": True}}})
    _put(overlay / "pi/settings.overlay.json", {"defaultTools": ["-grep", "+grep"]})
    _put(overlay / "pi/models.overlay.json", {
        "providers": {
            "custom": {"baseUrl": "https://api.example.com", "apiKey": "inline-secret-value", "models": [{"id": "m1"}]},
        },
    })

    out = _build(root, env, "--overlay", str(overlay))
    assert "vectl" not in _json(out / "mcp.json")["mcpServers"]
    tools = _json(out / "settings.base.merged.json")["defaultTools"]
    assert tools.index("-grep") < tools.index("+grep")
    assert (out / "models.json").stat().st_mode & 0o777 == 0o600


def test_overlay_skill_prompt_supplements_and_scripts_render_and_fail_closed(isolated_harness) -> None:
    root, home, _, env = isolated_harness
    overlay = home / "supplement-overlay"
    (overlay / "skills/ui-craft").mkdir(parents=True)
    (overlay / "skills/ui-craft/SKILL.local.md").write_text("## Local UI Addendum\n\nExtra guidance.\n")
    (overlay / "pi/prompts").mkdir(parents=True)
    (overlay / "pi/prompts/ui-design.local.md").write_text("## Local Prompt Addendum\n\nExtra step.\n")
    (overlay / "pi/scripts").mkdir(parents=True)
    (overlay / "pi/scripts/ui_verify.custom.mjs").write_text("export const ok = true;\n")

    out = _build(root, env, "--overlay", str(overlay))
    merged_skill = (out / "skills/ui-craft/SKILL.md").read_text()
    assert merged_skill.startswith((root / "skills/ui-craft/SKILL.md").read_text().rstrip())
    assert merged_skill.endswith("\n\n## Local UI Addendum\n\nExtra guidance.\n")
    assert (out / "skills/ui-craft/profiles").is_symlink()
    assert (out / "skills/ui-craft/profiles").resolve() == (root / "skills/ui-craft/profiles").resolve()

    merged_prompt = (out / "prompts/ui-design.md").read_text()
    assert merged_prompt.startswith((root / "pi/prompts/ui-design.md").read_text().rstrip())
    assert merged_prompt.endswith("\n\n## Local Prompt Addendum\n\nExtra step.\n")
    assert (out / "scripts/ui_verify.custom.mjs").read_text() == "export const ok = true;\n"

    # --no-overlay produces none of the overlay supplements or scripts.
    pub_out = _build(root, env, "--no-overlay")
    assert not (pub_out / "skills").exists()
    assert not (pub_out / "prompts").exists()
    assert not (pub_out / "scripts").exists()

    # Fail closed on frontmatter inside .local.md, orphan supplement, ambiguity, or script collision.
    (overlay / "skills/ui-craft/SKILL.local.md").write_text("---\nname: bad\n---\nBody\n")
    bad_fm = subprocess.run(
        [sys.executable, str(root / "scripts/build.py"), "--overlay", str(overlay)],
        cwd=root, env=env, capture_output=True, text=True, timeout=10,
    )
    assert bad_fm.returncode != 0 and "frontmatter" in bad_fm.stderr

    (overlay / "skills/ui-craft/SKILL.local.md").write_text("## OK\n")
    (overlay / "skills/ui-craft/SKILL.md").write_text("---\nname: ui-craft\n---\nConflict\n")
    bad_amb = subprocess.run(
        [sys.executable, str(root / "scripts/build.py"), "--overlay", str(overlay)],
        cwd=root, env=env, capture_output=True, text=True, timeout=10,
    )
    assert bad_amb.returncode != 0 and "Ambiguous" in bad_amb.stderr
    (overlay / "skills/ui-craft/SKILL.md").unlink()

    (overlay / "pi/prompts/ghost.local.md").write_text("Orphan\n")
    bad_orphan = subprocess.run(
        [sys.executable, str(root / "scripts/build.py"), "--overlay", str(overlay)],
        cwd=root, env=env, capture_output=True, text=True, timeout=10,
    )
    assert bad_orphan.returncode != 0 and "Orphan" in bad_orphan.stderr
    (overlay / "pi/prompts/ghost.local.md").unlink()

    (overlay / "pi/scripts/ui_verify.mjs").write_text("// collision\n")
    bad_col = subprocess.run(
        [sys.executable, str(root / "scripts/build.py"), "--overlay", str(overlay)],
        cwd=root, env=env, capture_output=True, text=True, timeout=10,
    )
    assert bad_col.returncode != 0 and "collides" in bad_col.stderr



