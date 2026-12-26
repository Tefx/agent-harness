---
description: End-to-end 6-step troubleshooting and fix loop (reproduce in native modality, verify root cause & design-vs-impl split, sweep same-mechanism siblings, fix bounded Tier 1 cleanly or pause before plan-and-dispatch, re-verify)
argument-hint: "[read-only] [symptom, error, screenshot path, or performance regression]"
---
Load and execute `~/.pi/agent/skills/dse-closure/SKILL.md` (and also load `~/.pi/agent/skills/ui-craft/SKILL.md` whenever visible UI/client surfaces are involved) in **write-fix mode** (or strictly read-only when `read-only` is specified) for: ${@:-the reported issue in this session}.

1. **Follow the Complete 6-Step Loop Proportionally**:
   - **Reproduce & verify in native modality** (rendered PNG screenshot / `uiux-auditor` for UI; minimal live probe for runtime; same-workload benchmark for perf/cost)—stop honestly if disproven.
   - **Verify root-cause causality & classify fault**: prove the mechanism before sweeping/patching, identify why existing tests missed it (`Project Harness Gap`), and distinguish **implementation defects** from **design/architectural defects** or **cross-repo/environment issues**.
   - **Sweep all same-mechanism siblings** across the 1-hop neighborhood (combining visual + code sweep when UI and code interact; never scanning unrelated subsystems).
2. **Hard Confirmation Gate Before `plan-and-dispatch` or Redesign**:
   - **Pause and ask for explicit user confirmation** (do NOT auto-invoke `vectl-planner`, Vectl dispatch, or silent rewrites) whenever triage reveals a **design/architectural defect needing redesign**, **product ambiguity**, **cross-repo ownership**, or **Tier 2 scale requiring Vectl `plan-and-dispatch`**—or when `read-only` was requested.
   - Otherwise, for verified bounded **Tier 1 implementation defects** ($\le 5\text{–}6$ files, single clean checkout with no active Vectl claims/concurrent writers), simplify redundant structure first, close all siblings in one cohesive pass (respecting active-role boundaries: direct edits in an engineer session, or single-specialist / sequential code $\to$ UI handoff from `software-architect`), **re-verify using the original ground-truth modality**, and add the minimal anti-escape regression test.
3. **Plain-Language Reporting**: Open in plain everyday language with the verified cause, practical impact, and verification outcome in the user's language (keeping tracked repository code/docs in English unless requested otherwise).
