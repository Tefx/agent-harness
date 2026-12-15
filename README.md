# Agent Harness

> Models generate possibilities; the harness supplies engineering discipline.

**Agent Harness** is a declarative engineering layer around **Pi Coding Agent**, **Vectl**, **Nunc**, and **Larva**. Instead of stuffing permissions, workflows, memory, and vendor model names into ever-longer prompts, it puts decidable invariants in runtime code, scales multi-module work through a deterministic dependency graph, and keeps instructions focused on first-principles engineering judgment.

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

Conversation history is a poor state machine for multi-module engineering, yet creating a formal plan for a two-line fix wastes context. Overhead scales strictly with topological complexity:

- **Tier 0 — Mechanical Sync & Release**: Version bumps, packaging, and config/doc syncs execute directly with zero plan mutations.
- **Tier 1 — Settled local change (one owner, up to five cohesive same-stack production files, no cross-track dependencies or requested milestone gate; see `pi/AGENTS.md` §3)**: Dispatches one specialist engineer in an isolated worktree with direct diff and test verification—no plan ceremony or separate phase gate.
- **Tier 2 — Milestone Features & Multi-Wave DAGs**: Compiles into an explicit **Vectl** Directed Acyclic Graph (`mcp/servers.json`) with two-regime working-set decomposition:
  - *Cohesive single-package scope ($\le 12$ same-stack production files, $\le 150\text{ KB}$ active source)* stays in **one** implementation step so mechanism, callers, tests, and doc sync share zero-loss context.
  - *Cross-stack, genuinely parallel ($\ge 2$ disjoint tracks), or larger scope ($> 150\text{ KB}$)* never fans out parallel workers against unwritten prose seams: **`Wave 1`** lands the compiled shared mechanism plus one unstubbed `Consumer(Producer(x))` tracer test first; **`Wave 2`** fans out disjoint policy, adapter, and UI slices (keeping single-compilation-unit native client targets cohesive and pulling reverse-dependency caller tests into `allowed_paths` upfront).
  - *Disk authority, history preservation & phase gates*: Claims, isolated `.vectl/worktrees/<step>` execution, and commit-bound receipts persist in `plan.yaml`, surviving restarts, respecting task/branch commit-history constraints before post-gate squashes, and gating phase completion on an independent `gate-reviewer`.

![Vectl Deterministic DAG](docs/assets/deterministic-dag.png)

### 3. Semantically Inert Code Guardrails

Decidable boundaries belong in executable code; open-world design trade-offs belong to model judgment:

- **Immutable plan history & collision guards** (`pi/scripts/vectl_plan_mutation_admission.py`): Rejects edits to completed or rejected plan history, blocks retired role IDs, prevents concurrent unordered steps from claiming overlapping writable production files, and bounds runaway post-gate repair loops—without imposing brittle line-count or regex style policemen.
- **Compiled tool, spawn & role-switch locks** (`scripts/sync_larva.py` + `pi/larva/config.json`): Compiles per-role frontmatter into runtime policies so read-only auditors, architects, and planners cannot mutate files, leaf verifiers cannot recursively spawn subagents, and `"switch_mode": "confirm"` requires interactive TUI confirmation on `larva_persona_switch` (separating `general` initial entry routing from role-preserving `larva_subagent` delegation).
- **Required-skill & black-box isolation gate** (`pi/extensions/required-skill-router`): Blocks file mutations on `[REQUIRES_SKILL: ...]` tasks until the required `SKILL.md` is read, and mechanically isolates `blind-tester` from reading internal `src/` implementation files.
- **Schema-bound verification & gap surfacing** (`pi/scripts/review_report_validator.py`): Enforces `verifier.report.v2` and `gate.report.v2` contracts. When a target repository lacks a real browser/simulator harness, dense fixture, or same-workload baseline, verifiers refuse to substitute synthetic mocks and emit a structured `project_harness_gap` for controlled upstream remediation.
- **Provider resilience & `/reload` continuity** (`pi/extensions/provider-resilience`, `pi/extensions/reminder.ts`): Normalizes cross-model reasoning signatures, retries transient malformed stream stops without altering user-selected reasoning effort, runs window-calibrated idle TUI compaction (`260k` on $\ge 800\text{k}$ windows, `200k` on $< 800\text{k}$ windows, gated on $\ge 40\text{k}$ preparable non-`nunc-memory` tokens) once Larva is ready and has handed off its last child result, and preserves pending timers across `/reload`.

### 4. Clean Context, Orthogonal Organization & Empirical Evolution

Long-running work degrades when builders grade their own code or exploration noise accumulates in one window:

- **Structured memory & clean subagents**: **Nunc** maintains revision-checked working-memory slots across compactions, while **Larva** isolates exploration, implementation, and adversarial verification in fresh subagent contexts.
- **21 roles across 4 layers and 5 clusters**: Roles partition work by permission boundary, cognitive stance, model/thinking route, and output contract rather than corporate titles. In the chart below, `orchestrator` and `planner` denote `vectl-orchestrator` and `vectl-planner`, and model labels are illustrative. See [`agents.yaml`](agents.yaml) and [`models.yaml`](models.yaml) for current defaults:
  1. *General Coordination & System Governance (2)*: `general` for daily cross-domain coordination; `forgemaster` for governing roles, skills, commands, routing, and harness evolution.
  2. *Architecture, Science & Design (3)*: `software-architect` owns cross-module contracts, supported by `archimedes` (physical modeling, numerical optimization, AI/ML derivations) and `uiux-designer` (visual direction, layout hierarchy, interaction tokens). For external evidence, the architect asks `general` to verify facts and `archimedes` to read original papers and assess whether their findings apply.
  3. *Planning & Orchestration (2)*: `vectl-orchestrator` owns plan lifecycle, isolated worktree dispatch, and Git integration; `vectl-planner` compiles settled obligations into conflict-free dependency DAGs.
  4. *Engineering & Operations (7)*: `executor` plus four domain engineers (`software-engineer`, `frontend-engineer`, `devops-engineer`, `embedded-firmware-engineer`), backed by in-place technical escalation to `senior-engineer` and `principal-engineer`.
  5. *Independent Verification & Stage Gates (7)*: six non-spawning specialists (`pathway-auditor`, `structural-auditor`, `doc-reviewer`, `uiux-auditor`, `integration-verifier`, `blind-tester`) consolidated by `gate-reviewer`.
- **Metacircular empirical evolution (`harness-rsi`)**: Every prompt clause, role, and guardrail is treated as a testable hypothesis under strict lexicographic quality $\succ$ task-normalized cost $\succ$ latency—calibrating ground-truth benchmarks first, comparing single-cluster candidates on the full installed harness stack with air-gapped blind grading, replicating decisive splits (`1 -> 3`), and separating single-candidate `NO_CHANGE` from full cycle convergence within noise.

![Multi-Agent Organization Chart](docs/assets/agent-org-chart.png)

## Quick Start

Prerequisites: [Pi Coding Agent](https://pi.dev), Python 3.12+ with [`uv`](https://docs.astral.sh/uv/), and Node.js 22+.

```bash
uv sync --locked
./install.sh
```

`./install.sh` compiles public (and optional `private/` overlay) configurations into `.build/`, atomically installs instructions, extensions, prompts, scripts, and MCP definitions into `~/.pi/agent/` while preserving local credentials and unmanaged user assets, and installs runtime configuration and persona definitions in `$LARVA_HOME` (default `~/.larva`). The Larva 0.10 CLI and Pi extension (`pi-larva@^0.10.0`, paired with `pi-nunc@^0.7.0`) use the same definitions, including each role's thinking level, tool policy, and `"switch_mode": "confirm"` role-switch gate. Run `/reload` inside open Pi sessions to pick up changes immediately without interrupting active subagents or reminders.

Run the offline verification suite with:

```bash
uv run pytest
```

## Methodology in Practice: Slash Workflows (`pi/prompts/`)

Slash commands package multi-step protocols as reusable entrypoints. **All review, diagnosis, and meta-evolution commands default to read-only mode** and never modify tracked files unless `fix` or `APPLY` is explicitly passed:

| Command | Arguments & Default Mode | When to Use in the Lifecycle |
|---|---|---|
| `/explore` | `[no-review] [doc] [idea, question, or goal]` *(explore/converge)* | Compare options against the codebase and prior art. The [architect's consultation rules](agents/software-architect.contract-boundary.md#architecture--audit-workflow) select relevant roles; `no-review` skips delegation. |
| `/plan-dispatch` | `[peer \| local \| remote \| plan-only] [no-review] [notes]` | Lock unreviewed `Tier 2` contracts + pre-review automatically when needed, compile a Vectl DAG via `vectl-planner` when warranted, and hand off execution to `vectl-orchestrator` |
| `/delta-review` | `[base..head, commit, path, or proposal] [fix]` *(read-only default)* | Audit working-tree diffs, latest substantive commits, or in-session patch proposals across their 1-hop caller/peer/consumer subgraph |
| `/issue-sweep` | `[symptom or bug] [fix]` *(read-only default)* | Falsify a runtime symptom's root mechanism and sweep all same-mechanism siblings across $(D, S, E)$ in one pass |
| `/cs-review` | `[scope] [read-only \| fix]` *(read-only default)* | Run a full subsystem or repository 2D audit (`pathway-auditor` $\times$ `structural-auditor`) into a 4-bucket triage ledger |
| `/rsi` | `[ANALYZE \| APPLY] [episode or target]` *(`ANALYZE` default)* | Diagnose harness friction across runtime mechanisms and prompts, calibrate benchmarks, and validate minimal-entropy harness changes |

Typical end-to-end flows:

- **Cross-module feature or refactor**: `/explore <goal>` (compare options with specialist input) $\to$ `/plan-dispatch <chosen option>` (automatically locks `Mechanism vs. Policy` + runs orthogonal pre-review for unreviewed `Tier 2` work, or skips duplicate review when upstream already converged, and dispatches `vectl-orchestrator`).
- **Automatic & standalone incremental closure**: When Git work runs through Vectl, `dse-closure` engages automatically—`vectl-orchestrator` attaches `[REQUIRES_SKILL: dse-closure]` to cross-file contract/schema/shared-helper `Tier 1` dispatches, `pathway-auditor` and `structural-auditor` default to `dse-closure` on commit-range/`DELTA` reviews, and `gate-reviewer` runs 1-hop caller/sibling checks on `git diff` symbols when no upstream static audit ran. Use `/delta-review` directly to audit external edits, collaborator commits, latest landed waves on clean worktrees, or pre-PR diffs.
- **Bug investigation**: `/issue-sweep <symptom>` in read-only mode first, then `/plan-dispatch` (or append `fix` for bounded local work) once the root cause and sibling scope are confirmed.

## Creating & Extending Commands, Skills, and Roles

Choose the lightest primitive that matches the boundary you need, and place global reusable assets in this repository or project-specific assets under `<project>/.pi/` (commands) and `<project>/.agents/` (skills):

| Primitive | Location | When to Create One |
|---|---|---|
| **Slash Command** | `pi/prompts/<name>.md` *(global)* or `<project>/.pi/prompts/<name>.md` | Single prompt template with minimal branching, invoked explicitly as `/<name> [args]`. |
| **Skill** | `skills/<name>/SKILL.md` *(global)* or `<project>/.agents/skills/<name>/SKILL.md` | Reusable domain knowledge, analytical lens, or tool workflow loaded on demand by one or more roles (optionally gated via `[REQUIRES_SKILL: <name>]`). |
| **Role (Persona)** | `agents/<id>[.<variant>].md` + `agents.yaml` | **Only** when the task requires a distinct four-tuple $(\Gamma, \theta, P_{\text{posture}}, S_{\text{contract}})$: mechanical tool/information boundary $\Gamma$, model/thinking route $\theta$, mutually exclusive stance $P_{\text{posture}}$, or machine-validated output schema $S_{\text{contract}}$. If only domain vocabulary or framework knowledge differs, add or widen a **Skill** instead. |

### Adding a Slash Command

Create `pi/prompts/<name>.md` with `description` (and optional `argument-hint`) frontmatter; Pi substitutes `${@:-fallback}` with user arguments:

```markdown
---
description: Verify API wire compatibility across server routes and client SDKs
argument-hint: "[base..head or service path] [optional: fix]"
---
Inspect wire-envelope parity across server producers and SDK consumers for: ${@:-the current branch diff in read-only mode}.

1. Read complete route handlers and client codecs (`offset=1, limit=2000`) and verify 1-to-1 field, nullability, and error-status mapping.
2. Stop after reporting mismatches unless `fix` is explicitly requested.
```

### Adding a Skill

Create `skills/<name>/SKILL.md` with `name` and `description` frontmatter so agents see only compact metadata until the task matches:

```markdown
---
name: protocol-migration
description: Rolling-upgrade compatibility checklist for wire schemas and persistent state. Use when evolving RPC envelopes or storage formats across versions.
---

# Protocol Migration

Verify cross-epoch compatibility ($\mathcal{A}_{\text{persisted}}^{(t-1)} \subseteq \mathcal{A}_{\text{load}}^{(t)}$) before tightening write-side admission...
```

After adding or updating commands, skills, or roles, install and verify:

```bash
./install.sh
uv run python3 scripts/sync_larva.py --check
uv run pytest
```

## Capability Slots (`models.yaml`)

Every role in `agents.yaml` binds to one of five semantic slots in `models.yaml` (which also includes a commented single-key OpenRouter template), decoupling role contracts from vendor model IDs:

| Slot | Role in the Stack | Default Target |
|---|---|---|
| `frontier` | Architecture, harness governance, scientific modeling, UI and hardware design, technical escalation | `openai/gpt-6.3-astra` |
| `coder` (`default`) | Domain implementation, runtime verification, contract parity | `openai/gpt-6.2-sol` |
| `auditor_deep` | Long-context vertical pathway, UI/UX, and phase-gate audits | `openrouter/openai/gpt-6.2-sol` |
| `auditor_graph` | Horizontal consistency matrices, DAG planning | `google-vertex/gemini-4-neon` |
| `fast` | Low-latency orchestration, general routing, scoped execution | `google-vertex/gemini-4-hydrogen` |

## Repository Layout

```text
agent-harness/
├── pi/
│   ├── AGENTS.md              # Four engineering conservation laws & routing boundaries
│   ├── extensions/            # required-skill-router, provider-resilience, reminder.ts
│   ├── prompts/               # Slash workflows (/explore, /plan-dispatch, /delta-review, ...)
│   ├── scripts/               # Vectl plan admission guard & v2 report schema validator
│   ├── larva/                 # Larva runtime settings and model-map profiles
│   └── profile/               # Portable Pi settings and model overrides
├── skills/                    # On-demand lenses (contract-and-simplicity, dse-closure, harness-rsi, system-rewrite)
├── agents/                    # 21 role contracts partitioned by stance and tool authority
├── agents.yaml                # Role-to-slot, variant, and thinking-budget assignments
├── models.yaml                # Five semantic model capability slots
├── mcp/servers.json           # Canonical Vectl MCP declaration
├── scripts/                   # Deterministic build.py and sync_larva.py compilers
├── docs/                      # Architecture, configuration/authoring, and testing guides
└── tests/                     # Build, install, runtime extension, and zero-leakage suites
```

## Documentation

- [**Architecture & Design Philosophy**](docs/architecture.md) — Priority hierarchy, conservation laws, two-regime DAG orchestration, runtime guardrails, and the 21-role organization.
- [**Profile & Configuration Management**](docs/profile-config-management.md) — Build pipeline, overlay layering, authoring schemas for commands/skills/roles, and unmanaged local state.
- [**Testing Strategy**](docs/testing-strategy.md) — Hermetic verification boundaries across build, installation, runtime extensions, and public hygiene.
