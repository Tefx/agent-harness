---
description: Read-only blind multimodal UI/UX and visual craft critique of rendered surfaces, screenshots, or UI diffs (screenshot-first, outputs prioritized user-impact polish ledger)
argument-hint: "[target surface, screenshot paths, URL, or git range]"
---
Run a strictly read-only, screenshot-first UI/UX and visual craft review following `~/.pi/agent/skills/ui-craft/SKILL.md` for: ${@:-the active repository's user-facing surfaces}.

1. **Read-Only Scope & Multimodal Capture**:
   - Never modify repository files, tests, build artifacts, or Vectl Plan state.
   - Identify the target rendered evidence: supplied screenshot path(s), project gallery/golden screenshots, or a live read-only capture across key lifecycle states (especially `healthy_resting`, `empty`/`first_run`, `dense`/`editing`, and `error`) on realistic data. If no rendered screenshots exist and no live surface can be launched read-only, state the observation gap honestly (`UNPROVEN` for visual rendering) rather than fabricating pixel claims from source code alone.
2. **Blind Screenshot-First Critique (`uiux-auditor`)**:
   - Dispatch `uiux-auditor` in read-only mode via `larva_subagent` (in interactive TUI Pi, yield for async `larva-subagent-result` push callbacks without blocking on `larva_subagent_wait`; use bounded `larva_subagent_wait` only in single-shot `print`/`json` mode) — or execute directly if already active as `uiux-auditor`.
   - Instruct `uiux-auditor` to **inspect the rendered PNG screenshots FIRST as a first-time target user before reading implementation code** (comparing **`baseline` (on redesigns) + `approved design target` (when supplied or referenced in `UI_CONTRACT.md`) + `new rendered` screenshots side-by-side**), evaluating:
     1. 3-second first-glance clarity (target-user product vs programmer debugger);
     2. Resting-surface clutter, raw DTO field dumping, internal jargon, and buried high-frequency actions;
     3. Visual hierarchy, spacing rhythm, sibling control alignment, and interactive affordance integrity;
     4. Fidelity to the project's chosen visual style and approved design target plates (`UI_CONTRACT.md` / `DESIGN.md`, blocking wireframe collapse such as uniform bordered buttons, hidden default panels, or degraded materiality even when overflow/contrast pass) and absence of generic AI template clichés;
     5. Realistic data pressure (overflow, clipping, long labels/CJK) and brand/capability non-regression.
3. **Actionable Polish Ledger (Plain Language, Zero Edits)**:
   - Open in plain everyday language summarizing the overall user impression and top pain points before listing itemized findings.
   - Group findings by user impact (**Blocking / Must Fix** vs **High-Leverage Polish** vs **Non-Blocking Optional**), naming exact observed screenshots/states, concrete visible defects, and minimal observable postconditions so the user can either approve a direct Tier 1 in-place polish pass or escalate to `/ui-design redesign`.
   - Reply in the active conversation's user language.
