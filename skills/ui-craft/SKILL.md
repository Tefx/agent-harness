---
name: ui-craft
description: >-
  Agentic UI/UX craft, information architecture, visual direction exploration,
  redesign conservation, and closed-loop multimodal quality control across Web,
  Apple native (macOS/iOS), Terminal TUI, and Agentic (AX/MCP) interfaces.
---

# Agentic UI/UX Craft (`ui-craft`)

## Purpose

Coding agents default to two failure modes when building or redesigning interfaces: **DTO dumping** (surfacing every backend field, status flag, and endpoint onto the resting screen) and **distributional mode collapse** (converging on generic AI templates—either dark slate + neon purple/cyan or unmotivated warm beige + serif—regardless of product identity). This skill establishes a three-layer craft model, low-friction visual decision workflow, and three-layer autonomous visual quality loop so interfaces converge cleanly with minimal human micro-review.

## 1. Three-Layer Craft & Style Model (Stable Floor, Never One Locked Style)

Separate non-negotiable engineering craft from open aesthetic direction:

1. **Layer 1 — Universal Craft Floor (Non-Negotiable Across All Styles)**:
   - *Editorial subtraction & state projection*: capability does not imply resting-surface presence. Every view defines what earns pixels in each lifecycle state (`empty`, `first_run`, `healthy_resting`, `editing_or_dense`, `busy`, `error`) and explicitly lists what is **forbidden on the healthy resting surface** (relegated to disclosure, sheets, context menus, or drill-down). High-frequency user actions stay directly reachable (never buried inside overflow menus).
   - *Hierarchy, typography & alignment*: clear single visual anchor per view, `<= 2` font families, disciplined size ladder (`3–4` body/UI steps), `tabular-nums` for aligned counters/metrics instead of arbitrary monospace, consistent spacing rhythm, and aligned controls across sibling cards/rows.
   - *Anti-slop structural discipline*: utility tools, dashboards, and workbenches open directly into live workspace content (no gratuitous marketing hero banner); zero decorative `ALL CAPS` eyebrow clutter, zero non-interactive pill/badge soup, zero nested card cages, zero button walls (`<= 1` primary CTA per section; use tabs, segmented controls, or toggles for mode switching); avoid unrequested template mannerisms (hairline zero-radius broadsheet clones, single-word colored/italic headline accents, trailing `→` on every control, `"WORD — fragment"` labels); use plain user-domain wording free of internal engineering jargon, raw UUIDs, or protocol enum literals.
   - *Interface copy & data honesty*: keep action vocabulary continuous across trigger, confirmation, and toast (`Publish` -> `Published`, never vague `OK`/`Submit`); error copy states what failed, known cause, and smallest recovery action naming affected items (never vague apologies or invented causes); distinguish empty states (`first_run`, no search/filter results, unauthorized, load failure); label illustrative/sample data explicitly, never fabricate claims or metrics, and recompute filtered totals/rates from raw counts rather than averaging percentages.
   - *Realistic data pressure & style integrity*: verify with realistic production-length labels, CJK/mixed-script strings, `0`/`1`/many cardinalities, and narrow/wide viewports. Whatever visual style is chosen, execute its surface materials, typography, and motion coherently—never mix incompatible idioms.
2. **Layer 2 — Default Baseline Anchor (Stable Autonomous Default)**:
   - When the user delegates styling ("build it directly / you decide") or needs a reliable neutral baseline, default to **clean, restrained, platform-native utility craft**: calm neutral surfaces, crisp typographic hierarchy, high functional clarity, subtle purposeful motion, and zero decorative noise. This guarantees stable high-craft output without human style coaching and prevents slipping into dark-neon or beige-serif clichés. (Use this as a default or sanity check—do **not** force it into a mandatory filler "Option A" slot when another visual direction clearly fits or is already adopted.)
3. **Layer 3 — Explicit Overridability & Surface-Mode Calibration (Open Aesthetic Space)**:
   - Never force one house style across unrelated products. Derive aesthetic direction from `(Product Domain x Target User x Platform x Brand Personality)` across orthogonal dimensions: information density, visual expressiveness, palette temperature/contrast, surface materiality, typographic voice, and motion energy.
   - *Calibrate boldness per surface (`Operate` / `Read` / `Persuade` / `Experience`)*: on everyday **`Operate`** surfaces (apps, dashboards, tools, workbenches), aesthetic identity sets palette, typography, density, and at most one signature touch—never turning familiar platform navigation or standard controls into a costume. On **`Persuade`** / **`Experience`** surfaces, invest boldness in one memorable focal move and run a brief-uniqueness check (if the planned palette, type, and layout would fit an unrelated product unchanged, revise it).
   - **Brief & established brand win**: once the user pins an aesthetic direction, or a project's established palette/`UI_CONTRACT.md` defines one, **all downstream implementation and visual critique remain faithful to that chosen style**—never rejecting an explicitly pinned or established palette/serif/hairline identity as a cliché or reverting an intentionally expressive, warm, editorial, dense, or playful interface back toward the neutral baseline.

## 2. Concrete Visual Proposals Over Open-Ended Questionnaires

Humans struggle to describe visual taste in abstract prose, yet judge concrete rendered designs in seconds:
- **Never** ask open-ended style essay questions ("What colors, mood, or aesthetic do you want?").
- **Match option count naturally to the problem (zero forced `A/B/C` quota)**:
  - **One clear optimal direction (or established product visual language)**: when a product's visual grammar is already established (e.g., extending an adopted desktop aesthetic to companion/terminal surfaces) or one design clearly dominates, **polish and present that single complete visual proposal directly**—do **not** fabricate filler or off-brand alternatives just to hit 3 options.
  - **Genuine competing directions**: when real, mutually exclusive structural, typographic, density, or tonal trade-offs exist, render **only as many genuinely viable, distinct directions as the trade-off warrants** (typically `2`–`3`, up to `4` if genuinely needed; never identical layouts with accent-color swaps and never a throwaway strawman baseline just to pad the count) populated with realistic domain data inside a self-contained side-by-side comparison preview (single inline HTML only when compact `<= ~35 KB`; otherwise a modular preview directory with `index.html`, `tokens.css`, `data.js`, and `app.js` linked via relative `<link>` and classic `<script defer src="./...">`, keeping total `write` payload `<= ~40 KB` per assistant turn—1–2 files per turn rather than all large files in one parallel turn—and using targeted `edit`s on iterations, plus current baseline screenshots for redesigns).
- **Every shown option must be a polished final candidate — never recommend an unshown hybrid**:
  - Fold every compatible high-value detail (layout ergonomics, navigation structure, semantic cues) **into** the recommended option and render/polish it **before** presenting—never split good ideas across separate boxes merely to exaggerate contrast.
  - **Never** show options A/B/C and then recommend an unshown/unrendered combination (e.g., `"Option A's shell + Option B's panel"` or `"Option B borrowing Option C's indicator"`). Your recommendation must point directly to **one of the complete options actually shown** so the user can approve what they see in a single pass. (If the user themselves later asks to mix pieces from two shown options, accommodate it and render the merged result when visual confirmation is needed.)
- **When direction is already locked or delegated** (incremental Tier 1 tweaks, explicit user direction, `auto`, or existing `UI_CONTRACT.md`): skip multi-option exploration and run straight through the settled `UI_CONTRACT.md`, implementation, and autonomous verification.

## 3. Code-as-Tokens & 1-Page `UI_CONTRACT.md` (`<= 150` Lines)

- **Tokens live in native code** (`tokens.css`, `Theme.swift`, `palette.ts`) as the single source of truth—do not maintain parallel YAML token encyclopedias or require `@google/design.md lint`. (If a repository already has a legacy `DESIGN.md`, respect its verified hard product constraints without forcing new `@google/design.md` linter ceremony.)
- **Keep `UI_CONTRACT.md` concise (`<= 150` lines)** with only high-leverage, non-ambiguous decisions:
  1. *Approved Visual Reference Paths, Two-Tier Materiality & Component Hierarchy*: cite the archived approved visual reference plates (repo-tracked/reachable paths, never host-local `/tmp/` only), chosen aesthetic direction, concrete palette/backdrop guardrails, and **two-tier materiality**—explicitly separating *structural chrome* (`0px` hairline dividers/panes) from *interactive controls* (radii, elevation, scoped `>= 3:1` boundary contrast on inputs/focus/active states only—forbidding blanket `0px`/heavy boxes on tree branches, underline tabs, ghost icons, or table cells) and specifying distinct **control tiers** (`Primary`, `Secondary`, `Ghost/Icon`, `Danger`, `Segmented`, `Underline Tabs`, `Translucent HUD`) plus **which panels and high-frequency actions MUST stay visible/open by default at desktop vs. compact breakpoints** (forbidding burying desktop primary controls inside overflow menus or `<select>` dropdowns merely to satisfy zero-overflow checks).
  2. *Surface x State Projection Table*: for each primary surface and lifecycle state, list (a) primary user job, (b) visible elements earning pixels, and (c) **Explicitly Forbidden on Resting Surface**.
  3. *Protected Brand Assets & High-Frequency Actions*: icons, signature interactions, and direct 1-click user paths that must never regress.
  4. *Redesign Three Ledgers & Legacy Visual Test Retirement (Redesign / Modernise only)*: pinned `baseline_ref` + baseline screenshots, (i) **Preserved Capabilities & Brand Assets**, (ii) **Retired UI Debt** (patterns forbidden from carrying over), (iii) **ViewState Projection Gaps** (thin presentation adapters needed so views never bind raw backend DTOs), and (iv) **Legacy Visual Test Assertions to Retire/Update** (existing contrast, border, icon-pixel, or window-level tests that actively lock obsolete visual/interaction debt so tests never force the new UI back toward old wireframes).

## 4. Redesign / Modernise Conservation Protocol

When overturning an existing UI (always pairing with `system-rewrite` for major replacements):
1. **Freeze reality first**: capture real screenshots of the current running UI across key states (including healthy resting state) and pin `baseline_ref`.
2. **Extract capabilities, discard layout baggage**: populate the Three Ledgers from actual user workflows and backend capabilities, then design the new information architecture from a clean canvas—never merely re-skinning nested old cards.
3. **Isolate view rewrite & retire legacy cleanly**: keep stable backend/IPC contracts intact (adding only thin `ViewState` projections where raw DTOs leaked), build the new view tree cleanly, and delete obsolete legacy views in the same delivery cycle so hybrid half-rewrites never linger.
4. **Side-by-side anti-amnesia verification**: require live verification against every item in the Preserved Capabilities ledger and side-by-side `baseline` vs `new` blind screenshot critique.

## 5. Three-Layer Autonomous Visual Quality Loop

Minimize human detail-checking by running three automated layers before delivery—pairing static screenshots with **realistic-scale data** and **live dynamic ergonomics** (never certifying on toy 12-item stubs or static images alone):
1. **Layer 1 — Deterministic Mechanical Gate, Realistic-Scale Fixtures & Live Ergonomics**: run a fast project-local multi-state capture and interaction script on **realistic production-scale stress fixtures** (high-cardinality hierarchical trees/lists with duplicate/long/CJK titles, sparse/staggered coverage, uninstalled optional integrations, high-DPI `dpr=2` where applicable—never just tiny full-coverage demo stubs) covering `empty`, `first_run`, `healthy_resting`, `dense/editing`, and `error` across relevant viewports/themes. Assert deterministically:
   - *Static layout & integrity*: zero horizontal overflow, zero control clipping/occlusion/overlap, scoped WCAG contrast compliance, valid icons/fonts/assets, zero runtime layout constraint warnings, and zero raw internal IDs/jargon/placeholders on resting views.
   - *Live dynamic ergonomics*: zero main-canvas/viewport reflow jump when opening or closing transient side panels/inspectors, zero flash-to-blank or idle timer storms across background refreshes, real window activation/z-order on desktop apps, and realistic initial framing/auto-fit plus gesture slop tolerance on interactive canvases.
2. **Layer 2 — Bounded Builder Self-Polish (`<= 1` Pass)**: the implementer inspects its own rendered multi-state PNGs via `read` side-by-side against `UI_CONTRACT.md` and any approved visual target plates (catching visual-hierarchy collapse as well as resting-surface exclusions) and performs one focused in-place polish pass before handoff.
3. **Layer 3 — Blind Multimodal Critic (`uiux-auditor`)**: an independent read-only critic inspects the rendered multi-state PNGs **before reading implementation source** (comparing `baseline` + `approved design target` + `new live` side-by-side) and verifies realistic-scale pressure plus dynamic ergonomics evidence. Blocking UX/visual defects route back to the implementer autonomously; non-converging visual patches escalate to `software-architect` clean-rebuild arbitration rather than bothering the human for pixel tweaks.

## 6. On-Demand Platform Profiles

Read **only** the profile file(s) under `~/.pi/agent/skills/ui-craft/profiles/` that match the active surface:
- `profiles/web.md` — Web apps, dashboards, workbenches, responsive CSS, Canvas/SVG/WebGL, motion.
- `profiles/apple-native.md` — macOS AppKit/SwiftUI & iOS/iPadOS HIG, native controls, windowing, Dynamic Type.
- `profiles/tui.md` — Terminal TUIs, grapheme/CJK width, keyboard ergonomics, density and contrast.
- `profiles/agentic-ax.md` — Human + AI agent co-presence, MCP App narrow embeds (`320–550px`), status honesty, progressive autonomy.
