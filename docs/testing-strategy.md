# Testing Strategy

This repository tests durable mechanical contracts, configuration invariants, and safety boundaries. Tests keep operator-chosen host preferences (`defaultModel`, `theme`, `trust.json`) and ordinary documentation phrasing flexible while intentionally pinning canonical structural contracts (the 21-role roster, 4 shared skills, 8 workflow prompt names, schema keys, prompt byte ceilings, and zero-leakage redlines).

## Test Tiers & Coverage Boundaries

1. **Offline Build, Overlay & Host-Gating Contracts (`tests/test_build_outputs.py`)**
   - `scripts/build.py [--overlay DIR|--no-overlay]` renders valid native Pi JSON (`mcp.json`, `models.json`, `settings.base.merged.json`), merged `AGENTS.md`, and Larva runtime/model-map artifacts (`config.json`, `model-map.json`, `model-map.codex.json`, `model-map.openrouter.json`) without touching `~/.pi/agent`;
   - verifies `hosts.yaml` per-host filtering (`mcp_servers`, `mcp_server_env`, `mcp_tool_exposure`, `skills`, `packages`, undeclared-host rejection), `models` merge-by-`id`, ordered union keys, and `npm_package_needs_update` version comparison.
2. **Isolated Installation & Shell Entry Guards (`tests/test_installation.py`)**
   - `scripts/build.py --install` reconciles `.harness-managed.json` symlinks, preserves unmanaged user files/MCP servers, replaces legacy symlinks without mutating their targets, materializes install-time `${VAR}` env secrets, switches cleanly between `--overlay` and `--no-overlay`, and prunes only dead `child-<pid>-*` runtimes;
   - `install.sh` CLI help/argument parsing and linked-worktree rejection are verified before any destination mutation.
3. **Larva Compilation & SDK Runtime Integration (`tests/test_sync_larva.py`, `tests/test_larva_*.py`)**
   - `scripts/sync_larva.py` unit tests verify variant selection, host-gated persona pruning, `externally_managed_personas` preservation, closed-world `tools.allow` (`mcp__<server>__<tool>[*]`) / `tools.deny` / `tools.expose` compilation (confirming `vectl-orchestrator`, `vectl-planner`, and the 6 read-only reviewers deny filesystem writes while `vectl-planner` pre-exposes `mcp__vectl__*` and `software-architect` retains file tools for specs), and `can_spawn` metadata;
   - SDK-backed integration tests (`test_larva_subagent_runtime.py`, `test_larva_tool_policy_runtime.py`) run against the installed Node + native Pi SDK + `pi-larva@^0.13.1` in isolated temporary `HOME` / `LARVA_HOME` / `PI_CODING_AGENT_DIR` directories (skipping cleanly when Node, native Pi, or `pi-larva` is absent on minimal CI hosts), verifying subagent lifecycle, runtime tool allow/deny/expose enforcement, default `"switch_mode": "confirm"` gating, and `/tree` branch-rewind continuity.
4. **Runtime Extensions & Deterministic Sidecar Validators (`tests/test_extensions_harnesses.py`, `tests/test_latex_render_extension.py`, `tests/harnesses/*.mjs`, `tests/test_plan_mutation_admission.py`, `tests/test_review_report_validator.py`, `tests/test_ui_verify.py`)**
   - Node harnesses (`provider_resilience.test.mjs`, `extension_system_prompt.test.mjs`, `reminder.test.mjs`, `required_skill_router.test.mjs`, `btw.test.mjs`, `latex_render.test.mjs`, `sticky_reader.test.mjs`, `native_mcp_loading.mjs`) exercise Gemini signature/leak stripping (including retry attempts), discrete Google `thinkingLevel` routing for unnumbered Gemini models (`gemini-helium`), window-calibrated idle compaction + Nunc carrier readiness, Pi 1.11 structured `systemPromptOptions.sections` guard (preventing `before_agent_start` from overwriting active Larva personas), `/reload` timer preservation + `> 50 KB` multi-line `list_reminders` truncation retention, `[REQUIRES_SKILL]` / `/skill:<name>` gating, `blind-tester` ($\Gamma_5$) path/`codegraph_explore` blocking, universal `codegraph_explore` absolute `projectPath` admission, patch-stamped test-file rejection, `/btw` Unix-socket side-chat handoffs/compaction deferral/completions, `/sticky-reader` branch refresh/code-block wrapping, and `/latex` Markdown normalization/image-rendering/mode switching;
   - Python unit/integration suites verify `vectl_plan_mutation_admission.py` (immutable history, retired roles, concrete concurrent file collisions, 18-file step guard, 12-wave / 24-step post-gate repair ceiling, split-phase `depends_on` inversion), `review_report_validator.py` (`gate.report.v2`, `verifier.report.v2`, `review.report.binding.v1`, and `evidence_disposition`), and `ui_verify.mjs` (clean vs. defective DOM/reflow/canvas probes, 3-way visual `compare`, interaction `filmstrip`, PTY `tui` width/exit-code reporting, and sibling `ui_verify.*.mjs` plugin lifecycle hooks).
5. **Repository Schema Parity & Zero-Leakage Redline (`tests/test_repository_config.py`)**
   - Verifies 1-to-1 consistency across `models.yaml`, `agents.yaml`, `pi/profile/settings.base.json` compaction overrides, `pi/larva/model-map*.json`, `skills/*/SKILL.md` (`name == parent_dir`), `pi/prompts/*.md` frontmatter and skill references, active persona `can_spawn` / fenced machine schemas, and prompt byte caps;
   - Scans tracked files, untracked non-ignored files (including NUL-containing binary payloads), and full Git commit/diff history against generic structural `PUBLIC_REDLINE` markers while ignoring `private/` overlays (where operator-specific wordlists live).
6. **Opt-In Live Host Deployment Parity (`tests/live/test_deployed_state.py`)**
   - Excluded from default `uv run pytest` via `pyproject.toml` (`norecursedirs`) so offline CI never depends on developer host state; run explicitly after `./install.sh` to verify that live `~/.pi/agent` and `~/.larva` match freshly rendered sources and `sync_larva.py --check`.

## Running Tests

```bash
uv sync --locked --group dev

# Default hermetic offline + SDK harness suite
uv run pytest

# Opt-in live host deployment parity check (read-only against ~/.pi/agent and ~/.larva)
uv run pytest tests/live/test_deployed_state.py
```

GitHub Actions (`.github/workflows/ci.yml`) runs full-history (`fetch-depth: 0`) redline checks, provisions pinned Pi SDK / `pi-larva` / `pi-nunc` plus optional LaTeX image-rendering and `playwright-core` UI-verification packages outside the checkout so the full public suite executes with zero skipped tests, and verifies an isolated clean `--no-overlay` install plus `sync_larva.py --check` and `tests/live/test_deployed_state.py`.
