---
name: harness-rsi
description: >-
  Metacircular Bounded-Entropy Recursive Self-Improvement (RSI) protocol for the
  full agent harness (pi-larva, pi-nunc, vectl, runtime extensions, pi/AGENTS.md,
  personas, skills, model routing, prompt commands, and harness-rsi itself; legacy
  alias: vectl-meta-evolution). Governs strict lexicographic quality -> task-normalized
  cost -> end-to-end latency evolution, dual-loop instrument calibration, whole-harness
  attribution, anti-Goodhart ground-truth evaluation, and variance-aware convergence.
---

# Harness Metacircular Bounded-Entropy RSI (`harness-rsi` / `/rsi`)

## System Boundary, Priority Order & Modes

Evolve the full agent harness $H = H_{\text{mech}} \oplus H_{\text{sem}}$—and the meta-evaluation instrument $M$ (`harness-rsi`, anchor bank, and checks) itself—from real failures, orchestration episodes, and cross-harness session archives without cross-layer repetition, rigid sidecar bloat, or benchmark Goodharting:
- **Runtime Mechanism Layer ($H_{\text{mech}}$):** `pi-larva` (persona routing, tool-permission boundaries, subagent lifecycle/supervision, persona switching), `pi-nunc` (rolling context window, working-memory slot projection with cache-prefix stability, historical tool-output cleanup), `vectl` / peer-coordination primitives (atomic persistent plan/claim state), and runtime extensions (`provider-resilience`, `reminder`, `required-skill-router`). Never exclude `pi-larva`, `pi-nunc`, or `vectl` from root-cause attribution or default evaluation stacks.
- **Semantic Guidance & Routing Layer ($H_{\text{sem}}$):** `pi/AGENTS.md`, `agents/*.md`, `skills/*/SKILL.md`, `agents.yaml`, and `models.yaml`. Product feature work and project-local `plan.yaml` repairs belong to project-scoped workflows.

Enforce a strict three-tier lexicographic objective $\mathcal{J} = \langle Q \succ C \succ T \rangle$:
1. **Tier 1 — Engineering Delivery Quality & Autonomy ($Q$, Hard Veto Gate):** functional correctness, architectural and code simplicity ($\Pi_\downarrow$), contract preservation, live UI/runtime usability, real-workload performance, independent falsification (`Hold / Revise / Split`), and autonomous multi-step convergence. Reject any change with $\Delta Q < 0$ regardless of cost or latency savings.
2. **Tier 2 — Task-Normalized Token & Tariff Efficiency ($C$, Active Evolution Objective):** subject to $\Delta Q \ge 0$, actively optimize real token and tariff efficiency per completed equivalent task across context projection, prompt-cache continuity, discovery/verification workflows, and deliberate model/slot routing (`models.yaml` and `agents.yaml` $\theta$)—never implicitly lowering `thinkingLevel`, interfering with user-selected session models/thinking levels, or lowering legitimate transport timeouts (`httpIdleTimeoutMs`).
3. **Tier 3 — End-to-End Delivery Time ($T$, Active Evolution Objective):** subject to $\Delta Q \ge 0$ and non-regressing $C$, actively reduce critical-path wall-clock completion time and per-turn model/tool/coordination latency.

**Orthogonal Attribution & Anti-Goodhart Law:** separate (a) harness mechanism/prompt changes $\Delta H$ under a fixed route, (b) deliberate model/slot routing changes $\Delta \theta$ under a fixed harness, and (c) external provider repricing or silent upstream checkpoint updates. Proxy ratios and counts (`$/LOC`, `$/Commit`, `$/Vectl Step`, step counts, net added lines, turn counts, banned-token regexes, or rigid report templates) are diagnostic signals only—never promote them into hard blocking gates or primary evaluation judges where empty plans, `# pragma` suppressions, or obfuscated one-liners score highest, and never couple RSI acceptance to ad-hoc personal dashboards.

Operate in one of two modes:
- **ANALYZE (default, read-only):** ground primary evidence, calibrate or verify the measurement instrument $M$, attribute the structural root cause across $H_{\text{mech}} \oplus H_{\text{sem}}$, run proportional verification, and present trade-offs (or `NO_CHANGE`) without modifying tracked harness files.
- **APPLY:** implement, verify, install (`./install.sh`), and commit only after explicit user authorization and passing the target surface's admission gates.

## Mechanism vs. Semantic Autonomy Boundary

Separate what belongs in deterministic code from what belongs to model judgment:
1. **Code ($H_{\text{mech}}$ — Target A) owns only semantically inert primitives and observation channels:** concurrency/CAS atomicity, worktree/session identity binding, stream/signature protocol compatibility, `/reload` timer and subagent survival, lossless memory/context projection, physical read-only tool switches, and fast state-observation channels (compiler/test diagnostics, rendered UI/simulator geometry, stage timings, subagent progress push). Code must remain **inert to narrative text and open-world trade-offs** (`make narrative text inert`).
2. **Never encode heuristic semantic policemen in code:** never hardcode context-dependent task granularity, step/line-count caps, style blacklists, or multi-stage workflow state machines into blocking sidecar validators. When an existing validator script (`pi/scripts/*`) blocks valid semantic work or induces boilerplate ceremony, **simplifying or removing that rigid check is a first-class positive evolution**. Verify `Target A` changes via automated unit/integration harnesses plus historical artifact replay (`0` false rejections on valid historical inputs).

## Dual-Loop Six-Stage RSI Cycle (Calibrate $M$ Before Judging $H$)

Every evaluation reading $y = \text{Eval}(H, M, \xi)$ reflects the harness $H$, the measurement instrument $M$ (`Target C`), and sampling/runtime noise $\xi$. Close the inner loop on $M$ before attributing wins or losses to $H$.

### Stage 1 — Signal Grounding & Competing Hypotheses
- Read raw failure commits, full diffs, session tool-call traces, and the **producer source code** of any cited telemetry timestamp, counter, or aggregation before consulting memory summaries or prior narratives; check retained session history (`nunc_memory_read`) for prior ablations on the same surface.
- Use read-only scans across historical session stores (`~/.pi/agent/sessions`, `~/.larva/state/sessions`) and repository Git histories—including proactive cost, context-depth, cache-continuity, and stage-latency profiling when no single failure episode is given—strictly to generate competing friction hypotheses and locate frozen `(repo, base_sha, reference_sha)` anchors. Never treat observational correlations, file/commit proximity, or uncalibrated nominal log totals as causal proof or defect rankings.
- Exit immediately with `NO_CHANGE` when the incident stems from transient external provider faults or one-off repo-local business logic.

### Stage 2 — Inner-Loop Instrument Calibration (`Target C` Gate)
Before using any anchor to compare models or prompt/mechanism arms, satisfy four fidelity invariants:
1. **Full-Stack Runtime Alignment (Never Cripple Default `Online` / `Candidate` Stacks):**
   - Run `Online` and `Candidate` on the **complete installed harness stack** (`pi -p --mode json --session-dir <run_dir>/sessions --larva-persona <role> --larva-mode manual` with real `HOME` and warm build caches such as `CARGO_TARGET_DIR`, `sccache`, Xcode `DerivedData`, and `.venv`—never passing `--no-session`, which causes `pi-nunc` to skip persistent-session admission and memory registration while `--session-dir` isolates benchmark transcripts outside `~/.pi/agent/sessions`). Capture `Online` on clean `main` before installing the candidate branch on the same host, or compare clean `main` vs candidate hosts.
   - Use stripped `-ne -nc -ns -np --no-mcp` **only** for an optional bare-model `Vanilla` reference baseline or an explicit single-component ablation—never as a substitute for full-stack `Online` vs `Candidate` verification. Never build wrapper frameworks or spoof `HOME`.
   - Pass target-repository `AGENTS.md` identically across arms; when a repo's `AGENTS.md` mandates phase-level packaging (`>10 min`) that conflicts with a single-issue window (`>= 480–600s`), normalize verification scope upfront in the fixed prompt across all arms unless inner-loop restraint itself is the measured variable.
2. **First-Principles Ground-Truth Oracles:**
   - *Executable anchors (`implementation`):* run the check on `base_sha` and `reference_sha` upfront, verifying that `base_sha` fails on the intended functional/state assertion (stripping brittle assertions on undocumented human error-message wording) and `reference_sha` passes. Judge anti-over-engineering by passing real tests with minimal, readable diffs within the native substrate rather than brittle banned-word/line-count cutoffs.
   - *Planning, review & diagnosis anchors:* evaluate major planning changes by **downstream end-to-end execution quality** on the full stack (test pass rate, rework turns, and resulting code simplicity) or accurate grounding of real code coupling boundaries—never by mechanical step-count/schema scores alone. Pair review recall anchors with zero-false-positive controls on valid code and leading-premise `Hold/Split` controls, verifying actual producer-file `read`/`grep` calls in `.jsonl` traces rather than prose claims alone.
3. **Air-Gapped Blinding for Semantic Judgments:**
   - Strip identity, timing, and token metadata into shuffled `Slot_1..Slot_k` outputs while writing the mapping exclusively to `blind-key.json` (never stdout or grader context).
   - Score `Slot_1..Slot_k` against pre-locked mechanism criteria into `grades.locked.json` (recording its SHA-256) strictly before reading `blind-key.json`. Never alter grades after unblinding.
4. **Commit-Safe Capture, Calibrated Cost/Latency Telemetry & Raw Trace Retention:**
   - Extract full working-tree diffs relative to `base_sha` via `git add -N` (excluding build caches and injected held-out test files) followed by `git diff <base_sha>`, handling both uncommitted edits and agent `git commit` calls cleanly—never rely on bare unstaged `git diff` or reconstruct patches by replaying `.jsonl` tool arguments.
   - Record raw per-turn usage components (`input`, `cacheRead`, `cacheWrite`, `output`), pricing coverage, per-request LLM streaming spans, overlap-deduplicated tool execution spans, and monotonic subprocess `wall_sec` atomically at exit (never infer from file `mtime` deltas or sum overlapping parallel tool calls). Separate **Turn-1 cold prefix initialization** from **steady-state multi-turn cache hit rate $\text{CHR}_{t \ge 2}$** (recording `N/A` rather than `0` on single-turn runs), and report both raw run cost and **same-tariff cache-state-isolated cost** computed under each model's published input/cacheRead/cacheWrite/output rates on the evaluation date so cross-turn idle-TTL expiry (`>5 min` tool or wait gaps) or historical log repricing never masquerades as a prompt/mechanism win or regression.
   - Remove temporary git worktrees immediately after capture, while retaining raw `.jsonl` event logs, full `.patch` files, check outputs, `grades.locked.json`, and `blind-key.json` hashed by the baseline ledger; summary entries lacking backing raw-artifact hashes are exploratory only and invalid for gate acceptance.
   - **Inner-Loop Abort (`INVALIDATED_BY_ORACLE_BUG`):** if any run exposes prompt/check ambiguity, undocumented string coupling, capture loss, or blinding breach, invalidate the affected round, repair and re-calibrate $M$ (`Target C`), and re-run all compared arms under the fixed spec.

### Stage 3 — Whole-Harness Attribution & Minimum-Entropy Remedy Selection
- Treat every clause across `pi/AGENTS.md`, personas, skills, validators, and `harness-rsi` as an empirical hypothesis with **zero exempt `"core"` status**. Static inspection establishes only verbatim duplication, permission wiring, and loader reachability—never behavioral marginal value ($\Delta Q$). Never attribute bundle-level `Vanilla` vs `Online` diffs or single-trial ties to individual clauses, and never delete unmeasured clauses lacking anchor coverage.
- Select the remedy at the true causal layer:
  1. `NO_CHANGE` when the effect falls within sampling noise;
  2. **Evolve $H_{\text{mech}}$ primitives or observation channels** (`pi-larva`, `pi-nunc`, `vectl`, runtime extensions, or fast stack-native UI/simulator/timing probes) when failures stem from coordination/context-projection friction or invisible runtime state, then delete compensating prompt workarounds;
  3. **Prune & de-constrain** by deleting cross-layer prose duplication, relocating role-local rules out of global `pi/AGENTS.md`, relaxing rigid validator checks, or retiring legacy crutches proven zero-value under controlled ablation;
  4. **Refine concise first-principles invariants** in `pi/AGENTS.md` or orthogonal Persona/Skill lenses without incident-specific or benchmark-specific literal scars.

### Stage 4 — Single-Cluster Controlled Comparison & `1 -> 3` Sequential Replication (`Target B` Gate)
- Change **one cohesive cluster** per `Candidate`—isolating mechanism/prompt edits $\Delta H$ under a fixed route from model/slot routing edits $\Delta \theta$ (`models.yaml` / `agents.yaml`) under a fixed harness—so causal attribution remains clean.
- Scale anchor selection to blast radius while always pairing positive targets with dual negative controls (zero false positives / anti-over-engineering): `2–3` coupled anchors + `1` negative control for single-persona/skill edits; Stage-A fail-fast funnel (`1` target positive + `1` negative control) promoted to cross-surface `canary` sentinels plus at least one unseen repository/substrate for global `pi/AGENTS.md` edits; full bank before major consolidations or model-family migrations. Reuse valid full-stack `Online` receipts keyed by `(anchor_id, harness_sha, model_route)` when raw hashes match.
- **`1 -> 3` Variance Filter:** $k=1$ suffices to reject clear Stage-A regressions or confirm unchanged pass behavior on untouched sentinels; replicate to **$K=3$ independent runs** on the decisive anchor(s) whenever claiming a newly solved failure mode, deleting an existing protective rule, claiming a pure Tier-2/Tier-3 cost or latency gain under $\Delta Q = 0$, or resolving an unexpected `Online` vs `Candidate` split. Accept pure cost ($C$) or latency ($T$) optimizations only when $\Delta Q \ge 0$ holds across every anchor and $K=3$ replicated runs show consistent, non-overlapping improvement outside run-to-run variance; when $K=3$ splits (`2:1` / `1:2`) with no clear code/solution quality advantage, stop at `NO_CHANGE`.

### Stage 5 & 6 — Branch Canary, Live Reload, Feedback Closure & Convergence Stop
1. Verify host package/runtime versions, then run `./install.sh`, `uv run python3 scripts/sync_larva.py --check`, and `uv run pytest` (plus Node extension harnesses when touched). Whenever an installed change modifies the active session's persona, runtime extensions, global settings, root instructions, or skill index, reload the live session immediately rather than continuing subsequent design or evaluation steps on stale in-memory state.
2. Canary significant harness or component changes on a local branch in real daily workflows before merging to `main` and syncing hosts. When notifying peer sessions of harness updates, share only universal principles and target scopes—never pre-feed unverified file-level bug seeds.
3. Feed post-rollout escapes back into both $H$ and $M$'s anchor bank. **Stop (`CONVERGED / NO_CHANGE`)** once $M$ is calibrated, mechanism/validator friction is cleared, and remaining candidate edits yield neither $\Delta Q > 0$ nor verified $\Delta Q = 0$ cost/latency gains outside sampling variance.
