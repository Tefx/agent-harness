# Apple Native Surface Profile (`ui-craft/profiles/apple-native`)

Load this slice when designing, building, or critiquing native macOS (AppKit / SwiftUI) or iOS / iPadOS (SwiftUI / UIKit) interfaces.

## Platform-Native Idioms & HIG Craft
- **Respect native chrome & semantic materials**: use system semantic colors (`NSColor.labelColor`, `secondaryLabelColor`, `controlBackgroundColor`, `windowBackgroundColor` / SwiftUI `Color.primary`, `.secondary`, `.regularMaterial`), standard macOS toolbar/sidebar/tab styles, and native `pt` metrics—never import Web CSS idioms (`px` box-shadows, fake HTML pills, custom unframed bold text masquerading as buttons).
- **Control clarity & alignment**: interactive actions must look unmistakably interactive (bordered/tinted buttons, segmented controls, switches, or clearly styled inline icon buttons) and align cleanly across sibling cards/rows. Never float misaligned plain text strings (`Switch Account`, `Copy URL`, `Auto-Listen: Off`) at arbitrary x-offsets across sibling rows.
- **Native settings & forms**: prefer clean grouped rows (`Form(.grouped)` or aligned two-column native layouts) with one clear primary control per row; keep low-frequency options behind clean disclosure rows or secondary sheets rather than cramming settings cards with mixed status text, toggles, URLs, and buttons.
- **Menu bar popovers & quick panels**: keep top chrome calm and compact; surface the 1–2 highest-frequency user actions (such as Copy, Open, or primary toggle) directly on visible rows instead of hiding them inside `...` overflow menus; reserve status banners for actionable user problems written in plain language (never raw internal plumbing errors).
- **Brand & window craft**: preserve bespoke app/menubar template icons (`isTemplate`, crisp `@2x`/`@3x` pixel alignment), predictable window sizing/restoration, full-bleed row selection alignment, standard macOS keyboard shortcuts (`⌘W`, `⌘Q`, `⌘,`, `Escape`, `Return`), and on iOS/iPadOS enforce `>= 44x44pt` hit targets, Dynamic Type scaling, and safe-area/tab-bar clearance.

## Automated Mechanical & Gallery Verification
- Assert zero AppKit/UIKit `NSLayoutConstraint` ambiguity/unsatisfiable warnings, zero missing SF Symbols/asset images, and clean `@MainActor` / `Task` lifecycle teardown.
- Render realistic multi-state macOS/iOS snapshots (Light + Dark, populated dense rows + healthy resting state + empty/error states) into a single gallery folder for builder self-polish and blind critic inspection.
