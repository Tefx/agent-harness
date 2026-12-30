#!/usr/bin/env python3
"""Render persona policies and synchronize harness-owned Larva personas."""
from __future__ import annotations

import argparse
from fnmatch import fnmatchcase
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import yaml

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from pi.scripts.vectl_plan_mutation_admission import (  # noqa: E402
    _RETIRED_PERSONAS as KNOWN_RETIRED_HARNESS_IDS,
)

PERSONA_ID = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")
MAX_PERSONA_ID_LEN = 128
HOST_ID = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}")
MODEL_ID = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9._-]*(?:/[a-zA-Z0-9][a-zA-Z0-9._:+@-]*)+")
MCP_ALLOW_TOOL = re.compile(r"mcp__[A-Za-z0-9][A-Za-z0-9_-]*__[A-Za-z0-9][A-Za-z0-9_.-]*(?:\*)?")
THINKING_LEVELS = {"off", "minimal", "low", "medium", "high", "xhigh", "max"}
READ_TOOLS = {"read", "glob", "find", "grep", "ls"}
FILESYSTEM_WRITE_TOOLS = {"apply_patch", "edit", "multiedit", "write"}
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
                   union_keys: frozenset[str] = frozenset(),
                   ordered_union_keys: frozenset[str] = frozenset(),
                   models_by_id: bool = False) -> dict:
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
                    path=current_path, union_keys=union_keys,
                    ordered_union_keys=ordered_union_keys, models_by_id=models_by_id,
                )
        elif isinstance(value, list) and key in ordered_union_keys:
            combined = [*(previous if isinstance(previous, list) else []), *value]
            deduped: list[Any] = []
            for entry in combined:
                if entry in deduped:
                    deduped.remove(entry)
                deduped.append(entry)
            result[key] = deduped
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
    if not isinstance(value, str) or len(value) > MAX_PERSONA_ID_LEN or not PERSONA_ID.fullmatch(value):
        raise ValueError(f"Invalid {label}: {value!r}")
    return value


def _level(value: Any, label: str) -> str:
    if not isinstance(value, str) or value not in THINKING_LEVELS:
        raise ValueError(f"Invalid thinking level for {label}: {value!r}")
    return value


def _can_spawn(value: Any, label: str) -> bool | list[str]:
    if isinstance(value, bool):
        return value
    if not isinstance(value, list) or not (1 <= len(value) <= 100):
        raise ValueError(f"{label} requires boolean can_spawn or a list of 1 to 100 persona IDs")
    seen: list[str] = []
    for entry in value:
        ident = _identifier(entry, f"{label}.can_spawn target")
        if ident not in seen:
            seen.append(ident)
    return sorted(seen)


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


def resolve_larva_home(home: Path | None = None) -> Path:
    raw = os.environ.get("LARVA_HOME")
    if raw is None or raw == "":
        return (home or Path.home()) / ".larva"
    path = Path(raw)
    # Node's path.normalize preserves a single trailing separator, unlike pathlib.
    if (not path.is_absolute() or "\0" in raw or os.sep * 2 in raw
            or raw not in (os.path.normpath(raw), os.path.normpath(raw) + os.sep)):
        raise ValueError(f"LARVA_HOME must be a normalized absolute path: {raw!r}")
    return path


def resolve_pi_dir(home: Path | None = None) -> Path:
    base_home = home if home is not None else Path.home()
    raw = os.environ.get("PI_CODING_AGENT_DIR")
    if raw:
        expanded = Path(base_home / raw[2:]) if raw.startswith("~/") else Path(raw).expanduser()
        return Path(os.path.abspath(expanded))
    return Path(os.path.abspath(base_home / ".pi/agent"))


def managed_personas_path(larva_home: Path | None = None) -> Path:
    base = larva_home if larva_home is not None else resolve_larva_home()
    return base / ".managed-personas.json"


MCP_DENY_TOOL = re.compile(r"^mcp__[A-Za-z0-9][A-Za-z0-9_-]*__(?:\*|[A-Za-z0-9_][A-Za-z0-9_*-]*)$")
MCP_EXPOSE_TOOL = re.compile(r"^mcp__[A-Za-z0-9][A-Za-z0-9_-]*__(?:\*|[A-Za-z0-9_][A-Za-z0-9_.-]*\*?)$")
NON_MCP_EXPOSE_TOOL = re.compile(r"^[a-z0-9][a-z0-9_.-]*\*?$")


def _is_valid_tool_entry(name: Any, *, mode: str = "allow") -> bool:
    if not isinstance(name, str) or not name or name != name.strip():
        return False
    if mode == "expose":
        if name.startswith("mcp__"):
            return bool(MCP_EXPOSE_TOOL.fullmatch(name))
        return bool(NON_MCP_EXPOSE_TOOL.fullmatch(name))
    if name.startswith("mcp__"):
        pattern = MCP_DENY_TOOL if mode == "deny" else MCP_ALLOW_TOOL
        return bool(pattern.fullmatch(name))
    return name == name.lower()


def _tool_policy(value: Any, label: str) -> dict[str, list[str]]:
    policy = _mapping(value, label)
    keys = set(policy)
    if not keys or not keys <= {"allow", "deny", "expose"} or {"allow", "deny"} <= keys:
        raise ValueError(f"{label} must declare allow, deny, and/or expose (never both allow and deny)")
    result: dict[str, list[str]] = {}
    for mode in ("allow", "deny", "expose"):
        if mode not in policy:
            continue
        tools = policy[mode]
        if not isinstance(tools, list) or not tools or not all(_is_valid_tool_entry(name, mode=mode) for name in tools):
            raise ValueError(f"{label}.{mode} must be a non-empty list of tool names")
        if mode == "allow":
            unsupported = sorted(
                name for name in tools
                if name not in PORTABLE_ALLOW_TOOLS and not MCP_ALLOW_TOOL.fullmatch(name)
            )
            if unsupported:
                raise ValueError(f"{label} names unsupported portable tools: {unsupported}")
        result[mode] = list(dict.fromkeys(tools))
    return result


def pi_runtime_policy(policy: dict[str, list[str]]) -> dict[str, list[str]]:
    result: dict[str, list[str]] = {}
    if "allow" in policy:
        caps = _capabilities(policy)
        injected = (
            ("tool_search", *NUNC_MEMORY_TOOLS)
            if caps["filesystem"] == "none" and caps["shell"] == "none"
            else ("codemode", "tool_search", *NUNC_MEMORY_TOOLS)
        )
        result["allow"] = list(dict.fromkeys([*policy["allow"], *injected]))
    elif "deny" in policy:
        deny: list[str] = []
        for name in policy["deny"]:
            if name in NUNC_MEMORY_TOOLS:
                continue
            if any(fnmatchcase(mem_tool, name) for mem_tool in NUNC_MEMORY_TOOLS):
                raise ValueError(f"tools.deny pattern {name!r} would block required Nunc memory tools")
            deny.append(f"mcp__vectl__{name[len('vectl_'):]}" if name.startswith("vectl_") else name)
        result["deny"] = list(dict.fromkeys(deny))
    if "expose" in policy:
        result["expose"] = list(dict.fromkeys(policy["expose"]))
    return result


def _capabilities(policy: dict[str, list[str]]) -> dict[str, str]:
    if "allow" in policy:
        allow = set(policy["allow"])
        filesystem = ("read_write" if FILESYSTEM_WRITE_TOOLS & allow
                      else "read_only" if READ_TOOLS & allow else "none")
        shell = "read_write" if "bash" in allow else "none"
    else:
        deny = set(policy.get("deny", []))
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
    external: frozenset[str] = frozenset()


def parse_hosts_filter(value: Any, label: str) -> list[str] | None:
    if value is None:
        return None
    if not isinstance(value, list) or not value or not all(
        isinstance(entry, str) and HOST_ID.fullmatch(entry) for entry in value
    ):
        raise ValueError(f"Invalid hosts filter for {label}: {value!r}")
    return list(dict.fromkeys(value))


def host_matches(hosts: list[str] | None, host_id: str | None) -> bool:
    return hosts is None or host_id in hosts


def _resolve_persona_file(root: Path, overlay: Path | None, name: str) -> Path:
    if overlay is not None:
        candidate = overlay / "agents" / f"{name}.md"
        if candidate.is_file():
            return candidate
    return root / "agents" / f"{name}.md"


def _resolve_persona_local_file(overlay: Path | None, name: str) -> Path | None:
    if overlay is None:
        return None
    local_path = overlay / "agents" / f"{name}.local.md"
    if not local_path.exists():
        return None
    if local_path.is_symlink() or not local_path.is_file():
        raise ValueError(f"Persona supplement must be a regular file: {local_path}")
    if (overlay / "agents" / f"{name}.md").exists():
        raise ValueError(f"Ambiguous persona overlay (both {name}.md and {name}.local.md): {overlay / 'agents'}")
    return local_path


def _merge_tool_policies(base_raw: Any, overlay_raw: Any, label: str) -> dict[str, list[str]]:
    base_policy = _tool_policy(base_raw, label)
    if overlay_raw is None:
        return base_policy
    extra_policy = _tool_policy(overlay_raw, f"{label} (overlay)")
    if ("allow" in base_policy and "deny" in extra_policy) or ("deny" in base_policy and "allow" in extra_policy):
        raise ValueError(f"{label} cannot combine allow and deny across base and overlay tool policies")
    merged: dict[str, list[str]] = {}
    for key in ("allow", "deny", "expose"):
        combined = [*base_policy.get(key, []), *extra_policy.get(key, [])]
        if combined:
            merged[key] = list(dict.fromkeys(combined))
    return merged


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
    consumed_local_supplements: set[Path] = set()
    for persona_id, entry in agents.items():
        ident = _identifier(persona_id, "persona ID")
        config = _mapping(entry, ident)
        allowed_keys = {"model", "variant", "thinking", "hosts", "tools"}
        unknown_keys = set(config) - allowed_keys
        if unknown_keys:
            raise ValueError(f"{ident}: unsupported agent config keys: {sorted(unknown_keys)}")
        variant = _identifier(config.get("variant", "default"), "variant")
        name = ident if variant == "default" else f"{ident}.{variant}"
        local_supplement = _resolve_persona_local_file(overlay, name)
        if local_supplement is not None:
            consumed_local_supplements.add(local_supplement)
        hosts = parse_hosts_filter(config.get("hosts"), ident)
        if not host_matches(hosts, host_id):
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
        text = _resolve_persona_file(root, overlay, name).read_text()
        first, marker, remainder = text.partition("\n---\n")
        if not marker or not first.startswith("---\n"):
            raise ValueError(f"Missing YAML frontmatter: {name}.md")
        frontmatter = _mapping(yaml.safe_load(first[4:]), name)
        description = frontmatter.get("description")
        if not isinstance(description, str) or not description.strip():
            raise ValueError(f"{name}.md requires a non-empty description")
        spawn = _can_spawn(frontmatter.get("can_spawn"), name)
        prompt_body = remainder.strip()
        if not prompt_body:
            raise ValueError(f"{name}.md requires a non-empty prompt body")
        if local_supplement is not None:
            extra_prompt = local_supplement.read_text(encoding="utf-8").strip()
            if not extra_prompt or extra_prompt == "---" or extra_prompt.startswith(("---\n", "---\r\n")):
                raise ValueError(
                    f"{local_supplement} must contain non-empty markdown without YAML frontmatter"
                )
            prompt_body = f"{prompt_body}\n\n{extra_prompt}"
        policy = _merge_tool_policies(frontmatter.get("tools"), config.get("tools"), name)
        persona_thinking = _level(config.get("thinking", default), ident)
        runtime_tools = pi_runtime_policy(policy)
        spec_tools: dict[str, list[str]] = {
            "allow": sorted(runtime_tools.get("allow", [])),
            "deny": sorted(runtime_tools.get("deny", [])),
        }
        if runtime_tools.get("expose"):
            spec_tools["expose"] = sorted(runtime_tools["expose"])
        active[ident] = Persona(ident, variant, {
            "id": ident,
            "description": description.strip(),
            "prompt": prompt_body,
            "model": model_id,
            "thinking": persona_thinking,
            "can_spawn": spawn,
            "tools": spec_tools,
        })
        thinking[ident] = persona_thinking
        tools[ident] = runtime_tools
    if overlay is not None and (overlay / "agents").is_dir():
        for orphan in sorted((overlay / "agents").glob("*.local.md")):
            if orphan not in consumed_local_supplements:
                raise ValueError(f"Orphan persona supplement does not match any configured agent stem: {orphan}")
    if not active:
        raise ValueError("Active personas must be non-empty after host filtering")
    external_ids: set[str] = set()
    for persona_id, entry in external.items():
        ident = _identifier(persona_id, "external persona ID")
        config = _mapping(entry, ident)
        allowed_keys = {"spec_owner", "tool_policy", "thinking"}
        if (
            not set(config) <= allowed_keys
            or not isinstance(config.get("spec_owner"), str)
            or not config["spec_owner"].strip()
        ):
            raise ValueError(f"Invalid externally managed persona: {ident}")
        external_ids.add(ident)
        if "thinking" in config:
            thinking[ident] = _level(config["thinking"], ident)
        if "tool_policy" in config:
            tools[ident] = pi_runtime_policy(_tool_policy(config["tool_policy"], ident))
    all_known = set(active) | set(excluded) | set(external_ids)
    for ident, persona in active.items():
        spawn_targets = persona.spec["can_spawn"]
        if isinstance(spawn_targets, list):
            if ident in spawn_targets:
                raise ValueError(f"{ident}: can_spawn allowlist must not include self ({ident!r})")
            unknown = sorted(set(spawn_targets) - all_known)
            if unknown:
                raise ValueError(f"{ident}: can_spawn names unknown persona ID(s): {unknown}")
    return Configuration(
        active,
        {"schema_version": 1, "default": default, "personas": thinking},
        {"personas": tools},
        excluded=frozenset(excluded),
        external=frozenset(external_ids),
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
    pi_dir = resolve_pi_dir()
    cli = pi_dir / "npm/node_modules/pi-larva/dist/cli.mjs"
    if cli.is_file():
        return ["node", str(cli)]
    candidate = Path.home() / ".local/bin/larva"
    if candidate.is_file() and os.access(candidate, os.X_OK):
        return [str(candidate)]
    found = shutil.which("larva")
    if found:
        return [found]
    raise RuntimeError("Larva CLI executable not found; install pi-larva or set LARVA_CLI_ARGV_JSON")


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

    def _write_managed(self, personas: Iterable[str]) -> None:
        if self.managed_state_path is None:
            return
        _atomic_replace_file(
            self.managed_state_path,
            json_bytes({"schema_version": 1, "personas": sorted(set(personas))}),
            0o644,
        )

    def request(self, *args: str) -> Any:
        result = subprocess.run([*self.command, *args, "--json"], capture_output=True, text=True)
        if result.returncode:
            detail = result.stderr.strip() or result.stdout.strip()
            try:
                err_payload = json.loads(result.stdout)
                if isinstance(err_payload, dict) and err_payload.get("ok") is False:
                    err = err_payload.get("error")
                    if isinstance(err, dict):
                        code = err.get("code", "")
                        msg = err.get("message", "")
                        detail = f"{code}: {msg}" if code and msg else (msg or detail)
            except ValueError:
                pass
            raise RuntimeError(f"Larva {' '.join(args)} failed: {detail}")
        try:
            value = json.loads(result.stdout)
        except ValueError as exc:
            raise RuntimeError(f"Larva {' '.join(args)} returned invalid JSON") from exc
        if not isinstance(value, dict) or value.get("ok") is not True or "data" not in value:
            raise RuntimeError(f"Larva {' '.join(args)} returned an invalid envelope")
        return value["data"]

    def indexed(self, *args: str) -> dict[str, dict]:
        entries = self.request(*args)
        if not isinstance(entries, list) or any(
            not isinstance(entry, dict) or not isinstance(entry.get("id"), str) for entry in entries
        ):
            raise RuntimeError(f"Larva {' '.join(args)} returned invalid records")
        return {entry["id"]: entry for entry in entries}

    def put_all(self, personas: dict[str, Persona]) -> None:
        with tempfile.TemporaryDirectory(prefix="harness-personas-") as directory:
            staging = Path(directory)
            for ident, persona in personas.items():
                (staging / f"{ident}.json").write_bytes(json_bytes(persona.spec))
            result = self.request("persona", "put", str(staging))
        if not isinstance(result, dict):
            raise RuntimeError("Larva persona put returned an invalid record")
        committed = result.get("committed_ids")
        if not isinstance(committed, list) or set(committed) != set(personas):
            raise RuntimeError("Larva persona put did not commit all expected personas")

    def retired(
        self,
        config: Configuration,
        *,
        registered: dict[str, dict] | None = None,
    ) -> list[str]:
        present = registered if registered is not None else self.indexed("persona", "list")
        candidates = KNOWN_RETIRED_HARNESS_IDS | self._prior_managed() | set(config.excluded)
        retained = config.active.keys() | config.external
        return sorted((candidates & present.keys()) - retained)

    def sync(self, config: Configuration, *, prune: bool) -> None:
        prior = self._prior_managed()
        self.put_all(config.active)
        if prune:
            retired_ids = self.retired(config)
            if retired_ids:
                self.request("persona", "rm", *retired_ids)
            self.check(config)
            self._write_managed(config.active)
        else:
            self._write_managed(prior | set(config.active))

    def check(self, config: Configuration) -> None:
        specs = self.indexed("persona", "list", "--full")
        issues = [f"retired persona: {ident}" for ident in self.retired(config, registered=specs)]
        for ident, persona in config.active.items():
            actual = specs.get(ident)
            if actual is None:
                issues.append(f"missing persona: {ident}")
                continue
            for key, expected in persona.spec.items():
                if actual.get(key) != expected:
                    issues.append(f"{ident}: {key} differs")
        if issues:
            raise RuntimeError("Larva registry drift:\n" + "\n".join(issues))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    add_overlay_flags(parser)
    parser.add_argument("--host-id", help="override host identifier (default: HARNESS_HOST_ID or <pi_dir>/.host-id)")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true", help="check registry parity without changing it")
    mode.add_argument("--prune", action="store_true", help="prune retired harness IDs")
    mode.add_argument("--write-policies", type=Path, metavar="DIR")
    mode.add_argument("--check-policies", type=Path, metavar="DIR")
    args = parser.parse_args()
    try:
        overlay = resolve_overlay(ROOT, args.overlay, args.no_overlay)
        home = Path.home()
        pi_dir = resolve_pi_dir(home)
        host_id = args.host_id if args.host_id is not None else resolve_host_id(pi_dir)
        config = load_configuration(ROOT, overlay, host_id=host_id)
        policy_dir = args.write_policies or args.check_policies
        if policy_dir is not None:
            render_policies(config, policy_dir, check=args.check_policies is not None)
            print(f"Policies: {len(config.active)} active personas")
            return
        larva_home = resolve_larva_home(home)
        registry = Registry(_larva_command(), managed_state_path=managed_personas_path(larva_home))
        if args.check:
            registry.check(config)
        else:
            registry.sync(config, prune=args.prune)
        print(f"Larva registry: {len(config.active)} active personas")
    except (OSError, RuntimeError, ValueError, yaml.YAMLError) as exc:
        parser.exit(1, f"{exc}\n")


if __name__ == "__main__":
    main()
