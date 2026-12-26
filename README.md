# Agent Harness

> Models generate possibilities; the harness supplies engineering discipline.

**Agent Harness** is a declarative engineering layer around **[Pi Coding Agent](https://pi.dev)**, **[Vectl](https://github.com/Tefx/vectl)**, **[Nunc](https://github.com/Tefx/pi-nunc)**, and **[Larva](https://github.com/Tefx/larva)**. Instead of stuffing permissions, workflows, memory, and vendor model names into ever-longer prompts, it puts decidable invariants in runtime code, scales multi-module work through a deterministic dependency graph, and keeps instructions focused on first-principles engineering judgment.

![Agent Harness Overview](docs/assets/overview.png)

## Core Ideas

### 1. Laws and Lenses Over Checklists

Most agent failures on real codebases trace to four habits: agreeing with flawed premises, piling patches onto duplicate state, editing a narrow search hit without checking callers or peers, and blurring external trust boundaries with internal cooperative code.

Always-on instructions (`pi/AGENTS.md`) stay compact and encode four conservation laws rather than procedural checklists:

1. **Falsify in the Native Substrate & Calibrate Trust Boundaries**: Separate symptoms from proven causes (`Hold / Revise / Split`) within the module's real execution substrate and operating envelope, read complete enclosing functions/classes (`entry..exit`), validate untrusted inputs strictly at external boundaries, and reject synthetic internal monkey-patching boilerplate.
2. **Conserve State Dimensionality & Project Downward**: Eliminate both over-parameterization (duplicate helpers, flag soup, dead aliases, disproportionate custom sub-engines) and semantic conflation (collapsing independent facts that diverge off the happy path), resolving asymmetries by deleting redundant structures before adding wrappers.
3. **Close the Full Neighborhood**: Lift every defect or edit across upstream producers, horizontal siblings, shared helpers, and downstream consumers in one pass across **Data** (operator order and 1-to-1 seam gluing), **State** (single authority and lifecycle symmetry), and **Execution** ($\mathcal{O}(1)$ precondition admission and atomic recovery).
4. **Protect Scope, Follow Through & Escalate Explicitly**: Keep read-only inquiries and explicit holds strictly read-only across async wakes, carry authorized changes and resolved design choices through to verified completion in the same turn, and pause only at six hard escalation boundaries (outside target, irreversible data/hardware loss, external spend, product ambiguity, user prohibition, or unverified destructive state) while keeping failure paths state-preserving.

When deeper inspection is needed, on-demand skills (`contract-and-simplicity`, `dse-closure`, `system-rewrite`) project code through the **Data · State · Execution** prism across both **vertical end-to-end pathways** and **horizontal cross-file consistency**.

![Laws and Lenses](docs/assets/laws-and-lenses.png)

### 2. Proportional Scaling & Deterministic Task DAG (`Vectl`)

Conversation history is a poor state machine for multi-module engineering, yet creating a formal plan for a two-line fix wastes context. Overhead scales strictly with topological complexity (see [`docs/architecture.md`](docs/architecture.md#2-deterministic-task-orchestration-vectl) for full DAG and convergence semantics):

- **Tier 0 — Mechanical Sync & Release**: Version bumps, packaging, and config/doc syncs execute directly with zero plan mutations.
- **Tier 1 — Settled Local Change** (one owner, $\le 5$ cohesive same-stack mutable production files, zero cross-track dependencies, no requested milestone gate; sized by ownership and dependencies rather than file bytes): Executes directly in an engineer session or dispatches one specialist engineer in an isolated worktree with direct diff and test verification—no plan ceremony or separate phase gate.
- **Tier 2 — Milestone Features & Multi-Wave DAGs**: Compiles into an explicit **Vectl** Directed Acyclic Graph (`mcp/servers.json`):
  - *Cohesive single-package floor ($\le 12$ same-stack production files, $\le 150\text{ KB}$ active source)* stays in **one** implementation step followed directly by `<phase>.gate` so mechanism, callers, tests, and docs share zero-loss context.
  - *Multi-step decomposition*: when a shared cross-module seam is newly introduced or modified (*Case A*), **`Wave 1`** lands the compiled shared mechanism plus one unstubbed `Consumer(Producer(x))` tracer test before **`Wave 2`** fans out parallel policy/adapter/UI slices; when shared seams already compile in `HEAD` (*Case B*), structural simplifications (`Bucket 2` $\Pi_{\downarrow}$) run ahead of or directly in parallel (`depends_on: []`) across disjoint tracks.
  - *Peer terminal barrier & three-tier autonomous self-correction*: Plan state, branch-scoped claims, and commit-bound receipts persist on disk, respecting commit-history constraints before post-gate squashes. Cross-stack or public-wire phases claim terminal verifiers alongside `gate-reviewer`, deferring and resuming (`DELTA`) them together on failure through a three-tier self-correction ladder (monotonic whole-orbit repair $\to$ autonomous `software-architect` clean-slate / scope-boundary arbitration $\to$ human escalation only at hard boundaries or the 12-wave safety ceiling).

![Vectl Deterministic DAG](docs/assets/deterministic-dag.png)

### 3. Semantically Inert Code Guardrails

Decidable boundaries belong in executable code; open-world design trade-offs belong to model judgment:

- **Plan-definition admission & runaway fuse** (`pi/scripts/vectl_plan_mutation_admission.py`): Gates Vectl plan-definition mutations—preserving completed/rejected history, blocking retired role IDs, bounding each non-consolidation step to $\le 18$ concrete mutable production files, rejecting newly introduced concrete production-file collisions across concurrent unordered writable steps, and bounding post-gate serial code-repair waves (`12` waves / `24` steps) while leaving upfront DAG depth unconstrained.
- **Compiled tool, spawn & role-switch locks** (`scripts/sync_larva.py` + `pi/larva/config.json`): Compiles frontmatter into Larva policies so `vectl-orchestrator`, `vectl-planner`, and the six read-only reviewers hold no filesystem-write tools (`software-architect` denies Vectl mutations while retaining file tools for authorized specs), leaf verifiers cannot spawn subagents, and `"switch_mode": "confirm"` requires TUI confirmation on `larva_persona_switch`.
- **Required-skill, tool-admission & black-box barrier** (`pi/extensions/required-skill-router`): Blocks mutating calls on `[REQUIRES_SKILL: ...]` tasks until the required skill is loaded (via `read` or `/skill:<name>`), requires an explicit absolute `projectPath` on `codegraph_explore`, blocks creation of patch-stamped grab-bag test files (`test_wave*_closure`, etc.), and blocks `blind-tester` ($\Gamma_5$) from calling `codegraph_explore` or reading/searching internal `src/` paths.
- **Caller-bound report validation** (`pi/scripts/review_report_validator.py`): Validates `verifier.report.v2` and `gate.report.v2` payloads against caller-supplied `review.report.binding.v1` target, scope, authority, and requirement bindings before lifecycle consumption (`QUICK`/`FOCUSED` passes remain bounded and cannot close a phase; target-repo harness blind spots surface via `project_harness_gap` findings/warnings).
- **Provider resilience & `/reload` continuity** (`pi/extensions/provider-resilience`, `pi/extensions/reminder.ts`): Normalizes cross-model reasoning signatures, routes unnumbered Gemini models (such as `gemini-helium`) to discrete Google `thinkingLevel` payloads, strips streamed Gemini role-boundary leaks before persistence (including retry attempts), retries transient empty/malformed stream stops without mutating user-selected reasoning effort, runs window-calibrated idle TUI compaction (`> 260k` on $\ge 800\text{k}$ windows, `> 200k` on $< 800\text{k}$ windows, gated on $\ge 40\text{k}$ retireable non-`nunc-memory` tokens) once Larva is ready and idle, and preserves pending timers across `/reload`.

### 4. Clean Context, Deferred Tools & Empirical Evolution

Long-running work degrades when static schemas bloat every request, builders grade their own code, or exploration noise accumulates in one window:

- **Structured memory, clean subagents & lean tool exposure**: **Nunc** maintains persistent branch-local working-memory slots across compactions, **Larva** isolates implementation and adversarial verification in fresh subagents, **`tool_search`** discovers `"exposure": "deferred"` MCP tools (such as `vectl`) on demand instead of injecting full schemas on Turn 1, and **`codemode`** runs high-compression read-only reductions in a QuickJS sandbox.
- **21 roles across 4 layers and 5 clusters**: Roles partition work by permission boundary, cognitive stance, model/thinking route, and output contract rather than corporate titles. In the chart below, `orchestrator` and `planner` denote `vectl-orchestrator` and `vectl-planner`, and card badges show each role's semantic capability slot from [`agents.yaml`](agents.yaml) (mapped to concrete provider models in [`models.yaml`](models.yaml)):
  1. *General Coordination & System Governance (2)*: `general` for daily cross-domain coordination; `forgemaster` for governing roles, skills, commands, routing, and harness evolution.
  2. *Architecture, Science & Design (3)*: `software-architect` owns cross-module contracts, consulting read-only specialists (`structural-auditor`, `pathway-auditor`, `doc-reviewer`, `archimedes`, `uiux-designer`) for codebase/contract/scientific/UI analysis and reserving `general` for lightweight external primary-source documentation or license checks.
  3. *Planning & Orchestration (2)*: `vectl-orchestrator` owns plan claims, isolated worktrees, and Git integration; `vectl-planner` compiles settled obligations into conflict-free dependency DAGs.
  4. *Engineering & Operations (7)*: `executor` plus four domain engineers (`software-engineer`, `frontend-engineer`, `devops-engineer`, `embedded-firmware-engineer`), backed by in-place technical escalation to `senior-engineer` and `principal-engineer`.
  5. *Independent Verification & Stage Gates (7)*: six non-spawning specialists (`pathway-auditor`, `structural-auditor`, `doc-reviewer`, `uiux-auditor`, `integration-verifier`, `blind-tester`) consolidated by `gate-reviewer`.
- **Metacircular empirical evolution (`harness-rsi`)**: Evolves runtime mechanisms ($H_{\text{mech}}$), prompts/skills ($H_{\text{sem}}$), and model routes ($\theta$) under strict lexicographic quality $\succ$ task-normalized cost $\succ$ latency—calibrating ground-truth benchmarks and native per-request pricing first (`Target C`), verifying inert code via unit tests and zero-false-rejection replay (`Target A`), and evaluating behavioral or `2×2` route-by-prompt changes on the full installed stack with air-gapped blind grading and `1 -> 3` replication (`Target B`).

![Multi-Agent Organization Chart](docs/assets/agent-org-chart.png)

## Quick Start

Prerequisites: [Pi Coding Agent](https://pi.dev) (`1.11+` tested baseline), Python 3.10+ (`3.12+` recommended) with [`uv`](https://docs.astral.sh/uv/), Node.js `>= 22.19` with npm `>= 11.5.1` (required by `pi-nunc`), and a durable standalone Git clone (not a GitHub ZIP/tarball source archive, linked worktree, or `/tmp` directory).

```bash
git clone https://github.com/Tefx/agent-harness.git
cd agent-harness
uv sync --locked --group dev
./install.sh
```

`./install.sh` compiles Public Core (and an optional `private/` overlay) into `.build/`, deploys managed artifacts into `~/.pi/agent/` and `$LARVA_HOME` (default `~/.larva`) via per-destination atomic replacement, invokes `pi update --extensions` when online and a configured package (`pi-larva@^0.13.0`, `pi-nunc@^0.7.1`) needs installation or upgrade (Vectl [`vectl>=0.9.4`](https://github.com/Tefx/vectl) is configured in `mcp.json` to launch via `uvx`), and synchronizes persona definitions via `scripts/sync_larva.py --prune`. Run `/reload` inside open Pi sessions to pick up changes immediately without interrupting active subagents or reminders.

> **File ownership & offline deployment**:
> - **Merged / preserved**: `settings.json` (unmanaged top-level host keys kept), `mcp.json` (unmanaged servers preserved; legacy `mcp-adapter.json` backed up to `mcp-adapter.json.bak.*`), `trust.json` (only merged when an overlay provides `pi/trust.seed.json`, existing decisions win), plus credentials (`auth.json`, `mcp-auth.json`), sessions, and unmanaged skills/prompts/extensions.
> - **Harness-owned**: `AGENTS.md`, `models.json` (if a non-empty differing `models.json` exists on first install before `.harness-managed.json` is created, it is automatically backed up to `models.json.bak.*` with mode `0600`; place custom provider definitions in `pi/profile/models.base.json` or an overlay `pi/models.overlay.json`), the two shipped scripts under `~/.pi/agent/scripts/` (`vectl_plan_mutation_admission.py` when Vectl is configured, and `review_report_validator.py`), and Larva's `config.json` plus its three model maps (`model-map.json`, `model-map.codex.json`, `model-map.openrouter.json`).
> - **Offline deployment (`PI_OFFLINE=1`)**: skips `pi update --extensions` (not Larva registry sync or an overlay's `post_install.py` hook); requires Python dependencies already synced (`uv sync --locked`) and an available Larva CLI (resolved from `~/.pi/agent/npm/node_modules/pi-larva/dist/cli.mjs`, `~/.local/bin/larva`, `PATH`, or optional `LARVA_CLI_ARGV_JSON`).

> **Adapting models to your providers**: Default [`models.yaml`](models.yaml) routes semantic slots across Google Vertex, OpenAI, and OpenRouter, and [`pi/profile/settings.base.json`](pi/profile/settings.base.json) defaults `nunc.model` to `openrouter/openai/gpt-6.1-terra:medium`. Before or after running `./install.sh`, edit `models.yaml` (for example, uncommenting the single-key OpenRouter block or mapping slots to your configured Pi providers) and `nunc.model` / `nunc.models`, then re-run `./install.sh`.

> **Optional LaTeX image rendering**: The bundled `latex-render` extension renders Unicode math out of the box with zero extra packages. To enable inline/block Kitty or iTerm2 image rendering in `/latex hybrid` or `/latex image` mode, install the optional Node dependencies once (or set `PI_LATEX_RENDER_DEPS_DIR` to an existing directory containing them) and run `/reload`:
> ```bash
> mkdir -p ~/.pi/agent/cache/latex-render-deps && cd ~/.pi/agent/cache/latex-render-deps
> npm init -y >/dev/null && npm install --no-audit --no-fund mathjax-full@^3.2.2 @resvg/resvg-js@^2.6.2
> ```

Verify offline invariants (and optional live-host deployment parity after `./install.sh`):

```bash
uv run pytest
uv run pytest tests/live/test_deployed_state.py   # optional: verify live ~/.pi/agent & ~/.larva parity
```

## Command & Tool Execution Framework

Type `/` in Pi's terminal editor to browse every command active in the current session. Project-local commands (`<project>/.pi/prompts/*.md`) and project-local skills (`<project>/.agents/skills/*/SKILL.md`) load only after project trust is granted (saved via `/trust`).

### 1. Declarative Workflow Commands (`pi/prompts/`)

Prompt templates expand `${@:-fallback}` into structured instructions rather than parsing CLI flags (and never override an explicit `"read-only / do not edit"` hold). Review, sweep, and RSI workflows default to read-only inspection unless write mode is explicitly requested:

| Command | Arguments & Write/Stop Boundary | Behavior |
|---|---|---|
| `/fix` | `[read-only] [symptom, error, screenshot, or perf issue]` *(write-fix default for Tier 1)* | Runs the composable 6-step `dse-closure` (+ `ui-craft` for UI) loop: native-modality reproduction, causal root-cause verification & design-vs-impl split, same-mechanism sibling sweep, bounded Tier 1 fix (stopping for confirmation before redesign or Vectl `plan-and-dispatch`), and same-modality re-verification. |
| `/explore` | `[no-review] [doc] [idea, question, or goal]` | Presents the natural number of viable routes (1 polished proposal when one clearly dominates, or only genuinely competing trade-offs, checked against a zero-new-framework ($\Pi_{\downarrow}$) baseline without writing repo files); settled topics or `doc` draft/pre-review a `Shared Mechanism vs. Orthogonal Policy` spec and maintain a `Nunc` agenda slot (`no-review` skips specialist delegation). Hard-stops before planning/dispatch. |
| `/plan-dispatch` | `[peer \| local \| remote \| plan-only] [no-review] [notes]` | Resolves target mode first (`local` forces local handoff; `peer`/`remote` routes via peer messaging; omitted follows session/peer convention). `Tier 0/1` skips `vectl-planner` with zero `plan.yaml` writes; unreviewed `Tier 2` locks contracts + pre-review automatically (`no-review` or a current-`HEAD` ledger skips duplicate review). Note: `plan-only` **writes `plan.yaml`** via `vectl-planner`, then stops before execution. |
| `/delta-review` | `[base..head, commit, path, or proposal] [fix]` *(read-only default)* | Three-tier automatic seed resolution when omitted: explicit target $\to$ dirty staged/unstaged `git diff` (ignoring `plan.yaml`/`.vectl`) $\to$ single latest substantive commit (`<sha>^..<sha>` or `<merge>^1..<merge>`) on clean trees. `fix` applies $\Pi_{\downarrow}$ first and runs the targeted test cone. |
| `/issue-sweep` | `[symptom or bug] [fix]` *(read-only default)* | Falsifies a runtime symptom's root mechanism in the native substrate and sweeps all same-mechanism siblings across $\mathcal{U}(\Delta F) \times \{D, S, E\}$ into a 4-bucket ledger (`fix` closes $\Pi_{\downarrow}$ before `Bucket 1`). |
| `/cs-review` | `[scope] [read-only \| fix]` *(read-only default)* | Runs a 2D repository/subsystem audit (`pathway-auditor` $\times$ `structural-auditor`; explicit file lists skip Stage 0 census without lifting read-only mode). `fix` executes Wave 1 (`Bucket 2` $\Pi_{\downarrow}$) $\to$ Wave 2 (`Bucket 1`) + diff-scoped `/delta-review`. |
| `/rsi` | `[ANALYZE \| APPLY] [episode or target]` *(`ANALYZE` default)* | Profiles harness episodes across $H_{\text{mech}} \oplus H_{\text{sem}}$ under $\langle Q \succ C \succ T \rangle$. `ANALYZE` stays strictly read-only; `APPLY` (or explicit implementation authorization) gates candidate installation, commits, and sync. |

When Git work runs inside Vectl, `dse-closure` also engages automatically on cross-file `Tier 1` dispatches (`[REQUIRES_SKILL: dse-closure]`), commit-range/`DELTA` audits, and un-audited phase gates.

### 2. Direct Skill Commands (`/skill:<name>`)

In addition to automatic model-initiated `read` loading and `[REQUIRES_SKILL: ...]` enforcement, any installed or trusted project skill can be invoked directly as a slash command (which also satisfies `required-skill-router` immediately):

```text
/skill:contract-and-simplicity audit src/engine/ for duplicate state
/skill:dse-closure verify callers of normalize_envelope
/skill:system-rewrite establish parity ledger against v1.4.0
/skill:harness-rsi analyze session 01a26f...
```

Setting `disable-model-invocation: true` in `SKILL.md` frontmatter restricts a skill to explicit `/skill:<name>` invocation; Pi's `enableSkillCommands` setting controls `/` menu listing without disabling manual `/skill:<name>` entry.

### 3. Interactive Runtime, Package & Host Commands

Installed extensions (`pi/extensions/`), `pi-larva@^0.13.0`, `pi-nunc@^0.7.1`, and Pi provide interactive session controls:

| Command | Source | Usage |
|---|---|---|
| `/larva-persona [id \| --status]` | `pi-larva` | Inspect or switch the active session persona (`Ctrl+Alt+P` opens the interactive selector). |
| `/larva-mode [manual \| confirm \| auto \| free \| --status]` | `pi-larva` | Inspect or change `larva_persona_switch` gating (`confirm` by default). |
| `/larva-subagent [<task.jsonl> \| --cancel <task.jsonl>]` | `pi-larva` | Open the subagent workbench, inspect a child session transcript, or cancel an active run. |
| `/larva-model-map [profile \| --status]` | `pi-larva` | Inspect or switch the Larva transport model-map profile (`model-map` vs `model-map.openrouter`). |
| `/nunc [details \| model <spec\|default> \| compact-for <provider/id> \| flush [note]]` | `pi-nunc` | Inspect working-memory slots/budget (`F7`), change the maintenance model, compact context for a smaller target window without switching the main model, or flush a finished topic. |
| `/reminders` | `reminder.ts` | Open the TUI overlay to inspect or cancel pending `reminder-N` timers (use `list_reminders` / `cancel_reminder` tools outside TUI mode). |
| `/btw [--persona <id>] [prompt]` · `/btw pull` | `btw/` | Open an ephemeral Rex split-pane side chat over Unix domain sockets with `Nunc` branch-memory projection (requires interactive TUI mode inside an active Rex pane with `rex` on `PATH`, plus `pi-larva` for non-default personas; `/push [--wake]` sends findings back from the side pane). |
| `/latex [status \| hybrid \| image \| text \| off \| clear]` | `latex-render/` | Render inline and block LaTeX formulas in terminal Markdown (Unicode text fallback built in; optional Kitty/iTerm2 image mode uses `mathjax-full` + `@resvg/resvg-js` from `PI_LATEX_RENDER_DEPS_DIR`, `~/.pi/agent/cache/latex-render-deps`, or `~/.pi/agent/npm`). |
| `/sticky-reader [on \| off \| toggle \| copy \| ...]` | `sticky-reader/` | Pin a scrollable read-only overlay of the latest assistant reply (`Ctrl+Alt+R/K/J/B/F/T/G/C`). |
| `/skill-router-status` | `required-skill-router` | Report discovered skill commands (alias: `/required-skill-router-status`). |
| `/reload` · `/mcp` · `/trust` · `/tree` · `/compact` | Pi Core | Hot-reload instructions/personas/prompts/extensions in place, manage MCP servers and exposure, persist project trust, navigate/rewind session branches, or trigger manual compaction. |

### 4. Deferred MCP Discovery (`tool_search`) & `codemode`

Both parent sessions (`pi/profile/settings.base.json`) and Larva subagents (`pi/larva/config.json`) enable `+tool_search` and `+codemode` alongside `"exposure": "deferred"` MCP servers:

- **`tool_search` first for deferred MCP tools**: Deferred servers (such as `vectl`) keep full parameter schemas out of initial prompts; agents call `tool_search(query="vectl")` to load matching tools into the next turn on demand, while persona `tools.allow` / `tools.deny` continues to enforce execution authority.
- **High-compression `codemode` reductions only ($\rho = |Y| / \sum |R_i| \ll 1$)**: `codemode` executes async JavaScript in a QuickJS sandbox (`await api(...)` to inspect signatures, `Promise.allSettled(...)` over `tools.<name>(args)` to filter/aggregate large read-only outputs before returning a compact projection). Per `pi/AGENTS.md` §4, never wrap verbatim reads ($\rho \approx 1$) or mutating calls (`edit`, `write`, `bash`, `store()`/`eval()`) inside `codemode`.

## Extending Commands, Skills, Extensions, and Roles

Choose the lightest primitive that matches the boundary you need (detailed schemas and CLI flags in [`docs/profile-config-management.md`](docs/profile-config-management.md)):

| Primitive | Location | When to Create One |
|---|---|---|
| **Prompt Command** | `pi/prompts/<name>.md` *(global)* or `<project>/.pi/prompts/<name>.md` | Single reusable prompt template invoked as `/<name> [args]` with positional/slice substitution (`$1`, `$@`, `${1:-default}`, `${@:N}`). |
| **Skill** | `skills/<name>/SKILL.md` *(global)* or `<project>/.agents/skills/<name>/SKILL.md` | Reusable domain knowledge, analytical lens, or bundled reference/script workflow loaded on demand via `read`, `/skill:<name>`, or `[REQUIRES_SKILL: <name>]`. |
| **Extension** | `pi/extensions/<name>` *(global)* or `<project>/.pi/extensions/<name>` | Executable TypeScript/ESM integration needing interactive TUI overlays (`pi.registerCommand`), shortcuts, lifecycle hooks, or deterministic tool-call admission. |
| **Role (Persona)** | `agents/<id>[.<variant>].md` + `agents.yaml` | **Only** when requiring a distinct four-tuple $(\Gamma, \theta, P_{\text{posture}}, S_{\text{contract}})$: mechanical tool/information boundary $\Gamma$, model/thinking route $\theta$, mutually exclusive stance $P_{\text{posture}}$, or machine-validated schema $S_{\text{contract}}$. If only domain or framework vocabulary differs, add or widen a **Skill** instead. |

### Adding a Prompt Command or Skill

Prompt commands require non-empty `description` frontmatter in this repository (enforced by `tests/test_repository_config.py`) and support shell-quoted positional arguments (`$1`, `$2`, `$@` / `$ARGUMENTS`, `${1:-default}`, `${@:-default}`, `${@:N}`, `${@:N:L}`):

```markdown
---
description: Verify API wire compatibility across server routes and client SDKs
argument-hint: "[base..head or service path] [optional: fix]"
---
Inspect wire-envelope parity across server producers and SDK consumers for: ${@:-the current branch diff in read-only mode}.

1. Read complete route handlers and client codecs (`offset=1, limit=2000`) and verify 1-to-1 field, nullability, and error-status mapping.
2. Stop after reporting mismatches unless `fix` is explicitly requested.
```

Skills require `name` (matching the parent directory name) and `description` frontmatter:

```markdown
---
name: protocol-migration
description: Rolling-upgrade compatibility checklist for wire schemas and persistent state. Use when evolving RPC envelopes or storage formats across versions.
---

# Protocol Migration

Verify cross-epoch compatibility ($\mathcal{A}_{\text{persisted}}^{(t-1)} \subseteq \mathcal{A}_{\text{load}}^{(t)}$) before tightening write-side admission...
```

After adding or updating artifacts, install, check registry parity, and run the test suite:

```bash
./install.sh
uv run python3 scripts/sync_larva.py --check
uv run pytest
```

## Capability Slots (`models.yaml`)

Every role in `agents.yaml` binds to one of seven semantic slots in `models.yaml` (which also includes a commented single-key OpenRouter template), decoupling role contracts from vendor model IDs:

| Slot | Role in the Stack | Default Target |
|---|---|---|
| `lead` | Harness governance, persona/skill evolution, cross-layer attribution | `google-vertex/gemini-4-carbon` |
| `architect` | Long-horizon system architecture, outcome sign-off, multimodal design contracts | `google-vertex/gemini-4-neon` |
| `frontier` | Scientific/mathematical derivation, stateful hardware & cross-stack synthesis, technical escalation | `openai/gpt-6.3-astra` |
| `coder` (`default`) | Domain implementation, runtime verification, contract parity | `openai/gpt-6.2-sol` |
| `auditor_deep` | Long-context vertical pathway, UI/UX, and phase-gate audits | `openrouter/openai/gpt-6.2-sol` |
| `auditor_graph` | Horizontal consistency matrices, DAG planning | `google-vertex/gemini-4-neon` |
| `fast` | Low-latency orchestration, general routing, scoped execution | `google-vertex/gemini-helium` |

## Repository Layout

```text
agent-harness/
├── pi/
│   ├── AGENTS.md              # Four engineering conservation laws & routing boundaries
│   ├── extensions/            # required-skill-router, provider-resilience, reminder.ts, btw, latex-render, sticky-reader
│   ├── prompts/               # Workflow prompt templates (/explore, /plan-dispatch, /delta-review, ...)
│   ├── scripts/               # Vectl plan-definition admission & v2 report/binding validator
│   ├── larva/                 # Larva runtime settings and model-map profiles
│   └── profile/               # Portable Pi settings and model definitions/overrides
├── skills/                    # On-demand lenses (contract-and-simplicity, dse-closure, harness-rsi, system-rewrite)
├── agents/                    # 21 role contracts partitioned by stance and tool authority
├── agents.yaml                # Role-to-slot, variant, and thinking-budget assignments
├── models.yaml                # Seven semantic model capability slots
├── mcp/servers.json           # Canonical Vectl MCP declaration (deferred exposure)
├── scripts/                   # Deterministic build.py and sync_larva.py compilers
├── docs/                      # Architecture, configuration/authoring, and testing guides
├── tests/                     # Isolated build/install/runtime suites plus opt-in live parity checks
└── LICENSE                    # FSL-1.1-MIT license
```

## Documentation

- [**Architecture & Design Philosophy**](docs/architecture.md) — Priority hierarchy, conservation laws, two-regime DAG & autonomous post-gate convergence, runtime guardrails, context/tool hygiene, and `harness-rsi` `Target C/A/B` attribution.
- [**Profile & Configuration Management**](docs/profile-config-management.md) — Build/install pipeline, `hosts.yaml` per-host gating, template/skill/extension/persona authoring contracts, CLI reference, and unmanaged local state.
- [**Testing Strategy**](docs/testing-strategy.md) — Offline unit/integration suites, SDK-backed runtime harnesses, opt-in live host parity checks, and public hygiene boundaries.

## Optional Companion

- [**Cito**](https://cito.tefx.one/) — Optional peer wake and signaling network for cross-session and cross-machine collaboration (for example, pairing a `software-architect` session with a remote `vectl-orchestrator` via `/plan-dispatch peer` or routing human completion notifications). Public Core has zero dependency on Cito and remains fully standalone.

## License

Licensed under the [Functional Source License, Version 1.1, MIT Future License (`FSL-1.1-MIT`)](LICENSE): permits internal use, non-commercial education and research, and other non-competing use, with an additional MIT license grant taking effect two years after each version is made available.
