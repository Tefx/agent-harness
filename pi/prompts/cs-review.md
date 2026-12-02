---
description: Bounded contract-and-simplicity 2D audit for designs or codebases
argument-hint: "[scope and mode: read-only | fix]"
---
Load and execute the `contract-and-simplicity` skill (`~/.pi/agent/skills/contract-and-simplicity/SKILL.md`) for: ${@:-the full authorized target repository/subsystem in read-only mode (do not narrow to a recent commit diff unless explicitly specified)}.

1. **Mode, Scope & Stage 0 Census (§1.1–§1.3)**: Default to full-target read-only `AUDIT` mode unless `fix` or an explicit path/commit scope is supplied. In full-repository Code Audit Mode at the top-level coordinator, run the fast (`< 10s`) **Stage 0** macro-topology probe before cutting bounded 2D slices (`pathway-auditor` $\{P_i\}$ + `structural-auditor` $\{H_j\}$, dispatching fresh clean-context subagents when `can_spawn: true` and waiting/lowering concurrency on 60s TPM `429` without parent self-auditing).
2. **Convergence, 4-Bucket Triage & Two-Wave Closure (§1.3–§5)**: Ground all falsification in the module's native execution substrate and operating envelope (`AGENTS.md` Laws I–III). Record the **Slice Convergence Table** after each pass (`OPEN` iff $\ge 3$ new `Bucket 1`, `Uninspected Gaps != NONE`, or a newly exposed cross-slice cut-set; otherwise retain findings, mark `CONVERGED`, and stop). Stop after emitting the compact 4-column report and `Coverage Receipt` unless `fix` is requested; when fixing, execute **Wave 1 (`Bucket 2` $\Pi_{\downarrow}$)** before **Wave 2 (`Bucket 1`)** and verify via diff-scoped `/delta-review` + runtime/packaging checks.
3. **Language**: Present findings in the active conversation's user language while keeping tracked repository code, comments, and documentation in English unless explicitly requested otherwise.
