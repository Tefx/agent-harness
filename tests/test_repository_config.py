from __future__ import annotations

import json
import os
import re
import subprocess
from pathlib import Path

import pytest
import yaml

from pi.scripts.review_report_validator import validate_report
from pi.scripts.vectl_plan_mutation_admission import (
    _ACTIVE_READONLY_REVIEWERS,
    _RETIRED_PERSONAS,
    _RETIRED_READONLY_REVIEWERS,
)
from scripts.sync_larva import FILESYSTEM_WRITE_TOOLS


ROOT = Path(__file__).resolve().parents[1]
MODEL_ID = re.compile(r"^[a-z0-9][a-z0-9._-]*/[^\s]+$")
MODEL_NAME_IN_VARIANT = re.compile(
    r"(?:^|[-_.])(?:(?:gpt|gemini|grok|glm|claude|sonnet|opus|haiku|kimi|minimax)\d*|sol|terra|luna)(?:[-_.]|$)",
    re.IGNORECASE,
)
SPAWNING_PERSONAS = frozenset(
    {
        "general",
        "forgemaster",
        "software-architect",
        "archimedes",
        "uiux-designer",
        "vectl-orchestrator",
        "software-engineer",
        "frontend-engineer",
        "devops-engineer",
        "embedded-firmware-engineer",
        "senior-engineer",
        "principal-engineer",
    }
)
NON_SPAWNING_PERSONAS = frozenset(
    {
        "vectl-planner",
        "executor",
        "pathway-auditor",
        "structural-auditor",
        "doc-reviewer",
        "uiux-auditor",
        "integration-verifier",
        "blind-tester",
        "gate-reviewer",
    }
)
VERIFIER_REPORT_KEYS = frozenset(
    {
        "schema_version",
        "verifier_id",
        "target_ref",
        "scope",
        "authority_refs",
        "execution_status",
        "verification_outcome",
        "requirement_results",
        "evidence_refs",
        "findings",
        "warnings",
        "errors",
        "specialist_receipt",
    }
)
FENCED_CONTRACT_KEYS: dict[str, tuple[frozenset[str], ...]] = {
    "vectl-planner": (
        frozenset({"step_type", "repo_change_policy"}),
        frozenset(
            {
                "status",
                "plan_path",
                "changed_phase_ids",
                "changed_step_ids",
                "open_questions",
                "errors",
            }
        ),
    ),
    **{
        agent_id: (VERIFIER_REPORT_KEYS,)
        for agent_id in (
            "blind-tester",
            "integration-verifier",
            "structural-auditor",
            "pathway-auditor",
            "doc-reviewer",
            "uiux-auditor",
        )
    },
    "gate-reviewer": (
        frozenset(
            {
                "schema_version",
                "status",
                "reviewer",
                "target_ref",
                "review_kind",
                "review_mode",
                "phase_ids",
                "authority_refs",
                "scope",
                "requirements",
                "findings",
                "warnings",
                "evidence_refs",
            }
        ),
    ),
}


def _agent_variant_path(agent_id: str, variant: str) -> Path:
    filename = f"{agent_id}.md" if variant == "default" else f"{agent_id}.{variant}.md"
    return ROOT / "agents" / filename


def _active_agents() -> dict:
    return yaml.safe_load((ROOT / "agents.yaml").read_text())["agents"]


def _active_path(agent_id: str, config) -> Path:
    variant = config.get("variant", "default") if isinstance(config, dict) else "default"
    return _agent_variant_path(agent_id, variant)


def test_active_agents_reference_existing_models_and_variants() -> None:
    models = yaml.safe_load((ROOT / "models.yaml").read_text())
    agents = _active_agents()

    assert len(agents) == 21
    assert set(agents) == SPAWNING_PERSONAS | NON_SPAWNING_PERSONAS
    assert set(models) == {
        "default",
        "lead",
        "architect",
        "frontier",
        "coder",
        "auditor_deep",
        "auditor_graph",
        "fast",
    }
    for alias, model_id in models.items():
        assert isinstance(alias, str) and alias
        assert isinstance(model_id, str) and MODEL_ID.fullmatch(model_id), alias

    for agent_id, config in agents.items():
        if isinstance(config, str):
            model, variant = config, "default"
        else:
            model = config["model"]
            variant = config.get("variant", "default")
        assert model in models, (agent_id, model)
        assert _agent_variant_path(agent_id, variant).is_file()


def test_active_variant_names_are_model_agnostic_and_self_consistent() -> None:
    for agent_id, config in _active_agents().items():
        variant = config.get("variant", "default") if isinstance(config, dict) else "default"
        assert not MODEL_NAME_IN_VARIANT.search(variant), (agent_id, variant)

        path = _agent_variant_path(agent_id, variant)
        frontmatter = yaml.safe_load(path.read_text().split("---", 2)[1]) or {}
        if "variant" in frontmatter:
            assert frontmatter["variant"] == variant, path


def test_every_active_fenced_machine_contract_has_its_exact_root_schema() -> None:
    agents = _active_agents()
    seen: set[str] = set()

    for agent_id, config in agents.items():
        path = _active_path(agent_id, config)
        blocks = re.findall(r"```(json|yaml)\n(.*?)\n```", path.read_text(), re.DOTALL)
        if not blocks:
            continue
        assert agent_id in FENCED_CONTRACT_KEYS, path
        expected_schemas = FENCED_CONTRACT_KEYS[agent_id]
        assert len(blocks) == len(expected_schemas), path
        for (language, source), expected_keys in zip(blocks, expected_schemas, strict=True):
            value = json.loads(source) if language == "json" else yaml.safe_load(source)
            assert isinstance(value, dict), path
            assert set(value) == expected_keys, path
            if expected_keys == VERIFIER_REPORT_KEYS:
                assert value["verifier_id"] == agent_id, path
                assert validate_report(value, "verifier") == ("verifier", []), path
                assert not re.search(
                    r"echo(?:ing)?[^.\n]*,\s*(?:and\s+)?(?:ordered\s+)?`?requirement_ids`?",
                    path.read_text(),
                ), f"{path.name} instructs echoing root requirement_ids (rejected by verifier.report.v2)"
            if agent_id == "gate-reviewer":
                assert validate_report(value, "gate") == ("gate", []), path
        seen.add(agent_id)

    assert seen == set(FENCED_CONTRACT_KEYS)


def test_bounded_entropy_prompt_caps_and_dse_conservation_contracts() -> None:
    global_path = ROOT / "pi" / "AGENTS.md"
    global_text = global_path.read_text()
    assert len(global_text.encode()) <= 36000
    assert "## 1. Four Engineering Conservation Laws" in global_text
    assert "## 2. Scope, Authority, Threat Model, and Design Objections" in global_text

    cas_path = ROOT / "skills" / "contract-and-simplicity" / "SKILL.md"
    assert len(cas_path.read_text().encode()) <= 26000

    expected_skills = {
        "contract-and-simplicity",
        "dse-closure",
        "harness-rsi",
        "system-rewrite",
        "ui-craft",
    }
    skill_paths = {p.parent.name: p for p in (ROOT / "skills").glob("*/SKILL.md")}
    assert set(skill_paths) == expected_skills
    ui_craft_profiles = {p.stem for p in (ROOT / "skills" / "ui-craft" / "profiles").glob("*.md")}
    assert ui_craft_profiles == {"agentic-ax", "apple-native", "tui", "web"}

    prompt_paths = sorted((ROOT / "pi" / "prompts").glob("*.md"))
    assert {p.stem for p in prompt_paths} == {
        "cs-review",
        "delta-review",
        "explore",
        "issue-sweep",
        "plan-dispatch",
        "rsi",
        "ui-design",
        "ui-review",
    }
    for prompt_path in prompt_paths:
        text = prompt_path.read_text()
        assert text.startswith("---\n"), prompt_path
        fm = yaml.safe_load(text.split("---\n", 2)[1])
        assert isinstance(fm, dict) and isinstance(fm.get("description"), str) and fm["description"], prompt_path
        for referenced_skill in re.findall(r"~/.pi/agent/skills/([a-z0-9-]+)/SKILL\.md", text):
            assert referenced_skill in skill_paths, (prompt_path, referenced_skill)

    for agent_path in sorted((ROOT / "agents").glob("*.md")):
        agent_text = agent_path.read_text()
        fm = yaml.safe_load(agent_text.split("---\n", 2)[1])
        assert "scope" not in fm, f"{agent_path.name} carries dead frontmatter key 'scope'"
        bare_relative_skills = re.findall(r"(?<![/~A-Za-z0-9_.-])skills/([a-z0-9-]+)/SKILL\.md", agent_text)
        assert not bare_relative_skills, f"{agent_path.name} uses repo-relative skill path(s): {bare_relative_skills}"
        for referenced_skill in re.findall(r"~/.pi/agent/skills/([a-z0-9-]+)/SKILL\.md", agent_text):
            assert referenced_skill in skill_paths, (agent_path, referenced_skill)

    # Family-wide check across all global instructions, prompts, skills, and active personas:
    # retired idealized-oracle dogmas (`1-ULP`, `\forall x`) must not reappear in any active surface.
    active_agent_paths = [
        _active_path(agent_id, config) for agent_id, config in _active_agents().items()
    ]
    for surface in [global_path, *prompt_paths, *skill_paths.values(), *active_agent_paths]:
        body = surface.read_text()
        assert "1-ULP" not in body, f"Retired 1-ULP dogma found in {surface.relative_to(ROOT)}"
        assert r"\forall x" not in body, f"Retired universal quantifier dogma found in {surface.relative_to(ROOT)}"



def test_active_reviewers_cannot_spawn_and_retired_personas_stay_removed() -> None:
    agents = _active_agents()
    assert _RETIRED_PERSONAS.isdisjoint(agents)
    assert _RETIRED_READONLY_REVIEWERS <= _RETIRED_PERSONAS

    readonly_non_spawning: set[str] = set()
    for persona_id, config in agents.items():
        frontmatter = yaml.safe_load(
            _active_path(persona_id, config).read_text().split("---", 2)[1]
        )
        can_spawn = frontmatter["can_spawn"]
        if persona_id in NON_SPAWNING_PERSONAS:
            assert can_spawn is False, persona_id
        else:
            assert can_spawn is True or (
                isinstance(can_spawn, list)
                and len(can_spawn) > 0
                and all(isinstance(target, str) and target in agents for target in can_spawn)
            ), persona_id
        denied = set((frontmatter.get("tools") or {}).get("deny") or ())
        if persona_id in NON_SPAWNING_PERSONAS and FILESYSTEM_WRITE_TOOLS <= denied and persona_id != "vectl-planner":
            readonly_non_spawning.add(persona_id)

    architect_spawn = yaml.safe_load(
        _active_path("software-architect", agents["software-architect"]).read_text().split("---", 2)[1]
    )["can_spawn"]
    assert isinstance(architect_spawn, list)
    assert set(architect_spawn).isdisjoint(
        {
            "software-engineer",
            "frontend-engineer",
            "devops-engineer",
            "embedded-firmware-engineer",
            "senior-engineer",
            "principal-engineer",
            "executor",
            "software-architect",
        }
    )

    assert _ACTIVE_READONLY_REVIEWERS == readonly_non_spawning


def test_larva_model_map_profiles_are_well_formed() -> None:
    profiles = sorted((ROOT / "pi" / "larva").glob("model-map*.json"))
    assert {path.name for path in profiles} >= {"model-map.json", "model-map.openrouter.json"}

    for path in profiles:
        profile = json.loads(path.read_text())
        assert set(profile) == {"models", "prefix_rules"}, path
        assert isinstance(profile["models"], dict)
        assert isinstance(profile["prefix_rules"], list)

        for logical_id, target in profile["models"].items():
            assert MODEL_ID.fullmatch(logical_id), (path, logical_id)
            assert set(target) == {"provider", "model_id"}, (path, logical_id)
            assert all(isinstance(value, str) and value for value in target.values())

        for rule in profile["prefix_rules"]:
            assert set(rule) == {"from_prefix", "to_provider", "to_model_id_prefix"}, path
            assert isinstance(rule["from_prefix"], str) and rule["from_prefix"]
            assert isinstance(rule["to_provider"], str) and rule["to_provider"]
            assert isinstance(rule["to_model_id_prefix"], str)


def test_all_skill_frontmatters_are_valid_yaml() -> None:
    skill_paths = sorted((ROOT / "skills").glob("**/SKILL.md"))
    assert skill_paths

    for path in skill_paths:
        text = path.read_text()
        assert text.startswith("---\n"), path
        parts = text.split("---\n", 2)
        assert len(parts) >= 3, path
        data = yaml.safe_load(parts[1])
        assert isinstance(data, dict), path
        assert isinstance(data.get("name"), str) and data["name"] == path.parent.name, path
        assert isinstance(data.get("description"), str) and data["description"], path


def test_models_slots_have_compaction_and_larva_map_coverage() -> None:
    models = yaml.safe_load((ROOT / "models.yaml").read_text())
    settings = json.loads((ROOT / "pi/profile/settings.base.json").read_text())
    compaction_overrides = settings["compaction"]["modelOverrides"]
    for slot, model_id in models.items():
        assert model_id in compaction_overrides, (slot, model_id)
    for profile_name in ("model-map.json", "model-map.openrouter.json"):
        profile = json.loads((ROOT / "pi/larva" / profile_name).read_text())
        for slot, model_id in models.items():
            if not (model_id.startswith("openai/") or model_id.startswith("openrouter/")):
                if profile_name == "model-map.json":
                    continue
            matched = model_id in profile["models"] or any(
                model_id.startswith(rule["from_prefix"]) for rule in profile["prefix_rules"]
            )
            assert matched, (profile_name, slot, model_id)


# Split markers so the gate can scan its own source and commit diff.
# Operator-specific names/hosts belong in private overlays, never in public source.
PUBLIC_REDLINE = re.compile(
    b"|".join((
        re.escape(b"/" + b"Users/"),
        re.escape(b'"device' + b'Id"'),
        b"-----BEGIN " + b"[A-Z0-9 ]{0,32}PRIVATE KEY-----",
        b"\\.ts\\.net(?![A-Za-z0-9_-])",
    )),
    re.IGNORECASE,
)
UNTRACKED_PUBLIC_PATHS = ("--", ".", ":(exclude,top)private")


def _assert_no_public_leaks(root: Path) -> None:
    git = ["git", "--no-pager", "-C", str(root)]
    seen: set[bytes] = set()

    # Tracked paths must never include private/ overlay files, and both working-tree
    # bytes and staged index blobs must be clean before commit.
    tracked_entries = subprocess.check_output([*git, "ls-files", "-s", "-z"]).split(b"\0")
    staged_oids: list[tuple[bytes, bytes]] = []
    for entry in tracked_entries:
        if not entry:
            continue
        meta, name = entry.split(b"\t", 1)
        assert name != b"private" and not name.startswith(b"private/"), (
            f"Tracked private overlay path in public repository: {os.fsdecode(name)}"
        )
        seen.add(name)
        assert not PUBLIC_REDLINE.search(name), "Public redline matched a public path name"
        parts = meta.split()
        if len(parts) >= 2:
            staged_oids.append((parts[1], name))
        path = root / os.fsdecode(name)
        if not path.exists() and not path.is_symlink():
            continue
        contents = os.fsencode(os.readlink(path)) if path.is_symlink() else path.read_bytes()
        assert not PUBLIC_REDLINE.search(contents), f"Public redline matched public file: {os.fsdecode(name)}"

    for oid, name in staged_oids:
        blob = subprocess.check_output([*git, "cat-file", "-p", oid.decode("ascii")])
        assert not PUBLIC_REDLINE.search(blob), f"Public redline matched staged index blob: {os.fsdecode(name)}"

    # Scan untracked non-ignored files, ignoring only a local untracked private/ overlay.
    for name in subprocess.check_output(
        [*git, "ls-files", "-z", "--others", "--exclude-standard", *UNTRACKED_PUBLIC_PATHS]
    ).split(b"\0"):
        if not name or name in seen:
            continue
        seen.add(name)
        assert not PUBLIC_REDLINE.search(name), "Public redline matched a public path name"
        path = root / os.fsdecode(name)
        if not path.exists() and not path.is_symlink():
            continue
        contents = os.fsencode(os.readlink(path)) if path.is_symlink() else path.read_bytes()
        assert not PUBLIC_REDLINE.search(contents), f"Public redline matched public file: {os.fsdecode(name)}"

    # Reject any historical commit that ever tracked private/ in the public repo.
    private_history = subprocess.check_output([*git, "log", "--all", "--name-only", "--format=", "--", "private"])
    assert not private_history.strip(), "Public repository Git history contains tracked private/ overlay paths"

    # Read every commit message and every diff across all refs.
    # Force text diffs so binary classification cannot hide literal byte matches.
    for args in (
        ("log", "--all", "--format=fuller", "--no-notes"),
        ("log", "-p", "--all", "--full-history", "-m", "--format=", "--no-ext-diff",
         "--no-textconv", "--no-renames", "--text"),
    ):
        with subprocess.Popen([*git, *args], stdout=subprocess.PIPE) as process:
            assert process.stdout is not None
            for line in process.stdout:
                assert not PUBLIC_REDLINE.search(line), "Public redline matched Git history"
            assert process.wait() == 0


def test_public_core_zero_personal_or_host_leakage() -> None:
    _assert_no_public_leaks(ROOT)


@pytest.mark.parametrize(
    "surface",
    ["working tree", "staged index", "untracked file", "tracked private", "removed content", "commit message"],
)
def test_public_redline_rejects_each_surface_and_ignores_private_files(tmp_path, surface) -> None:
    clean_env = {
        k: v
        for k, v in os.environ.items()
        if not k.startswith("GIT_")
    }

    def git(*args: str) -> None:
        subprocess.run(["git", "-c", "user.name=Example", "-c", "user.email=ci@example.com",
                        "-c", "commit.gpgsign=false", "-c", f"core.hooksPath={tmp_path / 'no-hooks'}", *args],
                       cwd=tmp_path, env=clean_env, check=True, capture_output=True)

    git("init", "-q")
    marker = b"/" + b"uSeRs/"
    (tmp_path / ".gitignore").write_text("private/\n")
    public = tmp_path / "tracked.txt"
    private = tmp_path / "private"
    private.mkdir()
    (private / "ignored-by-gate.txt").write_bytes(marker)
    public.write_text("portable\n")
    git("add", ".")
    git("commit", "-qm", "Initial fixture")
    _assert_no_public_leaks(tmp_path)

    if surface == "commit message":
        git("commit", "-qm", marker.decode(), "--allow-empty")
    elif surface == "untracked file":
        (tmp_path / "untracked.txt").write_bytes(b"\0" + marker)
    elif surface == "staged index":
        public.write_bytes(b"\0" + marker)
        git("add", public.name)
        public.write_text("portable\n")
    elif surface == "tracked private":
        (private / "forced.txt").write_bytes(marker)
        git("add", "-f", "private/forced.txt")
    else:
        # Include a NUL so Git would normally classify the file as binary.
        public.write_bytes(b"\0" + marker)
        if surface == "removed content":
            git("add", public.name)
            git("commit", "-qm", "Intermediate change")
            git("rm", public.name)
            git("commit", "-qm", "Remove intermediate file")
    expected_match = {
        "working tree": "public file",
        "untracked file": "public file",
        "staged index": "staged index blob",
        "tracked private": "Tracked private overlay path",
        "removed content": "Git history",
        "commit message": "Git history",
    }[surface]
    with pytest.raises(AssertionError, match=expected_match):
        _assert_no_public_leaks(tmp_path)
