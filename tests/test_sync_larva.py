from __future__ import annotations

import json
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
            "frontier: provider/astra\n"
            "coder: provider/sol\n"
            "auditor_deep: provider/auditor-deep\n"
            "auditor_graph: provider/auditor-graph\n"
            "architect_design: provider/architect\n"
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


def test_baseline_six_slots_and_active_personas() -> None:
    models = yaml.safe_load((ROOT / "models.yaml").read_text())
    expected_slots = {
        "default",
        "frontier",
        "coder",
        "auditor_deep",
        "auditor_graph",
        "architect_design",
        "fast",
    }
    assert expected_slots == set(models)

    config = module.load_configuration(ROOT, None)
    assert config.active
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
        assert persona.spec["id"] == ident
        assert persona.spec["spec_version"] == "0.1.0"
        assert persona.spec["model"] == models[slot]
        assert persona.spec["prompt"]
        assert persona.spec["description"]
        assert isinstance(persona.spec["can_spawn"], bool)
        assert set(persona.spec["capabilities"]) == {"filesystem", "shell"}

    for ident in (
        "structural-auditor",
        "pathway-auditor",
        "doc-reviewer",
        "gate-reviewer",
        "integration-verifier",
        "uiux-auditor",
        "vectl-planner",
    ):
        policy = config.tools["personas"][ident]
        for tool in (*module.FILESYSTEM_WRITE_TOOLS, *module.INVAR_WRITE_TOOLS):
            assert not _permits(policy, tool), (ident, tool)

    for ident, policy in config.tools["personas"].items():
        for tool in module.NUNC_MEMORY_TOOLS:
            assert _permits(policy, tool), (ident, tool)

    for ident in ("blind-tester", "devops-engineer", "executor"):
        policy = config.tools["personas"][ident]
        assert all(_permits(policy, tool) for tool in {"bash", *module.FILESYSTEM_WRITE_TOOLS}), ident
        assert not _permits(policy, "mcp__vectl__vectl_claim"), ident
        assert not _permits(policy, "mcp__vectl__vectl_mutate"), ident
    gate = config.tools["personas"]["gate-reviewer"]
    assert all(_permits(gate, f"mcp__invar__invar_doc_{name}") for name in ("toc", "read", "read_many", "find"))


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


def test_tool_policy_invar_write_deny_and_nunc_memory_retention() -> None:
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
    assert set(module.INVAR_WRITE_TOOLS) <= set(deny_runtime["deny"])

    invar_write_deny = module.pi_runtime_policy({"deny": ["invar_invar_doc_replace"]})
    assert set(module.INVAR_WRITE_TOOLS) <= set(invar_write_deny["deny"])

    non_write_deny = module.pi_runtime_policy({"deny": ["vectl_vectl_claim", "tela_homeassistant"]})
    assert non_write_deny == {"deny": ["mcp__vectl__vectl_claim", "tela_homeassistant"]}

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
    ],
)
def test_malformed_tool_policy_fails_closed(bad_policy: dict) -> None:
    with pytest.raises(ValueError):
        module._tool_policy(bad_policy, "test")


def test_scoped_prune_deletes_only_retired_and_keeps_third_party(tmp_path: Path) -> None:
    repo = _write_fixture_repo(
        tmp_path / "repo",
        agents_yaml=(
            "thinking: medium\n"
            "agents:\n"
            "  example: fast\n"
            "externally_managed_personas:\n"
            "  turing:\n"
            "    spec_owner: external\n"
            "    thinking: low\n"
            "    tool_policy:\n"
            "      allow: [read]\n"
        ),
    )
    config = module.load_configuration(repo, None)
    spec = config.active["example"].spec

    calls: list[tuple[str, ...]] = []
    registered = {
        "example": dict(spec),
        "python-engineer": {"id": "python-engineer"},
        "turing": {"id": "turing"},
        "third-party-persona": {"id": "third-party-persona"},
    }
    variants = {"example": ("default", ["default"])}

    class FakeRegistry(module.Registry):
        def request(self, *args: str):
            calls.append(args)
            if args == ("export", "--all"):
                return list(registered.values())
            if args == ("list",):
                return [{"id": k} for k in registered]
            if args[:2] == ("variant", "list"):
                active, names = variants[args[2]]
                return {"active": active, "variants": names}
            if args[0] == "register":
                return {"id": "example"}
            if args[:2] == ("variant", "activate"):
                return {"active": args[3]}
            if args[0] == "delete":
                registered.pop(args[1], None)
                return {"deleted": args[1]}
            raise AssertionError(args)

    registry = FakeRegistry(["larva"])
    registry.sync(config, prune=True)

    assert "python-engineer" not in registered
    assert "turing" in registered
    assert "third-party-persona" in registered
    assert ("delete", "python-engineer") in calls
    assert ("delete", "third-party-persona") not in calls
    assert ("delete", "turing") not in calls


def test_register_and_activate_happen_before_inactive_variant_prune(tmp_path: Path) -> None:
    repo = _write_fixture_repo(
        tmp_path / "repo",
        agents_yaml=(
            "thinking: medium\n"
            "agents:\n"
            "  example:\n"
            "    model: fast\n"
            "    variant: next\n"
        ),
        personas={
            "example.next.md": (
                "---\n"
                "description: Updated description.\n"
                "can_spawn: true\n"
                "tools:\n"
                "  allow: [read, write]\n"
                "---\n"
                "Next prompt.\n"
            )
        },
    )
    config = module.load_configuration(repo, None)
    spec = config.active["example"].spec

    events: list[tuple[str, ...]] = []
    state = {
        "active": "legacy",
        "variants": ["legacy", "older"],
        "exported": {
            "id": "example",
            "prompt": "Old prompt.",
            "description": "Old description.",
            "model": "provider/fast",
            "spec_version": "0.1.0",
            "capabilities": {"filesystem": "read_only", "shell": "none"},
            "can_spawn": False,
        },
    }

    class FakeRegistry(module.Registry):
        def request(self, *args: str):
            if args[0] == "register":
                events.append(("register", args[2], args[3]))
                if args[3] not in state["variants"]:
                    state["variants"].append(args[3])
                state["exported"] = dict(spec)
                return {"id": "example"}
            events.append(args)
            if args == ("export", "--all"):
                return [state["exported"]]
            if args[0] == "update":
                return {"id": args[1]}
            if args[:2] == ("variant", "activate"):
                state["active"] = args[3]
                return {"active": args[3]}
            if args[:2] == ("variant", "list"):
                return {"active": state["active"], "variants": list(state["variants"])}
            if args[:2] == ("variant", "delete"):
                state["variants"].remove(args[3])
                return {"deleted": args[3]}
            if args == ("list",):
                return [{"id": "example"}]
            raise AssertionError(args)

    registry = FakeRegistry(["larva"])
    registry.sync(config, prune=True)

    register_idx = next(i for i, e in enumerate(events) if e[0] == "register")
    activate_idx = events.index(("variant", "activate", "example", "next"))
    delete_indices = [i for i, e in enumerate(events) if e[:2] == ("variant", "delete")]
    assert register_idx < activate_idx
    assert all(activate_idx < idx for idx in delete_indices)
    assert state["active"] == "next"
    assert state["variants"] == ["next"]
    assert any(e[0] == "update" and "--set" in e for e in events[:register_idx])


def test_failed_activation_aborts_before_variant_delete(tmp_path: Path) -> None:
    repo = _write_fixture_repo(tmp_path / "repo")
    config = module.load_configuration(repo, None)
    deleted: list[str] = []

    class FakeRegistry(module.Registry):
        def request(self, *args: str):
            if args == ("export", "--all"):
                return []
            if args[0] == "register":
                return {"id": "example"}
            if args[:2] == ("variant", "activate"):
                return {"active": "stale"}
            if args[:2] == ("variant", "list"):
                return {"active": "stale", "variants": ["stale", "default"]}
            if args[:2] == ("variant", "delete"):
                deleted.append(args[3])
                return {}
            raise AssertionError(args)

    with pytest.raises(RuntimeError, match="did not activate"):
        FakeRegistry(["larva"]).sync(config, prune=True)
    assert deleted == []


def test_registry_check_detects_spec_drift_inactive_variants_and_retired_ids(tmp_path: Path) -> None:
    config = module.load_configuration(_write_fixture_repo(tmp_path / "repo"), None)
    desired = config.active["example"].spec
    specs = {"example": desired.copy(), "third-party": {"id": "third-party"}}
    variants = ["default"]

    class FakeRegistry(module.Registry):
        def request(self, *args: str):
            if args == ("list",):
                return [{"id": ident} for ident in specs]
            if args == ("export", "--all"):
                return list(specs.values())
            if args == ("variant", "list", "example"):
                return {"active": "default", "variants": variants}
            raise AssertionError(args)

    registry = FakeRegistry(["larva"])
    registry.check(config)
    specs["python-engineer"] = {"id": "python-engineer"}
    specs["example"]["model"] = "provider/stale"
    variants.append("inactive")
    with pytest.raises(RuntimeError) as error:
        registry.check(config)
    assert set(str(error.value).splitlines()[1:]) == {
        "retired persona: python-engineer", "example: model differs", "example: registry variants differ",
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
    local_bin.write_text("#!/bin/sh\nexit 0\n")
    local_bin.chmod(0o755)
    monkeypatch.setattr(module.Path, "home", lambda: fake_home)
    assert module._larva_command() == [str(local_bin)]

    local_bin.unlink()
    monkeypatch.setattr(module.shutil, "which", lambda _name: None)
    assert module._larva_command() == ["uvx", "--from", "larva>=0.8.12", "larva"]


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
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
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
    assert cfg_a.active["liaison"].spec["capabilities"] == {"filesystem": "none", "shell": "none"}
    assert "codemode" not in cfg_a.tools["personas"]["liaison"]["allow"]

    cfg_b = module.load_configuration(repo, overlay, host_id="workstation-b")
    assert set(cfg_b.active) == {"example"}
    assert cfg_b.excluded == frozenset({"liaison"})
    assert "liaison" not in cfg_b.thinking["personas"]
    assert "liaison" not in cfg_b.tools["personas"]

    cfg_none = module.load_configuration(repo, overlay)
    assert cfg_none.excluded == frozenset({"liaison"})

    # Cold-start --check and --prune catch host-excluded persona even before managed ledger exists
    ledger = tmp_path / "larva/.managed-personas.json"
    registered = {
        "example": dict(cfg_b.active["example"].spec),
        "liaison": dict(cfg_a.active["liaison"].spec),
        "third-party": {"id": "third-party"},
    }
    variants = {"example": ("default", ["default"]), "liaison": ("default", ["default"])}

    class FakeRegistry(module.Registry):
        def request(self, *args: str):
            if args == ("list",):
                return [{"id": k} for k in registered]
            if args == ("export", "--all"):
                return list(registered.values())
            if args[:2] == ("variant", "list"):
                active, names = variants[args[2]]
                return {"active": active, "variants": names}
            if args[0] == "register":
                return {"id": "ok"}
            if args[:2] == ("variant", "activate"):
                return {"active": args[3]}
            if args[0] == "delete":
                registered.pop(args[1], None)
                return {"deleted": args[1]}
            raise AssertionError(args)

    reg = FakeRegistry(["larva"], managed_state_path=ledger)
    with pytest.raises(RuntimeError, match="retired persona: liaison"):
        reg.check(cfg_b)

    reg.sync(cfg_b, prune=True)
    assert "liaison" not in registered
    assert "third-party" in registered
    assert json.loads(ledger.read_text())["personas"] == ["example"]

    # Syncing with overlay active records liaison in ledger; removing overlay later prunes liaison cleanly
    registered["liaison"] = dict(cfg_a.active["liaison"].spec)
    reg.sync(cfg_a, prune=True)
    assert json.loads(ledger.read_text())["personas"] == ["example", "liaison"]

    cfg_core = module.load_configuration(repo, None)
    assert cfg_core.excluded == frozenset()
    with pytest.raises(RuntimeError, match="retired persona: liaison"):
        reg.check(cfg_core)
    reg.sync(cfg_core, prune=True)
    assert "liaison" not in registered
    assert "third-party" in registered
    assert json.loads(ledger.read_text())["personas"] == ["example"]

    # resolve_host_id precedence and fail-closed validation
    pi_dir = tmp_path / "pi"
    pi_dir.mkdir()
    monkeypatch.delenv("HARNESS_HOST_ID", raising=False)
    assert module.resolve_host_id(pi_dir) is None
    (pi_dir / ".host-id").write_text("workstation-a\n")
    assert module.resolve_host_id(pi_dir) == "workstation-a"
    monkeypatch.setenv("HARNESS_HOST_ID", "workstation-b")
    assert module.resolve_host_id(pi_dir) == "workstation-b"
    monkeypatch.setenv("HARNESS_HOST_ID", "bad host id!")
    with pytest.raises(ValueError, match="Invalid HARNESS_HOST_ID"):
        module.resolve_host_id(pi_dir)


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

