#!/usr/bin/env python3
"""Render persona policies and synchronize harness-owned Larva personas."""
from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import yaml

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from pi.scripts.vectl_plan_mutation_admission import (
    _RETIRED_PERSONAS as KNOWN_RETIRED_HARNESS_IDS,
)

PERSONA_ID = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")
HOST_ID = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}")
MODEL_ID = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9._-]*(?:/[a-zA-Z0-9][a-zA-Z0-9._:+@-]*)+")
MCP_ALLOW_TOOL = re.compile(r"mcp__[a-z0-9][a-z0-9_-]*__[a-z0-9][a-z0-9_.-]*(?:\*)?")
THINKING_LEVELS = {"off", "minimal", "low", "medium", "high", "xhigh", "max"}
READ_TOOLS = {"read", "glob", "find", "grep", "ls"}
FILESYSTEM_WRITE_TOOLS = {"apply_patch", "edit", "multiedit", "write"}
INVAR_WRITE_TOOLS = tuple(f"mcp__invar__invar_doc_{op}" for op in ("replace", "insert", "delete"))
DIRECT_WRITE_TOOLS = FILESYSTEM_WRITE_TOOLS | set(INVAR_WRITE_TOOLS)
NUNC_MEMORY_TOOLS = ("nunc_memory_read", "nunc_memory_patch")
PORTABLE_ALLOW_TOOLS = READ_TOOLS | FILESYSTEM_WRITE_TOOLS | {
    "bash", "webfetch", "websearch", "google_search",
}


def add_overlay_flags(parser: argparse.ArgumentParser) -> None:
    selection = parser.add_mutually_exclusive_group()
    selection.add_argument("--overlay", type=Path, help="explicit overlay directory")
    selection.add_argument("--no-overlay", action="store_true", help="use Public Core only")


def resolve_overlay(root: Path, overlay: Path | None, no_overlay: bool) -> Path | None:
    if no_overlay:
        return None
    override = os.environ.get("HARNESS_OVERLAY_DIR")
    explicit = overlay if overlay is not None else (Path(override) if override else None)
    if explicit is not None:
        path = explicit.expanduser().resolve()
        if not path.is_dir():
            raise ValueError(f"Overlay directory does not exist: {path}")
        return path
    candidate = root / "private"
    if candidate.is_dir() and any(p.name != ".git" for p in candidate.iterdir()):
        return candidate.resolve()
    return None


def merge_mappings(base: dict, overlay: dict, *, path: tuple[str, ...] = (),
                   union_keys: frozenset[str] = frozenset(), models_by_id: bool = False) -> dict:
    """Merge mappings without mutating either source; control markers are not emitted."""
    result = {} if overlay.get("_replace") is True else dict(base)
    for key, value in overlay.items():
        if key in {"_delete", "_replace"}:
            continue
        previous = result.get(key)
        current_path = (*path, key)
        if isinstance(value, dict):
            if value.get("_delete") is True:
                result.pop(key, None)
            else:
                result[key] = merge_mappings(
                    previous if isinstance(previous, dict) else {}, value,
                    path=current_path, union_keys=union_keys, models_by_id=models_by_id,
                )
        elif isinstance(value, list) and key in union_keys:
            combined = [*(previous if isinstance(previous, list) else []), *value]
            result[key] = []
            for entry in combined:
                if entry not in result[key]:
                    result[key].append(entry)
        elif (isinstance(value, list) and models_by_id and len(current_path) == 3
              and current_path[0] == "providers" and key == "models"):
            entries = {}
            for entry in [*(previous if isinstance(previous, list) else []), *value]:
                if not isinstance(entry, dict) or not isinstance(entry.get("id"), str) or not entry["id"]:
                    raise ValueError(f"{'.'.join(current_path)} entries require a non-empty id")
                ident = entry["id"]
                if entry.get("_delete") is True:
                    entries.pop(ident, None)
                else:
                    entries[ident] = merge_mappings(entries.get(ident, {}), entry)
            result[key] = list(entries.values())
        else:
            result[key] = value
    return result


def _mapping(value: Any, label: str) -> dict:
    if not isinstance(value, dict):
        raise ValueError(f"{label} must be a mapping")
    return value


def _normalize_agent_entries(mapping: dict) -> dict:
    agents = mapping.get("agents")
    if not isinstance(agents, dict):
        return mapping
    normalized = {
        key: ({"model": value} if isinstance(value, str) else value)
        for key, value in agents.items()
    }
    return {**mapping, "agents": normalized}


def _merged_yaml(root: Path, overlay: Path | None, name: str) -> dict:
    source = root / f"{name}.yaml"
    base = _mapping(yaml.safe_load(source.read_text()), str(source))
    if name == "agents":
        base = _normalize_agent_entries(base)
    extra = overlay / f"{name}.overlay.yaml" if overlay else None
    if extra is not None and extra.exists():
        overlay_data = _mapping(yaml.safe_load(extra.read_text()), str(extra))
        if name == "agents":
            overlay_data = _normalize_agent_entries(overlay_data)
        return merge_mappings(base, overlay_data)
    return base


def _identifier(value: Any, label: str) -> str:
    if not isinstance(value, str) or not PERSONA_ID.fullmatch(value):
        raise ValueError(f"Invalid {label}: {value!r}")
    return value


def _level(value: Any, label: str) -> str:
    if not isinstance(value, str) or value not in THINKING_LEVELS:
        raise ValueError(f"Invalid thinking level for {label}: {value!r}")
    return value


def resolve_host_id(pi_dir: Path | None = None) -> str | None:
    """Resolve the optional host identifier from HARNESS_HOST_ID or <pi_dir>/.host-id."""
    env_value = os.environ.get("HARNESS_HOST_ID")
    if env_value is not None:
        cleaned = env_value.strip()
        if not cleaned or not HOST_ID.fullmatch(cleaned):
            raise ValueError(f"Invalid HARNESS_HOST_ID: {env_value!r}")
        return cleaned
    if pi_dir is None:
        return None
    marker = pi_dir / ".host-id"
    if marker.is_symlink():
        raise ValueError(f"Refusing to read symlinked host ID file: {marker}")
    if not marker.exists():
        return None
    if not marker.is_file():
        raise ValueError(f"Host ID marker must be a regular file: {marker}")
    raw = marker.read_text(encoding="utf-8")
    cleaned = raw.strip()
    if not cleaned or "\n" in cleaned or not HOST_ID.fullmatch(cleaned):
        raise ValueError(f"Invalid host ID in {marker}: {raw!r}")
    return cleaned


def managed_personas_path(home: Path | None = None) -> Path:
    return (home or Path.home()) / ".pi/larva/.managed-personas.json"


def _tool_policy(value: Any, label: str) -> dict[str, list[str]]:
    policy = _mapping(value, label)
    if set(policy) not in ({"allow"}, {"deny"}):
        raise ValueError(f"{label} must declare exactly one of allow or deny")
    mode, tools = next(iter(policy.items()))
    if not isinstance(tools, list) or not tools or not all(
        isinstance(name, str) and name and name == name.strip().lower() for name in tools
    ):
        raise ValueError(f"{label}.{mode} must be a non-empty list of tool names")
    if mode == "allow":
        unsupported = sorted(
            name for name in tools
            if name not in PORTABLE_ALLOW_TOOLS and not MCP_ALLOW_TOOL.fullmatch(name)
        )
        if unsupported:
            raise ValueError(f"{label} names unsupported portable tools: {unsupported}")
    return {mode: list(dict.fromkeys(tools))}


def pi_runtime_policy(policy: dict[str, list[str]]) -> dict[str, list[str]]:
    if "allow" in policy:
        caps = _capabilities(policy)
        injected = (
            ("tool_search", *NUNC_MEMORY_TOOLS)
            if caps["filesystem"] == "none" and caps["shell"] == "none"
            else ("codemode", "tool_search", *NUNC_MEMORY_TOOLS)
        )
        return {"allow": list(dict.fromkeys([*policy["allow"], *injected]))}
    deny = [name for name in policy["deny"] if name not in NUNC_MEMORY_TOOLS]
    for i, name in enumerate(deny):
        for prefix in ("invar", "vectl"):
            if name.startswith(prefix + "_"):
                deny[i] = f"mcp__{prefix}__{name[len(prefix) + 1:]}"
                break
    if DIRECT_WRITE_TOOLS.intersection(deny):
        deny.extend(INVAR_WRITE_TOOLS)
    return {"deny": list(dict.fromkeys(deny))}


def _capabilities(policy: dict[str, list[str]]) -> dict[str, str]:
    if "allow" in policy:
        allow = set(policy["allow"])
        filesystem = ("read_write" if FILESYSTEM_WRITE_TOOLS & allow
                      else "read_only" if READ_TOOLS & allow else "none")
        shell = "read_write" if "bash" in allow else "none"
    else:
        deny = set(policy["deny"])
        filesystem = "read_only" if FILESYSTEM_WRITE_TOOLS <= deny else "read_write"
        shell = "none" if "bash" in deny else "read_write"
    return {"filesystem": filesystem, "shell": shell}


@dataclass(frozen=True)
class Persona:
    id: str
    variant: str
    spec: dict[str, Any]


@dataclass(frozen=True)
class Configuration:
    active: dict[str, Persona]
    thinking: dict[str, Any]
    tools: dict[str, Any]
    excluded: frozenset[str] = frozenset()


def _persona_hosts(value: Any, label: str) -> list[str] | None:
    if value is None:
        return None
    if not isinstance(value, list) or not value or not all(
        isinstance(entry, str) and HOST_ID.fullmatch(entry) for entry in value
    ):
        raise ValueError(f"Invalid hosts filter for {label}: {value!r}")
    return list(dict.fromkeys(value))


def _resolve_persona_file(root: Path, overlay: Path | None, name: str) -> Path:
    if overlay is not None:
        candidate = overlay / "agents" / f"{name}.md"
        if candidate.is_file():
            return candidate
    return root / "agents" / f"{name}.md"


def load_configuration(
    root: Path,
    overlay: Path | None,
    *,
    host_id: str | None = None,
) -> Configuration:
    if host_id is not None and not HOST_ID.fullmatch(host_id):
        raise ValueError(f"Invalid host ID: {host_id!r}")
    source = _merged_yaml(root, overlay, "agents")
    models = _merged_yaml(root, overlay, "models")
    if "default" not in models or any(
        not isinstance(value, str) or not MODEL_ID.fullmatch(value) for value in models.values()
    ):
        raise ValueError("models.yaml requires default and model IDs in provider/model-id form")
    agents = _mapping(source.get("agents"), "agents.yaml agents")
    external = _mapping(source.get("externally_managed_personas", {}), "externally_managed_personas")
    if not agents or set(agents) & set(external):
        raise ValueError("Active personas must be non-empty and disjoint from externally managed personas")
    default = _level(source.get("thinking"), "agents.yaml")
    active: dict[str, Persona] = {}
    excluded: set[str] = set()
    thinking: dict[str, str] = {}
    tools: dict[str, dict[str, list[str]]] = {}
    for persona_id, entry in agents.items():
        ident = _identifier(persona_id, "persona ID")
        config = _mapping(entry, ident)
        hosts = _persona_hosts(config.get("hosts"), ident)
        if hosts is not None and host_id not in hosts:
            excluded.add(ident)
            continue
        slot = config.get("model", "default")
        if not isinstance(slot, str):
            raise ValueError(f"Unknown model slot for {ident}: {slot!r}")
        if slot in models:
            model_id = models[slot]
        elif MODEL_ID.fullmatch(slot):
            model_id = slot
        else:
            raise ValueError(f"Unknown model slot for {ident}: {slot!r}")
        variant = _identifier(config.get("variant", "default"), "variant")
        name = ident if variant == "default" else f"{ident}.{variant}"
        text = _resolve_persona_file(root, overlay, name).read_text()
        first, marker, remainder = text.partition("\n---\n")
        if not marker or not first.startswith("---\n"):
            raise ValueError(f"Missing YAML frontmatter: {name}.md")
        frontmatter = _mapping(yaml.safe_load(first[4:]), name)
        description = frontmatter.get("description")
        spawn = frontmatter.get("can_spawn")
        if not isinstance(description, str) or not description.strip() or not isinstance(spawn, bool):
            raise ValueError(f"{name}.md requires a description and boolean can_spawn")
        policy = _tool_policy(frontmatter.get("tools"), name)
        active[ident] = Persona(ident, variant, {
            "id": ident, "prompt": remainder.strip(), "description": description.strip(),
            "model": model_id, "spec_version": "0.1.0",
            "capabilities": _capabilities(policy), "can_spawn": spawn,
        })
        thinking[ident] = _level(config.get("thinking", default), ident)
        tools[ident] = pi_runtime_policy(policy)
    if not active:
        raise ValueError("Active personas must be non-empty after host filtering")
    for persona_id, entry in external.items():
        ident = _identifier(persona_id, "external persona ID")
        config = _mapping(entry, ident)
        if (set(config) != {"spec_owner", "tool_policy", "thinking"}
            or not isinstance(config["spec_owner"], str) or not config["spec_owner"].strip()):
            raise ValueError(f"Invalid externally managed persona: {ident}")
        thinking[ident] = _level(config["thinking"], ident)
        tools[ident] = pi_runtime_policy(_tool_policy(config["tool_policy"], ident))
    return Configuration(
        active,
        {"schema_version": 1, "default": default, "personas": thinking},
        {"personas": tools},
        excluded=frozenset(excluded),
    )


def _atomic_replace_file(dest: Path, content: bytes, mode: int = 0o600) -> None:
    """Replace the directory entry, never open the destination for writing."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    fd, name = tempfile.mkstemp(dir=dest.parent, prefix=f".{dest.name}.")
    temp = Path(name)
    try:
        with os.fdopen(fd, "wb") as output:
            output.write(content)
            output.flush()
            os.fchmod(output.fileno(), mode)
            os.fsync(output.fileno())
        os.replace(temp, dest)
    finally:
        temp.unlink(missing_ok=True)


def json_bytes(value: dict) -> bytes:
    return (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode()


def render_policies(config: Configuration, directory: Path, *, check: bool = False) -> None:
    for name, policy in (("thinking-policy.json", config.thinking), ("tool-policy.json", config.tools)):
        path = directory / name
        rendered = json_bytes(policy)
        if check:
            if not path.is_file() or path.read_bytes() != rendered:
                raise ValueError(f"Policy is missing or stale: {path}")
        else:
            _atomic_replace_file(path, rendered, 0o644)


def _larva_command() -> list[str]:
    encoded = os.environ.get("LARVA_CLI_ARGV_JSON", "").strip()
    if encoded:
        command = json.loads(encoded)
        if not isinstance(command, list) or not command or not all(
            isinstance(part, str) and part.strip() for part in command
        ):
            raise ValueError("LARVA_CLI_ARGV_JSON must be a non-empty JSON string array")
        return command
    candidate = Path.home() / ".local/bin/larva"
    if candidate.is_file() and os.access(candidate, os.X_OK):
        return [str(candidate)]
    found = shutil.which("larva")
    return [found] if found else ["uvx", "--from", "larva>=0.8.12", "larva"]


class Registry:
    def __init__(self, command: list[str], *, managed_state_path: Path | None = None) -> None:
        self.command = command
        self.managed_state_path = managed_state_path

    def _prior_managed(self) -> set[str]:
        path = self.managed_state_path
        if path is None or not path.exists():
            return set()
        if path.is_symlink() or not path.is_file():
            raise ValueError(f"Managed persona ledger must be a regular file: {path}")
        raw = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(raw, dict):
            raise ValueError(f"Invalid managed persona ledger: {path}")
        personas = raw.get("personas", [])
        if not isinstance(personas, list) or not all(
            isinstance(name, str) and PERSONA_ID.fullmatch(name) for name in personas
        ):
            raise ValueError(f"Invalid personas list in managed persona ledger: {path}")
        return set(personas)

    def _write_managed(self, config: Configuration) -> None:
        if self.managed_state_path is None:
            return
        _atomic_replace_file(
            self.managed_state_path,
            json_bytes({"schema_version": 1, "personas": sorted(config.active)}),
            0o644,
        )

    def request(self, *args: str) -> Any:
        result = subprocess.run([*self.command, *args, "--json"], capture_output=True, text=True)
        if result.returncode:
            raise RuntimeError(f"Larva {' '.join(args)} failed: {result.stderr.strip() or result.stdout.strip()}")
        value = json.loads(result.stdout)
        if not isinstance(value, dict) or "data" not in value:
            raise RuntimeError(f"Larva {' '.join(args)} returned an invalid envelope")
        return value["data"]

    def indexed(self, *args: str) -> dict[str, dict]:
        entries = self.request(*args)
        if not isinstance(entries, list) or any(
            not isinstance(entry, dict) or not isinstance(entry.get("id"), str) for entry in entries
        ):
            raise RuntimeError(f"Larva {' '.join(args)} returned invalid records")
        return {entry["id"]: entry for entry in entries}

    def variants(self, ident: str) -> tuple[str, list[str]]:
        metadata = self.request("variant", "list", ident)
        if isinstance(metadata, dict):
            active, names = metadata.get("active"), metadata.get("variants")
            if isinstance(active, str) and isinstance(names, list) and all(
                isinstance(name, str) for name in names
            ) and active in names:
                return active, names
        raise RuntimeError(f"Invalid Larva variant metadata for {ident}")

    def register(self, persona: Persona, existing: dict | None) -> None:
        if existing is not None:
            self.update_contract(persona, existing)
        with tempfile.TemporaryDirectory(prefix="harness-persona-") as directory:
            path = Path(directory) / "spec.json"
            path.write_bytes(json_bytes(persona.spec))
            self.request("register", str(path), "--variant", persona.variant)
        self.request("variant", "activate", persona.id, persona.variant)

    def update_contract(self, persona: Persona, existing: dict) -> None:
        """Larva registers variants only against an identical base contract."""
        spec = persona.spec
        old_caps = _mapping(existing.get("capabilities"), f"{persona.id} capabilities")
        if existing.get("spec_version") != spec["spec_version"] or old_caps.keys() - spec["capabilities"].keys():
            raise RuntimeError(f"Cannot migrate {persona.id}: unsupported registry contract; no variants removed")
        changes = {key: spec[key] for key in ("description", "can_spawn") if existing.get(key) != spec[key]}
        changes.update({f"capabilities.{key}": value for key, value in spec["capabilities"].items()
                        if old_caps.get(key) != value})
        if changes:
            args = []
            for key, value in changes.items():
                args.extend(("--set", f"{key}={str(value).lower() if isinstance(value, bool) else value}"))
            self.request("update", persona.id, *args)

    def retired(self, config: Configuration) -> list[str]:
        registered = self.indexed("list")
        candidates = KNOWN_RETIRED_HARNESS_IDS | self._prior_managed() | set(config.excluded)
        return sorted((candidates & registered.keys()) - config.tools["personas"].keys())

    def sync(self, config: Configuration, *, prune: bool) -> None:
        existing = self.indexed("export", "--all")
        for ident, persona in config.active.items():
            self.register(persona, existing.get(ident))
            if prune:
                active, variants = self.variants(ident)
                if active != persona.variant:
                    raise RuntimeError(f"Larva did not activate {ident}/{persona.variant}")
                for variant in sorted(set(variants) - {active}):
                    self.request("variant", "delete", ident, variant)
        if prune:
            for ident in self.retired(config):
                self.request("delete", ident)
            self.check(config)
        self._write_managed(config)

    def check(self, config: Configuration) -> None:
        issues = [f"retired persona: {ident}" for ident in self.retired(config)]
        specs = self.indexed("export", "--all")
        for ident, persona in config.active.items():
            actual = specs.get(ident)
            if actual is None:
                issues.append(f"missing persona: {ident}")
                continue
            for key, expected in persona.spec.items():
                if actual.get(key) != expected:
                    issues.append(f"{ident}: {key} differs")
            active, variants = self.variants(ident)
            if active != persona.variant or variants != [persona.variant]:
                issues.append(f"{ident}: registry variants differ")
        if issues:
            raise RuntimeError("Larva registry drift:\n" + "\n".join(issues))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    add_overlay_flags(parser)
    parser.add_argument("--host-id", help="override host identifier (default: HARNESS_HOST_ID or <pi_dir>/.host-id)")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true", help="check registry parity without changing it")
    mode.add_argument("--prune", action="store_true", help="prune retired harness IDs and inactive harness variants")
    mode.add_argument("--write-policies", type=Path, metavar="DIR")
    mode.add_argument("--check-policies", type=Path, metavar="DIR")
    args = parser.parse_args()
    try:
        overlay = resolve_overlay(ROOT, args.overlay, args.no_overlay)
        home = Path.home()
        pi_dir = Path(os.path.abspath(Path(os.environ.get("PI_CODING_AGENT_DIR") or home / ".pi/agent")))
        host_id = args.host_id if args.host_id is not None else resolve_host_id(pi_dir)
        config = load_configuration(ROOT, overlay, host_id=host_id)
        policy_dir = args.write_policies or args.check_policies
        if policy_dir is not None:
            render_policies(config, policy_dir, check=args.check_policies is not None)
            print(f"Policies: {len(config.active)} active personas")
            return
        registry = Registry(_larva_command(), managed_state_path=managed_personas_path(home))
        if args.check:
            registry.check(config)
        else:
            render_policies(config, ROOT / ".build/pi/larva")
            registry.sync(config, prune=args.prune)
        print(f"Larva registry: {len(config.active)} active personas")
    except (OSError, RuntimeError, ValueError, yaml.YAMLError) as exc:
        parser.exit(1, f"{exc}\n")


if __name__ == "__main__":
    main()
