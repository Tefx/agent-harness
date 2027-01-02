# Agent Profile Configuration Management

This repository is the public source of truth for reusable configuration across Pi Coding Agent (`1.11+` tested baseline), Larva (`pi-larva@^0.13.1`), Nunc (`pi-nunc@^0.7.3`, requiring Node `>= 22.19` and npm `>= 11.5.1`), and Vectl (`vectl>=0.10.0`).

## Repository Architecture

`agent-harness` separates portable Public Core configuration from machine-specific or private overlays:

- **Public Core**:
  - global instructions (`pi/AGENTS.md`, indexed by root `AGENTS.md`)
  - four shared on-demand skills (`skills/contract-and-simplicity`, `skills/dse-closure`, `skills/ui-craft` with `profiles/{web,apple-native,tui,agentic-ax}.md`, and `skills/system-rewrite`)
  - 20 active persona contracts (`agents/*.md`), semantic capability slots (`models.yaml`), and persona routes (`agents.yaml`)
  - six Pi extensions (`required-skill-router`, `provider-resilience`, `reminder.ts`, `btw`, `latex-render`, and `sticky-reader` in `pi/extensions/`), eight workflow prompt commands (`pi/prompts/*.md`), three executable admission/validation/UI-verification scripts (`pi/scripts/`), and base Pi profile (`pi/profile/settings.base.json`, `pi/profile/models.base.json`)
  - canonical public MCP declaration (`mcp/servers.json` for `vectl` with `"exposure": "deferred"`)
  - Larva runtime configuration and transport maps (`pi/larva/config.json`, `pi/larva/model-map.json`, `pi/larva/model-map.openrouter.json`, plus generated `model-map.codex.json`)
- **Optional Overlay (`--overlay DIR` / `--no-overlay`)**:
  - Resolved in order: explicit CLI flag (`--overlay DIR` or `--no-overlay`) $\to$ `$HARNESS_OVERLAY_DIR` $\to$ populated `private/` directory (ignored if absent or containing only `.git`).
  - May supply `AGENTS.local.md`, `hosts.yaml`, `models.overlay.yaml`, `agents.overlay.yaml`, `agents/<name>.md` overrides, `mcp/servers.overlay.json`, `pi/settings.overlay.json`, `pi/models.overlay.json`, `pi/larva/*.overlay.json`, `pi/trust.seed.json`, `pi/legacy-managed.json`, `skills/<name>/SKILL.md`, `pi/extensions/*`, `pi/prompts/*.md`, `.env`, and `scripts/post_install.py`.
  - **Trust warning**: Only use trusted overlays—`./install.sh` sources `overlay/.env` (falling back to `<repo>/.env` when absent) and executes `overlay/scripts/post_install.py`.

## Build, Sync, and Validation CLI Reference

```bash
# Full build + install + Larva registry prune/sync (requires standalone Git checkout, not linked worktree or /tmp)
./install.sh [--overlay DIR | --no-overlay] [-v | --verbose]

# Render .build/pi artifacts only, or also deploy into $PI_CODING_AGENT_DIR (~/.pi/agent) and $LARVA_HOME (~/.larva)
uv run python3 scripts/build.py [--overlay DIR | --no-overlay] [--install] [-v | --verbose]

# Synchronize, prune, verify, or export Larva persona definitions and compiled policies
uv run python3 scripts/sync_larva.py [--overlay DIR | --no-overlay] [--host-id ID] [--prune | --check | --write-policies DIR | --check-policies DIR]

# Validate Gate/Verifier v2 reports and caller bindings (--binding required for lifecycle evidence_disposition)
uv run python3 pi/scripts/review_report_validator.py [--kind {auto,gate,verifier}] (--binding PATH | --schema-only | --binding-only) [INPUT|-]

# Offline Vectl Plan-definition admission adapter (writes digest-bound JSON verdict to --verdict; reject also exits 0)
uv run python3 pi/scripts/vectl_plan_mutation_admission.py --base BASE_YAML --candidate CANDIDATE_YAML --verdict VERDICT_JSON

# Portable headless-Chromium UI/TUI verification & visual comparison CLI (requires system Chrome/Chromium + playwright-core)
node pi/scripts/ui_verify.mjs {doctor,probe,compare,filmstrip,tui} ...
```

### Merge, Expansion & Transaction Semantics

- **Recursive mapping & list merges**: Mappings merge recursively with `_replace: true` and `_delete: true` control markers. `settings` lists (`packages`, `enabledModels`, `defaultTools`) and Larva lists (`extension_sources`, `prefix_rules`) use ordered deduplicated union (`~/` in `packages` expands before deduplication). `providers.<provider>.models` merges entries by `id` (supporting per-entry `_delete: true`).
- **Build-time vs. install-time substitution**: `${HOME}`, `${OVERLAY_DIR}`, and `${PI_DIR}` expand at build time in MCP configurations. Other `${VAR}` placeholders remain literal in `.build/pi/mcp.json` and materialize from `os.environ` at install time only when the entire `env`/`headers` value matches `${VAR}` and `VAR` is set in the environment. Portable MCP fields (`directTools`, `excludeTools`, `toolExposure`) normalize in harness-generated MCP config to Pi native `exposure` (`"deferred"` default in the harness converter) and `toolExposure` (`"direct"` / `"hidden"`).
- **Additive `.local.md` supplements & overlay scripts**: Overlays can extend public skills (`overlay/skills/<name>/SKILL.local.md`), prompt commands (`overlay/pi/prompts/<name>.local.md`), and personas (`overlay/agents/<name>.local.md`) without copying the full public base file, merge additive per-persona `tools` entries (`deny` / `expose` / `allow`, never combining `allow` and `deny`) in `agents.overlay.yaml`, and ship additional executable scripts under `overlay/pi/scripts/` (installed alongside the shipped public scripts in `~/.pi/agent/scripts/` and reconciled via `.harness-managed.json`). Rendered supplemented skills and prompts are materialized into `~/.pi/agent/.rendered/` on install (decoupled from build-only `.build/pi/` runs) and pruned cleanly on `--no-overlay --install`.
- **Per-destination atomicity, file ownership & recovery**: `./install.sh` replaces regular files atomically in their target directory (never writing through symlinks to mutate external targets) and swaps managed asset symlinks via temporary directories, recording ownership in `~/.pi/agent/.harness-managed.json` and `~/.larva/.managed-personas.json`. `settings.json` merges top-level keys, `mcp.json` preserves unmanaged servers (backing up legacy `mcp-adapter.json` to `mcp-adapter.json.bak.*`), and `trust.json` merges only when an overlay provides `pi/trust.seed.json` (existing host decisions win); `AGENTS.md`, `models.json` (automatically backed up to `0600` `models.json.bak.*` on first install when a differing non-empty file already exists—migrate custom models into `pi/profile/models.base.json` or `pi/models.overlay.json`), the three shipped scripts under `~/.pi/agent/scripts/` (`vectl_plan_mutation_admission.py` when Vectl is configured, `review_report_validator.py`, and `ui_verify.mjs`, plus any overlay scripts tracked in `.harness-managed.json`), and Larva's `config.json` plus `model-map{,.codex,.openrouter}.json` are declaratively harness-owned. Replacement is atomic **per destination file**, not an all-or-nothing transaction across `build.py --install`, `pi update --extensions` (skipped when `PI_OFFLINE=1` or minimum package versions are already satisfied; offline deployment still runs Larva registry sync via `~/.pi/agent/npm/node_modules/pi-larva/dist/cli.mjs`, `~/.local/bin/larva`, `PATH`, or `LARVA_CLI_ARGV_JSON`), `post_install.py`, and `sync_larva.py --prune`; if an interrupted network/hook step fails mid-run, re-run `./install.sh` and verify parity with `uv run python3 scripts/sync_larva.py --check`. Running `--no-overlay` against an existing overlay profile reconciles formerly managed overlay links, rendered `.rendered/` supplements, overlay scripts, and MCP servers out and skips `overlay/scripts/post_install.py` (it may still source a root `<repo>/.env` if present; assets written outside `.harness-managed.json` by a custom hook remain hook-owned).

## Declarative Per-Host Gating (`hosts.yaml`)

Multi-host overlays can gate MCP servers, per-server environment keys, tool-exposure overrides, skills, settings packages, and overlay personas by host identity without maintaining per-machine branches:

- **Host ID resolution**: `sync_larva.py --host-id ID` (sync override) $\to$ `$HARNESS_HOST_ID` $\to$ `<pi_dir>/.host-id` (regular non-symlink single-line file). When no host ID is set, un-gated entries remain active while any entry declaring a `hosts` list fails closed (excluded).
- **`overlay/hosts.yaml` schema**:
  - `hosts`: map of valid host identifiers (`host-lab`, `host-personal`, `host-work`, etc.); undeclared host references in `asset_hosts` fail the build.
  - `asset_hosts.mcp_servers.<server>`: host allowlist for including the MCP server.
  - `asset_hosts.mcp_server_env.<server>.<ENV_KEY>`: host allowlist for retaining specific `env` entries on an included server.
  - `asset_hosts.mcp_tool_exposure.<server>.<tool_or_glob>`: host allowlist for `toolExposure` / `directTools` promotion entries (note: omitting a promotion falls back to the server's base `exposure`, such as `"deferred"`, rather than revoking execution permission).
  - `asset_hosts.skills.<skill_name>`: host allowlist for linking the skill into `<pi_dir>/skills/`.
  - `asset_hosts.packages.<package_spec>`: host allowlist for retaining specific `settings.packages` entries (matching either the raw or `~/`-expanded package spec).
- **Host-gated personas**: `agents.overlay.yaml` entries may set `hosts: [host-a, ...]` to register a persona only on matching hosts while pruning it from `~/.larva` on excluded hosts.

## Authoring Commands, Skills, Extensions, and Personas

Global artifacts live in this repository; project-local slash commands live in `<project>/.pi/prompts/` and project-local skills live in `<project>/.agents/skills/` (both loaded by Pi only after project trust is granted via `/trust`):

1. **Prompt-Template Slash Commands (`pi/prompts/<name>.md`)**
   - Filename `<name>.md` registers `/<name>`. Non-empty `description` YAML frontmatter is enforced by `tests/test_repository_config.py` (Pi itself falls back to line 1 for unmanaged user templates); optional `argument-hint` uses `<required>` and `[optional]` notation.
   - **Argument substitution & quoting**: Pi tokenizes arguments with shell-like quotes (`/cmd "two words"`, `\"` escape inside quotes; apostrophes like `doesn't` stay literal) before substituting `$1`, `$2`, `$@` / `$ARGUMENTS`, `${1:-default}`, `${@:-default}`, `${@:N}`, and `${@:N:L}` (1-based slices). Templates expand to prompt text rather than parsing CLI flags; audit, sweep, and visual-critique templates must default to read-only inspection unless `fix` is explicitly requested (while `/fix` defaults to bounded Tier 1 write-fix unless `read-only` is passed).
2. **Skills (`skills/<name>/SKILL.md`)**
   - Require YAML frontmatter with non-empty `name` (matching the parent directory `<name>`) and `description`.
   - Loaded on demand via `read`, explicit `/skill:<name> [args]`, or `[REQUIRES_SKILL: <name>]` / `required_skills` task tags (enforced before mutating tool calls by `required-skill-router`). Optional `disable-model-invocation: true` restricts a skill to manual `/skill:<name>` invocation; Pi's `enableSkillCommands` setting controls `/` completion discovery without blocking manual `/skill:<name>` entry.
3. **Runtime Extensions (`pi/extensions/<name>`)**
   - Use TypeScript/ESM against `ExtensionAPI` when a command needs interactive TUI panels (`pi.registerCommand`, e.g., `/reminders`, `/skill-router-status`), keyboard shortcuts, lifecycle event hooks (`before_agent_start`, `context`, `message_end`, `agent_settled`, `session_start`/`session_shutdown`), or deterministic `tool_call` admission.
4. **Personas (`agents/<id>[.<variant>].md` + `agents.yaml` + `models.yaml`)**
   - Admitted only when requiring a distinct four-tuple $(\Gamma, \theta, P_{\text{posture}}, S_{\text{contract}})$.
   - Frontmatter requires `description`, boolean `can_spawn`, and `tools` declaring **exactly one** non-empty `allow` or `deny` list:
     - `tools.allow`: accepts portable core tools (`read`, `glob`, `find`, `grep`, `ls`, `apply_patch`, `edit`, `multiedit`, `write`, `bash`, `webfetch`, `websearch`, `google_search`) and canonical named MCP tools or prefix globs (`mcp__<server>__<tool>[*]`; bare `mcp__<server>__*` is rejected). `sync_larva.py` automatically injects `tool_search` and `nunc_memory_read`/`nunc_memory_patch`, adding `codemode` only when filesystem or shell capabilities are present.
     - `tools.deny`: normalizes `vectl_*` shorthands to `mcp__vectl__*` and preserves `nunc_memory_*` access.
   - `agents.yaml` also supports `externally_managed_personas` (`spec_owner`, optional `thinking` and `tool_policy`) so externally owned Larva personas are preserved across `sync_larva.py --prune`.
   - Fenced `json`/`yaml` blocks in active `agents/*.md` files are reserved strictly for machine-validated contracts (`vectl-planner`, `verifier.report.v2`, `gate.report.v2`).

## Pi Profile, Compaction & Runtime Settings

- `pi/profile/settings.base.json` declares portable defaults while leaving device/operator fields (`defaultProvider`, `defaultModel`, `defaultProjectTrust`, `theme`, `terminal`, `lastChangelogVersion`) to the host or overlay:
  - `defaultTools`: `["+grep", "+find", "+ls", "+codemode", "+tool_search"]`.
  - `compaction.modelOverrides`: exact-model `reserveTokens` bands paired with `models.base.json` overrides (`openai/gpt-6.1-terra` `500k` context window for a `490,784`-token Nunc extraction limit; `680000` on `1M` Vertex Gemini Carbon and Neon for `368,576` triggers; `800000` on `gemini-helium` and OpenRouter Gemini/Sol/Astra; `128000` on `512k` direct `openai/gpt-6.2-sol` for a `384,000` trigger; `144000` on `400k` direct `openai/gpt-6.3-astra` for a `256,000` trigger; `310000` on `openrouter/x-ai/grok-4.7`). These hard triggers are distinct from `provider-resilience`'s idle TUI threshold (`> 260k` when effective hard trigger `>= 350k`, `> 200k` otherwise, plus `>= 40k` retireable non-`nunc-memory` tokens).
  - `nunc`: enables `memoryTools: true` and configures maintenance fallback routes (`openai/gpt-6.1-terra:medium` $\to$ `google-vertex/gemini-helium:low` $\to$ `openai/gpt-6.2-sol:low` $\to$ `session:low`). Note that selecting an external maintenance model sends selected session context to that provider during memory maintenance without changing the main chat model.
- `pi/larva/config.json` sets `"default_persona": "general"`, `"switch_mode": "confirm"`, `"root_session_spawn": "persona"`, `max_depth: 2`, `max_active_runs: 32`, and subagent `extension_sources` (`builtin:mcp`, `builtin:codemode`, `builtin:tool-search`, `required-skill-router`, `provider-resilience`, `pi-nunc`).

## Deliberately Unmanaged Local State

Public Core installation never tracks or overwrites:

- `~/.pi/agent/auth.json` *(note: a trusted private overlay's `post_install.py` hook may provision configured custom-provider keys here if explicitly programmed to do so)*
- `~/.pi/agent/mcp-auth.json` *(Pi 1.10+ native MCP OAuth store)* and legacy `~/.pi/agent/mcp-oauth/**/tokens.json`
- `~/.pi/agent/sessions/` and `~/.larva/state/sessions/`
- `~/.pi/agent/mcp-cache.json`
- unmanaged user skills, prompts, extensions, settings keys, and externally owned Larva personas

`.env`, `.build/`, and `private/` remain gitignored in Public Core.
