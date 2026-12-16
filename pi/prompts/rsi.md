---
description: Profile episodes or archives and evolve the full agent harness under the dual-loop Bounded-Entropy RSI protocol (harness-rsi)
argument-hint: "[ANALYZE | APPLY] [episode, session, archive query, or harness target]"
---
Load and follow `~/.pi/agent/skills/harness-rsi/SKILL.md` for: ${@:-the target episode or harness artifact in ANALYZE mode}.

1. Default to read-only **ANALYZE** mode unless the user's request or follow-up explicitly authorizes modifying or applying harness changes (via `APPLY` or clear natural-language implementation instructions); never mutate the host installation, Git index, or tracked files during an unapproved `ANALYZE` turn.
2. Follow the skill's `<Q > C > T>` objective order and attribution/verification gates proportional to the outcome: stop at `NO_CHANGE` when Stage 1–3 falsifies the premise or gains fall within noise; calibrate measurement changes (`Target C`) before harness attribution; verify deterministic mechanism changes (`Target A`) with unit/integration checks and historical replay; and require full-stack `Online` vs `Candidate` evaluation (`Target B`) before promoting/applying behavioral, routing, or prompt/skill changes (or when full-stack benchmark evaluation is authorized).
3. Reply in the active conversation's user language while keeping tracked harness artifacts in English unless explicitly requested otherwise.
