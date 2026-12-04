---
description: Profile session/orchestration episodes and evolve the agent harness under the metacircular Bounded-Entropy RSI protocol (harness-rsi)
argument-hint: "[ANALYZE | APPLY] [episode, session, archive query, or harness target]"
---
Load and execute the `harness-rsi` skill (`~/.pi/agent/skills/harness-rsi/SKILL.md`) for: ${@:-the target episode or harness artifact in ANALYZE mode}.

1. Default to read-only **ANALYZE** mode (ground primary commits/traces and telemetry producer source, classify Target A/B/C, run proportional verification, and report trade-offs or `NO_CHANGE` without modifying tracked harness files) unless `APPLY` is explicitly authorized by the user.
2. Execute Phases 1–4 of `harness-rsi`: sink decidable checks into compilers, schemas, or Target A code with historical corpus replay before touching prompts; use native `pi -p --no-session -ne -nc -ns -np` flags, stack-native checks, and warm build caches without wrapper scripts or `HOME` spoofing for Target B 3-arm comparisons; calibrate modified checks/probes on `(known-bad, known-good)` pairs first (Target C); and stop at `NO_CHANGE` when gains fall within noise.
3. Reply in the active conversation's user language while keeping tracked harness artifacts in English unless explicitly requested otherwise.
