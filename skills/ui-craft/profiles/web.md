# Web & Browser Surface Profile (`ui-craft/profiles/web`)

Load this slice when designing, building, or critiquing Web applications, dashboards, workbenches, or browser-rendered canvases.

## Layout, Density & Viewport Discipline
- **Workspaces start live**: for dashboards, tools, and editors, open directly into the active workspace or canvas without decorative marketing hero banners. Reserve spacious editorial pacing for consumer/landing/documentation pages.
- **Responsive integrity**: test both primary desktop width (`>= 1280px`) and narrow/mobile width (`375–430px`) with zero horizontal scroll (`scrollWidth <= clientWidth`), zero sticky-header occlusion of focused controls, and graceful reflow of dense tables/toolbars into stacked or disclosed views.
- **Semantic CSS tokens**: define colors, surface elevation, spacing, radii, and type scale as `:root` / theme custom properties in native CSS (`tokens.css` or design-token module)—never scatter raw hex literals across components.

## Typography, Color & Interaction Craft
- Pair at most `2` font families (`display/UI` + optional `mono` only for genuine code/paths/identifiers); use `font-variant-numeric: tabular-nums` for aligned counters, timestamps, and tables.
- Maintain `>= 4.5:1` contrast for normal text and `>= 3:1` for large text and UI boundaries in both light and dark modes; never rely on color alone to convey status or errors.
- **Two-tier materiality & control hierarchy**: keep structural pane dividers hairline-flat (`0px`), while giving interactive controls distinct visual tiers (solid `Primary`, subtle-bordered `Secondary`, borderless `Ghost/Icon`, `Segmented`, `Underline Tabs`, and translucent HUD). Apply `>= 3:1` `--control-border` contrast to text inputs, active/focus rings, and dropzones—never slapping heavy dark boxes onto tree branches, underline tabs, icon buttons, or table cells.
- **Dynamic layout & interaction ergonomics**: avoid main-canvas horizontal reflow jumps when transient inspectors/popovers open or close (prefer floating overlays or reserved tracks); respect `prefers-reduced-motion: reduce`; animate transform/opacity cleanly instead of layout-thrashing width/height transitions; ensure interactive plot/canvas gestures tolerate realistic touchpad double-click slop and open finite archives with sensible initial framing/auto-fit.

## Automated Mechanical & Gallery Verification
- Prefer headless Playwright / Chromium against **realistic-scale stress fixtures** (50+ hierarchical/duplicate entries, sparse/staggered coverage, long unbroken tokens, CJK/mixed text, and `--force-device-scale-factor=2` high-DPI checks for Canvas/WebGL line continuity) to capture multi-state PNGs (`empty`, `first_run`, `healthy_resting`, `dense/editing`, `error`) and assert zero console errors, zero broken images/SVGs (`naturalWidth > 0`), zero clipped/overlapping interactive bounding boxes, zero horizontal overflow, and zero canvas reflow jump on transient panel toggle. On headless Linux servers (`DISPLAY` unset), pass explicit WebGL2 flags (`--headless=new` with hardware Vulkan/EGL `--use-gl=angle --use-angle=vulkan --enable-features=Vulkan --ignore-gpu-blocklist` when `/dev/dri/renderD128` is present, or deterministic `--use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader` fallback).
