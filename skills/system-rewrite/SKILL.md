---
name: system-rewrite
description: >-
  Conservation and parity protocol for system rewrites, major-version
  replacements, language/stack migrations, multi-package consolidations, and
  prototype-to-production promotions. Use whenever authoring, planning,
  implementing, or gate-auditing a replacement or productionization of a
  validated system or prototype so preserved UX surfaces, core mathematical/representation
  operators, quantitative/streaming envelopes, operational host guardrails, and
  regression suites are never silently lost to tautological new-spec certification.
---

# System Rewrite & Replacement Conservation (`system-rewrite`)

## Purpose

Replacing, consolidating, or productionizing a working system or validated algorithmic/research prototype has a distinct failure mode absent from greenfield work: **unilateral deletion amnesia + tautological self-certification** (new spec lists deletions or abstracts prototype math into qualitative prose while under-specifying retained surfaces/operators -> coarse step re-synthesizes UI, adapters, or naive literal/in-memory fallbacks from scratch -> new stubbed/toy tests assert the degraded skeleton -> Gate certifies `PASS` against the reduced spec). Enforce the four conservation rules below across architecture, planning, implementation, and cutover review.

## 1. Dual-Ledger Parity Baseline (`Explicit Deletion Ledger` × `Preserved Parity Baseline`)

Pin the prior stable Git tag/commit or validated prototype reference (`baseline_ref`) at the top of the specification and carry domain/algorithm reference docs into `authority_refs`. Every existing capability and constitutive envelope in `baseline_ref` must be partitioned exhaustively:
- **Explicit Deletion Ledger**: exact subsystems, commands, flags, formats, legacy shims, or platforms intentionally retired in this release.
- **Preserved Parity Baseline** (default inheritance for everything **not** in the Deletion Ledger):
  1. **Interactive UX & Visual State Hierarchy**: CLI/TUI/GUI status-bar indicators, mode/state badges, interactive selectors/previews, multi-tab consoles/workbenches, borders, and custom message renderers. Never silently downgrade rich interactive surfaces into bare ASCII strings or single-line prose summaries.
  2. **Host-Protocol, Operational & Constitutive Quantitative Guardrails**: credential/auth-file projection into isolated child/worker directories, prefix/exclusion routing rules, oversized IPC/RPC payload handling (graceful bounded projection/compaction rather than killing completed child processes on large output frames), daemon version handover, idle-exit/orphan-reaping and crash/lease recovery, plus—when productionizing a validated quantitative/streaming prototype—its core representation/mathematical operators (e.g., reversible scaling, shared cross-series structure, semantic predictor mixing), matched-corpus density/accuracy baselines, and `O(batch)` streaming memory bounds (never demoted to `"non-blocking"` telemetry).
  3. **Regression Test Inheritance Matrix**: inventory preserved `baseline_ref` behavioral regression suites (UI interaction, memory/frame bounds, live credential/config wiring) via lightweight filename/test-title `ls`/`grep` (without reading multi-thousand-line test bodies in full during spec authoring) and map them to target test files before deleting legacy suites.
  4. **Persisted Data-Shape Variants & Durable Reference Baselines**: inventory all persisted user-state/workspace shapes in `baseline_ref`—including blank/custom-created records with `null`/absent template models, saved scene-only or run/result-only states, and read-only observer sessions alongside canonical seeded templates—mapping each shape's entry and empty-state recovery controls before summarizing UI flows. Archive approved visual reference plates and quantitative golden baselines in durable repo-tracked paths (e.g., `docs/design/**`, committed fixtures) or a shared review store rather than ephemeral host-local `/tmp/` paths or prose-only descriptions. Conversely, capabilities explicitly retired with user approval in the `Explicit Deletion Ledger` (such as pre-1.0 clean breaks) require zero legacy compatibility shims unless needed to avoid crashing persisted-record load.

## 2. Port-Then-Trim Over Blank-Page Re-Synthesis ($\Pi_{\downarrow}$)

- For preserved interactive UI components, host-boundary adapters, and standard format parsers (YAML/TOML/JSON/CLI) already hardened in `baseline_ref`, **port the proven logic and its regression tests into the target module structure first, then delete retired branches ($\Pi_{\downarrow}$)**.
- Never re-implement standard configuration/markup parsers from scratch when mature dependency or existing battle-tested logic exists, and never ask a single step to re-synthesize hundreds of lines of interactive UI from a one-sentence spec summary.

## 3. Surface-Granular DAG Decomposition

- Partition core runtime/store substrates and interactive client/extension surfaces into **separate bounded steps** aligned with `vectl-planner`'s cohesive working-set rules (rather than forcing artificial micro-splits inside a single cohesive substrate).
- Route interactive Web/TUI/GUI/extension visual surfaces to `frontend-engineer` in dedicated step(s) separate from core protocol/supervisor mechanics; never bundle tools, commands, selectors, status indicators, and consoles into one monolithic step.
- Cap iterative edge-case polishing on any single theoretical race via the Orchestrator's repair-depth circuit breaker so core user-facing surfaces are never starved.

## 4. Anti-Tautology Cross-Version Gate & Unstubbed Live Dogfooding

- **Cross-version diff mandatory**: Spec pre-reviews (`pathway-auditor`, `structural-auditor`, `uiux-auditor`) and phase/cutover `gate-reviewer` runs MUST inspect `baseline_ref` directly (`git show <baseline_ref>:<path>` / `git diff <baseline_ref>..HEAD`) on preserved surfaces to detect silent UX, guardrail, or parser regressions—never judging solely against the new spec's own reduced wording.
- **No stub-only or static-template-only acceptance**: Passing unit/integration suites that stub UI registration callbacks as no-ops (`() => {}`), use only toy in-memory mocks, or check only static `200 OK` renders on canonical starter templates is `UNPROVEN` for cutover. Cutover acceptance requires:
  1. **Multi-step persisted-variant transitions**: at least one unstubbed live-host smoke check exercising real credential resolution, real UI/renderer output, boundary-sized payloads exceeding default frame caps where applicable, and multi-step `open/reopen -> primary action -> active target scene/result view` state transitions across non-template/custom persisted user records (verifying entry actions navigate into saved content rather than looping back to a catalog or empty state).
  2. **Substrate-matched signal fidelity**: for acoustic/speech/wake-word, vision/OCR, or physical sensor/telemetry pipelines, clean synthetic substitutes (such as noiseless cloud TTS or uniform idealized waveforms) may guard unit logic but cannot certify cutover alone—require a committed real-signal reference corpus (or hold field cutover `UNPROVEN`/blocked), while keeping deterministic CLI/config/schema parsers on deterministic structural fixtures without inventing physical-signal gates.
