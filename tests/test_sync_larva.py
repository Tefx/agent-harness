from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest
import yaml

from scripts import sync_larva as module

ROOT = Path(__file__).resolve().parents[1]


def _write_fixture_repo(
    root: Path,
    *,
    models_yaml: str | None = None,
    agents_yaml: str | None = None,
    personas: dict[str, str] | None = None,
) -> Path:
    (root / "agents").mkdir(parents=True, exist_ok=True)
    if models_yaml is None:
        models_yaml = (
            "default: provider/sol\n"
            "lead: provider/lead\n"
            "architect: provider/architect\n"
            "frontier: provider/astra\n"
            "coder: provider/sol\n"
            "auditor_deep: provider/auditor-deep\n"
            "auditor_graph: provider/auditor-graph\n"
            "fast: provider/fast\n"
        )
    (root / "models.yaml").write_text(models_yaml)
    if agents_yaml is None:
        agents_yaml = (
            "thinking: medium\n"
            "agents:\n"
            "  example:\n"
            "    model: fast\n"
            "    thinking: high\n"
        )
    (root / "agents.yaml").write_text(agents_yaml)
    if personas is None:
        personas = {
            "example.md": (
                "---\n"
                "description: Example persona for unit tests.\n"
                "can_spawn: false\n"
                "tools:\n"
                "  allow: [read, grep]\n"
                "---\n"
                "Example prompt.\n"
            )
        }
    for filename, content in personas.items():
        (root / "agents" / filename).write_text(content)
    return root


def _permits(policy: dict[str, list[str]], tool: str) -> bool:
    return tool not in policy.get("deny", []) and (
        "allow" not in policy or tool in policy["allow"]
    )


def test_baseline_slots_and_active_personas() -> None:
    models = yaml.safe_load((ROOT / "models.yaml").read_text())
    expected_slots = {
        "default",
        "lead",
        "architect",
        "frontier",
        "coder",
        "auditor_deep",
        "auditor_graph",
        "fast",
    }
    assert expected_slots == set(models)

    config = module.load_configuration(ROOT, None)
    assert config.active
    for ident, slot, thinking in (
        ("forgemaster", "lead", "high"),
        ("software-architect", "architect", "high"),
        ("uiux-designer", "architect", "high"),
        ("archimedes", "frontier", "high"),
        ("vectl-planner", "auditor_graph", "high"),
        ("structural-auditor", "auditor_graph", "high"),
        ("vectl-orchestrator", "fast", "high"),
        ("executor", "fast", "high"),
        ("general", "fast", "high"),
    ):
        spec = config.active[ident].spec
        assert (spec["model"], spec["thinking"]) == (models[slot], thinking), ident
    assert set(config.thinking["personas"]) == set(config.active)
    assert set(config.tools["personas"]) == set(config.active)
    assert config.thinking["schema_version"] == 1
    assert config.thinking["default"] in module.THINKING_LEVELS
    assert module.KNOWN_RETIRED_HARNESS_IDS.isdisjoint(config.active)

    agents = yaml.safe_load((ROOT / "agents.yaml").read_text())["agents"]
    assert set(config.active) == set(agents)
    for ident, persona in config.active.items():
        entry = agents[ident]
        slot = entry if isinstance(entry, str) else entry.get("model", "default")
        assert set(persona.spec) == {
            "id",
            "description",
            "prompt",
            "model",
            "thinking",
            "can_spawn",
            "tools",
        }
        assert persona.spec["id"] == ident
        assert persona.spec["model"] == models[slot]
        assert persona.spec["thinking"] == config.thinking["personas"][ident]
        assert persona.spec["prompt"]
        assert persona.spec["description"]
        assert isinstance(persona.spec["can_spawn"], (bool, list))
        if isinstance(persona.spec["can_spawn"], list):
            assert persona.spec["can_spawn"] == sorted(set(persona.spec["can_spawn"]))
            assert ident not in persona.spec["can_spawn"]
        runtime_policy = config.tools["personas"][ident]
        expected_tools = {
            "allow": sorted(runtime_policy.get("allow", [])),
            "deny": sorted(runtime_policy.get("deny", [])),
        }
        if runtime_policy.get("expose"):
            expected_tools["expose"] = sorted(runtime_policy["expose"])
        assert persona.spec["tools"] == expected_tools

    for ident in (
        "structural-auditor",
        "pathway-auditor",
        "doc-reviewer",
        "gate-reviewer",
        "integration-verifier",
        "uiux-auditor",
        "vectl-planner",
        "vectl-orchestrator",
    ):
        policy = config.tools["personas"][ident]
        for tool in module.FILESYSTEM_WRITE_TOOLS:
            assert not _permits(policy, tool), (ident, tool)
    assert all(
        _permits(config.tools["personas"]["software-architect"], tool)
        for tool in module.FILESYSTEM_WRITE_TOOLS
    )

    for ident, policy in config.tools["personas"].items():
        for tool in module.NUNC_MEMORY_TOOLS:
            assert _permits(policy, tool), (ident, tool)

    for ident in ("blind-tester", "devops-engineer", "executor"):
        policy = config.tools["personas"][ident]
        assert all(_permits(policy, tool) for tool in {"bash", *module.FILESYSTEM_WRITE_TOOLS}), ident
        assert not _permits(policy, "mcp__vectl__vectl_claim"), ident
        assert not _permits(policy, "mcp__vectl__vectl_mutate"), ident

    planner_spec = config.active["vectl-planner"].spec["tools"]
    assert planner_spec["expose"] == ["mcp__vectl__*"]
    assert "mcp__vectl__vectl_claim" in planner_spec["deny"]
    assert "mcp__vectl__vectl_mutate" not in planner_spec["deny"]


def test_partial_overlays_and_external_personas(tmp_path: Path) -> None:
    repo = _write_fixture_repo(
        tmp_path / "repo",
        agents_yaml=(
            "thinking: medium\n"
            "agents:\n"
            "  worker:\n"
            "    model: coder\n"
            "  reviewer:\n"
            "    model: auditor_deep\n"
            "    variant: strict\n"
            "    thinking: high\n"
        ),
        personas={
            "worker.md": (
                "---\n"
                "description: Worker persona.\n"
                "can_spawn: false\n"
                "tools:\n"
                "  deny: [vectl_vectl_mutate]\n"
                "---\n"
                "Worker prompt.\n"
            ),
            "reviewer.strict.md": (
                "---\n"
                "description: Strict reviewer.\n"
                "can_spawn: false\n"
                "tools:\n"
                "  allow: [read, grep]\n"
                "---\n"
                "Strict prompt.\n"
            ),
            "reviewer.alt.md": (
                "---\n"
                "description: Alt reviewer.\n"
                "can_spawn: true\n"
                "tools:\n"
                "  deny: [write]\n"
                "---\n"
                "Alt prompt.\n"
            ),
        },
    )
    overlay = tmp_path / "overlay"
    overlay.mkdir()
    (overlay / "models.overlay.yaml").write_text("coder: provider/coder-override\n")
    (overlay / "agents.overlay.yaml").write_text(
        "agents:\n"
        "  worker:\n"
        "    thinking: low\n"
        "  reviewer:\n"
        "    variant: alt\n"
        "externally_managed_personas:\n"
        "  external-helper:\n"
        "    spec_owner: external-plugin\n"
        "    thinking: minimal\n"
        "    tool_policy:\n"
        "      allow: [read]\n"
    )

    config = module.load_configuration(repo, overlay)
    assert config.active["worker"].spec["model"] == "provider/coder-override"
    assert config.active["reviewer"].spec["model"] == "provider/auditor-deep"
    assert config.active["reviewer"].variant == "alt"
    assert config.active["reviewer"].spec["can_spawn"] is True
    assert config.thinking["personas"] == {
        "worker": "low",
        "reviewer": "high",
        "external-helper": "minimal",
    }
    assert "external-helper" not in config.active
    assert set(config.tools["personas"]) == {"worker", "reviewer", "external-helper"}
    assert module.resolve_overlay(repo, overlay, True) is None


def test_thinking_validation_and_atomic_policy_render(tmp_path: Path) -> None:
    repo = _write_fixture_repo(
        tmp_path / "repo",
        agents_yaml=(
            "thinking: low\n"
            "agents:\n"
            "  scalar: fast\n"
            "  mapped:\n"
            "    model: coder\n"
            "    thinking: max\n"
        ),
        personas={
            "scalar.md": (
                "---\ndescription: Scalar.\ncan_spawn: false\ntools:\n  allow: [read]\n---\nScalar.\n"
            ),
            "mapped.md": (
                "---\ndescription: Mapped.\ncan_spawn: false\ntools:\n  allow: [read]\n---\nMapped.\n"
            ),
        },
    )
    config = module.load_configuration(repo, None)
    assert config.thinking == {
        "schema_version": 1,
        "default": "low",
        "personas": {"scalar": "low", "mapped": "max"},
    }

    out = tmp_path / "out"
    module.render_policies(config, out)
    assert not list(out.glob(".thinking-policy.json.*"))
    assert json.loads((out / "thinking-policy.json").read_text()) == config.thinking
    module.render_policies(config, out, check=True)

    (out / "thinking-policy.json").write_text("{}\n")
    with pytest.raises(ValueError, match="missing or stale"):
        module.render_policies(config, out, check=True)


@pytest.mark.parametrize(
    "agents_yaml",
    [
        "agents:\n  example: fast\n",
        "thinking: High\nagents:\n  example: fast\n",
        "thinking: medium\nagents: []\n",
        "thinking: medium\nagents: {}\n",
        "thinking: medium\nagents:\n  Bad_ID: fast\n",
        "thinking: medium\nagents:\n  example: 7\n",
        "thinking: medium\nagents:\n  example:\n    model: fast\n    thinking: ultra\n",
        "thinking: medium\nagents:\n  example:\n    model: unknown_slot\n",
        (
            "thinking: medium\n"
            "agents:\n  example: fast\n"
            "externally_managed_personas:\n"
            "  example:\n"
            "    spec_owner: ext\n"
            "    thinking: low\n"
            "    tool_policy:\n      allow: [read]\n"
        ),
    ],
)
def test_invalid_configuration_fails_closed(tmp_path: Path, agents_yaml: str) -> None:
    repo = _write_fixture_repo(tmp_path / "repo", agents_yaml=agents_yaml)
    with pytest.raises(ValueError):
        module.load_configuration(repo, None)


def test_tool_policy_vectl_deny_and_nunc_memory_retention() -> None:
    allow_source = {"allow": ["read", "grep"]}
    allow_runtime = module.pi_runtime_policy(allow_source)
    assert allow_source == {"allow": ["read", "grep"]}
    assert allow_runtime == {
        "allow": ["read", "grep", "codemode", "tool_search", "nunc_memory_read", "nunc_memory_patch"]
    }

    deny_source = {"deny": ["nunc_memory_read", "nunc_memory_patch", "write", "vectl_vectl_mutate"]}
    deny_runtime = module.pi_runtime_policy(deny_source)
    assert deny_source == {
        "deny": ["nunc_memory_read", "nunc_memory_patch", "write", "vectl_vectl_mutate"]
    }
    assert "nunc_memory_read" not in deny_runtime["deny"]
    assert "nunc_memory_patch" not in deny_runtime["deny"]
    assert "mcp__vectl__vectl_mutate" in deny_runtime["deny"]

    non_write_deny = module.pi_runtime_policy({"deny": ["vectl_vectl_claim", "demo_readonly_tool"]})
    assert non_write_deny == {"deny": ["mcp__vectl__vectl_claim", "demo_readonly_tool"]}

    assert module._capabilities({"allow": ["read", "grep"]}) == {
        "filesystem": "read_only",
        "shell": "none",
    }
    assert module._capabilities({"deny": ["apply_patch", "edit", "multiedit", "write"]}) == {
        "filesystem": "read_only",
        "shell": "read_write",
    }
    assert module._capabilities({"deny": ["write", "bash"]}) == {
        "filesystem": "read_write",
        "shell": "none",
    }


@pytest.mark.parametrize(
    "bad_policy",
    [
        {},
        {"allow": []},
        {"deny": []},
        {"allow": ["read"], "deny": ["write"]},
        {"allow": [" read "]},
        {"allow": ["Read"]},
        {"allow": ["codemode"]},
        {"allow": ["mcp__"]},
        {"allow": ["mcp__demo__"]},
        {"allow": ["mcp__demo__a*b"]},
        {"deny": [" Write "]},
        {"expose": []},
        {"expose": ["*"]},
        {"expose": ["mcp__*"]},
        {"expose": ["mcp__demo__"]},
        {"expose": ["mcp__demo__a*b"]},
        {"expose": [" read "]},
        {"allow": ["read"], "deny": ["write"], "expose": ["mcp__vectl__*"]},
    ],
)
def test_malformed_tool_policy_fails_closed(bad_policy: dict) -> None:
    with pytest.raises(ValueError):
        module._tool_policy(bad_policy, "test")


@pytest.fixture
def isolated_larva_env(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, larva_cli: Path, node: str
) -> dict[str, Path]:
    home = tmp_path / "home"
    larva_home = tmp_path / "larva-home"
    pi_dir = tmp_path / "pi-agent"
    home.mkdir()
    larva_home.mkdir()
    pi_dir.mkdir()
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("LARVA_HOME", str(larva_home))
    monkeypatch.setenv("PI_CODING_AGENT_DIR", str(pi_dir))
    monkeypatch.setenv("LARVA_CLI_ARGV_JSON", json.dumps([node, str(larva_cli)]))
    monkeypatch.delenv("HARNESS_HOST_ID", raising=False)
    monkeypatch.delenv("HARNESS_OVERLAY_DIR", raising=False)
    return {"home": home, "larva_home": larva_home, "pi_dir": pi_dir}


def test_can_spawn_allowlist_canonicalization_validation_and_cli_parity(
    tmp_path: Path, isolated_larva_env: dict[str, Path]
) -> None:
    repo = _write_fixture_repo(
        tmp_path / "repo",
        agents_yaml=(
            "thinking: medium\n"
            "agents:\n"
            "  lead:\n"
            "    model: architect\n"
            "  auditor:\n"
            "    model: auditor_deep\n"
            "  planner:\n"
            "    model: auditor_graph\n"
        ),
        personas={
            "lead.md": (
                "---\n"
                "description: Lead with allowlist.\n"
                "can_spawn: [planner, auditor, planner]\n"
                "tools:\n"
                "  deny: [vectl_vectl_mutate]\n"
                "---\n"
                "Lead prompt.\n"
            ),
            "auditor.md": (
                "---\ndescription: Auditor.\ncan_spawn: false\ntools:\n  allow: [read]\n---\nAuditor.\n"
            ),
            "planner.md": (
                "---\ndescription: Planner.\ncan_spawn: false\ntools:\n  allow: [read]\n---\nPlanner.\n"
            ),
        },
    )
    config = module.load_configuration(repo, None)
    assert config.active["lead"].spec["can_spawn"] == ["auditor", "planner"]

    registry = module.Registry(
        module._larva_command(),
        managed_state_path=module.managed_personas_path(isolated_larva_env["larva_home"]),
    )
    registry.sync(config, prune=True)
    registry.check(config)
    fetched = registry.request("persona", "get", "lead")
    assert fetched["can_spawn"] == ["auditor", "planner"]

    for bad_spawn in ("[]", "[lead]", "[nonexistent]", "42", '"auditor"'):
        bad_repo = _write_fixture_repo(
            tmp_path / f"bad-{abs(hash(bad_spawn))}",
            agents_yaml="thinking: medium\nagents:\n  lead: fast\n",
            personas={
                "lead.md": (
                    f"---\ndescription: Bad.\ncan_spawn: {bad_spawn}\ntools:\n  allow: [read]\n---\nBad.\n"
                )
            },
        )
        with pytest.raises(ValueError):
            module.load_configuration(bad_repo, None)


def test_real_cli_put_get_list_and_variant_markdown_selection(
    tmp_path: Path, isolated_larva_env: dict[str, Path]
) -> None:
    repo = _write_fixture_repo(
        tmp_path / "repo",
        agents_yaml=(
            "thinking: medium\n"
            "agents:\n"
            "  example:\n"
            "    model: fast\n"
            "    variant: strict\n"
            "    thinking: high\n"
        ),
        personas={
            "example.strict.md": (
                "---\n"
                "description: Strict variant description.\n"
                "can_spawn: false\n"
                "tools:\n"
                "  allow: [read, grep]\n"
                "---\n"
                "Strict variant prompt.\n"
            ),
            "example.alt.md": (
                "---\n"
                "description: Alt variant description.\n"
                "can_spawn: true\n"
                "tools:\n"
                "  deny: [write, vectl_vectl_mutate]\n"
                "---\n"
                "Alt variant prompt.\n"
            ),
        },
    )
    larva_home = isolated_larva_env["larva_home"]
    ledger = module.managed_personas_path()
    assert ledger == larva_home / ".managed-personas.json"

    config_strict = module.load_configuration(repo, None)
    registry = module.Registry(module._larva_command(), managed_state_path=ledger)
    registry.sync(config_strict, prune=True)
    registry.check(config_strict)

    fetched = registry.request("persona", "get", "example")
    assert {k: fetched[k] for k in config_strict.active["example"].spec} == config_strict.active["example"].spec
    assert fetched["spec_digest"].startswith("sha256:")
    assert fetched["prompt"] == "Strict variant prompt."
    assert fetched["thinking"] == "high"
    assert fetched["tools"] == {
        "allow": ["codemode", "grep", "nunc_memory_patch", "nunc_memory_read", "read", "tool_search"],
        "deny": [],
    }
    assert (larva_home / "personas/example.json").is_file()
    assert json.loads(ledger.read_text())["personas"] == ["example"]

    # Switching variant in agents.yaml causes check() to detect drift until synced.
    (repo / "agents.yaml").write_text(
        "thinking: medium\n"
        "agents:\n"
        "  example:\n"
        "    model: fast\n"
        "    variant: alt\n"
        "    thinking: low\n"
    )
    config_alt = module.load_configuration(repo, None)
    with pytest.raises(RuntimeError, match="Larva registry drift"):
        registry.check(config_alt)

    registry.sync(config_alt, prune=True)
    registry.check(config_alt)
    fetched_alt = registry.request("persona", "get", "example")
    assert {k: fetched_alt[k] for k in config_alt.active["example"].spec} == config_alt.active["example"].spec
    assert fetched_alt["spec_digest"].startswith("sha256:")
    assert fetched_alt["prompt"] == "Alt variant prompt."
    assert fetched_alt["can_spawn"] is True
    assert fetched_alt["thinking"] == "low"
    assert "mcp__vectl__vectl_mutate" in fetched_alt["tools"]["deny"]


def test_real_cli_scoped_prune_retains_external_and_third_party(
    tmp_path: Path, isolated_larva_env: dict[str, Path]
) -> None:
    repo = _write_fixture_repo(
        tmp_path / "repo",
        agents_yaml=(
            "thinking: medium\n"
            "agents:\n"
            "  example: fast\n"
            "  extra: coder\n"
            "externally_managed_personas:\n"
            "  turing:\n"
            "    spec_owner: external\n"
            "    thinking: low\n"
            "    tool_policy:\n"
            "      allow: [read]\n"
        ),
        personas={
            "example.md": (
                "---\ndescription: Example.\ncan_spawn: false\ntools:\n  allow: [read]\n---\nExample.\n"
            ),
            "extra.md": (
                "---\ndescription: Extra.\ncan_spawn: false\ntools:\n  allow: [read]\n---\nExtra.\n"
            ),
        },
    )
    larva_home = isolated_larva_env["larva_home"]
    seed_dir = tmp_path / "seed"
    seed_dir.mkdir()
    (seed_dir / "python-engineer.md").write_text(
        "---\ndescription: Retired.\nmodel: provider/fast\ncan_spawn: false\n---\nRetired.\n"
    )
    (seed_dir / "turing.md").write_text(
        "---\ndescription: External.\nmodel: provider/fast\ncan_spawn: false\n---\nExternal.\n"
    )
    (seed_dir / "third-party-persona.md").write_text(
        "---\ndescription: Third party.\nmodel: provider/fast\ncan_spawn: false\n---\nThird party.\n"
    )

    registry = module.Registry(module._larva_command(), managed_state_path=module.managed_personas_path())
    registry.request("persona", "put", str(seed_dir))

    config = module.load_configuration(repo, None)
    registry.sync(config, prune=True)

    installed_ids = set(registry.indexed("persona", "list"))
    assert "python-engineer" not in installed_ids
    assert {"example", "extra", "turing", "third-party-persona"} <= installed_ids
    assert json.loads((larva_home / ".managed-personas.json").read_text())["personas"] == [
        "example",
        "extra",
    ]

    # Removing a managed persona from agents.yaml prunes it via prior-managed ledger on --prune,
    # while non-prune sync retains it in both store and ledger until the next --prune.
    (repo / "agents.yaml").write_text(
        "thinking: medium\n"
        "agents:\n"
        "  example: fast\n"
        "externally_managed_personas:\n"
        "  turing:\n"
        "    spec_owner: external\n"
        "    thinking: low\n"
        "    tool_policy:\n"
        "      allow: [read]\n"
    )
    reduced = module.load_configuration(repo, None)
    registry.sync(reduced, prune=False)
    assert "extra" in registry.indexed("persona", "list")
    with pytest.raises(RuntimeError, match="retired persona: extra"):
        registry.check(reduced)

    registry.sync(reduced, prune=True)
    final_ids = set(registry.indexed("persona", "list"))
    assert "extra" not in final_ids
    assert {"example", "turing", "third-party-persona"} <= final_ids
    assert json.loads((larva_home / ".managed-personas.json").read_text())["personas"] == ["example"]


def test_real_cli_check_detects_spec_drift_missing_and_retired(
    tmp_path: Path, isolated_larva_env: dict[str, Path]
) -> None:
    repo = _write_fixture_repo(tmp_path / "repo")
    config = module.load_configuration(repo, None)
    registry = module.Registry(module._larva_command(), managed_state_path=module.managed_personas_path())
    registry.sync(config, prune=True)

    # Mutate installed persona directly via real CLI to create model drift.
    drifted = tmp_path / "example.json"
    stale_spec = dict(config.active["example"].spec)
    stale_spec["model"] = "provider/stale"
    drifted.write_text(json.dumps(stale_spec))
    registry.request("persona", "put", str(drifted))

    with pytest.raises(RuntimeError) as drift_err:
        registry.check(config)
    assert set(str(drift_err.value).splitlines()[1:]) == {"example: model differs"}

    # Remove active persona and inject retired persona.
    registry.request("persona", "rm", "example")
    retired_file = tmp_path / "python-engineer.md"
    retired_file.write_text(
        "---\ndescription: Retired.\nmodel: provider/fast\ncan_spawn: false\n---\nRetired.\n"
    )
    registry.request("persona", "put", str(retired_file))

    with pytest.raises(RuntimeError) as missing_err:
        registry.check(config)
    assert set(str(missing_err.value).splitlines()[1:]) == {
        "retired persona: python-engineer",
        "missing persona: example",
    }


def test_larva_command_resolution(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LARVA_CLI_ARGV_JSON", '["/custom/larva", "--flag"]')
    assert module._larva_command() == ["/custom/larva", "--flag"]

    monkeypatch.setenv("LARVA_CLI_ARGV_JSON", "[]")
    with pytest.raises(ValueError, match="LARVA_CLI_ARGV_JSON"):
        module._larva_command()

    monkeypatch.delenv("LARVA_CLI_ARGV_JSON", raising=False)
    fake_home = tmp_path / "home"
    local_bin = fake_home / ".local" / "bin" / "larva"
    local_bin.parent.mkdir(parents=True)
    pi_dir = tmp_path / "agent"
    monkeypatch.setenv("PI_CODING_AGENT_DIR", str(pi_dir))
    bundled_cli = pi_dir / "npm/node_modules/pi-larva/dist/cli.mjs"
    bundled_cli.parent.mkdir(parents=True)
    bundled_cli.touch()
    assert module._larva_command() == ["node", str(bundled_cli)]
    bundled_cli.unlink()
    local_bin.write_text("#!/bin/sh\nexit 0\n")
    local_bin.chmod(0o755)
    monkeypatch.setattr(module.Path, "home", lambda: fake_home)
    assert module._larva_command() == [str(local_bin)]

    local_bin.unlink()
    monkeypatch.setattr(module.shutil, "which", lambda _name: None)
    with pytest.raises(RuntimeError, match="Larva CLI executable not found"):
        module._larva_command()


def test_scalar_entries_normalize_before_overlay_merge_and_admit_direct_model_id(
    tmp_path: Path,
) -> None:
    repo = _write_fixture_repo(
        tmp_path / "repo",
        agents_yaml=(
            "thinking: medium\n"
            "agents:\n"
            "  scalar-base: fast\n"
            "  mapped-base:\n"
            "    model: fast\n"
            "    thinking: high\n"
            "  direct-scalar: provider/direct-scalar\n"
        ),
        personas={
            "scalar-base.md": (
                "---\ndescription: Scalar base.\ncan_spawn: false\ntools:\n  allow: [read]\n---\nScalar.\n"
            ),
            "mapped-base.md": (
                "---\ndescription: Mapped base.\ncan_spawn: false\ntools:\n  allow: [read]\n---\nMapped.\n"
            ),
            "direct-scalar.md": (
                "---\ndescription: Direct scalar.\ncan_spawn: false\ntools:\n  allow: [read]\n---\nDirect.\n"
            ),
        },
    )
    overlay = tmp_path / "overlay"
    overlay.mkdir()
    (overlay / "agents.overlay.yaml").write_text(
        "agents:\n"
        "  scalar-base:\n"
        "    thinking: low\n"
        "  mapped-base: openrouter/anthropic/claude-sonnet-4\n"
    )

    config = module.load_configuration(repo, overlay)
    assert config.active["scalar-base"].spec["model"] == "provider/fast"
    assert config.thinking["personas"]["scalar-base"] == "low"
    assert config.active["mapped-base"].spec["model"] == "openrouter/anthropic/claude-sonnet-4"
    assert config.thinking["personas"]["mapped-base"] == "high"
    assert config.active["direct-scalar"].spec["model"] == "provider/direct-scalar"


def test_mcp_only_allowlist_omits_codemode_and_sets_none_capabilities() -> None:
    source = {"allow": ["mcp__demo__lookup", "mcp__demo__search"]}
    parsed = module._tool_policy(source, "liaison")
    assert parsed == source
    assert module._capabilities(parsed) == {"filesystem": "none", "shell": "none"}
    assert module.pi_runtime_policy(parsed) == {
        "allow": [
            "mcp__demo__lookup",
            "mcp__demo__search",
            "tool_search",
            "nunc_memory_read",
            "nunc_memory_patch",
        ]
    }


def test_overlay_persona_host_gating_and_symmetric_pruning(
    tmp_path: Path, isolated_larva_env: dict[str, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    repo = _write_fixture_repo(tmp_path / "repo")
    overlay = tmp_path / "overlay"
    (overlay / "agents").mkdir(parents=True)
    (overlay / "agents.overlay.yaml").write_text(
        "agents:\n"
        "  liaison:\n"
        "    model: fast\n"
        "    thinking: low\n"
        "    hosts: [workstation-a]\n"
    )
    (overlay / "agents/liaison.md").write_text(
        "---\n"
        "description: Host-gated liaison persona.\n"
        "can_spawn: false\n"
        "tools:\n"
        "  allow:\n"
        "    - mcp__demo__lookup\n"
        "---\n"
        "Liaison prompt.\n"
    )

    # Active on matching host, excluded on other/unset hosts without leaking host state
    cfg_a = module.load_configuration(repo, overlay, host_id="workstation-a")
    assert set(cfg_a.active) == {"example", "liaison"}
    assert cfg_a.excluded == frozenset()
    assert cfg_a.active["liaison"].spec["tools"]["allow"] == [
        "mcp__demo__lookup",
        "nunc_memory_patch",
        "nunc_memory_read",
        "tool_search",
    ]
    assert "codemode" not in cfg_a.tools["personas"]["liaison"]["allow"]

    cfg_b = module.load_configuration(repo, overlay, host_id="workstation-b")
    assert set(cfg_b.active) == {"example"}
    assert cfg_b.excluded == frozenset({"liaison"})
    assert "liaison" not in cfg_b.thinking["personas"]
    assert "liaison" not in cfg_b.tools["personas"]

    cfg_none = module.load_configuration(repo, overlay)
    assert cfg_none.excluded == frozenset({"liaison"})

    # Cold-start --check and --prune catch host-excluded persona even before managed ledger exists
    ledger = module.managed_personas_path(isolated_larva_env["larva_home"])
    reg = module.Registry(module._larva_command(), managed_state_path=ledger)

    # Seed liaison and a third-party persona in the real store before any ledger exists.
    seed_dir = tmp_path / "seed"
    seed_dir.mkdir()
    (seed_dir / "liaison.json").write_bytes(module.json_bytes(cfg_a.active["liaison"].spec))
    (seed_dir / "third-party.md").write_text(
        "---\ndescription: Third party.\nmodel: provider/fast\ncan_spawn: false\n---\nThird party.\n"
    )
    reg.request("persona", "put", str(seed_dir))

    with pytest.raises(RuntimeError, match="retired persona: liaison"):
        reg.check(cfg_b)

    reg.sync(cfg_b, prune=True)
    installed = set(reg.indexed("persona", "list"))
    assert "liaison" not in installed
    assert "third-party" in installed
    assert json.loads(ledger.read_text())["personas"] == ["example"]

    # Syncing with overlay active records liaison in ledger; removing overlay later prunes liaison cleanly
    reg.sync(cfg_a, prune=True)
    assert json.loads(ledger.read_text())["personas"] == ["example", "liaison"]

    cfg_core = module.load_configuration(repo, None)
    assert cfg_core.excluded == frozenset()
    with pytest.raises(RuntimeError, match="retired persona: liaison"):
        reg.check(cfg_core)
    reg.sync(cfg_core, prune=True)
    installed_after = set(reg.indexed("persona", "list"))
    assert "liaison" not in installed_after
    assert "third-party" in installed_after
    assert json.loads(ledger.read_text())["personas"] == ["example"]

    # resolve_host_id precedence and fail-closed validation
    pi_dir = isolated_larva_env["pi_dir"]
    assert module.resolve_host_id(pi_dir) is None
    (pi_dir / ".host-id").write_text("workstation-a\n")
    assert module.resolve_host_id(pi_dir) == "workstation-a"
    monkeypatch.setenv("HARNESS_HOST_ID", "workstation-b")
    assert module.resolve_host_id(pi_dir) == "workstation-b"
    monkeypatch.setenv("HARNESS_HOST_ID", "bad host id!")
    with pytest.raises(ValueError, match="Invalid HARNESS_HOST_ID"):
        module.resolve_host_id(pi_dir)


def test_real_cli_entrypoint_isolated_end_to_end(
    tmp_path: Path, isolated_larva_env: dict[str, Path]
) -> None:
    larva_home = isolated_larva_env["larva_home"]
    env = os.environ.copy()
    env["HOME"] = str(isolated_larva_env["home"])
    env["LARVA_HOME"] = str(larva_home)
    env["PI_CODING_AGENT_DIR"] = str(isolated_larva_env["pi_dir"])

    sync = subprocess.run(
        [sys.executable, str(ROOT / "scripts/sync_larva.py"), "--no-overlay", "--prune"],
        cwd=ROOT,
        env=env,
        capture_output=True,
        text=True,
    )
    assert sync.returncode == 0, sync.stderr
    assert "Larva registry:" in sync.stdout
    assert (larva_home / ".managed-personas.json").is_file()
    assert (larva_home / "personas/executor.json").is_file()

    check = subprocess.run(
        [sys.executable, str(ROOT / "scripts/sync_larva.py"), "--no-overlay", "--check"],
        cwd=ROOT,
        env=env,
        capture_output=True,
        text=True,
    )
    assert check.returncode == 0, check.stderr

    policies_dir = tmp_path / "policies"
    write_pol = subprocess.run(
        [sys.executable, str(ROOT / "scripts/sync_larva.py"), "--no-overlay", "--write-policies", str(policies_dir)],
        cwd=ROOT,
        env=env,
        capture_output=True,
        text=True,
    )
    assert write_pol.returncode == 0, write_pol.stderr
    check_pol = subprocess.run(
        [sys.executable, str(ROOT / "scripts/sync_larva.py"), "--no-overlay", "--check-policies", str(policies_dir)],
        cwd=ROOT,
        env=env,
        capture_output=True,
        text=True,
    )
    assert check_pol.returncode == 0, check_pol.stderr


@pytest.mark.parametrize(
    "hosts_yaml",
    [
        "hosts: workstation-a\n",
        "hosts: []\n",
        "hosts: ['bad host!']\n",
    ],
)
def test_malformed_hosts_filter_fails_closed(tmp_path: Path, hosts_yaml: str) -> None:
    repo = _write_fixture_repo(
        tmp_path / "repo",
        agents_yaml=(
            "thinking: medium\n"
            "agents:\n"
            "  example:\n"
            "    model: fast\n"
            f"    {hosts_yaml}"
        ),
    )
    with pytest.raises(ValueError, match="Invalid hosts filter"):
        module.load_configuration(repo, None)


@pytest.mark.parametrize(
    "bad_larva_home",
    [
        "relative/larva",
        "./larva",
        "/tmp/a/../b",
        "/tmp//larva",
        "//tmp/larva",
    ],
)
def test_resolve_larva_home_rejects_relative_and_non_normalized(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, bad_larva_home: str
) -> None:
    home = tmp_path / "home"
    monkeypatch.setenv("LARVA_HOME", bad_larva_home)
    with pytest.raises(ValueError, match="LARVA_HOME"):
        module.resolve_larva_home(home)


def test_resolve_larva_home_defaults_and_accepts_normalized_absolute(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home = tmp_path / "home"
    monkeypatch.delenv("LARVA_HOME", raising=False)
    assert module.resolve_larva_home(home) == home / ".larva"
    monkeypatch.setenv("LARVA_HOME", "")
    assert module.resolve_larva_home(home) == home / ".larva"
    custom = (tmp_path / "custom-larva").resolve()
    monkeypatch.setenv("LARVA_HOME", str(custom))
    assert module.resolve_larva_home(home) == custom
    monkeypatch.setenv("LARVA_HOME", str(custom) + os.sep)
    assert module.resolve_larva_home(home) == custom


def test_externally_managed_persona_without_policy_overrides_not_mutated_by_prune(
    tmp_path: Path, isolated_larva_env: dict[str, Path]
) -> None:
    repo = _write_fixture_repo(
        tmp_path / "repo",
        agents_yaml=(
            "thinking: medium\n"
            "agents:\n"
            "  example: fast\n"
            "externally_managed_personas:\n"
            "  owner-only-ext:\n"
            "    spec_owner: external-plugin\n"
        ),
    )
    config = module.load_configuration(repo, None)
    assert config.external == frozenset({"owner-only-ext"})
    assert "owner-only-ext" not in config.active
    assert "owner-only-ext" not in config.thinking["personas"]
    assert "owner-only-ext" not in config.tools["personas"]

    larva_home = isolated_larva_env["larva_home"]
    ext_source = tmp_path / "owner-only-ext.md"
    ext_bytes = (
        "---\n"
        "description: Externally owned.\n"
        "model: provider/external\n"
        "can_spawn: false\n"
        "---\n"
        "Owned outside agent-harness.\n"
    ).encode("utf-8")
    ext_source.write_bytes(ext_bytes)

    registry = module.Registry(module._larva_command(), managed_state_path=module.managed_personas_path())
    registry.request("persona", "put", str(ext_source))
    installed_ext = larva_home / "personas" / "owner-only-ext.md"
    assert installed_ext.read_bytes() == ext_bytes

    registry.sync(config, prune=True)
    registry.check(config)
    assert installed_ext.read_bytes() == ext_bytes
    assert not (larva_home / "personas" / "owner-only-ext.json").exists()


def test_tool_policy_supports_mixed_case_mcp_names_and_rejects_nunc_wildcard_deny(tmp_path: Path, monkeypatch) -> None:
    parsed_allow = module._tool_policy({"allow": ["read", "mcp__docs__readFile"]}, "mixed-allow")
    assert parsed_allow == {"allow": ["read", "mcp__docs__readFile"]}
    parsed_deny = module._tool_policy({"deny": ["mcp__docs__writeFile", "mcp__docs__*"]}, "mixed-deny")
    assert module.pi_runtime_policy(parsed_deny) == {"deny": ["mcp__docs__writeFile", "mcp__docs__*"]}
    with pytest.raises(ValueError):
        module._tool_policy({"allow": ["mcp__docs__*"]}, "wildcard-allow")

    with pytest.raises(ValueError, match="Nunc memory"):
        module.pi_runtime_policy(module._tool_policy({"deny": ["nunc_memory_*"]}, "bad-deny"))

    with pytest.raises(ValueError, match="Invalid"):
        module._identifier("a" * 129, "persona ID")

    fake_home = tmp_path / "home"
    monkeypatch.setenv("PI_CODING_AGENT_DIR", "~/custom-pi")
    assert module.resolve_pi_dir(fake_home) == Path(os.path.abspath(fake_home / "custom-pi"))


def test_tool_policy_expose_standalone_and_combined_preserves_omission_parity(tmp_path: Path) -> None:
    standalone = module._tool_policy({"expose": ["mcp__vectl__*", "mcp__vectl__*"]}, "standalone")
    assert standalone == {"expose": ["mcp__vectl__*"]}
    assert module.pi_runtime_policy(standalone) == {"expose": ["mcp__vectl__*"]}
    assert module._capabilities(standalone) == {"filesystem": "read_write", "shell": "read_write"}

    with_deny = module._tool_policy(
        {"deny": ["write", "vectl_vectl_claim"], "expose": ["mcp__vectl__*", "mcp__docs__readFile"]},
        "with-deny",
    )
    assert module.pi_runtime_policy(with_deny) == {
        "deny": ["write", "mcp__vectl__vectl_claim"],
        "expose": ["mcp__vectl__*", "mcp__docs__readFile"],
    }

    with_allow = module._tool_policy({"allow": ["read"], "expose": ["mcp__vectl__vectl_mutate"]}, "with-allow")
    assert module.pi_runtime_policy(with_allow) == {
        "allow": ["read", "codemode", "tool_search", "nunc_memory_read", "nunc_memory_patch"],
        "expose": ["mcp__vectl__vectl_mutate"],
    }

    repo = _write_fixture_repo(
        tmp_path / "repo",
        agents_yaml=(
            "thinking: medium\n"
            "agents:\n"
            "  plain:\n"
            "    model: fast\n"
            "  exposed:\n"
            "    model: fast\n"
            "  standalone:\n"
            "    model: fast\n"
        ),
        personas={
            "plain.md": (
                "---\n"
                "description: Plain persona.\n"
                "can_spawn: false\n"
                "tools:\n"
                "  deny: [write]\n"
                "---\n"
                "Plain prompt.\n"
            ),
            "exposed.md": (
                "---\n"
                "description: Exposed persona.\n"
                "can_spawn: false\n"
                "tools:\n"
                "  deny: [write, vectl_vectl_claim]\n"
                "  expose: [mcp__vectl__*, mcp__docs__readFile]\n"
                "---\n"
                "Exposed prompt.\n"
            ),
            "standalone.md": (
                "---\n"
                "description: Standalone expose persona.\n"
                "can_spawn: false\n"
                "tools:\n"
                "  expose: [mcp__vectl__*]\n"
                "---\n"
                "Standalone prompt.\n"
            ),
        },
    )
    config = module.load_configuration(repo, None)
    assert config.active["plain"].spec["tools"] == {"allow": [], "deny": ["write"]}
    assert "expose" not in config.active["plain"].spec["tools"]
    assert config.active["exposed"].spec["tools"] == {
        "allow": [],
        "deny": ["mcp__vectl__vectl_claim", "write"],
        "expose": ["mcp__docs__readFile", "mcp__vectl__*"],
    }
    assert config.active["standalone"].spec["tools"] == {
        "allow": [],
        "deny": [],
        "expose": ["mcp__vectl__*"],
    }


def test_overlay_persona_local_supplement_and_tool_policy_merge(tmp_path: Path) -> None:
    repo = _write_fixture_repo(
        tmp_path / "repo",
        agents_yaml=(
            "thinking: medium\n"
            "agents:\n"
            "  auditor:\n"
            "    model: fast\n"
            "    variant: surface\n"
            "  writer:\n"
            "    model: fast\n"
        ),
        personas={
            "auditor.surface.md": (
                "---\n"
                "description: Read-only auditor.\n"
                "can_spawn: false\n"
                "tools:\n"
                "  deny: [write, edit]\n"
                "---\n"
                "Base auditor prompt.\n"
            ),
            "writer.md": (
                "---\n"
                "description: Writer persona.\n"
                "can_spawn: false\n"
                "tools:\n"
                "  allow: [read, write]\n"
                "---\n"
                "Base writer prompt.\n"
            ),
        },
    )
    overlay = tmp_path / "overlay"
    (overlay / "agents").mkdir(parents=True)
    (overlay / "agents.overlay.yaml").write_text(
        "agents:\n"
        "  auditor:\n"
        "    tools:\n"
        "      deny: [mcp__demo__mutate]\n"
        "      expose: [mcp__demo__read_*]\n"
    )
    (overlay / "agents/auditor.surface.local.md").write_text("## Local Supplement\n\nExtra rule.\n")

    cfg = module.load_configuration(repo, overlay)
    assert cfg.active["auditor"].spec["prompt"] == "Base auditor prompt.\n\n## Local Supplement\n\nExtra rule."
    assert cfg.active["auditor"].spec["tools"] == {
        "allow": [],
        "deny": ["edit", "mcp__demo__mutate", "write"],
        "expose": ["mcp__demo__read_*"],
    }

    # Public build ignores overlay cleanly.
    pub = module.load_configuration(repo, None)
    assert pub.active["auditor"].spec["prompt"] == "Base auditor prompt."
    assert pub.active["auditor"].spec["tools"] == {"allow": [], "deny": ["edit", "write"]}

    # Fail closed on conflicting allow + deny across base and overlay.
    (overlay / "agents.overlay.yaml").write_text("agents:\n  writer:\n    tools:\n      deny: [mcp__demo__x]\n")
    with pytest.raises(ValueError, match="combine allow and deny"):
        module.load_configuration(repo, overlay)

    # Fail closed on frontmatter in .local.md.
    (overlay / "agents.overlay.yaml").write_text("agents: {}\n")
    (overlay / "agents/auditor.surface.local.md").write_text("---\ndescription: bad\n---\nBody\n")
    with pytest.raises(ValueError, match="frontmatter"):
        module.load_configuration(repo, overlay)

    # Fail closed on orphan .local.md.
    (overlay / "agents/auditor.surface.local.md").write_text("Valid\n")
    (overlay / "agents/ghost.local.md").write_text("Orphan\n")
    with pytest.raises(ValueError, match="Orphan persona supplement"):
        module.load_configuration(repo, overlay)
    (overlay / "agents/ghost.local.md").unlink()

    # Fail closed on ambiguous full override + .local.md.
    (overlay / "agents/auditor.surface.md").write_text("---\ndescription: x\ncan_spawn: false\ntools:\n  deny: [write]\n---\nBody\n")
    with pytest.raises(ValueError, match="Ambiguous persona overlay"):
        module.load_configuration(repo, overlay)



