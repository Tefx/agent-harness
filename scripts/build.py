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
    ROOT, _atomic_replace_file, add_overlay_flags, json_bytes, load_configuration,
    merge_mappings, render_policies, resolve_overlay,
)

SETTINGS_UNION = frozenset({"packages", "enabledModels", "defaultTools"})
ADAPTER = "vectl_plan_mutation_admission.py"
LARVA_CONFIGS = ("compaction", "subagent-runtime", "model-map", "model-map.openrouter")
LEGACY_MANAGED = {
    "skills": ["contract-and-simplicity", "dse-closure", "harness-rsi", "plan-retro-audit"],
    "extensions": ["conversation-md-export", "latex-render", "provider-resilience", "reminder.ts",
                   "required-skill-router", "sticky-reader"],
    "mcp_servers": ["vectl", "invar"],
}
TEMPLATE_VAR = re.compile(r"\$\{(HOME|OVERLAY_DIR)\}")
ENV_REF = re.compile(r"\$\{([A-Za-z_][A-Za-z0-9_]*)\}")
NPM_PACKAGE = re.compile(r"npm:((?:@[A-Za-z0-9._-]+/)?[A-Za-z0-9][A-Za-z0-9._-]*)(?:@(.+))?")
SEMVER = re.compile(r"([0-9]+)\.([0-9]+)\.([0-9]+)(?:-[\w.-]+)?(?:\+[\w.-]+)?", re.ASCII)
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


def _expand_paths(value: Any, home: Path, overlay: Path | None) -> Any:
    if isinstance(value, str):
        tokens = {"HOME": str(home), "OVERLAY_DIR": str(overlay) if overlay else None}

        def substitute(match: re.Match[str]) -> str:
            replacement = tokens[match[1]]
            if replacement is None:
                raise ValueError("${OVERLAY_DIR} requires an active overlay")
            return replacement

        return TEMPLATE_VAR.sub(substitute, value)
    if isinstance(value, list):
        return [_expand_paths(item, home, overlay) for item in value]
    if isinstance(value, dict):
        return {key: _expand_paths(item, home, overlay) for key, item in value.items()}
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


def _build_mcp(root: Path, overlay: Path | None, home: Path, pi_dir: Path) -> tuple[dict, bytes | None]:
    base = read_json(root / "mcp/servers.json")
    merged = merge_mappings(base, _read_overlay(overlay, "mcp/servers.overlay.json"))
    servers = _expand_paths(_object(merged.get("mcpServers"), "mcpServers"), home, overlay)
    vectl = _object(servers.get("vectl"), "vectl")
    vectl["env"] = {
        **_object(vectl.get("env", {}), "vectl.env"),
        **_admission_env(_adapter_bytes(root / "pi/scripts" / ADAPTER), pi_dir / "scripts" / ADAPTER),
    }
    native = convert_mcp_servers_to_pi(servers)
    rendered_tela = None
    # Use the deployed config only for servers explicitly referencing the overlay template.
    if overlay is not None:
        template = overlay / "mcp/tela.yaml"
        for server in native.values():
            args = server.get("args", [])
            if str(template) not in args:
                continue
            if rendered_tela is None:
                config = _object(yaml.safe_load(template.read_text()), str(template))
                rendered_tela = yaml.safe_dump(_expand_paths(config, home, overlay), sort_keys=False).encode()
            server["args"] = [str(pi_dir / "tela.yaml") if arg == str(template) else arg for arg in args]
    return {**merged, "mcpServers": native}, rendered_tela


def render(root: Path, overlay: Path | None, home: Path, pi_dir: Path) -> Path:
    pi_source = root / "pi"
    output = root / ".build/pi"
    extra = overlay / "AGENTS.local.md" if overlay else None
    instructions = (pi_source / "AGENTS.md").read_text()
    if extra is not None and extra.is_file():
        instructions = instructions.rstrip() + "\n\n" + extra.read_text().strip() + "\n"
    base_settings = merge_mappings(
        {}, read_json(pi_source / "profile/settings.base.json"), union_keys=SETTINGS_UNION,
    )
    settings = _package_paths(merge_mappings(
        _package_paths(base_settings, home),
        _package_paths(_read_overlay(overlay, "pi/settings.overlay.json"), home),
        union_keys=SETTINGS_UNION,
    ), home)
    models = merge_mappings(read_json(pi_source / "profile/models.base.json"),
                            _read_overlay(overlay, "pi/models.overlay.json"), models_by_id=True)
    mcp, tela = _build_mcp(root, overlay, home, pi_dir)
    config = load_configuration(root, overlay)
    larva = {}
    for name in LARVA_CONFIGS:
        path = pi_source / "larva" / f"{name}.json"
        larva[name] = merge_mappings(read_json(path), _read_overlay(overlay, f"pi/larva/{name}.overlay.json"))
    larva["model-map.codex"] = larva["model-map"]

    _atomic_replace_file(output / "AGENTS.md", instructions.encode(), 0o644)
    _write_json(output / "settings.base.merged.json", settings)
    _write_json(output / "models.json", models, 0o644)
    _write_json(output / "mcp.json", mcp)
    if tela is not None:
        _atomic_replace_file(output / "tela.yaml", tela)
    else:
        (output / "tela.yaml").unlink(missing_ok=True)
    for name, value in larva.items():
        _write_json(output / "larva" / f"{name}.json", value, 0o644)
    render_policies(config, output / "larva")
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
        fd, backup = tempfile.mkstemp(dir=pi_dir, prefix="mcp-adapter.json.bak.")
        try:
            with os.fdopen(fd, "wb") as stream:
                stream.write(legacy_path.read_bytes())
                stream.flush()
                os.fsync(stream.fileno())
        except BaseException:
            Path(backup).unlink(missing_ok=True)
            raise
    _write_json(dest, {**existing, **generated, "mcpServers": custom})
    if legacy_path.is_file():
        legacy_path.unlink()
    return len(generated["mcpServers"])


def _children(parent: Path | None, pattern: str = "*") -> dict[str, Path]:
    return {path.name: path for path in sorted(parent.glob(pattern))
            if not path.name.startswith(".") and path.name != "__pycache__" and path.exists()} if parent else {}


def _raw_target(link: Path) -> Path:
    return Path(os.path.abspath(link.parent / os.readlink(link)))


def _managed_link(link: Path, prior: dict[str, str | None], roots: tuple[Path, ...], home: Path) -> bool:
    if not link.is_symlink():
        return False
    target = _raw_target(link)
    if target.is_relative_to(home / ".agents"):
        return False
    if any(target.is_relative_to(root) for root in roots):
        return True
    if link.name not in prior:
        return False
    recorded = prior[link.name]
    # First-install legacy names only identify old harness-layout links. Once
    # installed, record exact targets so user replacements are not claimed.
    if recorded is not None:
        return str(target) == recorded
    directory = link.parent.name
    suffix = (directory, link.name)
    if directory in {"rex", "remote"}:
        suffix = ("pi", *suffix)
    return target.parts[-len(suffix):] == suffix and "dotfiles" in target.parts[:-len(suffix)]


def _replace_link(link: Path, target: Path) -> None:
    # The private temporary directory avoids a window with an absent target link.
    with tempfile.TemporaryDirectory(dir=link.parent, prefix=".harness-link-") as directory:
        temporary = Path(directory) / link.name
        temporary.symlink_to(target)
        os.replace(temporary, link)


def _reconcile_links(directory: Path, active: dict[str, Path], prior: dict[str, str | None],
                     roots: tuple[Path, ...], home: Path, *, single: str | None = None,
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
        elif (link.exists() or link.is_symlink()) and not _managed_link(link, prior, roots, home):
            print(f"Preserved unmanaged asset: {link}")
        else:
            _replace_link(link, target)
            installed.append(name)
            if verbose:
                print(f"Linked {link} -> {target}")
    for link in ([directory / single] if single is not None else directory.iterdir()):
        if link.name not in active and _managed_link(link, prior, roots, home):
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
    return installed is None or tuple(map(int, installed.groups())) < tuple(map(int, minimum.groups()))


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


def install(root: Path, overlay: Path | None, home: Path, pi_dir: Path, output: Path, *, verbose: bool) -> None:
    override = overlay / "pi" if overlay else None
    rex = Path(os.environ.get("XDG_CONFIG_HOME") or home / ".config") / "rex"
    larva = home / ".pi/larva"
    remote = home / ".pi/remote"
    paths = {"skills": pi_dir / "skills", "extensions": pi_dir / "extensions", "prompts": pi_dir / "prompts",
             "rex": rex, "remote": remote}
    for directory in (pi_dir, pi_dir / "scripts", larva, *paths.values()):
        _require_directory_path(directory)
    manifest_path = pi_dir / ".harness-managed.json"
    if manifest_path.is_file():
        prior = read_json(manifest_path)
    else:
        legacy_overlay = _read_overlay(overlay, "pi/legacy-managed.json")
        prior = {key: sorted(_manifest_names(LEGACY_MANAGED, key) | _manifest_names(legacy_overlay, key))
                 for key in (*paths, "mcp_servers")}
    previous_links = {key: _manifest_links(prior, key) for key in paths}
    previous_settings = _manifest_names(prior, "settings_keys")
    previous_mcp = _manifest_names(prior, "mcp_servers")
    roots = (root, *((overlay,) if overlay else ()))
    active = {
        "skills": {**_children(root / "skills"), **_children(overlay / "skills" if overlay else None)},
        "extensions": {**_children(root / "pi/extensions"), **_children(override / "extensions" if override else None)},
        "prompts": {**_children(root / "pi/prompts", "*.md"), **_children(override / "prompts" if override else None, "*.md")},
        "rex": _children(override / "rex" if override else None),
        "remote": {"config.json": override / "remote/config.json"}
        if override is not None and (override / "remote/config.json").is_file() else {},
    }
    pi_dir.mkdir(parents=True, exist_ok=True)
    settings = install_pi_settings(pi_dir, output / "settings.base.merged.json", previous_settings)
    seed = override / "trust.seed.json" if override else None
    trust = pi_dir / "trust.json"
    onboarding = pi_dir / "mcp-onboarding.json"
    if seed is not None and seed.is_file():
        install_seed_json(trust, seed, home)
    for dest in (trust, onboarding):
        if dest.is_symlink():
            _write_json(dest, read_json(dest, optional=True))
    for name in ("AGENTS.md", "models.json"):
        _atomic_replace_file(pi_dir / name, (output / name).read_bytes(), 0o644)
    for name in (*LARVA_CONFIGS, "model-map.codex", "thinking-policy", "tool-policy"):
        filename = f"{name}.json"
        _atomic_replace_file(larva / filename, (output / "larva" / filename).read_bytes(), 0o644)
    scripts = root / "pi/scripts"
    install_vectl_plan_admission_adapter(scripts / ADAPTER, pi_dir / "scripts" / ADAPTER, output / "mcp.json")
    validator = "review_report_validator.py"
    _atomic_replace_file(pi_dir / "scripts" / validator, (scripts / validator).read_bytes(), 0o755)
    tela = pi_dir / "tela.yaml"
    manifest: dict[str, Any] = {}
    if (output / tela.name).is_file():
        content = (output / tela.name).read_bytes()
        _atomic_replace_file(tela, content)
        manifest["tela_sha256"] = hashlib.sha256(content).hexdigest()
    elif (not tela.is_symlink() and tela.is_file() and
          hashlib.sha256(tela.read_bytes()).hexdigest() == prior.get("tela_sha256")):
        tela.unlink()
    count = install_pi_mcp_config(pi_dir, output / "mcp.json", previous_mcp)
    for name, directory in paths.items():
        manifest[name] = _reconcile_links(directory, active[name], previous_links[name], roots, home,
                                          single="config.json" if name == "remote" else None, verbose=verbose)
    manifest["mcp_servers"] = sorted(read_json(output / "mcp.json")["mcpServers"])
    manifest["settings_keys"] = sorted(read_json(output / "settings.base.merged.json"))
    _write_json(manifest_path, manifest)
    print(f"Installed Pi configuration ({count} managed MCP servers)")

    prune_dead_child_runtimes(larva / "runtime")
    online = os.environ.get("PI_OFFLINE") != "1"
    pi = shutil.which("pi") if online else None
    modules = pi_dir / "npm/node_modules"
    if pi and any(npm_package_needs_update(modules, item if isinstance(item, str) else item["source"])
                  for item in settings.get("packages", [])):
        subprocess.run([pi, "update", "--extensions"], check=True)
    ensure_pi_latex_render_dependencies(pi_dir, run_npm_install=online)
    post_install = overlay / "scripts/post_install.py" if overlay else None
    if post_install is not None and post_install.is_file():
        subprocess.run([sys.executable, str(post_install), str(pi_dir)], check=True)


def ensure_pi_latex_render_dependencies(pi_dir: Path, *, run_npm_install: bool = False) -> dict[str, Any]:
    deps = pi_dir / "cache/latex-render-deps"
    manifest = deps / "package.json"
    desired = {"name": "pi-latex-render-deps", "private": True,
               "dependencies": {"@resvg/resvg-js": "^2.6.2", "mathjax-full": "^3.2.2"}}
    if not manifest.is_file():
        _write_json(manifest, desired, 0o644)
    if all((deps / "node_modules" / name).is_dir() for name in desired["dependencies"]):
        status = "cached"
    elif run_npm_install and shutil.which("npm"):
        _write_json(manifest, desired, 0o644)
        subprocess.run(["npm", "--prefix", str(deps), "install", "--omit=dev", "--ignore-scripts",
                        "--no-audit", "--no-fund", "--loglevel=error"], check=True)
        status = "installed"
    else:
        status = "manifest_ready"
    return {"status": status, "path": str(deps)}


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
        pi_dir = Path(os.path.abspath(Path(os.environ.get("PI_CODING_AGENT_DIR") or home / ".pi/agent")))
        output = render(ROOT, overlay, home, pi_dir)
        print(f"Built {output} ({'overlay' if overlay else 'Public Core'})")
        if args.install:
            install(ROOT, overlay, home, pi_dir, output, verbose=args.verbose)
    except (OSError, RuntimeError, ValueError, yaml.YAMLError, subprocess.CalledProcessError) as exc:
        parser.exit(1, f"{exc}\n")


if __name__ == "__main__":
    main()
