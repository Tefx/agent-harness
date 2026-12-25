---
description: Visual-choice UI/UX design studio for greenfield surfaces and full redesigns (produces A/B/C visual comparison options + 1-page UI_CONTRACT.md, stops before production src/** changes)
argument-hint: "[greenfield | redesign] [auto] [target surface, product goal, or constraints]"
---
Run a visual-choice UI/UX design exploration following `~/.pi/agent/skills/ui-craft/SKILL.md` for: ${@:-the current UI/UX topic in this session}.

1. **Detect Mode & Ground Reality (Never Touch Production `src/**` or `tests/**`)**:
   - Read `~/.pi/agent/skills/ui-craft/SKILL.md` and only the matching platform profile(s) under `~/.pi/agent/skills/ui-craft/profiles/`.
   - Classify the request as **`greenfield`** (new product/surface) or **`redesign`** (overturning/modernizing an existing UI, such as re-architecting an existing app's views; load `~/.pi/agent/skills/system-rewrite/SKILL.md` for redesigns).
   - *Redesign Step 0 (mandatory before ideation)*: inspect existing running-app screenshots (or capture current screenshots read-only if an executable preview/gallery exists) and pin `baseline_ref`. Extract the **Three Ledgers** from current product reality without copying old layouts: (a) **Preserved Capabilities & Brand Assets** (high-frequency user actions, real backend/IPC capabilities, valuable icons/brand identity), (b) **Retired UI Debt** (clutter, DTO dumps, buried actions, misaligned controls, jargon forbidden from carrying over), and (c) **ViewState Projection Gaps** (where thin view adapters are needed).
   - *Greenfield Grounding*: inspect authoritative product docs, core data/state shapes, and target platform constraints (do not sweep unrelated backend subsystems).
2. **Generate Visual Multiple Choice (Unless `auto` / User Already Locked Style)**:
   - **Never** ask open-ended style/color/vibe questionnaires.
   - Delegate visual option synthesis to `uiux-designer` via `larva_subagent` (in interactive TUI Pi, yield for async `larva-subagent-result` push callbacks without blocking on `larva_subagent_wait`; use bounded `larva_subagent_wait` only in single-shot `print`/`json` mode) — or execute directly if already active as `uiux-designer`.
   - Build **2–3 genuinely orthogonal visual/structural directions** rendered with **realistic production-length domain data** inside a single self-contained side-by-side HTML comparison preview under `/tmp/ui-design-<slug>/compare.html` (plus rendered PNG snapshot(s) inspected via `read` for self-check; for `redesign`, include the frozen current UI screenshots alongside Options A/B/C):
     - **Option A** = restrained, high-craft platform-native baseline anchor;
     - **Option B & Option C** = genuinely distinct structural, typographic, density, and tonal directions tailored to the product domain (never identical layouts with accent-color swaps).
   - Present the preview path/screenshots, a 1-line contrast per option, an opinionated recommendation, and **one single multiple-choice question** (`A`, `B`, `C`, hybrid tweak, or `"go with recommendation"`).
   - If `auto` was passed or the user already locked a concrete style/choice in this session, skip the A/B/C pause and synthesize the settled **1-page `UI_CONTRACT.md` (`<= 150` lines)** directly (with Surface × State Projection Table + explicit **Forbidden on Resting Surface** column + Three Ledgers for redesigns).
3. **Hard Stop Boundary & Handoff**:
   - Once the user picks an option (or in `auto` mode), finalize the concise `UI_CONTRACT.md` (written to disk only when repository doc authoring is authorized; otherwise presented cleanly in-turn) ready for `/plan-dispatch` (Tier 2) or direct Tier 1 handoff—**never** edit production `src/**` / `tests/**` or invoke `vectl-planner` from `/ui-design`.
   - Reply in the active conversation's user language (keeping tracked repository docs in English unless requested otherwise).
