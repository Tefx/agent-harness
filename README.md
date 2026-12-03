# Agent Harness

> Models generate possibilities; the harness supplies engineering discipline.

**Agent Harness** is a declarative engineering layer around **Pi Coding Agent**, **Vectl**, **Nunc**, and **Larva**. Instead of stuffing permissions, workflows, memory, and model names into ever-longer prompts, it puts hard invariants in runtime code, scales complex work through a deterministic dependency graph, and keeps instructions focused on engineering judgment.

![Agent Harness Overview](docs/assets/overview.png)

## Core Ideas

### 1. Laws and Lenses Over Checklists

Most agent failures on real codebases come from four habits: agreeing with flawed premises, piling patches onto duplicate state, editing a narrow search hit without checking callers or peers, and blurring external trust boundaries with internal code.

Always-on instructions (`pi/AGENTS.md`) stay concise and encode four engineering laws rather than procedural checklists. When deeper inspection is needed, on-demand skills (`contract-and-simplicity`, `dse-closure`) project code through three analytical lenses—**Data** (ordering and interfaces), **State** (single authority and lifecycle symmetry), and **Execution** (pre-validation and atomic recovery)—across both **end-to-end paths** and **cross-file consistency**.

![Laws and Lenses](docs/assets/laws-and-lenses.png)

### 2. Deterministic Task DAG Over Chat Memory

Conversation history is a poor state machine for multi-module engineering. Small edits and localized point fixes execute directly without ceremony, while cross-module work runs on **Vectl** (`mcp/servers.json`) as an explicit Directed Acyclic Graph:

- **Topology-driven frontier**: Ready steps are computed from explicit `depends_on` edges rather than guessed from chat transcripts.
- **Atomic claims & isolated worktrees**: Conflict-free frontier steps are claimed atomically; the orchestrator runs each claimed step in an isolated Git worktree and clean subagent context over disjoint file scopes.
- **Immutable state & phase gates**: Progress and verification evidence live on disk in `plan.yaml`, surviving restarts cleanly, while phase barriers audit integrated results and lock completed history.

![Vectl Deterministic DAG](docs/assets/deterministic-dag.png)

### 3. Code Guardrails Over Prompt Willpower

Any rule that can be checked deterministically is enforced in runtime code rather than requested in prose:

- **Immutable plan history & repair safety fuse** (`pi/scripts/vectl_plan_mutation_admission.py`): Rejects edits to completed or rejected plan history, blocks retired agent assignments, and bounds runaway post-gate repair loops before Vectl commits a mutation.
- **Compiled tool locks** (`scripts/sync_larva.py` + Larva): Compiles per-role tool policies so read-only reviewers, planners, and architects cannot mutate files at runtime.
- **Required-skill & black-box isolation gate** (`pi/extensions/required-skill-router`): Blocks file mutations on tasks tagged `[REQUIRES_SKILL: ...]` until the required `SKILL.md` is loaded via `read`, and mechanically enforces `blind-tester`'s ($\Gamma_5$) information barrier against reading internal `src/` implementation files.
- **Provider resilience** (`pi/extensions/provider-resilience`): Handles cross-model signature compatibility, strips streamed boundary artifacts, recovers from transient empty/malformed stream stops without mutating user-selected reasoning effort, and schedules window-calibrated idle compaction on interactive sessions.

### 4. Clean Context, Separated Stances, and Swappable Slots

Long-running work degrades when builders grade their own code or when exploration noise accumulates in one window:

- **Working memory & isolation**: **Nunc** maintains compact, atomically patchable session memory across compactions, while **Larva** isolates exploration, implementation, and independent critique in fresh subagent sessions.
- **Roles as stances, models as capability slots**: The 21 roles in `agents/` separate builders from critics by cognitive stance and tool authority. Roles bind to six semantic slots in `models.yaml` rather than vendor model IDs, so switching providers is a one-file edit.

## Quick Start

Prerequisites: [Pi Coding Agent](https://pi.dev), Python 3.12+ with [`uv`](https://docs.astral.sh/uv/), and Node.js 22+.

```bash
uv sync --locked
./install.sh
```

`./install.sh` renders configurations into `.build/`, atomically installs instructions, extensions, prompts, scripts, and MCP definitions into `~/.pi/agent/` (preserving existing per-device state and unmanaged user assets), provisions `larva` if needed, and synchronizes all 21 roles and generated policies into `~/.larva/registry` and `~/.pi/larva/`.

Run the test suite offline with:

```bash
uv run pytest
```

## Capability Slots (`models.yaml`)

Every role in `agents.yaml` points to one of six semantic slots in `models.yaml` (which also includes a commented single-key OpenRouter template):

| Slot | Role in the Stack | Default Target |
|---|---|---|
| `frontier` | Deep systems invariants, mathematical proofs, escalation | `openai/gpt-6.2-astra` |
| `coder` (`default`) | Domain implementation, runtime verification, contract parity | `openai/gpt-6.2-sol` |
| `auditor_deep` | Long-context end-to-end pathway, UI/UX, and phase-gate audits | `openrouter/openai/gpt-6.2-sol` |
| `auditor_graph` | Cross-file consistency matrices, DAG planning, harness evolution | `google-vertex/gemini-4-neon` |
| `architect_design` | System architecture and interface/UI specifications | `google-vertex/gemini-4-carbon` |
| `fast` | Low-latency orchestration, general routing, mechanical execution | `google-vertex/gemini-4-hydrogen` |

## Built-In Slash Workflows (`pi/prompts/`)

| Command | Purpose |
|---|---|
| `/arch-design` | Frame cross-module boundaries, trade-offs, and binding contracts |
| `/cs-review` | First-principles contract falsification and structural simplification audit |
| `/dse` | Expand a local finding or change across its full caller/peer/consumer neighborhood |
| `/delta-review` | Audit incremental Git changes and their 1-hop dependency surface |
| `/issue-sweep` | Trace a bug symptom to its root mechanism and sweep sibling occurrences |
| `/plan-dispatch` | Plan and execute multi-module work through the Vectl dependency DAG |
| `/rsi` | Evaluate and evolve harness rules empirically against multi-file baselines |

## Repository Layout

```text
agent-harness/
├── pi/
│   ├── AGENTS.md              # Four engineering conservation laws & routing boundaries
│   ├── extensions/            # required-skill-router, provider-resilience, reminder.ts
│   ├── prompts/               # Slash workflows (/arch-design, /cs-review, /dse, ...)
│   ├── scripts/               # Vectl plan admission guard & report schema validator
│   ├── larva/                 # Subagent runtime, compaction, and model-map profiles
│   └── profile/               # Portable Pi settings and model overrides
├── skills/                    # On-demand lenses (contract-and-simplicity, dse-closure, harness-rsi, system-rewrite)
├── agents/                    # 21 role contracts separated by stance and tool authority
├── agents.yaml                # Role-to-slot and thinking-budget assignments
├── models.yaml                # Six semantic model capability slots
├── mcp/servers.json           # Canonical Vectl MCP declaration
├── scripts/                   # Deterministic build.py and sync_larva.py compilers
├── docs/                      # Architecture, configuration, and testing guides
└── tests/                     # Build, install, runtime extension, and zero-leakage suites
```

## Documentation

- [**Architecture & Design Philosophy**](docs/architecture.md) — Deep dive into the priority hierarchy, lenses, deterministic DAG orchestration, and runtime components.
- [**Profile & Configuration Management**](docs/profile-config-management.md) — Build pipeline, state-preserving installation, policy generation, and optional local overrides.
- [**Testing Strategy**](docs/testing-strategy.md) — Hermetic verification boundaries across build, installation, extensions, and configuration hygiene.
