# Web & Browser Surface Profile (`ui-craft/profiles/web`)

Load this slice when designing, building, or critiquing Web applications, dashboards, workbenches, or browser-rendered canvases.

## Layout, Density & Viewport Discipline
- **Workspaces start live**: for dashboards, tools, and editors, open directly into the active workspace or canvas without decorative marketing hero banners. Reserve spacious editorial pacing for consumer/landing/documentation pages.
- **Responsive integrity**: test both primary desktop width (`>= 1280px`) and narrow/mobile width (`375–430px`) with zero horizontal scroll (`scrollWidth <= clientWidth`), zero sticky-header occlusion of focused controls, and graceful reflow of dense tables/toolbars into stacked or disclosed views.
- **Semantic CSS tokens**: define colors, surface elevation, spacing, radii, and type scale as `:root` / theme custom properties in native CSS (`tokens.css` or design-token module)—never scatter raw hex literals across components.

## Typography, Color & Interaction Craft
- Pair at most `2` font families (`display/UI` + optional `mono` only for genuine code/paths/identifiers); use `font-variant-numeric: tabular-nums` for aligned counters, timestamps, and tables.
- Maintain `>= 4.5:1` contrast for normal text and `>= 3:1` for large text and UI boundaries in both light and dark modes; never rely on color alone to convey status or errors.
- Distinguish clickable controls clearly from static metadata via consistent surface, border, or interactive affordance; keep visible `:focus-visible` rings aligned cleanly to control geometry without clipping inside `overflow: hidden` parents.
- Respect `prefers-reduced-motion: reduce`; animate transform/opacity cleanly instead of layout-thrashing width/height transitions.

## Automated Mechanical & Gallery Verification
- Prefer headless Playwright / Chromium against realistic dense fixtures (`0`, `1`, many, long unbroken tokens, CJK/mixed text) to capture multi-state PNGs (`empty`, `first_run`, `healthy_resting`, `dense/editing`, `error`) and assert zero console errors, zero broken images/SVGs (`naturalWidth > 0`), zero clipped/overlapping interactive bounding boxes, and zero horizontal overflow.
