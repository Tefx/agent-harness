#!/usr/bin/env python3
"""Build Pi artifacts from the Public Core and an optional private overlay."""
from __future__ import annotations

import argparse
import copy
from fnmatch import fnmatchcase
import hashlib
import json
import os
import re
import secrets
import shutil
import stat
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

import yaml

if not __package__:
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from scripts.sync_larva import (
    HOST_ID, ROOT, _atomic_replace_file, add_overlay_flags, host_matches, json_bytes,
    load_configuration, merge_mappings, parse_hosts_filter, resolve_host_id,
    resolve_larva_home, resolve_overlay, resolve_pi_dir,
)

SETTINGS_UNION = frozenset({"packages", "enabledModels"})
SETTINGS_ORDERED_UNION = frozenset({"defaultTools"})
LARVA_UNION = frozenset({"extension_sources", "prefix_rules"})
ADAPTER = "vectl_plan_mutation_admission.py"
LARVA_CONFIGS = ("config", "model-map", "model-map.openrouter")
LEGACY_MANAGED = {
    "skills": ["contract-and-simplicity", "dse-closure", "plan-retro-audit"],
    "extensions": ["conversation-md-export", "provider-resilience", "reminder.ts", "required-skill-router"],
    "prompts": ["arch-design.md", "dse.md"],
    "mcp_servers": ["vectl"],
}
TEMPLATE_VAR = re.compile(r"\$\{(HOME|OVERLAY_DIR|PI_DIR)\}")
ENV_REF = re.compile(r"\$\{([A-Za-z_][A-Za-z0-9_]*)\}")
NPM_PACKAGE = re.compile(r"npm:((?:@[A-Za-z0-9._-]+/)?[A-Za-z0-9][A-Za-z0-9._-]*)(?:@(.+))?")
SEMVER = re.compile(r"([0-9]+)\.([0-9]+)\.([0-9]+)(?:-([\w.-]+))?(?:\+[\w.-]+)?", re.ASCII)
CHILD_RUNTIME = re.compile(r"child-([1-9][0-9]*)-.*")


def _object(value: Any, label: str) -> dict:
    if not isinstance(value, dict):
        raise ValueError(f"{label} must contain an object")
    return value


def read_json(path: Path, *, optional: bool = False) -> dict:
    try:
        text = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        if not optional:
            raise
        return {}
    return _object(json.loads(text), str(path))


def _write_json(path: Path, value: dict, mode: int = 0o600) -> None:
    _atomic_replace_file(path, json_bytes(value), mode)


def _read_overlay(overlay: Path | None, relpath: str) -> dict:
    return read_json(overlay / relpath, optional=True) if overlay is not None else {}


def _home_path(value: str, home: Path) -> str:
    return str(home / value[2:]) if value.startswith("~/") else value


def _package_paths(config: dict, home: Path) -> dict:
    if "packages" not in config:
        return config
    packages = config["packages"]
    if not isinstance(packages, list):
        raise ValueError("settings packages must be an array")
    result = []
    for package in packages:
        if isinstance(package, str):
            item = _home_path(package, home)
        elif isinstance(package, dict) and isinstance(package.get("source"), str):
            item = {**package, "source": _home_path(package["source"], home)}
        else:
            raise ValueError("settings packages entries require a source string")
        if item not in result:
            result.append(item)
    return {**config, "packages": result}


def _filter_settings_packages(
    settings: dict,
    policy_packages: dict[str, list[str]],
    home: Path,
    host_id: str | None,
) -> dict:
    if not policy_packages or "packages" not in settings:
        return settings
    packages = settings["packages"]
    if not isinstance(packages, list):
        raise ValueError("settings packages must be an array")
    expanded_gates = {_home_path(key, home): allowed for key, allowed in policy_packages.items()}
    filtered = []
    for item in packages:
        spec = item if isinstance(item, str) else item["source"]
        allowed = policy_packages.get(spec)
        if allowed is None:
            allowed = expanded_gates.get(spec)
        if host_matches(allowed, host_id):
            filtered.append(item)
    return {**settings, "packages": filtered}


def _expand_paths(value: Any, home: Path, overlay: Path | None, pi_dir: Path) -> Any:
    if isinstance(value, str):
        tokens = {"HOME": str(home), "OVERLAY_DIR": str(overlay) if overlay else None, "PI_DIR": str(pi_dir)}

        def substitute(match: re.Match[str]) -> str:
            replacement = tokens[match[1]]
            if replacement is None:
                raise ValueError("${OVERLAY_DIR} requires an active overlay")
            return replacement

        return TEMPLATE_VAR.sub(substitute, value)
    if isinstance(value, list):
        return [_expand_paths(item, home, overlay, pi_dir) for item in value]
    if isinstance(value, dict):
        return {key: _expand_paths(item, home, overlay, pi_dir) for key, item in value.items()}
    return value


def convert_mcp_servers_to_pi(servers: dict) -> dict:
    """Convert portable server fields without assuming any server's tool names."""
    result = {}
    for name, raw in servers.items():
        server = copy.deepcopy(_object(raw, f"MCP server {name}"))
        transport = server.pop("type", None)
        if transport not in (None, "stdio", "http", "streamable-http"):
            raise ValueError(f"Unsupported MCP transport for {name}: {transport!r}")
        if not isinstance(server.get("command") or server.get("url"), str):
            raise ValueError(f"MCP server {name} requires a command or URL")
        if "args" in server and (not isinstance(server["args"], list) or
                                 not all(isinstance(arg, str) for arg in server["args"])):
            raise ValueError(f"MCP server {name} args must be strings")
        for section in ("env", "headers"):
            if section in server and any(not isinstance(value, str) for value in
                                         _object(server[section], f"{name}.{section}").values()):
                raise ValueError(f"MCP server {name} {section} values must be strings")
        direct = server.pop("directTools", None)
        server.setdefault("exposure", "direct" if direct is True else "deferred")
        overrides = _object(server.pop("toolExposure", {}), f"{name}.toolExposure")
        for tool in direct if isinstance(direct, list) else ():
            overrides.setdefault(tool, "direct")
        excluded = server.pop("excludeTools", [])
        for tool in overrides:
            if any(fnmatchcase(tool, pattern) for pattern in excluded):
                overrides[tool] = "hidden"
        if excluded or overrides:
            server["toolExposure"] = {**dict.fromkeys(excluded, "hidden"), **overrides}
        for key in ("lifecycle", "idleTimeout", "toolPrefix"):
            server.pop(key, None)
        result[name] = server
    return result


def _admission_env(adapter: bytes, installed: Path) -> dict[str, str]:
    return {
        "VECTL_PLAN_ADMISSION_EXECUTABLE": str(installed),
        "VECTL_PLAN_ADMISSION_EXECUTABLE_SHA256": "sha256:" + hashlib.sha256(adapter).hexdigest(),
        "VECTL_PLAN_ADMISSION_TIMEOUT_SECONDS": "30",
    }


def _user_executable(path: Path) -> bool:
    try:
        mode = path.lstat().st_mode
    except FileNotFoundError:
        return False
    return stat.S_ISREG(mode) and bool(mode & stat.S_IXUSR)


def _adapter_bytes(path: Path) -> bytes:
    if not _user_executable(path):
        raise ValueError(f"Admission adapter must be a regular user-executable file: {path}")
    return path.read_bytes()


def install_vectl_plan_admission_adapter(adapter: Path, installed: Path, generated_config: Path) -> None:
    content = _adapter_bytes(adapter)
    env = read_json(generated_config).get("mcpServers", {}).get("vectl", {}).get("env", {})
    if not installed.is_absolute() or any(env.get(key) != value for key, value in
                                          _admission_env(content, installed).items()):
        raise ValueError("Generated Vectl admission tuple does not match the installation")
    if not _user_executable(installed) or installed.read_bytes() != content:
        _atomic_replace_file(installed, content, 0o755)


def load_asset_host_policy(overlay: Path | None) -> dict[str, Any]:
    empty: dict[str, Any] = {
        "mcp_servers": {},
        "mcp_server_env": {},
        "mcp_tool_exposure": {},
        "skills": {},
        "packages": {},
    }
    if overlay is None:
        return empty
    hosts_file = overlay / "hosts.yaml"
    if not hosts_file.is_file():
        return empty
    raw = _object(yaml.safe_load(hosts_file.read_text(encoding="utf-8")) or {}, str(hosts_file))
    known_hosts: set[str] | None = None
    if "hosts" in raw:
        declared = _object(raw["hosts"], f"{hosts_file}:hosts")
        if not declared or any(not isinstance(h, str) or not HOST_ID.fullmatch(h) for h in declared):
            raise ValueError(f"Invalid hosts table in {hosts_file}")
        known_hosts = set(declared)

    def _validated_hosts(val: Any, label: str) -> list[str]:
        parsed = parse_hosts_filter(val, label)
        if parsed is None:
            raise ValueError(f"{label} requires a non-empty host list")
        if known_hosts is not None and not set(parsed) <= known_hosts:
            unknown = sorted(set(parsed) - known_hosts)
            raise ValueError(f"{label} references undeclared hosts: {unknown}")
        return parsed

    assets = _object(raw.get("asset_hosts", {}), f"{hosts_file}:asset_hosts")
    mcp_servers = {
        name: _validated_hosts(val, f"asset_hosts.mcp_servers.{name}")
        for name, val in _object(assets.get("mcp_servers", {}), "asset_hosts.mcp_servers").items()
    }
    skills = {
        name: _validated_hosts(val, f"asset_hosts.skills.{name}")
        for name, val in _object(assets.get("skills", {}), "asset_hosts.skills").items()
    }
    packages = {
        name: _validated_hosts(val, f"asset_hosts.packages.{name}")
        for name, val in _object(assets.get("packages", {}), "asset_hosts.packages").items()
    }
    mcp_server_env: dict[str, dict[str, list[str]]] = {}
    for srv, mapping in _object(assets.get("mcp_server_env", {}), "asset_hosts.mcp_server_env").items():
        mcp_server_env[srv] = {
            var: _validated_hosts(val, f"asset_hosts.mcp_server_env.{srv}.{var}")
            for var, val in _object(mapping, f"asset_hosts.mcp_server_env.{srv}").items()
        }
    mcp_tool_exposure: dict[str, dict[str, list[str]]] = {}
    for srv, mapping in _object(assets.get("mcp_tool_exposure", {}), "asset_hosts.mcp_tool_exposure").items():
        mcp_tool_exposure[srv] = {
            pat: _validated_hosts(val, f"asset_hosts.mcp_tool_exposure.{srv}.{pat}")
            for pat, val in _object(mapping, f"asset_hosts.mcp_tool_exposure.{srv}").items()
        }
    return {
        "mcp_servers": mcp_servers,
        "mcp_server_env": mcp_server_env,
        "mcp_tool_exposure": mcp_tool_exposure,
        "skills": skills,
        "packages": packages,
    }


def _build_mcp(
    root: Path,
    overlay: Path | None,
    home: Path,
    pi_dir: Path,
    *,
    host_id: str | None = None,
) -> dict:
    policy = load_asset_host_policy(overlay)
    base = read_json(root / "mcp/servers.json")
    merged = merge_mappings(base, _read_overlay(overlay, "mcp/servers.overlay.json"))
    raw_servers = _object(merged.get("mcpServers"), "mcpServers")
    filtered_servers: dict[str, Any] = {}
    for name, raw_srv in raw_servers.items():
        if not host_matches(policy["mcp_servers"].get(name), host_id):
            continue
        srv = copy.deepcopy(_object(raw_srv, f"MCP server {name}"))
        env_gates = policy["mcp_server_env"].get(name)
        if env_gates and "env" in srv:
            srv["env"] = {
                k: v
                for k, v in _object(srv["env"], f"{name}.env").items()
                if host_matches(env_gates.get(k), host_id)
            }
        exposure_gates = policy["mcp_tool_exposure"].get(name)
        if exposure_gates:
            if "toolExposure" in srv:
                srv["toolExposure"] = {
                    k: v
                    for k, v in _object(srv["toolExposure"], f"{name}.toolExposure").items()
                    if host_matches(exposure_gates.get(k), host_id)
                }
            if isinstance(srv.get("directTools"), list):
                srv["directTools"] = [
                    t for t in srv["directTools"] if host_matches(exposure_gates.get(t), host_id)
                ]
        filtered_servers[name] = srv
    servers = _expand_paths(filtered_servers, home, overlay, pi_dir)
    if "vectl" in servers:
        vectl = _object(servers.get("vectl"), "vectl")
        vectl["env"] = {
            **_object(vectl.get("env", {}), "vectl.env"),
            **_admission_env(_adapter_bytes(root / "pi/scripts" / ADAPTER), pi_dir / "scripts" / ADAPTER),
        }
    return {**merged, "mcpServers": convert_mcp_servers_to_pi(servers)}


def _require_durable_checkout(root: Path) -> None:
    if os.environ.get("HARNESS_ALLOW_EPHEMERAL_INSTALL") == "1":
        return
    if not (root / ".git").exists():
        return
    resolved = str(root.resolve())
    git_dir = subprocess.check_output(
        ["git", "-C", resolved, "rev-parse", "--absolute-git-dir"], text=True
    ).strip()
    common_dir = subprocess.check_output(
        ["git", "-C", resolved, "rev-parse", "--path-format=absolute", "--git-common-dir"], text=True
    ).strip()
    if git_dir != common_dir or resolved.startswith(("/tmp/", "/private/tmp/")):
        raise RuntimeError(
            "Install requires a durable standalone checkout, not a linked worktree or temporary checkout."
        )


def render(
    root: Path,
    overlay: Path | None,
    home: Path,
    pi_dir: Path,
    *,
    host_id: str | None = None,
) -> Path:
    pi_source = root / "pi"
    output = root / ".build/pi"
    extra = overlay / "AGENTS.local.md" if overlay else None
    instructions = (pi_source / "AGENTS.md").read_text()
    if extra is not None and extra.is_file():
        instructions = instructions.rstrip() + "\n\n" + extra.read_text().strip() + "\n"
    effective_host_id = host_id if host_id is not None else resolve_host_id(pi_dir)
    policy = load_asset_host_policy(overlay)
    base_settings = merge_mappings(
        {}, read_json(pi_source / "profile/settings.base.json"),
        union_keys=SETTINGS_UNION, ordered_union_keys=SETTINGS_ORDERED_UNION,
    )
    settings = _package_paths(merge_mappings(
        _package_paths(base_settings, home),
        _package_paths(_read_overlay(overlay, "pi/settings.overlay.json"), home),
        union_keys=SETTINGS_UNION, ordered_union_keys=SETTINGS_ORDERED_UNION,
    ), home)
    settings = _filter_settings_packages(settings, policy["packages"], home, effective_host_id)
    models = merge_mappings(read_json(pi_source / "profile/models.base.json"),
                            _read_overlay(overlay, "pi/models.overlay.json"), models_by_id=True)
    mcp = _build_mcp(root, overlay, home, pi_dir, host_id=effective_host_id)
    load_configuration(root, overlay, host_id=effective_host_id)
    larva = {}
    for name in LARVA_CONFIGS:
        path = pi_source / "larva" / f"{name}.json"
        larva[name] = merge_mappings(
            read_json(path),
            _read_overlay(overlay, f"pi/larva/{name}.overlay.json"),
            union_keys=LARVA_UNION,
        )
    larva["model-map.codex"] = larva["model-map"]

    _atomic_replace_file(output / "AGENTS.md", instructions.encode(), 0o644)
    _write_json(output / "settings.base.merged.json", settings)
    _write_json(output / "models.json", models, 0o600)
    _write_json(output / "mcp.json", mcp)
    for name, value in larva.items():
        _write_json(output / "larva" / f"{name}.json", value, 0o644)
    # Retire only our generated 0.8 artifacts, never files in the operator's legacy store.
    for name in ("compaction", "subagent-runtime", "tool-policy", "thinking-policy"):
        (output / "larva" / f"{name}.json").unlink(missing_ok=True)

    for sub in ("skills", "prompts", "scripts"):
        shutil.rmtree(output / sub, ignore_errors=True)
    for name, local_md in _overlay_skill_supplements(root, overlay).items():
        if not host_matches(policy["skills"].get(name), effective_host_id):
            continue
        base_skill_dir = root / "skills" / name
        dest_skill_dir = output / "skills" / name
        dest_skill_dir.mkdir(parents=True, exist_ok=True)
        _atomic_replace_file(
            dest_skill_dir / "SKILL.md",
            _merge_markdown_supplement(base_skill_dir / "SKILL.md", local_md, str(local_md)),
            0o644,
        )
        for child in sorted(base_skill_dir.iterdir()):
            if child.name == "SKILL.md" or child.name.startswith(".") or child.name == "__pycache__":
                continue
            (dest_skill_dir / child.name).symlink_to(child.resolve())
    for target_name, local_md in _overlay_prompt_supplements(root, overlay).items():
        _atomic_replace_file(
            output / "prompts" / target_name,
            _merge_markdown_supplement(root / "pi/prompts" / target_name, local_md, str(local_md)),
            0o644,
        )
    for script_name, script_src in _overlay_scripts(root, overlay).items():
        _atomic_replace_file(output / "scripts" / script_name, script_src.read_bytes(), 0o755)
    return output


def install_pi_settings(pi_dir: Path, merged_template_path: Path, prior_keys: set[str] | None = None) -> dict:
    """Read host values before replacing even a legacy symlink to settings."""
    dest = pi_dir / "settings.json"
    existing = read_json(dest, optional=True)
    template = read_json(merged_template_path)
    # Host-owned state is everything the harness has not declared. In particular
    # runtime identity and onboarding markers need no device-specific allowlist.
    for key in (prior_keys or set()) - template.keys():
        existing.pop(key, None)
    merged = {**existing, **template}
    _write_json(dest, merged)
    return merged


def install_seed_json(dest_path: Path, seed_path: Path, home: Path, mode: int = 0o600) -> None:
    seed = {_home_path(key, home): value for key, value in read_json(seed_path).items()}
    _write_json(dest_path, {**seed, **read_json(dest_path, optional=True)}, mode)


def _backup_file(src: Path, dest_dir: Path, prefix: str, *, mode: int = 0o600) -> Path:
    """Atomically publish a non-clobbering backup of ``src`` in ``dest_dir``."""
    data = src.read_bytes()
    fd, stage_name = tempfile.mkstemp(dir=dest_dir, prefix=f".{prefix}stage.")
    stage = Path(stage_name)
    try:
        with os.fdopen(fd, "wb") as stream:
            fd = -1
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
            os.fchmod(stream.fileno(), mode)
        for _ in range(32):
            candidate = dest_dir / f"{prefix}{secrets.token_hex(4)}"
            try:
                os.link(stage, candidate)
                return candidate
            except FileExistsError:
                continue
        raise RuntimeError(f"Failed to allocate unique backup path with prefix {prefix!r}")
    finally:
        if fd >= 0:
            os.close(fd)
        stage.unlink(missing_ok=True)


def install_pi_mcp_config(pi_dir: Path, generated_path: Path, managed: set[str]) -> int:
    dest = pi_dir / "mcp.json"
    legacy_path = pi_dir / "mcp-adapter.json"
    existing = read_json(dest, optional=True)
    legacy = read_json(legacy_path, optional=True)
    generated = read_json(generated_path)
    managed = managed | generated["mcpServers"].keys()
    custom = {name: server for name, server in _object(existing.get("mcpServers", {}), "mcpServers").items()
              if name not in managed}
    for key in ("mcpServers", "mcp-servers"):
        old_custom = {name: server for name, server in _object(legacy.get(key, {}), key).items()
                      if name not in managed}
        for name, server in convert_mcp_servers_to_pi(old_custom).items():
            if name in custom and convert_mcp_servers_to_pi({name: custom[name]})[name] != server:
                raise ValueError(f"Native and legacy MCP server {name!r} conflict")
            custom.setdefault(name, server)
    for name, definition in generated["mcpServers"].items():
        server = copy.deepcopy(definition)
        for section in ("env", "headers"):
            for key, value in server.get(section, {}).items():
                match = ENV_REF.fullmatch(value)
                if match and match[1] in os.environ:
                    server[section][key] = os.environ[match[1]]
        custom[name] = server
    # Save the source before retiring the legacy adapter; never overwrite a backup.
    if legacy_path.is_file():
        _backup_file(legacy_path, pi_dir, "mcp-adapter.json.bak.", mode=0o600)
    _write_json(dest, {**existing, **generated, "mcpServers": custom})
    if legacy_path.is_file():
        legacy_path.unlink()
    return len(generated["mcpServers"])


def _children(parent: Path | None, pattern: str = "*") -> dict[str, Path]:
    return {path.name: path for path in sorted(parent.glob(pattern))
            if not path.name.startswith(".") and path.name != "__pycache__" and path.exists()} if parent else {}


def _merge_markdown_supplement(base_file: Path, local_file: Path, label: str) -> bytes:
    base_text = base_file.read_text(encoding="utf-8").rstrip()
    local_text = local_file.read_text(encoding="utf-8").strip()
    if not local_text or local_text == "---" or local_text.startswith(("---\n", "---\r\n")):
        raise ValueError(f"{label} must contain non-empty markdown without YAML frontmatter")
    return f"{base_text}\n\n{local_text}\n".encode("utf-8")


def _overlay_skill_supplements(root: Path, overlay: Path | None) -> dict[str, Path]:
    if overlay is None or not (overlay / "skills").is_dir():
        return {}
    supplements: dict[str, Path] = {}
    for path in sorted((overlay / "skills").iterdir()):
        if path.name.startswith(".") or path.name == "__pycache__" or not path.is_dir():
            continue
        local_md = path / "SKILL.local.md"
        if not local_md.exists():
            continue
        if local_md.is_symlink() or not local_md.is_file():
            raise ValueError(f"Skill supplement must be a regular file: {local_md}")
        if (path / "SKILL.md").exists():
            raise ValueError(f"Ambiguous skill overlay (both SKILL.md and SKILL.local.md): {path}")
        if not (root / "skills" / path.name / "SKILL.md").is_file():
            raise ValueError(f"Orphan skill supplement without public base skill: {local_md}")
        supplements[path.name] = local_md
    return supplements


def _overlay_prompt_supplements(root: Path, overlay: Path | None) -> dict[str, Path]:
    prompts_dir = overlay / "pi/prompts" if overlay is not None else None
    if prompts_dir is None or not prompts_dir.is_dir():
        return {}
    supplements: dict[str, Path] = {}
    for local_md in sorted(prompts_dir.glob("*.local.md")):
        if local_md.name.startswith("."):
            continue
        if local_md.is_symlink() or not local_md.is_file():
            raise ValueError(f"Prompt supplement must be a regular file: {local_md}")
        target_name = f"{local_md.name[:-len('.local.md')]}.md"
        if (prompts_dir / target_name).exists():
            raise ValueError(f"Ambiguous prompt overlay (both {target_name} and {local_md.name}): {prompts_dir}")
        if not (root / "pi/prompts" / target_name).is_file():
            raise ValueError(f"Orphan prompt supplement without public base prompt: {local_md}")
        supplements[target_name] = local_md
    return supplements


def _overlay_scripts(root: Path, overlay: Path | None) -> dict[str, Path]:
    scripts_dir = overlay / "pi/scripts" if overlay is not None else None
    if scripts_dir is None or not scripts_dir.is_dir():
        return {}
    entries: dict[str, Path] = {}
    for path in sorted(scripts_dir.iterdir()):
        if path.name.startswith(".") or path.name == "__pycache__":
            continue
        if path.is_symlink() or not path.is_file():
            raise ValueError(f"Overlay script must be a regular file: {path}")
        if (root / "pi/scripts" / path.name).exists():
            raise ValueError(f"Overlay script collides with public script {path.name}: {path}")
        entries[path.name] = path
    return entries


def _raw_target(link: Path) -> Path:
    return Path(os.path.abspath(link.parent / os.readlink(link)))


def _managed_link(link: Path, prior: dict[str, str | None], roots: tuple[Path, ...], home: Path,
                  *, first_install: bool) -> bool:
    if not link.is_symlink():
        return False
    target = _raw_target(link)
    recorded = prior.get(link.name)
    if recorded is not None:
        return str(target) == recorded
    if not first_install or target.is_relative_to(home / ".agents"):
        return False
    # Legacy heuristics are only for hosts without an ownership manifest.
    return any(target.is_relative_to(root) for root in roots) or (
        link.name in prior and target.parts[-2:] == (link.parent.name, link.name)
        and "dotfiles" in target.parts[:-2]
    )


def _replace_link(link: Path, target: Path) -> None:
    # The private temporary directory avoids a window with an absent target link.
    with tempfile.TemporaryDirectory(dir=link.parent, prefix=".harness-link-") as directory:
        temporary = Path(directory) / link.name
        temporary.symlink_to(target)
        os.replace(temporary, link)


def _reconcile_links(directory: Path, active: dict[str, Path], prior: dict[str, str | None],
                     roots: tuple[Path, ...], home: Path, *, first_install: bool,
                     verbose: bool = False) -> dict[str, str]:
    if not directory.exists() and not active:
        return {}
    if directory.is_symlink():
        raise ValueError(f"Refusing to modify symlinked install directory: {directory}")
    directory.mkdir(parents=True, exist_ok=True)
    installed = []
    for name, target in active.items():
        link = directory / name
        if link.is_symlink() and _raw_target(link) == target:
            installed.append(name)
        elif (link.exists() or link.is_symlink()) and not _managed_link(link, prior, roots, home, first_install=first_install):
            print(f"Preserved unmanaged asset: {link}")
        else:
            _replace_link(link, target)
            installed.append(name)
            if verbose:
                print(f"Linked {link} -> {target}")
    for link in directory.iterdir():
        if link.name not in active and _managed_link(link, prior, roots, home, first_install=first_install):
            link.unlink()
            if verbose:
                print(f"Removed managed link: {link}")
    return {name: str(active[name]) for name in sorted(installed)}


def _manifest_links(manifest: dict, key: str) -> dict[str, str | None]:
    value = manifest.get(key, {})
    if isinstance(value, list):
        return dict.fromkeys(_manifest_names(manifest, key))
    if not isinstance(value, dict) or not all(isinstance(target, str) and Path(target).is_absolute()
                                              for target in value.values()):
        raise ValueError(f"Invalid harness link targets: {key}")
    return value


def _manifest_names(manifest: dict, key: str) -> set[str]:
    value = manifest.get(key, [])
    if not isinstance(value, list) or not all(isinstance(name, str) and name for name in value):
        raise ValueError(f"Invalid harness manifest field: {key}")
    return set(value)


def _require_directory_path(directory: Path) -> None:
    if directory.is_symlink() or (directory.exists() and not directory.is_dir()):
        raise ValueError(f"Install directory must not be a symlink or regular file: {directory}")


def _semver_key(match: re.Match[str]) -> tuple[int, int, int, int, tuple[tuple[int, int | str], ...]]:
    major, minor, patch, pre = match.groups()
    pre_parts = tuple((0, int(part)) if part.isdigit() else (1, part) for part in pre.split(".")) if pre else ()
    return (int(major), int(minor), int(patch), 0 if pre else 1, pre_parts)


def npm_package_needs_update(modules: Path, spec: str) -> bool:
    npm = NPM_PACKAGE.fullmatch(spec)
    if npm is None:
        return False
    package = modules / npm[1]
    if not package.is_dir():
        return True
    minimum = SEMVER.fullmatch((npm[2] or "").lstrip("@^~>="))
    if minimum is None:
        return False
    try:
        version = read_json(package / "package.json").get("version")
    except (FileNotFoundError, ValueError):
        return True
    installed = SEMVER.fullmatch(version) if isinstance(version, str) else None
    return installed is None or _semver_key(installed) < _semver_key(minimum)


def prune_dead_child_runtimes(runtime: Path) -> None:
    if runtime.is_symlink() or not runtime.is_dir():
        return
    for path in runtime.glob("child-*"):
        match = CHILD_RUNTIME.fullmatch(path.name)
        if match is None or path.is_symlink() or not path.is_dir():
            continue
        try:
            os.kill(int(match[1]), 0)
        except ProcessLookupError:
            shutil.rmtree(path, ignore_errors=True)
        except (PermissionError, OverflowError):
            continue


def _materialize_rendered_assets(
    output: Path,
    rendered_root: Path,
    active_skills: set[str],
    active_prompts: set[str],
) -> None:
    if not active_skills and not active_prompts:
        return
    _require_directory_path(rendered_root)
    if active_skills:
        skills_dest = rendered_root / "skills"
        _require_directory_path(skills_dest)
        skills_dest.mkdir(parents=True, exist_ok=True)
        for name in sorted(active_skills):
            src_dir = output / "skills" / name
            dest_dir = skills_dest / name
            _require_directory_path(dest_dir)
            dest_dir.mkdir(parents=True, exist_ok=True)
            _atomic_replace_file(dest_dir / "SKILL.md", (src_dir / "SKILL.md").read_bytes(), 0o644)
            expected_children = {"SKILL.md"}
            for child in sorted(src_dir.iterdir()):
                if child.name == "SKILL.md":
                    continue
                expected_children.add(child.name)
                target = Path(os.readlink(child)) if child.is_symlink() else child.resolve()
                dest_child = dest_dir / child.name
                if not (dest_child.is_symlink() and _raw_target(dest_child) == target):
                    _replace_link(dest_child, target)
            for existing in list(dest_dir.iterdir()):
                if existing.name not in expected_children:
                    if existing.is_dir() and not existing.is_symlink():
                        shutil.rmtree(existing)
                    else:
                        existing.unlink()
    if active_prompts:
        prompts_dest = rendered_root / "prompts"
        _require_directory_path(prompts_dest)
        prompts_dest.mkdir(parents=True, exist_ok=True)
        for name in sorted(active_prompts):
            _atomic_replace_file(prompts_dest / name, (output / "prompts" / name).read_bytes(), 0o644)


def _prune_rendered_assets(
    rendered_root: Path,
    active_skills: set[str],
    active_prompts: set[str],
) -> None:
    if rendered_root.is_symlink() or not rendered_root.is_dir():
        return
    skills_dest = rendered_root / "skills"
    if skills_dest.is_dir() and not skills_dest.is_symlink():
        for entry in list(skills_dest.iterdir()):
            if entry.name not in active_skills:
                if entry.is_dir() and not entry.is_symlink():
                    shutil.rmtree(entry)
                else:
                    entry.unlink()
        if not any(skills_dest.iterdir()):
            skills_dest.rmdir()
    prompts_dest = rendered_root / "prompts"
    if prompts_dest.is_dir() and not prompts_dest.is_symlink():
        for entry in list(prompts_dest.iterdir()):
            if entry.name not in active_prompts:
                if entry.is_dir() and not entry.is_symlink():
                    shutil.rmtree(entry)
                else:
                    entry.unlink()
        if not any(prompts_dest.iterdir()):
            prompts_dest.rmdir()
    if not any(rendered_root.iterdir()):
        rendered_root.rmdir()


def desired_assets(
    root: Path,
    overlay: Path | None,
    *,
    host_id: str | None = None,
    rendered_root: Path | None = None,
) -> dict[str, dict[str, Path]]:
    override = overlay / "pi" if overlay else None
    rendered_pi = rendered_root if rendered_root is not None else (root / ".build/pi")
    policy = load_asset_host_policy(overlay)
    skill_supplements = _overlay_skill_supplements(root, overlay)
    overlay_skills = {
        name: path for name, path in _children(overlay / "skills" if overlay else None).items()
        if name not in skill_supplements
    }
    raw_skills = {
        **_children(root / "skills"),
        **overlay_skills,
        **{name: rendered_pi / "skills" / name for name in skill_supplements},
    }
    skills = {
        name: target
        for name, target in raw_skills.items()
        if host_matches(policy["skills"].get(name), host_id)
    }
    base_prompts = {
        name: path for name, path in _children(root / "pi/prompts", "*.md").items()
        if not name.endswith(".local.md")
    }
    prompt_supplements = _overlay_prompt_supplements(root, overlay)
    overlay_prompts = {
        name: path for name, path in _children(override / "prompts" if override else None, "*.md").items()
        if not name.endswith(".local.md") and name not in prompt_supplements
    }
    return {
        "skills": skills,
        "extensions": {**_children(root / "pi/extensions"), **_children(override / "extensions" if override else None)},
        "prompts": {
            **base_prompts,
            **overlay_prompts,
            **{name: rendered_pi / "prompts" / name for name in prompt_supplements},
        },
    }


def install(root: Path, overlay: Path | None, home: Path, pi_dir: Path, output: Path, *, verbose: bool) -> None:
    override = overlay / "pi" if overlay else None
    larva = resolve_larva_home(home)
    rendered_root = pi_dir / ".rendered"
    paths = {"skills": pi_dir / "skills", "extensions": pi_dir / "extensions", "prompts": pi_dir / "prompts"}
    for directory in (pi_dir, pi_dir / "scripts", rendered_root, larva, *paths.values()):
        _require_directory_path(directory)
    manifest_path = pi_dir / ".harness-managed.json"
    first_install = not manifest_path.exists() and not manifest_path.is_symlink()
    if not first_install:
        prior = read_json(manifest_path)
    else:
        legacy_overlay = _read_overlay(overlay, "pi/legacy-managed.json")
        prior = {key: sorted(_manifest_names(LEGACY_MANAGED, key) | _manifest_names(legacy_overlay, key))
                 for key in (*paths, "mcp_servers", "scripts")}
    previous_links = {key: _manifest_links(prior, key) for key in paths}
    previous_settings = _manifest_names(prior, "settings_keys")
    previous_mcp = _manifest_names(prior, "mcp_servers")
    previous_scripts = _manifest_names(prior, "scripts")
    roots = (root, rendered_root, *((overlay,) if overlay else ()))
    active = desired_assets(root, overlay, host_id=resolve_host_id(pi_dir), rendered_root=rendered_root)
    active_rendered_skills = set(_overlay_skill_supplements(root, overlay)) & set(active["skills"])
    active_rendered_prompts = set(_overlay_prompt_supplements(root, overlay)) & set(active["prompts"])
    pi_dir.mkdir(parents=True, exist_ok=True)
    _materialize_rendered_assets(output, rendered_root, active_rendered_skills, active_rendered_prompts)
    settings = install_pi_settings(pi_dir, output / "settings.base.merged.json", previous_settings)
    seed = override / "trust.seed.json" if override else None
    trust = pi_dir / "trust.json"
    onboarding = pi_dir / "mcp-onboarding.json"
    if seed is not None and seed.is_file():
        install_seed_json(trust, seed, home)
    for dest in (trust, onboarding):
        if dest.is_symlink():
            _write_json(dest, read_json(dest, optional=True))
    _atomic_replace_file(pi_dir / "AGENTS.md", (output / "AGENTS.md").read_bytes(), 0o644)
    rendered_models = (output / "models.json").read_bytes()
    models_dest = pi_dir / "models.json"
    if first_install and models_dest.is_file():
        existing_models = models_dest.read_bytes()
        if existing_models and existing_models != rendered_models:
            _backup_file(models_dest, pi_dir, "models.json.bak.", mode=0o600)
    _atomic_replace_file(models_dest, rendered_models, 0o600)
    for name in (*LARVA_CONFIGS, "model-map.codex"):
        filename = f"{name}.json"
        _atomic_replace_file(larva / filename, (output / "larva" / filename).read_bytes(), 0o644)
    scripts = root / "pi/scripts"
    rendered_mcp = read_json(output / "mcp.json")
    if "vectl" in _object(rendered_mcp.get("mcpServers", {}), "mcpServers"):
        install_vectl_plan_admission_adapter(scripts / ADAPTER, pi_dir / "scripts" / ADAPTER, output / "mcp.json")
    core_scripts = frozenset({ADAPTER, "review_report_validator.py", "ui_verify.mjs"})
    for script_name in ("review_report_validator.py", "ui_verify.mjs"):
        _atomic_replace_file(pi_dir / "scripts" / script_name, (scripts / script_name).read_bytes(), 0o755)
    overlay_scripts = _overlay_scripts(root, overlay)
    for stale_script in previous_scripts - set(overlay_scripts):
        if Path(stale_script).name != stale_script or stale_script in {".", ".."} or stale_script in core_scripts:
            continue
        stale_path = pi_dir / "scripts" / stale_script
        if stale_path.exists() or stale_path.is_symlink():
            stale_path.unlink()
    for script_name, script_src in overlay_scripts.items():
        _atomic_replace_file(pi_dir / "scripts" / script_name, script_src.read_bytes(), 0o755)
    manifest: dict[str, Any] = {}
    count = install_pi_mcp_config(pi_dir, output / "mcp.json", previous_mcp)
    for name, directory in paths.items():
        manifest[name] = _reconcile_links(directory, active[name], previous_links[name], roots, home,
                                          first_install=first_install, verbose=verbose)
    _prune_rendered_assets(rendered_root, active_rendered_skills, active_rendered_prompts)
    manifest["mcp_servers"] = sorted(rendered_mcp["mcpServers"])
    manifest["scripts"] = sorted(overlay_scripts)
    manifest["settings_keys"] = sorted(read_json(output / "settings.base.merged.json"))
    _write_json(manifest_path, manifest)
    print(f"Installed Pi configuration ({count} managed MCP servers)")

    prune_dead_child_runtimes(home / ".pi/larva/runtime")
    online = os.environ.get("PI_OFFLINE") != "1"
    pi = shutil.which("pi") if online else None
    modules = pi_dir / "npm/node_modules"
    if pi and any(npm_package_needs_update(modules, item if isinstance(item, str) else item["source"])
                  for item in settings.get("packages", [])):
        subprocess.run([pi, "update", "--extensions"], check=True)
    post_install = overlay / "scripts/post_install.py" if overlay else None
    if post_install is not None and post_install.is_file():
        subprocess.run([sys.executable, str(post_install), str(pi_dir)], check=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    add_overlay_flags(parser)
    parser.add_argument("--install", action="store_true", help="also install generated artifacts")
    parser.add_argument("--resolve-overlay", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("-v", "--verbose", action="store_true")
    args = parser.parse_args()
    try:
        overlay = resolve_overlay(ROOT, args.overlay, args.no_overlay)
        if args.resolve_overlay:
            print(overlay or "")
            return
        home = Path.home()
        pi_dir = resolve_pi_dir(home)
        if args.install:
            _require_durable_checkout(ROOT)
        output = render(ROOT, overlay, home, pi_dir)
        print(f"Built {output} ({'overlay' if overlay else 'Public Core'})")
        if args.install:
            install(ROOT, overlay, home, pi_dir, output, verbose=args.verbose)
    except (OSError, RuntimeError, ValueError, yaml.YAMLError, subprocess.CalledProcessError) as exc:
        parser.exit(1, f"{exc}\n")


if __name__ == "__main__":
    main()
