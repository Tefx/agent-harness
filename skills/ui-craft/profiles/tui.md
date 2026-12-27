# Terminal TUI Surface Profile (`ui-craft/profiles/tui`)

Load this slice when designing, building, or critiquing interactive Terminal UIs (Rich, Textual, Ratatui, Ink, Bubble Tea, custom ANSI/Kitty renderers).

## Layout, Width & Readability Craft
- **Exact display-width accounting**: measure columns using true Unicode grapheme / East Asian wide-character (`wcwidth`) rules so CJK text, emojis, and Nerd Font icons never break box borders or misalign table columns.
- **Column & meter alignment**: align status labels, progress bars, counters, and badges vertically across all sibling rows by computing uniform column widths over the visible set—never let variable-width labels or digit counts push progress bars left/right.
- **Calm visual hierarchy under ANSI constraints**: limit palette roles (`default`, `muted/dim`, `accent`, `success`, `warning`, `danger`), prefer clean whitespace and subtle dividers over heavy double-line ASCII box-inside-box clutter, and verify legibility on both dark and light terminal themes (avoid hardcoding unreadable dark-gray-on-black or yellow-on-white).
- **Terminal-width resilience**: define explicit graceful truncation/wrapping rules for narrow (`80 cols`), standard (`120 cols`), and wide (`180+ cols`) viewports so narrow panes never wrap borders into corrupted lines.

## Keyboard Ergonomics & Lifecycle
- Keep keybindings discoverable in a compact single-line footer hint (`q quit · / filter · ? help`), predictable (`j/k`/arrows, `Tab`, `Enter`, `Escape`), and responsive without flicker.
- Guarantee clean terminal restoration (alternate screen exit, cursor visibility, mouse-mode teardown) on normal exit, `SIGINT`/`SIGTERM`, and unhandled errors.

## Verification
- Capture real PTY renders across narrow (`80x24`) and standard (`120x36`) sizes with realistic dense, duplicate-title, CJK, and long-ID fixtures (verifying error/pending emphasis survives narrow truncation and exporting SVG/PNG frames when inspecting visually—e.g., via `node ~/.pi/agent/scripts/ui_verify.mjs tui --cmd "<cmd>" --cols 80 --rows 24 --theme dark --out <tui.png>` when installed) rather than relying solely on raw ANSI string substring checks.
