---
description: Profile session/orchestration failures and evolve the agent harness under the Bounded-Entropy RSI protocol (harness-rsi)
argument-hint: "[ANALYZE | APPLY] [episode, session, or harness target]"
---
Load and execute the `harness-rsi` skill (`~/.pi/agent/skills/harness-rsi/SKILL.md`) for: ${@:-the target episode or harness artifact in ANALYZE mode}.

1. Default to read-only **ANALYZE** mode (investigate, benchmark, and discuss without modifying tracked harness files) unless `APPLY` is explicitly authorized by the user.
2. Follow Phase 1 (`Causal Fault Attribution & Remedy Hierarchy`: sink deterministic rules into code/schemas/CI gates first) and Phase 2 (`Anti-Overfitting Operator Lifting`: zero incident-literal or benchmark-literal variable names; no 3x repetition across `pi/AGENTS.md`, Skills, and Personas).
3. Enforce **Gate A (MDL Orthogonality & Marginal Empirical Value — no $\Delta |P| \le 0$ byte-golfing ratchet)** and **Gate B (mandatory 3-way comparison against both `1. Vanilla Pi [--no-context-files]` and `2. Current Online [HEAD]`—never fabricated strawmen—evaluated by end-to-end downstream task completion quality, lifecycle/de-bloat closure, clean-slice specificity, and zero introduced regressions on multi-file real repositories on an isolated benchmark host)**.
