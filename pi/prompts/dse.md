---
description: Recalibrate an analysis, design, or fix using the DSE subgraph closure and downward-projection de-bloat protocol (dse-closure)
argument-hint: "[optional: target or prior conclusion to recalibrate] [optional: fix]"
---
Load and execute the `dse-closure` skill (`~/.pi/agent/skills/dse-closure/SKILL.md`) for: ${@:-the current task and prior conclusion in this session}.

Do not rubber-stamp the prior conclusion:
1. **Step 1 (`Seed Extraction, Full-Unit Reading & Trust-Boundary Grounding`)**: Read every in-scope file completely (`offset=1, limit=2000`, batching remaining slices in parallel when truncated at ~50 KB), reject synthetic internal monkey-patch/reflection probes (`[REJECT_SYNTHETIC]`), and trace $P_1 \land P_2$ liveness and $\delta s|_{\partial} = 0$ cut-sets.
2. **Steps 2–4 (`1-Hop Subgraph Expansion U(Delta F)`, `Orthogonal U x {D, S, E} Audit` & `3-Way Bandpass Triage`)**: Enumerate $\mathcal{U}(\Delta F)$, probe `[REPAIR_REGRESSION]` and `[UNCLOSED_ORIGINAL]`, and classify findings into `Bucket 1 [MUST_FIX_CONTRACT]`, `Bucket 2 [MUST_FIX_DEBLOAT]` ($\Pi_{\downarrow}$), and `Bucket 3 [REJECT_SYNTHETIC / WON'T_FIX]`. Stop after the report unless `fix` is explicitly requested; when fixing, project downward first ($\Pi_{\downarrow}$: deleting duplicate helpers, dead aliases, and unreferenced shadow variables while updating caller imports) and close $\mathcal{M}(\Delta P) = [\mathcal{F}_0]_{\text{code}} \times [\mathcal{X}_0]_{\text{domain}} \times \mathcal{C}_{\text{test}}(\Delta F)$ in one pass.
3. Reply in the active conversation's user language while keeping repository code, comments, and documentation in English unless explicitly requested otherwise.
