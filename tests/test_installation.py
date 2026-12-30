from __future__ import annotations

import hashlib
import json
import os
import stat
import subprocess
import sys
from pathlib import Path

def put(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data))


def get(path: Path) -> dict:
    return json.loads(path.read_text())


def run(root: Path, env: dict, script: str, *args: str, ok: bool = True) -> subprocess.CompletedProcess:
    result = subprocess.run([sys.executable, str(root / "scripts" / script), *args],
                            env=env, capture_output=True, text=True, timeout=10)
    assert (result.returncode == 0) == ok, result.stdout + result.stderr
    return result


def test_overlay_install_then_public_reconciles_only_managed_assets(isolated_harness) -> None:
    root, home, pi, env = isolated_harness
    overlay = root / "private"
    put(overlay / "pi/settings.overlay.json", {"packages": ["npm:pi-larva@^0.13.1", "~/local-plugin"],
                                               "nunc": {"_replace": True, "extra": True},
                                               "theme": {"_delete": True}, "defaultProvider": "example"})
    (overlay / "AGENTS.local.md").write_text("\nLocal guidance.\n")
    put(overlay / "mcp/servers.overlay.json", {"mcpServers": {
        "gateway": {"command": "gateway", "args": ["--config", "${PI_DIR}/gateway.yaml"],
                    "env": {"PREFIX": "${HOME}/prefix", "TOKEN": "${FIXTURE_TOKEN}"},
                    "toolExposure": {"read_*": "direct"}},
        "vectl": {"env": {"VECTL_PLAN_ADMISSION_TIMEOUT_SECONDS": "99", "CUSTOM": "preserved"}},
    }})
    hook = overlay / "scripts/post_install.py"
    hook.parent.mkdir()
    hook.write_text('from pathlib import Path\nimport sys\n'
                    'with (Path.home() / "hook-runs").open("a") as receipt:\n'
                    '    receipt.write(sys.argv[1] + "\\n")\n')
    put(overlay / "pi/trust.seed.json", {"~/projects": True, "~/new-project": True})
    for parent, file in (("skills/private-skill", "SKILL.md"), ("pi/extensions", "private.ts")):
        path = overlay / parent / file
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("fixture")
    (overlay / "models.overlay.yaml").write_text("fast: example/fast\n")
    (overlay / "agents.overlay.yaml").write_text("agents: {general: {thinking: low}}\n")
    legacy = home / "old-settings.json"
    host_state = {"hostIdentity": "fixture-host", "packages": ["/stale/development-package"]}
    put(legacy, host_state)
    pi.mkdir()
    (pi / "settings.json").symlink_to(legacy)
    adapter = pi / "scripts/vectl_plan_mutation_admission.py"
    adapter.parent.mkdir()
    old_adapter = home / "legacy-adapter"
    old_adapter.write_bytes(b"legacy content")
    old_adapter.chmod(0o755)
    adapter.symlink_to(old_adapter)
    put(pi / "trust.json", {str(home / "projects"): False, "/custom": True})
    put(pi / "mcp.json", {"mcpServers": {"vectl": {"command": "retired"}, "local": {"command": "local"}}})
    put(pi / "mcp-adapter.json", {"mcp-servers": {"old-custom": {"command": "legacy-custom"}}})
    skills = pi / "skills"
    skills.mkdir()
    (skills / "file-owned-by-user").write_text("content")
    (skills / "third-party").symlink_to(home / ".agents/skills/third-party")
    (skills / "legacy-link").symlink_to(root / "discontinued")
    prompts = pi / "prompts"
    prompts.mkdir()
    (prompts / "arch-design.md").symlink_to(root / "pi/prompts/arch-design.md")
    (prompts / "dse.md").symlink_to(root / "pi/prompts/dse.md")
    env["FIXTURE_TOKEN"] = "fixture-secret"
    onboarding_seed = home / "onboarding.json"
    put(onboarding_seed, {"fixture": True})
    (pi / "mcp-onboarding.json").symlink_to(onboarding_seed)

    run(root, env, "build.py", "--overlay", str(overlay), "--install")
    build = root / ".build/pi"
    assert not (pi / "mcp-onboarding.json").is_symlink()
    assert get(pi / "mcp-onboarding.json") == {"fixture": True}
    for target in (build, pi):
        assert stat.S_IMODE((target / "AGENTS.md").stat().st_mode) == 0o644
        assert stat.S_IMODE((target / "models.json").stat().st_mode) == 0o600
        assert stat.S_IMODE((target / "mcp.json").stat().st_mode) == 0o600
    assert stat.S_IMODE((build / "settings.base.merged.json").stat().st_mode) == 0o600
    for name in ("settings.json", "trust.json", "mcp-onboarding.json", ".harness-managed.json"):
        assert stat.S_IMODE((pi / name).stat().st_mode) == 0o600
    for path in (build / "larva").glob("*.json"):
        assert stat.S_IMODE(path.stat().st_mode) == 0o644
        assert stat.S_IMODE((home / ".larva" / path.name).stat().st_mode) == 0o644
    assert (build / "AGENTS.md").read_text().endswith("\n\nLocal guidance.\n")
    assert get(build / "larva/config.json")["default_persona"] == "general"
    assert get(build / "larva/model-map.codex.json") == get(build / "larva/model-map.json")
    assert get(legacy) == host_state and not (pi / "settings.json").is_symlink()
    settings = get(pi / "settings.json")
    assert settings["hostIdentity"] == "fixture-host"
    assert settings["nunc"] == {"extra": True} and "theme" not in settings
    assert settings["packages"] == ["npm:pi-larva@^0.13.1", "npm:pi-nunc@^0.7.3", str(home / "local-plugin")]
    assert get(pi / "trust.json") == {str(home / "projects"): False, str(home / "new-project"): True, "/custom": True}
    servers = get(pi / "mcp.json")["mcpServers"]
    assert set(servers) == {"local", "old-custom", "gateway", "vectl"}
    assert servers["gateway"]["args"][-1] == str(pi / "gateway.yaml")
    assert servers["gateway"]["env"] == {"PREFIX": str(home / "prefix"), "TOKEN": "fixture-secret"}
    assert get(build / "mcp.json")["mcpServers"]["gateway"]["env"]["TOKEN"] == "${FIXTURE_TOKEN}"
    assert not adapter.is_symlink() and old_adapter.read_bytes() == b"legacy content"
    vectl_env = servers["vectl"]["env"]
    assert vectl_env["CUSTOM"] == "preserved"
    assert vectl_env["VECTL_PLAN_ADMISSION_EXECUTABLE"] == str(adapter)
    assert vectl_env["VECTL_PLAN_ADMISSION_EXECUTABLE_SHA256"] == "sha256:" + hashlib.sha256(adapter.read_bytes()).hexdigest()
    assert vectl_env["VECTL_PLAN_ADMISSION_TIMEOUT_SECONDS"] == "30"
    inode = adapter.stat().st_ino
    assert (pi / "extensions/private.ts").is_symlink()
    assert (home / "hook-runs").read_text().splitlines() == [str(pi)]
    assert not (skills / "legacy-link").is_symlink()
    assert not (prompts / "arch-design.md").is_symlink()
    assert not (prompts / "dse.md").is_symlink()
    assert (prompts / "explore.md").is_symlink()

    run(root, {**env, "HARNESS_OVERLAY_DIR": str(overlay)}, "build.py", "--no-overlay", "--install")
    assert adapter.stat().st_ino == inode
    assert set(get(pi / "mcp.json")["mcpServers"]) == {"local", "old-custom", "vectl"}
    assert "defaultProvider" not in get(pi / "settings.json")
    assert not (pi / "extensions/private.ts").is_symlink()
    assert (home / "hook-runs").read_text().splitlines() == [str(pi)]
    assert (skills / "third-party").is_symlink() and (skills / "file-owned-by-user").is_file()


def test_overlay_legacy_names_apply_only_without_a_manifest(isolated_harness) -> None:
    root, home, pi, env = isolated_harness
    overlay = root / "private"
    put(overlay / "pi/legacy-managed.json", {
        "skills": ["old-skill"], "extensions": ["old.ts"],
        "mcp_servers": ["old-server"],
    })
    legacy = home / "dotfiles/old-harness"
    old_links = {
        pi / "skills/old-skill": legacy / "skills/old-skill",
        pi / "extensions/old.ts": legacy / "pi/extensions/old.ts",
    }
    core_link = pi / "skills/dse-closure"
    for link, target in {**old_links, core_link: legacy / "skills/dse-closure"}.items():
        link.parent.mkdir(parents=True, exist_ok=True)
        link.symlink_to(target)
    mcp = pi / "mcp.json"
    put(mcp, {"mcpServers": {"old-server": {"command": "local"}, "vectl": {"command": "retired"}}})
    manifest = pi / ".harness-managed.json"

    run(root, env, "build.py", "--no-overlay", "--install")
    assert core_link.resolve() == root / "skills/dse-closure"
    assert all(link.readlink() == target for link, target in old_links.items())
    assert set(get(mcp)["mcpServers"]) == {"old-server", "vectl"}

    run(root, env, "build.py", "--overlay", str(overlay), "--install")
    assert all(link.readlink() == target for link, target in old_links.items())
    assert "old-server" in get(mcp)["mcpServers"]

    manifest.unlink()
    run(root, env, "build.py", "--overlay", str(overlay), "--install")
    assert not (pi / "skills/old-skill").is_symlink()
    assert not (pi / "extensions/old.ts").is_symlink()
    assert set(get(mcp)["mcpServers"]) == {"vectl"}


def test_public_install_does_not_reconcile_private_host_assets(isolated_harness) -> None:
    root, home, pi, env = isolated_harness
    host_tool, remote = home / ".config/host-tool", home / ".pi/remote"
    run(root, env, "build.py", "--no-overlay", "--install")
    assert not host_tool.exists() and not remote.exists()
    locations = {host_tool / "layout.json": root / "private/pi/host-tool/layout.json",
                 remote / "config.json": root / "private/pi/remote/config.json"}
    for link, target in locations.items():
        link.parent.mkdir(parents=True)
        link.symlink_to(target)
    config = pi / "custom-gateway.yaml"
    config.write_text("servers: {}\n")
    manifest = pi / ".harness-managed.json"
    put(manifest, {**get(manifest), "host_tool": {"layout.json": str(locations[host_tool / "layout.json"])},
                   "remote": {"config.json": str(locations[remote / "config.json"])},
                   "custom_gateway_sha256": hashlib.sha256(config.read_bytes()).hexdigest()})

    run(root, env, "build.py", "--no-overlay", "--install")
    assert not (pi / "cache/latex-render-deps").exists()
    assert config.read_text() == "servers: {}\n"
    assert all(link.readlink() == target for link, target in locations.items())


def test_manifest_preserves_in_repo_user_symlinks_and_cleans_exact_stale_links(isolated_harness) -> None:
    root, _, pi, env = isolated_harness
    overlay = root / "private"
    sources = overlay / "pi/extensions"
    sources.mkdir(parents=True)
    stale = sources / "remove.ts"
    stale.write_text("overlay source")
    run(root, env, "build.py", "--overlay", str(overlay), "--install")
    installed = pi / "extensions"
    active = installed / "reminder.ts"
    user_target = root / "pi/profile/settings.base.json"
    active.unlink()
    active.symlink_to(user_target)
    (installed / "extra.ts").symlink_to(user_target)

    run(root, env, "build.py", "--no-overlay", "--install")
    assert active.readlink() == (installed / "extra.ts").readlink() == user_target
    assert not (installed / stale.name).is_symlink()
    assert active.name not in get(pi / ".harness-managed.json")["extensions"]


def test_resolution_fails_closed_before_output(isolated_harness) -> None:
    root, home, _, env = isolated_harness
    bad = str(home / "does-not-exist")
    for script, mode in (("build.py", []), ("sync_larva.py", ["--write-policies", str(home / "out")])):
        assert "Overlay directory does not exist" in run(root, env, script, "--overlay", bad, *mode, ok=False).stderr
        assert "Overlay directory does not exist" in run(root, {**env, "HARNESS_OVERLAY_DIR": bad}, script, *mode, ok=False).stderr
    assert not (root / ".build").exists() and not (home / "out").exists()
    (root / "private/.git").mkdir(parents=True)
    run(root, env, "build.py")
    assert (root / ".build/pi/AGENTS.md").read_bytes() == (root / "pi/AGENTS.md").read_bytes()
    (root / "private/AGENTS.local.md").write_text("Detected overlay\n")
    run(root, env, "build.py")
    assert (root / ".build/pi/AGENTS.md").read_text().endswith("Detected overlay\n")


def test_native_models_merge_entries_by_id(isolated_harness) -> None:
    root, home, _, env = isolated_harness
    overlay = home / "overlay"
    source = root / "pi/profile/models.base.json"
    put(source, {"providers": {"example": {"baseUrl": "https://example.test", "models": [
        {"id": "a", "name": "A", "maxTokens": 10}, {"id": "b", "name": "B"},
    ]}}})
    put(overlay / "pi/models.overlay.json", {"providers": {"example": {"models": [
        {"id": "a", "maxTokens": 20}, {"id": "b", "_delete": True}, {"id": "c", "name": "C"},
    ]}}})
    run(root, env, "build.py", "--overlay", str(overlay))
    assert get(root / ".build/pi/models.json")["providers"]["example"] == {
        "baseUrl": "https://example.test", "models": [{"id": "a", "name": "A", "maxTokens": 20},
                                                     {"id": "c", "name": "C"}],
    }


def test_install_updates_outdated_npm_package_and_prunes_only_dead_children(isolated_harness) -> None:
    root, home, pi, env = isolated_harness
    bin_dir = home / "bin"
    bin_dir.mkdir()
    fake_pi = bin_dir / "pi"
    fake_pi.write_text('#!/bin/sh\nprintf "%s\\n" "$@" >> "$HOME/update-log"\n')
    fake_pi.chmod(0o755)
    env.update(PATH=str(bin_dir), PI_OFFLINE="0")
    modules = pi / "npm/node_modules"
    put(modules / "pi-larva/package.json", {"version": "0.8.9"})
    put(modules / "pi-nunc/package.json", {"version": "0.7.3"})

    runtime = home / ".pi/larva/runtime"
    with subprocess.Popen([sys.executable, "-c", "pass"], env=env) as child:
        dead = runtime / f"child-{child.pid}-exited"
    live = runtime / f"child-{os.getpid()}-active"
    malformed = runtime / "child-not-a-pid-unchanged"
    for path in (dead, live, malformed):
        path.mkdir(parents=True)
    symlink = runtime / f"child-{child.pid}-link"
    symlink.symlink_to(live)

    run(root, env, "build.py", "--no-overlay", "--install")
    assert (home / "update-log").read_text().splitlines() == ["update", "--extensions"]
    assert not dead.exists() and live.is_dir() and malformed.is_dir() and symlink.is_symlink()
    put(modules / "pi-larva/package.json", {"version": "0.13.1"})
    put(modules / "pi-nunc/package.json", {"version": "0.7.2"})
    run(root, env, "build.py", "--no-overlay", "--install")
    assert (home / "update-log").read_text().splitlines() == ["update", "--extensions"] * 2
    put(modules / "pi-nunc/package.json", {"version": "0.7.3"})
    run(root, env, "build.py", "--no-overlay", "--install")
    assert (home / "update-log").read_text().splitlines() == ["update", "--extensions"] * 2


def test_install_reconciles_host_scoped_skills_and_mcp_servers_across_hosts(isolated_harness) -> None:
    root, home, pi, env = isolated_harness
    overlay = home / "overlay"
    put(overlay / "mcp/servers.overlay.json", {"mcpServers": {
        "common-mcp": {"url": "https://common.example.test/mcp"},
        "lab-mcp": {"url": "https://lab.example.test/mcp"},
    }})
    for skill in ("common-skill", "home-skill"):
        s = overlay / "skills" / skill / "SKILL.md"
        s.parent.mkdir(parents=True, exist_ok=True)
        s.write_text(f"---\nname: {skill}\ndescription: {skill}\n---\n")
    (overlay / "hosts.yaml").write_text(
        "hosts:\n"
        "  host-lab: {ssh: local}\n"
        "  host-work: {ssh: work.example.test}\n"
        "asset_hosts:\n"
        "  mcp_servers:\n"
        "    lab-mcp: [host-lab]\n"
        "  skills:\n"
        "    home-skill: [host-lab]\n"
    )

    pi.mkdir(parents=True, exist_ok=True)
    (pi / ".host-id").write_text("host-lab\n")
    run(root, env, "build.py", "--overlay", str(overlay), "--install")
    assert {"vectl", "common-mcp", "lab-mcp"} <= set(get(pi / "mcp.json")["mcpServers"])
    assert (pi / "skills/common-skill").is_symlink()
    assert (pi / "skills/home-skill").is_symlink()

    # Switching host identity prunes excluded managed MCP server and unlinks excluded skill
    (pi / ".host-id").write_text("host-work\n")
    run(root, env, "build.py", "--overlay", str(overlay), "--install")
    assert "common-mcp" in get(pi / "mcp.json")["mcpServers"]
    assert "lab-mcp" not in get(pi / "mcp.json")["mcpServers"]
    assert (pi / "skills/common-skill").is_symlink()
    assert not (pi / "skills/home-skill").exists() and not (pi / "skills/home-skill").is_symlink()


def test_install_sh_help_and_linked_worktree_guard(tmp_path: Path) -> None:
    repo_root = Path(__file__).resolve().parents[1]
    help_res = subprocess.run(
        ["bash", str(repo_root / "install.sh"), "--help"],
        capture_output=True, text=True, check=True, timeout=10,
    )
    assert "Usage: install.sh [--overlay DIR | --no-overlay]" in help_res.stdout

    bad_flag = subprocess.run(
        ["bash", str(repo_root / "install.sh"), "--unknown-flag"],
        capture_output=True, text=True, timeout=10,
    )
    assert bad_flag.returncode == 2

    # Linked git worktrees must be rejected before mutating HOME / PI_CODING_AGENT_DIR
    origin = tmp_path / "origin-repo"
    linked = tmp_path / "linked-worktree"
    git_env = {**os.environ, "HOME": str(tmp_path)}
    subprocess.run(["git", "init", "-q", str(origin)], env=git_env, check=True, timeout=10)
    (origin / "install.sh").write_bytes((repo_root / "install.sh").read_bytes())
    (origin / "install.sh").chmod(0o755)
    subprocess.run(["git", "-C", str(origin), "add", "install.sh"], env=git_env, check=True, timeout=10)
    subprocess.run(
        ["git", "-C", str(origin), "-c", "user.name=Test", "-c", "user.email=test@example.com",
         "-c", "commit.gpgsign=false", "commit", "-qm", "init"],
        env=git_env, check=True, timeout=10,
    )
    subprocess.run(["git", "-C", str(origin), "worktree", "add", "-q", "-b", "wt", str(linked)],
                   env=git_env, check=True, timeout=10)
    wt_res = subprocess.run(
        ["bash", str(linked / "install.sh"), "--no-overlay"],
        env=git_env, capture_output=True, text=True, timeout=10,
    )
    assert wt_res.returncode == 1
    assert "durable standalone checkout" in wt_res.stderr


def test_first_install_backs_up_differing_models_json_once(isolated_harness) -> None:
    root, home, pi, env = isolated_harness
    pi.mkdir(parents=True)
    custom_models = json.dumps({"providers": {"custom": {"baseUrl": "https://api.example.test", "apiKey": "secret"}}})
    models_path = pi / "models.json"
    models_path.write_text(custom_models, encoding="utf-8")

    run(root, env, "build.py", "--no-overlay", "--install")
    backups = sorted(pi.glob("models.json.bak.*"))
    assert len(backups) == 1
    assert backups[0].read_text(encoding="utf-8") == custom_models
    assert stat.S_IMODE(backups[0].lstat().st_mode) == 0o600
    assert stat.S_IMODE(models_path.lstat().st_mode) == 0o600
    assert models_path.read_bytes() == (root / ".build/pi/models.json").read_bytes()

    # Subsequent install with existing manifest must not create another backup.
    run(root, env, "build.py", "--no-overlay", "--install")
    assert sorted(pi.glob("models.json.bak.*")) == backups

    # First-install re-run with byte-identical models.json skips redundant backup.
    (pi / ".harness-managed.json").unlink()
    run(root, env, "build.py", "--no-overlay", "--install")
    assert sorted(pi.glob("models.json.bak.*")) == backups

    # First-install with symlinked differing models.json backs up bytes without mutating target.
    external = home / "external-models.json"
    external.write_text('{"providers":{"linked":{}}}\n', encoding="utf-8")
    (pi / ".harness-managed.json").unlink()
    models_path.unlink()
    models_path.symlink_to(external)
    run(root, env, "build.py", "--no-overlay", "--install")
    backups_after = sorted(pi.glob("models.json.bak.*"))
    assert len(backups_after) == 2
    assert not models_path.is_symlink()
    assert external.read_text(encoding="utf-8") == '{"providers":{"linked":{}}}\n'
    assert any(b.read_text(encoding="utf-8") == '{"providers":{"linked":{}}}\n' for b in backups_after)


def test_overlay_supplements_and_scripts_install_decoupled_from_build_only_and_reconcile_back(isolated_harness) -> None:
    root, home, pi, env = isolated_harness
    overlay = home / "supp-overlay"
    (overlay / "skills/ui-craft").mkdir(parents=True)
    (overlay / "skills/ui-craft/SKILL.local.md").write_text("## Local Visual Section\n\nOverlay body.\n")
    (overlay / "pi/prompts").mkdir(parents=True)
    (overlay / "pi/prompts/ui-review.local.md").write_text("## Local Review Addendum\n\nOverlay note.\n")
    (overlay / "pi/scripts").mkdir(parents=True)
    (overlay / "pi/scripts/ui_verify.extra.mjs").write_text("export function prepare() { return null; }\n")

    run(root, env, "build.py", "--overlay", str(overlay), "--install")
    assert (pi / "skills/ui-craft").is_symlink()
    assert (pi / "skills/ui-craft").resolve() == (pi / ".rendered/skills/ui-craft").resolve()
    assert (pi / "skills/ui-craft/SKILL.md").read_text().endswith("## Local Visual Section\n\nOverlay body.\n")
    assert (pi / "skills/ui-craft/profiles/web.md").is_file()
    assert (pi / "prompts/ui-review.md").is_symlink()
    assert (pi / "prompts/ui-review.md").resolve() == (pi / ".rendered/prompts/ui-review.md").resolve()
    assert (pi / "prompts/ui-review.md").read_text().endswith("## Local Review Addendum\n\nOverlay note.\n")
    extra_script = pi / "scripts/ui_verify.extra.mjs"
    assert extra_script.is_file() and not extra_script.is_symlink()
    assert stat.S_IMODE(extra_script.stat().st_mode) == 0o755

    # A build-only --no-overlay run MUST NOT disturb live installed .rendered targets or symlinks.
    run(root, env, "build.py", "--no-overlay")
    assert (pi / "skills/ui-craft/SKILL.md").is_file()
    assert (pi / "skills/ui-craft/SKILL.md").read_text().endswith("## Local Visual Section\n\nOverlay body.\n")
    assert (pi / "prompts/ui-review.md").read_text().endswith("## Local Review Addendum\n\nOverlay note.\n")

    # Switching back to --no-overlay --install restores public links and removes .rendered and overlay scripts.
    run(root, env, "build.py", "--no-overlay", "--install")
    assert (pi / "skills/ui-craft").resolve() == (root / "skills/ui-craft").resolve()
    assert (pi / "prompts/ui-review.md").resolve() == (root / "pi/prompts/ui-review.md").resolve()
    assert not (pi / ".rendered").exists()
    assert not extra_script.exists()


