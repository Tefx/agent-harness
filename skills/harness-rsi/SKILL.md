---
name: harness-rsi
description: >-
  Bounded-Entropy Recursive Self-Improvement (RSI) protocol for the agent harness
  (pi/AGENTS.md, personas, skills, prompt commands, validators, and CI
  gates; legacy alias: vectl-meta-evolution). Profiles observed sessions or
  orchestration episodes, separates code/schema fixes from prompt axioms, lifts
  point failures into universal (D, S, E) operators without literal incident
  scars, and enforces Gate A (MDL orthogonality & marginal value without
  byte-golfing) and Gate B (multi-file real-repository + multi-model/thinking
  empirical benchmarks).
---

# Harness Bounded-Entropy RSI (`harness-rsi` / `/rsi`)

## Purpose and Modes

Improve the durable agent harness (`pi/AGENTS.md`, `agents/*.md`, `skills/*/SKILL.md`, `pi/prompts/*.md`, `pi/extensions/**`, validators, and CI gates) from observed session failures or orchestration episodes without cross-layer repetition, paranoid over-defensiveness, or benchmark overfitting. Product implementation and repair of an analyzed project's `plan.yaml` belong to a project-scoped plan-repair workflow.

Operate in one of two modes:
- **ANALYZE (default, read-only):** reconstruct the failure or episode, attribute the root cause, benchmark candidate architectures, and present the evidence-backed trade-offs for discussion without modifying tracked harness files.
- **APPLY:** implement, verify, install (`./install.sh`), and commit only after explicit user authorization and passing Gates A and B.

## Phase 1 — Causal Fault Attribution & Remedy Hierarchy

1. **Reconstruct observed trace:** inspect session JSONL tool calls, context/compaction events, `larva_subagent` dispatches/callbacks, `schedule_reminder` cadence, and worktree/git state using bounded projections (`jq` / Python scripts) without dumping raw JSONL into context.
2. **Attribute the true bottleneck before touching prose:**
   - **Context / Tool Truncation or Latency Cliff:** did `read` slice mid-function (`entry..exit` missed), omit file-head base helpers (`offset=1`), or cross the raw input-token latency cliff (`>140k` tokens without Nunc cleanup)?
   - **Deterministic Code / Schema Gap:** can the failure be eliminated 100% by a schema (`responseJsonSchema`), runtime extension guard (`provider-resilience`), validator script, or CI test?
   - **Instruction Conflict, Idealized-Oracle Escalation, Paranoia Induction, or 3× Repetition Habituation:** did an overly broad rule—such as universal quantifiers or formalist boundary probes inducing uncontracted idealized-oracle nitpicking (exact rationals in float domains, sub-quantum kernel atomicity, hard-realtime zero-jitter clocks, NP-hard global zero-overlap layout) and downstream userland sub-engine bloat, an unscoped redaction/`.trim()` ban lacking a $\partial \mathcal{S}_{\text{untrusted}}$ vs. $\mathcal{S}_{\text{int}}$ trust boundary, or repeating the same prose across `pi/AGENTS.md` + `Skill` + `Prompt` + `Persona`—induce false positives, defensive code bloat, cross-layer drift, or attention dilution?
   - **Model / Thinking Route Mismatch:** does the assigned persona's model or thinking level in `agents.yaml` match the task modality (e.g., wide horizontal slicing vs. deep vertical tracing)?
3. **Select the lowest-entropy remedy in strict order:**
   1. `NO_CHANGE` (transient external outage);
   2. Sink into deterministic code, schema, or CI test and **delete** superseded prompt prose;
   3. Delete or deduplicate conflicting, bloat-inducing, or zero-marginal-value prompt text across `pi/AGENTS.md`, Skills, and Personas;
   4. Refine an existing universal operator in `pi/AGENTS.md` or an orthogonal Task Lens in a Skill/Persona;
   5. Add a new artifact only with a named current consumer, unique orthogonal information, update trigger, and retirement condition.

## Phase 2 — Anti-Overfitting Operator Lifting

- **Zero incident-literal or benchmark-literal scars:** never copy project-specific or benchmark-specific variable names, function names, or magic line-offset numbers into `pi/AGENTS.md` or general Skills/Personas. Lift every point failure to its representation-independent computer-science or state-machine primitive under $\mathcal{U} \times \{D, S, E\}$.
- **Orthogonal layer separation (No 3× repetition):**
  - `pi/AGENTS.md` holds the universal **Four Engineering Conservation Laws (`Grounding · Economy · Closure[DSE] · Boundary`)** and single-source-of-truth host rules;
  - `skills/*` holds on-demand procedural workflows and decision matrices (`dse-closure`, `contract-and-simplicity`, `harness-rsi`, `system-rewrite`);
  - `agents/*` holds role permissions, the role-specific Task Lens projection of $\mathcal{U} \times \{D, S, E\}$, and output schemas—never pasting `pi/AGENTS.md` sections verbatim.

## Phase 3 — Two Mandatory Admission Gates (Gate A & Gate B)

No change to `pi/AGENTS.md` or core Personas/Skills may be finalized without passing both gates:

1. **Gate A — MDL Orthogonality & Marginal Empirical Value (No Monotonic Byte-Ratchet or Byte-Golfing):**
   - **Lexicographic priority (Quality & Code Economy $\succ$ Speed/Turns $\succ$ Prompt Bytes):** actual engineering quality (true defect recall, de-bloat deletion accuracy, zero paranoid false positives, and concise generated product code) strictly outranks turn count and static prompt byte count.
   - **Why $\Delta |P_{\text{live}}| \le 0$ is abolished:** forcing every new prompt version to have fewer bytes than the previous version ($\Delta |P| \le 0$) causes destructive byte-golfing (shaving load-bearing qualifiers or compressing clear rules into cryptic slogans that double runtime reasoning latency). Instead, enforce **Minimum Description Length (MDL) Orthogonality**: (a) zero cross-layer duplication and zero literal incident scars; (b) **positive marginal empirical value**—a net byte increase ($\Delta |P| > 0$) is admitted when controlled ablation proves that the added operator materially improves recall, de-bloat, or greenfield invariant quality without inducing false positives or product-code bloat; and (c) active pruning of any existing clause whose marginal empirical value is zero or negative.
2. **Gate B — First-Principles End-to-End Quality & Dual-Baseline Benchmark (`Vanilla Pi` + `Current Online`):**
   - **Mandatory Dual Baselines & Controlled Arm Isolation (Zero Fabricated Strawmen):** never compare a candidate harness change against hand-crafted strawman prompts or score solely on intermediate mechanical proxies (such as planner latency or prompt/plan character count). Every Gate B benchmark must compare at minimum: **(1) `Vanilla Pi` (`--no-context-files` with custom persona/skill prompt injection disabled while matching tool availability so only the harness prompt/policy layer varies)**, **(2) `Current Online Harness` (a clean detached git worktree at committed `HEAD`, never a dirty checkout)**, and **(3) `Candidate Upgrade`**, recording exact commit/configuration provenance per arm.
   - **First-Principles End-to-End Task Completion Quality Over Wall-Clock Time:** LLM runs have inherent timing variance; prioritize **downstream end-to-end task completion quality** on real multi-file repository scenarios (verified by independent behavioral probes, AST/file checks, and test suites on the resulting git worktree: whether all specified features/fixes and `{init, get, set, reset}` lifecycle invariants work, whether downward-projection $\Pi_{\downarrow}$ consolidations and file/alias deletions cleanly update all caller imports, whether native-substrate resolution limits and synthetic false positives are rejected without introducing higher-order sub-engine bloat or grab-bag test files, and whether zero regressions are introduced). When evaluating intermediate artifacts (`Planner`, `Architect`, `Auditor`), feed their actual output into the downstream consumer (`Planner -> Engineer Execution -> Independent Oracle`) rather than scoring the intermediate text in isolation.
   - **Real-Repository Multi-File, Cross-Substrate & Multi-Model Coverage:** execute all benchmark subprocesses on an isolated benchmark host using detached git worktrees (cleaned up immediately after reading) with an **uncensored timeout window ($\ge 480\text{–}600\text{s}$)** across:
     1. **Multi-stage audit, triage, planning & de-bloat execution** (measuring True-Positive Closure including $\mathcal{O}(1)$ ingress-envelope defects, De-Bloat Deletion Closure, Native-Boundary & Synthetic False-Positive Rejection on both noisy and converged clean slices, and Zero Introduced Regressions);
     2. **Cross-substrate domain orthogonality** when modifying universal `pi/AGENTS.md` conservation laws (evaluating across distinct native execution substrates—continuous hardware-float numerical/geometric modules, discrete user-space OS/process/storage state machines, and perceptual layout/TUI surfaces—so point-domain patches cannot mask sibling-substrate regressions) plus multi-file batch feature development & refactoring;
     3. **Multiple model families and thinking levels** matching the semantic routing slots in `models.yaml` and `agents.yaml` (e.g., `frontier`, `coder`, `auditor_deep`, `auditor_graph`, `architect_design`, `fast` across configured thinking levels).

## Phase 4 — Verification, Installation & Multi-Host Sync

Run `./install.sh`, `uv run python3 scripts/sync_larva.py --check`, and the full `pytest` + Node extension test suites, then commit, push, and synchronize across configured hosts.
