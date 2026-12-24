# Architecture & Design Philosophy

Coding agents fail on real software systems for structural reasons rather than raw model capability. When a setup relies on prompts alone to carry engineering standards, enforce permissions, track multi-file plans, and remember session history, prompts balloon into brittle checklists. Context fills with noise, models capitulate to leading questions, fixes pile patches onto duplicate state, and roles become entangled with specific vendor model names.

**Agent Harness** separates what requires **engineering judgment** from what belongs in **deterministic state machines and runtime code**.

![Agent Harness Overview](assets/overview.png)

---

## Architectural Priorities

Not every part of an agent stack carries equal weight. The harness is organized around a strict five-level hierarchy, ordered from core intellectual leverage down to swappable execution plumbing:

1. **Engineering Laws & Analytical Lenses** — How an agent reasons about code, verifies claims, and eliminates accidental complexity.
2. **Deterministic Task Graph (`Vectl`)** — How multi-module engineering scales across isolated scopes and self-corrects without relying on chat transcripts as state.
3. **Runtime Code Guardrails** — How decidable permission, admission, and schema boundaries hold without depending on model willpower.
4. **Context Hygiene, Tool Exposure & Empirical Evolution (`Nunc` + `tool_search`/`codemode` + `harness-rsi`)** — How long-horizon sessions stay lean and how the harness itself evolves without Goodhart bloat.
5. **Separated Stances & Capability Slots (`Larva` + `models.yaml`)** — The execution vessels that isolate builders from critics and decouple roles from model vendors.

---

## 1. Engineering Laws & Analytical Lenses

> **Components**: `pi/AGENTS.md`, `skills/contract-and-simplicity/`, `skills/dse-closure/`, `skills/system-rewrite/`

Even in a single session with a single model, code quality depends above all on what invariants the agent checks before writing or agreeing. Rather than prescribing step-by-step SOPs, `pi/AGENTS.md` establishes four baseline laws:

- **Falsify Within the Native Substrate & Ground Trust Boundaries**: Separate symptoms from proven causes. Test hypotheses, review comments, and user assumptions against source code or live probes within the module's native execution substrate and target operating envelope before agreeing (`Hold / Revise / Split`)—never escalating to uncontracted idealized oracles—read complete enclosing functions and classes from entry to exit, validate untrusted external inputs strictly at system boundaries ($\partial \mathcal{S}_{\text{untrusted}}$), preserve cooperative local IPC/persistence integrity ($\partial \mathcal{S}_{\text{local-coop}}$), and avoid defensive boilerplate against synthetic internal monkey-patching ($\mathcal{S}_{\text{int}}$).
- **Conserve Dimensionality & Project Downward ($\Pi_{\downarrow}$)**: Eliminate both over-parameterization (duplicate helpers, shadow flags, dead aliases, pass-through wrappers, and disproportionate userland sub-engines) and semantic conflation (collapsing independent domain facts that diverge off the happy path), resolving asymmetries first by deleting or consolidating redundant structures rather than stacking wrapper layers, and keeping canonical IR/graph/solver semantics in a single authoritative layer.
- **Close the Neighborhood ($\mathcal{U} \times \{D, S, E\}$)**: Never patch a single call site in isolation. Trace any change across its full dependency neighborhood—upstream producers, sibling branches, shared helpers, and downstream consumers—in one pass.
- **Protect Scope, Follow Through & State**: Keep pure diagnostic/review turns and explicit holds read-only across asynchronous wakes, execute resolved or delegated design choices in-turn without artificial confirmation forks, respect authorized targets and six explicit escalation boundaries (outside target, irreversible data/hardware loss, external spend, product ambiguity, user prohibition, or unverified destructive state), and reply to conversational status/readiness checks concisely while attributing unverified branch progress explicitly to execution receipts rather than baseline docs.

![Laws and Lenses](assets/laws-and-lenses.png)

### The Three-Way Analytical Prism

Generic "review this code" prompts produce shallow stylistic feedback. On-demand skills (`contract-and-simplicity` and `dse-closure`) decompose complex systems through three orthogonal lenses:

| Lens | Core Question | Typical Failure Caught |
|---|---|---|
| **Data** | Are filtering/projection operators applied in the right order, and do cross-module interfaces glue 1-to-1? | Aggregating before domain filtering; out-of-range solver inputs; mismatched wire envelopes |
| **State** | Does every mutable quantity have a single authority across init, cache, snapshot, and restore? | Stale fast-path caches; partial snapshot tuples; mutating process-global state without restoring entry state |
| **Execution** | Are preconditions validated before state mutation, and do error paths settle cleanly? | Executing dynamic imports before digest checks; leaked child processes or locks on partial failure |

In multi-file audits, two independent reviewers apply these lenses across complementary axes: **end-to-end pathways** (following data and state vertically from entrypoint to storage) and **cross-file consistency** (comparing sibling implementations, schemas, and build manifests horizontally).

---

## 2. Deterministic Task Orchestration (`Vectl`)

> **Components**: `mcp/servers.json` (`vectl`), `pi/AGENTS.md` §3, `agents/vectl-planner.dse-dag.md`, `agents/vectl-orchestrator.causal-supervision.md`

Laws and lenses govern local reasoning; **Vectl** governs structural coordination when work spans multiple subsystems.

### Proportional Scaling & Two-Regime Decomposition

Process overhead scales strictly with topological complexity:

- **Tier 0 — Mechanical changes** (version syncs, packaging, documentation updates) execute directly (or via one `executor` child) with zero plan mutations.
- **Tier 1 — Settled single-cluster local changes** (up to five cohesive same-stack mutable production files under one owner, zero cross-track dependencies, and no requested milestone gate; classified by ownership and dependencies rather than existing file byte sizes) execute directly in an engineer session or route to one domain engineer subagent in an isolated worktree (`.vectl/worktrees/tier1-<slug>`) with parent diff and test inspection—no `vectl-planner`, micro-phase, or separate `gate-reviewer`.
- **Tier 2 — Multi-cluster engineering** (tracked milestone features needing an independent gate, $> 5$ mutable production files, cross-stack surfaces, or multi-cluster audit ledgers) compiles into an explicit Vectl Directed Acyclic Graph under two-regime working-set decomposition:
  - *Single-package cohesive floor ($\le 12$ same-stack mutable production files, $\le 150\text{ KB}$ active source)*: kept together in one `implementation` step followed directly by `<phase>.gate` (with no 4-step tail tax) so shared mechanism, callers, tests, and doc sync share zero-loss context.
  - *Multi-step regime (cross-stack boundaries, genuine file-disjoint concurrency $\ge 2$, or $> 150\text{ KB}$ active source)*:
    - *Case A (New or modified cross-module/cross-stack seam)*: **`Wave 1`** delivers the compiled shared mechanism in the authoritative core layer plus one minimal unstubbed `Consumer(Producer(x))` tracer test first; **`Wave 2`** fans out parallel policy, adapter, and UI steps (`depends_on: [wave1]`), keeping single-compilation-unit native client targets cohesive in one step and pulling reverse-dependency caller test suites into `scope.allowed_paths` upfront.
    - *Case B (Shared seam already compiled in `HEAD`)*: structural decouplings and deletions (`Bucket 2` $\Pi_{\downarrow}$) run in `Wave 1` ahead of `Bucket 1` steps, or disjoint leaf tracks schedule directly in parallel (`depends_on: []`).

![Vectl Deterministic DAG](assets/deterministic-dag.png)

*(Illustrative phase slice; completed/rejected step history is immutable while pending topology remains editable under admission guards.)*

### Deterministic Frontier, Peer Terminal Barrier & Autonomous Self-Correction

1. **Topology, Claims & Restart Reconciliation**: The ready frontier is computed deterministically from explicit `depends_on` edges (`vectl_status` / `vectl_checkpoint`). Ready conflict-free steps are claimed atomically (`vectl_claim_many`, tracked in branch-scoped Git common-dir `vectl/claims.json` alongside inline `plan.yaml` state) and bound to dedicated Git worktrees (`.vectl/worktrees/<step-id>`). After interruption or Planner edits, the orchestrator reconciles `plan.yaml`, active claims, live child sessions, worktrees, and Git `HEAD` before resuming dispatch.
2. **Peer Terminal Acceptance Barrier & `DELTA` Reuse**: Single-package cohesive phases schedule solely `<phase>.gate` (`gate-reviewer`). Multi-stack, public-wire, or GUI phases schedule peer terminal observers (`blind-tester`, `integration-verifier`, `uiux-auditor`) sharing `depends_on: [<final writable step>]` alongside `gate-reviewer`. The orchestrator claims the peer terminal set as a batch and keeps all of them `CLAIMED` until same-`HEAD` validator-bound `FULL`/`DELTA` `PASS` and `COMPLETED + PROVEN` settle; if any terminal check fails, all peer terminal steps are `defer`red back to `PENDING`, the repair step is appended to their `depends_on`, and affected observers resume via `task_id` (`resume`) in `DELTA` mode while reusing unaffected receipts—never reopening `DONE` history or cloning `w*-verify-runtime` copies.
3. **Three-Tier Autonomous Self-Correction Ladder**: Post-gate convergence stays autonomous inside the harness without paging the human on ordinary engineering failures:
   - *Tier 1 — Monotonic whole-orbit convergence ($|F_t| < |F_{t-1}|$)*: closes out-of-envelope / synthetic corners autonomously via explicit phase-gate `SCOPE_BOUNDARY_CLOSE` exclusions and repairs genuine defects across their full sibling/cut-set orbit (`[REQUIRES_SKILL: dse-closure]`, passing cumulative counterexamples $G_1 \cup \dots \cup G_t$).
   - *Tier 2 — Premise & clean-slate arbitration ($|F_t| \ge |F_{t-1}|$ stagnation including `1 -> 1` same-seam drift, $\ge 3$ waves, or shadow-engine growth)*: pauses only the stagnating track and invokes `software-architect` (consulting the upstream peer architect over peer messaging as the single human-facing gateway when peer-delegated, or a local read-only subagent when standalone) over all gate reports $(G_1..G_t)$ and `<phase_base_sha>..HEAD` to issue `CLEAN_SLATE_REBUILD` / `PIVOT_PI_DOWN`, `SCOPE_BOUNDARY_CLOSE`, or contract-preserving `INTERNAL_CONTRACT_REPAIR`.
   - *Tier 3 — `ESCALATE_HUMAN` (last resort)*: pauses for human input **only** when one of the Six Hard Escalation Boundaries is crossed or local Plan admission hits the post-gate runaway safety ceiling (`12`).
4. **History Preservation & Project-Harness Gap Feedback**: Post-gate integration checks original task constraints first—preserving commit history whenever rewriting is prohibited or the range spans shared/unrelated commits, and otherwise squashing private phase commits while verifying identical Git tree IDs. Target-repository verification blind spots (`project_harness_gap` in `findings`/`warnings`) route into controlled `consolidate` or maintenance updates rather than synthetic mocks.

---

## 3. Runtime Code Guardrails

> **Components**: `pi/scripts/vectl_plan_mutation_admission.py`, `pi/scripts/review_report_validator.py`, `pi/extensions/required-skill-router/`, `pi/extensions/provider-resilience/`, `scripts/sync_larva.py`

Prompt instructions should never be used to simulate an access-control list or a schema validator. Every decidable boundary is enforced in executable code while remaining inert to open-world narrative text:

| Component | Enforced Invariant |
|---|---|
| `vectl_plan_mutation_admission.py` | Invoked by Vectl on Plan-definition mutations (`vectl_mutate`, `vectl_init`, `vectl_migrate_step_id`; lifecycle `complete`/`defer` writes bypass definition admission). Rejects edits to `done`, `completed`, `skipped`, or `rejected` steps/phases, blocks retired role IDs, checks acyclicity and `<= 18` concrete mutable production files per non-consolidation step, rejects newly introduced concrete production-file collisions across concurrent unordered writable steps, blocks post-gate backward unfinished-phase `depends_on` inversions, and enforces a position-independent post-gate repair ceiling (`12` serial code-repair waves, weighting pure doc/packaging refreshes at `0`, and `24` post-gate writable steps) while leaving upfront DAG depth unconstrained. |
| `sync_larva.py` + `pi/larva/config.json` | Compiles frontmatter `tools` (`allow` or `deny`, including named `mcp__<server>__<tool>[*]` allowlists) and `can_spawn` into Larva policies: `vectl-orchestrator`, `vectl-planner`, and the 6 read-only reviewers deny filesystem writes (`software-architect` denies Vectl mutations while keeping file tools for authorized specs), 9 leaf personas (`vectl-planner`, `executor`, and all 7 reviewers) set `can_spawn: false`, and `"switch_mode": "confirm"` gates `larva_persona_switch` on user confirmation in the TUI. |
| `required-skill-router` | Blocks recognized mutating calls on `[REQUIRES_SKILL: ...]` or `required_skills` tasks until each required skill is loaded via `read` or `/skill:<name>`; blocks `blind-tester` ($\Gamma_5$) from calling `codegraph_explore` or reading/searching internal `src/` paths (allowing `tests/**` writes only in Clean-Room TDD Mode B while retaining `bash` for public CLI/HTTP probes); and universally requires an explicit absolute `projectPath` on `codegraph_explore` while rejecting creation of patch-stamped grab-bag test files (`test_wave*_closure`, etc.). |
| `provider-resilience` | Normalizes cross-model Gemini `thoughtSignature` histories on context switches, routes unnumbered Gemini models (such as `gemini-helium`) to discrete Google `thinkingLevel` payloads, strips streamed Gemini role-boundary leaks on both retry attempts and terminal persistence, normalizes oversized `413` image errors before overflow checks, retries transient empty/malformed stream stops without mutating user-selected `thinkingLevel`, and triggers window-calibrated idle TUI compaction. |
| `review_report_validator.py` | Validates `verifier.report.v2` and `gate.report.v2` reports (`<= 64 KB`, strict unique keys) against caller-created `review.report.binding.v1` bindings (`--binding` required to emit a non-null `evidence_disposition`; `--schema-only` is lint-only, and `QUICK`/`FOCUSED` `PASS` yields `BOUNDED_POSITIVE_GATE_EVIDENCE`, which never authorizes phase completion). |

---

## 4. Context Hygiene, Tool Exposure & Empirical Evolution

> **Components**: `pi-nunc`, `pi/profile/settings.base.json`, `mcp/servers.json`, `pi/extensions/reminder.ts`, `skills/harness-rsi/`

Context windows degrade long before they hit their nominal token ceiling. The harness separates three orthogonal context controls, keeps static tool schemas deferred, and validates every harness change empirically:

- **Three Distinct Context & Memory Controls**:
  1. *Pi hard-threshold `compaction.modelOverrides`* (`pi/profile/settings.base.json`): exact `provider/model` `reserveTokens` bands (`680k` on `1M+` Gemini 4 / Gemini Helium and OpenRouter GPT-6.x windows, `310k` on `openrouter/x-ai/grok-4.7`, `144k` on `400k` `openai/gpt-6.2-*` and `gpt-6.3-astra`, and `32k` on `272k` `openai/gpt-6.1-sol`).
  2. *Proactive idle TUI compaction* (`provider-resilience`): triggers on root interactive TUI sessions when context tokens are **strictly above** `260k` ($\ge 800\text{k}$ window) or `200k` ($< 800\text{k}$ window), `>= 40k` non-`nunc-memory` tokens are preparable for retirement, 60s cooldown has elapsed, and Larva reports `ready` with zero in-flight subagents or pending callbacks.
  3. *Branch-local working memory* (`pi-nunc@^0.7.1`): maintains revision-checked memory slots and optional tool-result cleanup in persistent sessions (skipped under `--no-session`), using the configured `nunc.model` / `nunc.models` maintenance route without altering the active session model.
- **Deferred MCP Discovery (`tool_search`) & High-Compression `codemode`**: Harness-generated MCP configurations default to `"exposure": "deferred"` so cold prompts carry compact namespace listings rather than dozens of full JSON schemas; agents discover needed tools via `tool_search` and reserve `codemode` strictly for high-compression read-only reductions ($\rho = |Y| / \sum |R_i| \ll 1$), while supervising isolated `larva_subagent` runs via push callbacks and `/reload`-surviving `reminder.ts` timers.
- **Dual-Loop Empirical Evolution (`harness-rsi`)**: Optimizes $\mathcal{J} = \langle Q \succ C \succ T \rangle$ across three explicit verification gates:
  - *`Target C` (Instrument Calibration First)*: pre-checks `base_sha` (red) and `reference_sha` (green) oracles, runs full installed stacks (`--session-dir` + `--larva-persona`, never `--no-session`), separates **delivery within deadline** from **complete-answer quality**, prices every request at its own route, input tier (`inputTokensAbove`), and `imageOutput` rate via Pi's native cost model (keeping catalog estimates distinct from subscription quota or billed charges), and SHA-locks blind grades (`grades.locked.json`) strictly before reading `blind-key.json`.
  - *`Target A` (Deterministic Mechanism $H_{\text{mech}}$)*: verifies code guardrails and extensions via deterministic unit/integration harnesses plus `0`-false-rejection replay over historical plans and transcripts.
  - *`Target B` (Semantic & Routing $H_{\text{sem}}, \Delta \theta$)*: isolates single-cluster prompt/mechanism changes $\Delta H$ from route changes $\Delta \theta$—running a **`2×2` crossed comparison** whenever model route and prompt guidance may interact—replicates decisive splits (`1 -> 3`), and pivots across competing harness layers within an authorized cycle when a single candidate $c_k$ lands in `NO_CHANGE`, stopping at `CONVERGED / NO_CHANGE` once gains fall within noise.

---

## 5. Separated Stances & Swappable Capability Slots

> **Components**: `agents/*.md`, `agents.yaml`, `models.yaml`, `pi/larva/model-map*.json`, `scripts/build.py`

Roles and model slots sit at the outer layer as **adaptable carriers** for the mechanisms above:

- **Minimal-Complete 21-Role Basis Across 4 Layers & 5 Clusters**: A new persona is admitted only when it requires a distinct four-tuple $p = (\Gamma, \theta, P_{\text{posture}}, S_{\text{contract}})$—mechanical permission/information boundary $\Gamma$ (plan-topology $\Gamma_1$, plan-state $\Gamma_2$, repo-writable $\Gamma_3$, read-only $\Gamma_4$, or black-box `src/`-isolated $\Gamma_5$), model/thinking route $\theta$, mutually exclusive behavioral stance $P_{\text{posture}}$, or machine-validated output schema $S_{\text{contract}}$. Domain knowledge that shares the same four-tuple lives in on-demand `skills/*/SKILL.md` instead. In the organization chart below (`orchestrator` = `vectl-orchestrator`, `planner` = `vectl-planner`), collaboration flows from human direction through framing/governance (`general`, `forgemaster`, `software-architect` consulting `structural-auditor`, `pathway-auditor`, and `doc-reviewer` for codebase/contract analysis, `archimedes` for original scientific/ML paper assessment, `uiux-designer` for visual direction, and `general` for lightweight external documentation or license lookup) and deterministic graph control (`vectl-orchestrator`, `vectl-planner`) into isolated implementation (`executor`, four domain engineers, and technical escalation tiers `senior-engineer` / `principal-engineer`) and independent verification (`pathway-auditor`, `structural-auditor`, `doc-reviewer`, `uiux-auditor`, `integration-verifier`, `blind-tester`, consolidated by `gate-reviewer`).
- **7 Semantic Capability Slots**: `agents.yaml` binds roles to `lead`, `architect`, `frontier`, `coder` (`default`), `auditor_deep`, `auditor_graph`, or `fast` in `models.yaml`. Forgemaster binds to `lead` (`google-vertex/gemini-4-carbon`, `high`) for harness governance and cross-layer attribution, Software Architect and UI/UX Designer share `architect` (`google-vertex/gemini-4-neon`, `high`) for 1M-window architecture, outcome sign-off, and multimodal design contracts, and `archimedes`, `embedded-firmware-engineer`, `senior-engineer`, and `principal-engineer` bind to `frontier` (`openai/gpt-6.3-astra`) for focused mathematical and systems derivations. The YAML files govern current defaults, not the illustrative labels in the chart below. `pi/larva/model-map*.json` handles provider transport remapping.
- **Per-File Atomic Build & Host-Aware Reconciliation**: `scripts/build.py` and `./install.sh` compile public and optional host-gated overlay configs (`hosts.yaml`) into `.build/` and deploy them via per-destination atomic replacement, keeping unchanged admission script inodes stable and tracking managed links in `.harness-managed.json` so unmanaged user skills, prompts, and MCP servers remain untouched.

![Multi-Agent Organization Chart](assets/agent-org-chart.png)
