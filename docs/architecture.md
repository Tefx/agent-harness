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

> **Components**: `pi/AGENTS.md`, `skills/contract-and-simplicity/`, `skills/dse-closure/`

Even in a single session with a single model, code quality depends above all on what invariants the agent checks before writing or agreeing. Rather than prescribing step-by-step SOPs, `pi/AGENTS.md` establishes four baseline laws:

- **Falsify Within the Native Substrate & Ground Trust Boundaries**: Separate symptoms from proven causes. Test hypotheses, review comments, and user assumptions against source code or live probes within the module's native execution substrate and target operating envelope before agreeing (`Hold / Revise / Split`)—never escalating to uncontracted idealized oracles—read complete enclosing functions and classes from entry to exit, validate untrusted external inputs strictly at system boundaries, and avoid defensive boilerplate against synthetic internal monkey-patching.
- **Conserve Dimensionality & Project Downward**: Eliminate both over-parameterization (duplicate helpers, shadow flags, dead aliases, pass-through wrappers, and disproportionate userland sub-engines) and semantic conflation (collapsing independent domain facts that diverge off the happy path), resolving asymmetries first by deleting or consolidating redundant structures rather than stacking wrapper layers.
- **Close the Neighborhood**: Never patch a single call site in isolation. Trace any change across its full dependency neighborhood—upstream producers, sibling branches, shared helpers, and downstream consumers—in one pass.
- **Protect Scope & State**: Respect authorized targets and six explicit escalation boundaries (outside target, irreversible data/hardware loss, external spend, product ambiguity, user prohibition, or unverified destructive state), and never promote transient network or quota failures into permanent workarounds.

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

### Proportional Scaling

Process overhead scales strictly with topological complexity:

- **Mechanical changes** (version syncs, packaging, documentation updates) execute directly with zero plan mutations.
- **Single-cluster point fixes** (up to three production files under one mechanism and owner) route directly to one domain engineer subagent with parent diff and test inspection—no plan ceremony.
- **Multi-cluster engineering** (parallel tracks, cross-module refactors, or audit remediation ledgers) compiles into an explicit Vectl Directed Acyclic Graph.

![Vectl Deterministic DAG](assets/deterministic-dag.png)

### Why DAG Orchestration Is Deterministic

1. **Topology Drives Next**: The ready frontier is computed deterministically from explicit `depends_on` edges (`vectl_status` / `vectl_checkpoint`). Downstream steps (`S5 · Waiting`) stay blocked in the graph until every prerequisite (`S3`, `S4`) records completion.
2. **Atomic Claims & Isolated Worktrees**: Ready steps on a conflict-free frontier are claimed atomically (`vectl_claim_many`). The orchestrator binds each claimed implementation step to a dedicated Git worktree (`.vectl/worktrees/<step-id>`) and a fresh subagent session over disjoint file scopes, preventing overlapping writes by construction.
3. **Evidence & Disk Authority**: Plan state, claims, and verification receipts (`git:<oid>` and test evidence) persist on disk in `plan.yaml`. Interrupted sessions resume from the exact frontier without reconstructing state from chat history, and phase barriers (`Phase Gate`) require an independent `gate-reviewer` pass before advancing.

---

## 3. Runtime Code Guardrails

> **Components**: `pi/scripts/vectl_plan_mutation_admission.py`, `pi/scripts/review_report_validator.py`, `pi/extensions/required-skill-router/`, `pi/extensions/provider-resilience/`, `scripts/sync_larva.py`

Prompt instructions should never be used to simulate an access-control list or a schema validator. Every decidable boundary is enforced in executable code:

| Component | Enforced Invariant |
|---|---|
| `vectl_plan_mutation_admission.py` | Invoked by Vectl before any plan write commits. Rejects modifications to `done`, `completed`, `skipped`, or `rejected` steps/phases, blocks assignments to retired role IDs, rejects concurrent unordered writable steps declaring overlapping production files in `allowed_paths`, and enforces a position-independent post-gate repair safety fuse against runaway remediation loops. |
| `sync_larva.py` (`tool-policy.json`) | Compiles frontmatter `tools` declarations into Larva runtime policies so read-only auditors, architects, and planners do not hold file-mutation tools. |
| `required-skill-router` | Intercepts tasks carrying `[REQUIRES_SKILL: ...]` or `required_skills` metadata to block mutating calls until the required `SKILL.md` is read, and mechanically enforces `blind-tester`'s ($\Gamma_5$) black-box information barrier against reading internal implementation sources. |
| `provider-resilience` | Normalizes cross-model reasoning signatures on context switches, strips streamed role-boundary artifacts before persistence, retries transient empty/malformed stream stops without mutating user-selected reasoning effort, and triggers window-calibrated idle compaction (`260k` on `1M` models, `220k` on `400k` models) on interactive TUI sessions while skipping `larva_subagent` children. |
| `review_report_validator.py` | Validates structured `verifier.report.v2` and `gate.report.v2` payloads so phase gates settle on schema-checked, commit-bound evidence. |

---

## 4. Context Hygiene & Empirical Evolution

> **Components**: `pi-nunc`, `pi/larva/compaction.json`, `pi/extensions/reminder.ts`, `skills/harness-rsi/`

Context windows degrade long before they hit their nominal token ceiling. The harness treats context attention as a scarce resource:

- **Structured Working Memory (`Nunc`)**: Both parent sessions and subagents load `pi-nunc` (`pi/larva/subagent-runtime.json`). Long-lived constraints and progress live in explicit, revision-checked memory slots while stale tool outputs are compacted deterministically.
- **Clean-Context Subagents**: Heavy exploration, implementation tracks, and adversarial audits run in isolated `larva_subagent` child sessions. Only distilled findings or committed diffs return to the coordinating parent, supervised via push callbacks and horizon-sized dead-man timers (`reminder.ts`) rather than busy-polling. Pending reminders and monotonic `reminder-N` IDs survive `/reload` across extension runtime replacements while cancelling cleanly on exit, `/new`, `/resume`, and `/fork`.
- **Empirical Self-Improvement (`harness-rsi`)**: Changes to the harness itself—prompts, skills, roles, or guardrails—are gated on minimum-description-length orthogonality and 3-way blind benchmarks on real multi-file repositories against both vanilla Pi and the current baseline.

---

## 5. Separated Stances & Swappable Capability Slots

> **Components**: `agents/*.md`, `agents.yaml`, `models.yaml`, `pi/larva/model-map*.json`, `scripts/build.py`

Roles and model slots sit at the outer layer as **adaptable carriers** for the mechanisms above:

- **21 Minimal-Complete Roles by Stance**: Rather than mirroring corporate job titles, roles partition work by cognitive stance, spawn authority, and write permissions—separating **Framing & Design** (`software-architect`, `uiux-designer`, `archimedes`), **Graph Control & Meta** (`vectl-planner`, `vectl-orchestrator`, `forgemaster`, `general`), **Implementation & Escalation** (`executor`, domain engineers, `senior-engineer`, `principal-engineer`), and **Independent Critique** (`pathway-auditor`, `structural-auditor`, `uiux-auditor`, `doc-reviewer`, `integration-verifier`, `blind-tester`, `gate-reviewer`).
- **6 Semantic Capability Slots**: The public `agents.yaml` binds its roles to capability slots in `models.yaml`; an assignment can also specify a direct provider/model ID (`frontier`, `coder`, `auditor_deep`, `auditor_graph`, `architect_design`, `fast`), while `pi/larva/model-map*.json` handles provider transport remapping. Replacing an entire model generation takes six lines in one file.
- **State-Preserving Build & Reconciliation**: `scripts/build.py` and `./install.sh` compile declarative configs into `.build/` and deploy them via same-directory atomic replacement, preserving host-local state, keeping unchanged admission script inodes stable, and tracking managed links in `.harness-managed.json` so third-party user skills and MCP servers remain untouched.
