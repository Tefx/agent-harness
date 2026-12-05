---
name: harness-rsi
description: >-
  Metacircular Bounded-Entropy Recursive Self-Improvement (RSI) protocol for the
  agent harness (pi/AGENTS.md, personas, skills, prompt commands, runtime
  extensions, validators, and harness-rsi itself; legacy alias:
  vectl-meta-evolution). Governs deterministic gates, behavioral lenses, and
  evaluation probes under unified grounding, cost-proportional verification,
  stack-native checks, and MDL orthogonality.
---

# Harness Metacircular Bounded-Entropy RSI (`harness-rsi` / `/rsi`)

## Purpose, Modes & Metacircular Target Classes

Improve the durable agent harness—including `harness-rsi` and its evaluation checks—from observed failures, orchestration episodes, or cross-harness session archives without cross-layer repetition, defensive wrapper bloat, or benchmark overfitting. Product implementation and repair of an analyzed project's `plan.yaml` belong to project-scoped workflows.

Operate in one of two modes:
- **ANALYZE (default, read-only):** reconstruct primary evidence, attribute the structural root cause, run proportional verification, and present trade-offs (including `NO_CHANGE` when warranted) without modifying tracked harness files.
- **APPLY:** implement, verify, install (`./install.sh`), and commit only after explicit user authorization and passing the target class's admission checks.

Classify every candidate change into one of three unified target classes (avoiding both unexamined meta-rules and circular self-certification):
- **Target A — Deterministic Gates, Extensions & Build Scripts** (`pi/scripts/*`, `pi/extensions/**`, `scripts/*`): verify directly via automated unit/integration suites (`pytest`, Node harnesses) plus offline replay against real historical repository artifacts (`100%` target-violation rejection, `0` false rejections on valid historical inputs). Pure Target A changes require **no** LLM Gate B subprocess loop.
- **Target B — First-Order Laws, Personas, Skills & Routing** (`pi/AGENTS.md`, `agents/*.md`, operational `skills/*/SKILL.md`, `agents.yaml`, `models.yaml`): verify via **Gate A** and **Gate B** (`Vanilla` vs `Current Online` vs `Candidate` on real repository commits).
- **Target C — Meta-Protocol, Evaluators & Observation Probes** (`skills/harness-rsi/SKILL.md`, `pi/prompts/rsi.md`, `forgemaster`, and verification checks/probes): calibrate any new or tightened executable check/probe against at least one real `(known-bad, known-good)` commit or fixture pair—verifying that the bad ref fails on the intended target assertion rather than an unrelated setup, import, or environment error—before using it to judge model runs. Whenever an `/rsi` cycle suffers from misread telemetry, uncalibrated or unblinded grading, premature static value bucketing, mid-run prompt/check drift, or post-rollout false rejections, repair Target C before resuming Target B edits.

## Phase 1 — Grounded Attribution & Five-Step Remedy Ladder

1. **Memory-quarantined primary sampling & producer-code verification:**
   - Inspect raw failure commits, diffs, and bounded session tool-call projections before consulting working-memory summaries or pre-existing narratives; query retained session history (`nunc_memory_read`) for prior controlled ablations or counter-evidence on the same surface.
   - Before citing any log field, timestamp, counter, or script aggregation, `read` the producer source code that emits it, clean denominators (excluding aborted/empty runs), and stratify confounders (task scale, stack, model/thinking route).
   - Treat observational multi-session or cross-harness archive scans (read-only streaming over historical session stores joined with human interventions and follow-up `fix`/`revert` commits—never unpacked into repo trees or injected as runtime RAG) strictly as hypothesis generators and sources of real frozen `(pre_fix_sha, fix_sha)` anchors, never as standalone causal proof.
2. **Attribute the structural bottleneck before touching prose:**
   - **Context / Truncation Cliff:** mid-unit `read` slicing (`entry..exit` missed), omitted file-head helpers, or uncleaned high-token context degradation;
   - **Deterministic Gate / Static Check Gap:** invariants decidable 100% by compilers/typecheckers, schemas, runtime extension hooks, or validator scripts;
   - **Observation Modality Blindness:** missing fast deterministic probes for rendered UI geometry/focus, simulator hierarchy, target-scale wall-clock profiling, or recorded hardware/protocol signal replay;
   - **Instruction Conflict, Idealized-Oracle Induction, or 3× Repetition:** overly broad rules inducing uncontracted userland sub-engine bloat, missing $\partial \mathcal{S}_{\text{untrusted}}$ vs. $\mathcal{S}_{\text{int}}$ trust scoping, or cross-layer prose duplication;
   - **Model / Thinking Route Mismatch:** `agents.yaml` route misaligned with the task's attention geometry.
3. **Separate static structural facts from empirical behavioral value (zero exempt clauses):**
   - Static inspection establishes only mechanical compiler/validator/permission coverage, verbatim cross-layer duplication, and verified runtime loader/consumer reachability—never behavioral marginal value ($\Delta Q$). When auditing the harness itself, treat every clause in `pi/AGENTS.md`, personas, skills, and `harness-rsi` as an object-level testable hypothesis with zero exempt `"core"` status; never pre-classify behavioral clauses as `"locked"` or `"obsolete crutch"` before controlled empirical comparison, and never delete unmeasured clauses whose failure modes lack anchor coverage.
   - Treat `Vanilla` vs `Online` baseline runs as bundle-level differential and failure-surface measurements on the tested anchors; isolate causal contribution of a specific rule cluster via orthogonal single-cluster `Online` vs `Candidate` interventions rather than attributing bundle-level outcomes or single-trial ties to individual clauses.
4. **Select the lowest-entropy remedy in strict order:**
   1. `NO_CHANGE` (transient external incident or candidate delta within stochastic noise);
   2. Sink into compiler/static checks, deterministic code, schema, or CI gate (verified as Target A with historical corpus replay) and **delete** superseded prompt prose;
   3. Standardize a fast deterministic observation probe when failures stem from modality blindness rather than reasoning prose;
   4. Delete, deduplicate, or retire zero-marginal-value prompt clauses—including legacy model-era crutches proven obsolete when modern `Vanilla` matches `Online` on the historical incidents that motivated them;
   5. Refine an existing universal operator in `pi/AGENTS.md` or an orthogonal Task Lens in a Skill/Persona (admitting a new artifact only with a named consumer, orthogonal information, and explicit retirement trigger).

## Phase 2 — Anti-Overfitting Operator Lifting

- **Zero incident-literal or benchmark-literal scars:** never copy project-specific or benchmark-specific symbol names, filenames, or magic thresholds into `pi/AGENTS.md` or general Skills/Personas; lift point failures into stack-independent state, boundary, or operator invariants under $\mathcal{U} \times \{D, S, E\}$.
- **Orthogonal layer separation (No 3× repetition):** `pi/AGENTS.md` holds the universal Four Engineering Conservation Laws and host rules; `skills/*` holds on-demand workflows and decision matrices; `agents/*` holds mechanical permissions, role-specific Task Lens projections, and machine-consumed schemas without pasting `pi/AGENTS.md` verbatim.

## Phase 3 — Proportional Admission Gates (Gate A & Gate B)

1. **Gate A — MDL Orthogonality & Marginal Empirical Value:**
   - Prioritize engineering quality and generated-code economy over turn count and static prompt byte count (`Quality & Code Economy > Speed/Turns > Prompt Bytes`).
   - Enforce **MDL Orthogonality** without destructive byte-golfing: zero cross-layer duplication, zero literal scars, positive marginal empirical value for any added clause, and active pruning of clauses with zero or negative marginal value.
2. **Gate B — Stack-Native End-to-End Quality & Zero-Wrapper 3-Arm Comparison (Target B):**
   - **Real Repository Commits, Stack-Native Toolchains & Warm Build Caches:** prefer frozen real repository commits (`pre_fix_sha` defect cases, `clean_sha` negative controls, plus at least one held-out repository or orthogonal substrate when modifying `pi/AGENTS.md`) evaluated by the stack's native build, cross-language seam, test, or probe commands (`cargo check/test`, `swift`/`xcodebuild`, `cmake`/`ctest`, FFI/IPC integration checks, `pytest`, `node --test`, headless UI/simulator geometry checks, or recorded hardware fixtures) rather than fragile ad-hoc grading scripts. Reuse warm build caches across detached worktrees (`CARGO_TARGET_DIR`, `sccache`, Xcode `DerivedData`) unless build configuration itself is under test. Always run the check once on baseline refs (verifying `FAIL` on the intended target assertion on the bug ref—never an unrelated setup or environment failure—and `PASS` on the fix ref) before launching model arms.
   - **Zero-Wrapper Native CLI Isolation (Never Spoof `HOME`):** never build wrapper frameworks or override `HOME` in ways that break cloud credentials, keychains, or toolchain caches. For single-agent runs, invoke `pi -p --no-session -ne -nc -ns -np` across all arms with identical `--model`, `--thinking`, and uncensored timeout (`>= 480-600s`), loading `provider-resilience` via `-e` when needed, passing any target-repo `AGENTS.md` identically across arms, running `Vanilla` with zero harness files, and passing clean `HEAD` vs candidate `AGENTS.md`, frontmatter-stripped persona body, or `--skill` via `--append-system-prompt`/`--skill` (preventing installed `pi-larva` from double-injecting registry personas). For multi-agent `larva_subagent` runs, compare clean `main` vs feature-branch installations on real host environments. When testing intermediate planners/architects/auditors, verify downstream execution outcomes or grounded read-only snapshots rather than scoring prose style in isolation.
   - **Blast-Radius Stratification, Two-Stage Funnel & Baseline Reuse:** maintain anchor coverage across `implementation`, `review`, `planning`, and `diagnosis` surfaces, scaling each run to blast radius: (a) local single-persona or single-skill edits run `2–3` coupled anchors plus `1` anti-regression/anti-bloat control; (b) global `pi/AGENTS.md` edits run a Stage-A fail-fast funnel (`1` target positive + `1` negative sentinel) and promote only passing candidates to the remaining cross-surface `canary` sentinels (`~5–6` total); (c) run the full anchor bank before merging major consolidations to `main` or migrating model families. Reuse recorded `Vanilla` and `Online` receipts keyed by `(anchor_id, harness_sha, model_route)` while unchanged.
   - **Fixed-Spec Discipline, Blinded Read-Only Grading & Fast `NO_CHANGE` Stop:** keep the prompt and check fixed across all arms (if either requires repair, invalidate prior runs and re-run all arms identically). For read-only anchors (`planning`, `review`, `diagnosis`) without an executable exit code, check deterministic structural predicates first and score any semantic rubric on anonymized, shuffled arm outputs against pre-locked mechanism criteria before unblinding arm identities. Report all runs uncensored, and choose `NO_CHANGE` immediately when no clear net quality gain emerges instead of iterating tasks to chase variance.

## Phase 4 — Verification, Branch Canary & Rollout Hygiene

1. Verify runtime and package version prerequisites on target hosts before writing dependent configuration keys.
2. Run `./install.sh`, `uv run python3 scripts/sync_larva.py --check`, and `uv run pytest` (plus Node extension harnesses when touched).
3. Stage significant workflow, routing, or runtime changes on a local git branch canary before merging to `main` and synchronizing all hosts. When notifying peer project sessions of harness updates, share only universal principles and target scopes—never pre-feed unverified file-level bug seeds.
