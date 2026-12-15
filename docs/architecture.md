# Architecture & Design Philosophy

Coding agents fail on real software systems for structural reasons rather than raw model capability. When a setup relies on prompts alone to carry engineering standards, enforce permissions, track multi-file plans, and remember session history, prompts balloon into brittle checklists. Context fills with noise, models capitulate to leading questions, fixes pile patches onto duplicate state, and roles become entangled with specific vendor model names.

**Agent Harness** separates what requires **engineering judgment** from what belongs in **deterministic state machines and runtime code**.

![Agent Harness Overview](assets/overview.png)

---

## Architectural Priorities

Not every part of an agent stack carries equal weight. The harness is organized around a strict five-level hierarchy, ordered from core intellectual leverage down to swappable execution plumbing:

1. **Engineering Laws & Analytical Lenses** — How an agent reasons about code, verifies claims, and eliminates accidental complexity.
2. **Deterministic Task Graph (`Vectl`)** — How multi-module engineering scales across isolated scopes without relying on chat transcripts as state.
3. **Runtime Code Guardrails** — How hard boundaries hold without depending on model willpower.
4. **Context Hygiene & Empirical Evolution (`Nunc` + `harness-rsi`)** — How long-horizon sessions stay sharp and how the harness itself evolves without bloat.
5. **Separated Stances & Capability Slots (`Larva` + `models.yaml`)** — The execution vessels that isolate builders from critics and decouple roles from model vendors.

---

## 1. Engineering Laws & Analytical Lenses

> **Components**: `pi/AGENTS.md`, `skills/contract-and-simplicity/`, `skills/dse-closure/`, `skills/system-rewrite/`

Even in a single session with a single model, code quality depends above all on what invariants the agent checks before writing or agreeing. Rather than prescribing step-by-step SOPs, `pi/AGENTS.md` establishes four baseline laws:

- **Falsify Within the Native Substrate & Ground Trust Boundaries**: Separate symptoms from proven causes. Test hypotheses, review comments, and user assumptions against source code or live probes within the module's native execution substrate and target operating envelope before agreeing (`Hold / Revise / Split`)—never escalating to uncontracted idealized oracles—read complete enclosing functions and classes from entry to exit, validate untrusted external inputs strictly at system boundaries, and avoid defensive boilerplate against synthetic internal monkey-patching.
- **Conserve Dimensionality & Project Downward**: Eliminate both over-parameterization (duplicate helpers, shadow flags, dead aliases, pass-through wrappers, and disproportionate userland sub-engines) and semantic conflation (collapsing independent domain facts that diverge off the happy path), resolving asymmetries first by deleting or consolidating redundant structures rather than stacking wrapper layers.
- **Close the Neighborhood**: Never patch a single call site in isolation. Trace any change across its full dependency neighborhood—upstream producers, sibling branches, shared helpers, and downstream consumers—in one pass.
- **Protect Scope, Follow Through & State**: Keep pure diagnostic/review turns and explicit holds read-only across asynchronous wakes, execute resolved or delegated design choices in-turn without redundant confirmation prompts, respect authorized targets and six explicit escalation boundaries (outside target, irreversible data/hardware loss, external spend, product ambiguity, user prohibition, or unverified destructive state), and never promote transient network or quota failures into permanent workarounds.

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

- **Tier 0 — Mechanical changes** (version syncs, packaging, documentation updates) execute directly with zero plan mutations.
- **Tier 1 — Settled single-cluster local changes** (up to five cohesive same-stack mutable production files under one owner, zero cross-track dependencies, and no requested milestone gate; classified by ownership and dependencies rather than existing file byte sizes) execute directly in an engineer session or route to one domain engineer subagent in an isolated worktree with parent diff and test inspection—no plan ceremony or separate phase gate.
- **Tier 2 — Multi-cluster engineering** (tracked milestone features needing an independent gate, $> 5$ mutable production files, cross-stack surfaces, or multi-cluster audit ledgers) compiles into an explicit Vectl Directed Acyclic Graph under two-regime working-set decomposition:
  - *Single-package cohesive floor ($\le 12$ same-stack mutable production files, $\le 150\text{ KB}$ active source)*: kept together in one `implementation` step so shared mechanism, callers, tests, and doc sync share zero-loss context.
  - *Multi-step regime (cross-stack boundaries, genuine file-disjoint concurrency $\ge 2$, or $> 150\text{ KB}$ active source)*: when a shared cross-module mechanism or wire projection is new or modified, **`Wave 1`** delivers the compiled shared mechanism plus one unstubbed `Consumer(Producer(x))` tracer test first; **`Wave 2`** fans out parallel policy, adapter, and UI steps (keeping single-compilation-unit native client targets cohesive in one step and pulling reverse-dependency caller test suites into `scope.allowed_paths` upfront).

![Vectl Deterministic DAG](assets/deterministic-dag.png)

### Why DAG Orchestration Is Deterministic

1. **Topology Drives Next**: The ready frontier is computed deterministically from explicit `depends_on` edges (`vectl_status` / `vectl_checkpoint`). Downstream steps (`S5 · Waiting`) stay blocked in the graph until every prerequisite (`S3`, `S4`) records completion.
2. **Atomic Claims & Isolated Worktrees**: Ready steps on a conflict-free frontier are claimed atomically (`vectl_claim_many`). The orchestrator binds each claimed implementation step to a dedicated Git worktree (`.vectl/worktrees/<step-id>`) and a fresh subagent session over disjoint file scopes, preventing overlapping writes by construction.
3. **Evidence, Disk Authority, History Preservation & Gap Feedback**: Plan state, claims, and verification receipts (`git:<oid>` and test evidence) persist on disk in `plan.yaml`. Interrupted sessions resume from the exact frontier without reconstructing state from chat history, phase barriers (`Phase Gate`) require an independent `gate-reviewer` pass before advancing, post-gate integration preserves original commit history whenever task constraints forbid rewriting or the range spans shared/unrelated commits, and target-repository verification blind spots (`project_harness_gap`) are routed into controlled `consolidate` or maintenance updates rather than papered over with synthetic mocks.

---

## 3. Runtime Code Guardrails

> **Components**: `pi/scripts/vectl_plan_mutation_admission.py`, `pi/scripts/review_report_validator.py`, `pi/extensions/required-skill-router/`, `pi/extensions/provider-resilience/`, `scripts/sync_larva.py`

Prompt instructions should never be used to simulate an access-control list or a schema validator. Every decidable boundary is enforced in executable code:

| Component | Enforced Invariant |
|---|---|
| `vectl_plan_mutation_admission.py` | Invoked by Vectl before any plan write commits. Rejects modifications to `done`, `completed`, `skipped`, or `rejected` steps/phases, blocks assignments to retired role IDs, rejects concurrent unordered writable steps declaring overlapping production files in `allowed_paths`, and enforces a position-independent post-gate repair safety fuse against runaway remediation loops. |
| `sync_larva.py` + `pi/larva/config.json` | Compiles frontmatter `tools` and `can_spawn` declarations into Larva 0.10 runtime policies so read-only auditors, architects, and planners do not hold file-mutation tools, leaf verifiers cannot spawn subagents, and `"switch_mode": "confirm"` gates `larva_persona_switch` on user confirmation in the TUI. |
| `required-skill-router` | Intercepts tasks carrying `[REQUIRES_SKILL: ...]` or `required_skills` metadata to block mutating calls until the required `SKILL.md` is read, and mechanically enforces `blind-tester`'s ($\Gamma_5$) black-box information barrier against reading internal implementation sources. |
| `provider-resilience` | Normalizes cross-model reasoning signatures on context switches, strips streamed role-boundary artifacts before persistence, retries transient empty/malformed stream stops without mutating user-selected reasoning effort, and triggers window-calibrated idle compaction (`260k` on `>= 800k` windows, `200k` on `< 800k` windows, gated on `>= 40k` preparable non-`nunc-memory` tokens) on interactive TUI sessions. It skips launched children and defers while Larva is reloading or a child run or its result callback is still in flight. |
| `review_report_validator.py` | Validates structured `verifier.report.v2` and `gate.report.v2` payloads so phase gates settle on schema-checked, commit-bound evidence. |

---

## 4. Context Hygiene & Empirical Evolution

> **Components**: `pi-nunc`, `pi/profile/settings.base.json`, `pi/extensions/reminder.ts`, `skills/harness-rsi/`

Context windows degrade long before they hit their nominal token ceiling. The harness treats context attention as a scarce resource:

- **Structured Working Memory (`Nunc`)**: Both parent sessions and subagents load `pi-nunc` (`pi/larva/config.json`). Long-lived constraints and progress live in explicit, revision-checked memory slots while stale tool outputs are compacted deterministically.
- **Clean-Context Subagents**: Heavy exploration, implementation tracks, and adversarial audits run in isolated `larva_subagent` child sessions. Only distilled findings or committed diffs return to the coordinating parent, supervised via push callbacks and horizon-sized dead-man timers (`reminder.ts`) rather than busy-polling. Pending reminders and monotonic `reminder-N` IDs survive `/reload` across extension runtime replacements while cancelling cleanly on exit, `/new`, `/resume`, and `/fork`.
- **Empirical Self-Improvement (`harness-rsi`)**: Every prompt clause, skill, role, and validator script is treated as a falsifiable hypothesis across both runtime mechanisms ($H_{\text{mech}}$: `pi-larva`, `pi-nunc`, `vectl`, extensions) and semantic guidance ($H_{\text{sem}}$). The protocol calibrates ground-truth benchmarks first (rejecting Goodhart step/line/regex proxies), compares single-cluster `Online` vs `Candidate` arms on the complete installed harness stack (`--session-dir` + `--larva-persona`), locks blind semantic grades before unblinding, replicates decisive splits (`1 -> 3`), and defaults to `NO_CHANGE` when differences fall within sampling variance.

---

## 5. Separated Stances & Swappable Capability Slots

> **Components**: `agents/*.md`, `agents.yaml`, `models.yaml`, `pi/larva/model-map*.json`, `scripts/build.py`

Roles and model slots sit at the outer layer as **adaptable carriers** for the mechanisms above:

- **Minimal-Complete 21-Role Basis Across 4 Layers & 5 Clusters**: A new persona is admitted only when it requires a distinct four-tuple $p = (\Gamma, \theta, P_{\text{posture}}, S_{\text{contract}})$—mechanical permission/information boundary $\Gamma$ (plan-topology $\Gamma_1$, plan-state $\Gamma_2$, repo-writable $\Gamma_3$, read-only $\Gamma_4$, or black-box `src/`-isolated $\Gamma_5$), model/thinking route $\theta$, mutually exclusive behavioral stance $P_{\text{posture}}$, or machine-validated output schema $S_{\text{contract}}$. Domain knowledge that shares the same four-tuple lives in on-demand `skills/*/SKILL.md` instead. In the organization chart below (`orchestrator` = `vectl-orchestrator`, `planner` = `vectl-planner`), collaboration flows from human direction through framing/governance (`general`, `forgemaster`, `software-architect` consulting `general` for factual/documentation lookup, `archimedes` for original scientific/ML paper assessment, and `uiux-designer` for visual direction) and deterministic graph control (`vectl-orchestrator`, `vectl-planner`) into isolated implementation (`executor`, four domain engineers, and technical escalation tiers `senior-engineer` / `principal-engineer`) and independent verification (`pathway-auditor`, `structural-auditor`, `doc-reviewer`, `uiux-auditor`, `integration-verifier`, `blind-tester`, consolidated by `gate-reviewer`).
- **5 Semantic Capability Slots**: `agents.yaml` binds roles to `frontier`, `coder`, `auditor_deep`, `auditor_graph`, or `fast` in `models.yaml`. Forgemaster and Software Architect share `frontier` but select their thinking levels independently. The YAML files govern current defaults, not the chart below. `pi/larva/model-map*.json` handles provider transport remapping.
- **State-Preserving Build & Reconciliation**: `scripts/build.py` and `./install.sh` compile declarative configs into `.build/` and deploy them via same-directory atomic replacement, preserving host-local state, keeping unchanged admission script inodes stable, and tracking managed links in `.harness-managed.json` so third-party user skills and MCP servers remain untouched.

![Multi-Agent Organization Chart](assets/agent-org-chart.png)
