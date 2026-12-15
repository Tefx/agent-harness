# Agent Profile Configuration Management

This repository is the public source of truth for reusable agent configuration for Pi Coding Agent, Larva, and Vectl.

## Repository Architecture

`agent-harness` separates public static configuration from machine-specific or private overlays:

- **Public base**:
  - global instructions (`pi/AGENTS.md`, referenced by root `AGENTS.md`)
  - shared skills (`skills/contract-and-simplicity`, `skills/dse-closure`, `skills/harness-rsi`, `skills/system-rewrite`)
  - 21 active persona contracts (`agents/*.md`), semantic slot routing (`models.yaml`), and persona assignments (`agents.yaml`)
  - three Pi extensions (`required-skill-router`, `provider-resilience`, and `reminder.ts` in `pi/extensions/`), prompts (`pi/prompts/`), executable gate/admission scripts (`pi/scripts/`), and base profile (`pi/profile/settings.base.json`, `pi/profile/models.base.json`)
  - canonical public MCP declaration (`mcp/servers.json` for `vectl`)
  - Larva runtime configuration (`pi/larva/config.json`, `pi/larva/model-map.json`, `pi/larva/model-map.openrouter.json`)
- **Optional overlay (`--overlay DIR` / `--no-overlay`)**:
  - A separate checkout at `private/` (ignored by the public repository) can provide `AGENTS.local.md`, `models.overlay.yaml`, `agents.overlay.yaml`, `mcp/servers.overlay.json`, and Pi configuration, extensions, skills, or a `scripts/post_install.py` hook. An explicit selector takes precedence over `HARNESS_OVERLAY_DIR`; `--no-overlay` bypasses discovery. Only use trusted overlays: install sources their `.env` and can execute their post-install script.

## Build and Installation

```bash
python3 scripts/build.py [--overlay DIR|--no-overlay]
./install.sh [--overlay DIR|--no-overlay]
```

- `scripts/build.py` resolves the public base and optional overlay into `.build/`, generating `.build/pi/mcp.json`, merged profile files, and Larva runtime settings and model maps.
- `./install.sh` pins the same resolved overlay for build and registry sync. It installs into `~/.pi/agent` (or `$PI_CODING_AGENT_DIR`) and records ownership in `.harness-managed.json`. Switching to `--no-overlay` removes formerly managed overlay assets and servers from the Pi profile without running the overlay hook. Assets deployed separately by the overlay hook are not managed by Public Core.
- Profile mappings merge recursively, with `_replace: true` and `_delete: true` on mapping entries. Settings lists `packages`, `enabledModels`, and `defaultTools` use ordered union; `~/` in package paths expands before deduplication. `providers.<provider>.models` merges entries by `id`. `${HOME}`, `${OVERLAY_DIR}`, and `${PI_DIR}` in MCP templates expand at build time. Other environment placeholders are not written as values into build output.
- Installation never overwrites old symlink *targets*. It replaces links at their installed paths with regular config files, retains undeclared host settings, and removes formerly managed settings no longer declared. Trust seeds add defaults without replacing existing user values.

## Larva Registry & Policy Ownership

The checked-in authoring layer is:

```text
agents/*.md
agents.yaml
models.yaml
```

`scripts/sync_larva.py` selects the configured Markdown variant of each managed persona. It combines its prompt, model route, thinking level and tools into one Larva 0.10 definition. To synchronize or check the selected home (default `~/.larva`):

```bash
python3 scripts/sync_larva.py --prune
python3 scripts/sync_larva.py --check
```

Inspect installed definitions with `larva persona list` or `larva persona get <id>`. Larva 0.9+ does not load the legacy registry. Transfer any externally owned definitions separately with `larva persona validate` and `larva persona put`; do not use a directory-wide `--prune` on a shared store.

## Authoring Commands, Skills, and Personas

Global reusable artifacts live in this repository; project-specific slash commands live under `<project>/.pi/prompts/` and project-specific skills live under `<project>/.agents/skills/` in the target repository:

1. **Slash commands (`pi/prompts/<name>.md`)**
   - Require YAML frontmatter with a non-empty `description` string (and optional `argument-hint`).
   - Support `${@:-default}` argument expansion and may reference installed public skills under `~/.pi/agent/skills/<skill-name>/SKILL.md` (verified by `tests/test_repository_config.py`).
   - Audit, sweep, and RSI commands should default to read-only inspection unless `fix` or `APPLY` is explicitly passed.
2. **Skills (`skills/<name>/SKILL.md`)**
   - Require YAML frontmatter with non-empty `name` and `description` strings.
   - Loaded on demand via `read` when a task matches the skill description or carries `[REQUIRES_SKILL: <name>]` (enforced before file writes by `pi/extensions/required-skill-router`).
3. **Personas (`agents/<id>.md` or `agents/<id>.<variant>.md` + `agents.yaml`)**
   - Admitted only when requiring a distinct mechanical tool/information boundary, model/thinking route, mutually exclusive cognitive stance, or machine-validated output schema; prefer widening an existing persona or adding a skill when only domain or framework knowledge differs.
   - Frontmatter declares `description`, `scope`, `can_spawn` (`true` for coordinators/builders, `false` for `vectl-planner`, `executor`, and all 7 verification/gate personas), optional model-agnostic `variant`, and `tools.deny` (read-only reviewers must deny filesystem write tools; non-orchestrator personas deny Vectl plan-state/mutation tools as appropriate).
   - Fenced `json`/`yaml` blocks in active persona files are reserved strictly for machine-validated contracts (`vectl-planner`, `verifier.report.v2`, `gate.report.v2`) and checked against `review_report_validator.py` by `tests/test_repository_config.py`.

## Pi Profile & Extensions

- `pi/profile/settings.base.json` stores portable Pi defaults (`nunc` memory-tool and maintenance model defaults, the `pi-larva@^0.10.0` and `pi-nunc@^0.7.0` packages, two-tier `1M` vs sub-`1M` `compaction.modelOverrides`, retry settings) and excludes machine-local fields (per-device identifiers, `lastChangelogVersion`, `defaultProvider`, `defaultModel`).
- Public Core leaves project trust at Pi's default (`ask`) and does not set appearance, terminal, or model-picker preferences. An overlay may set those preferences.
- `pi/larva/config.json` sets `default_persona` (`"general"`), `"switch_mode": "confirm"`, and `"root_session_spawn": "persona"`, and enables `builtin:mcp`, `builtin:codemode`, `builtin:tool-search`, `pi-agent:extensions/required-skill-router`, `pi-agent:extensions/provider-resilience`, and `pi-agent:npm/node_modules/pi-nunc` for bounded subagent execution.
- `pi/scripts/vectl_plan_mutation_admission.py` and `pi/scripts/review_report_validator.py` are installed as executable scripts for Vectl Plan admission and `gate.report.v2` / `verifier.report.v2` validation.

## Deliberately Unmanaged Local State

The repository never tracks or overwrites:

- `~/.pi/agent/auth.json`
- `~/.pi/agent/mcp-oauth/**/tokens.json`
- `~/.pi/agent/sessions/`
- `~/.pi/agent/mcp-cache.json`
- third-party Larva persona IDs and unmanaged Pi assets

`.env`, `.build/`, and `private/` are not tracked. Install can provision missing npm extensions (unless `PI_OFFLINE=1`), and persona pruning is scoped to retired, previously managed, or host-excluded harness IDs.
