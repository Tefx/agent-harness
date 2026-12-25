# Agentic Experience Surface Profile (`ui-craft/profiles/agentic-ax`)

Load this slice when designing, building, or critiquing human + AI agent interfaces, fleet/orchestration consoles, approval/triage panels, or MCP App embedded UIs (`ui://`).

## Human-Agent Co-Presence & Trust Clarity
- **Plain human language over protocol plumbing**: translate internal runtime states, transport errors, daemon attachment states, and enum keys into clear user-facing meaning and next action (never surface raw strings like `"Inbox attachment unavailable"`, raw UUIDs, or internal SQLite/RPC state names in primary chrome).
- **Ambient calm, salient exceptions**: healthy running agents and connected hubs should look quiet and scannable at a glance; reserve strong visual salience (color accent, badge, top ordering) strictly for items requiring human attention (blocked decisions, errors, unread human messages, stalled runs).
- **Clear ownership & non-destructive handoff**: distinguish clearly between autonomous agent activity, human-owned inputs/drafts, and pending approval actions. Background live telemetry updates must never steal focus, jump scroll position, or overwrite unsent human input.
- **Progressive drill-down**: show 1-line summary status + 1–2 primary actions on the resting card; keep raw logs, tool traces, full JSON payloads, and low-frequency network/hub configuration inside on-demand detail drawers or secondary panels.

## Narrow Embedded Hosts (MCP Apps / Sidebars `320–550px`)
- Treat narrow embedded panels as purpose-built compact surfaces—not shrunken desktop dashboards. Use single-column flow, compact scannable rows, clear primary action, and bounded pagination/summary projections so large datasets never overflow or freeze the host pane.
- Avoid dense multi-stat footers (`3 shown · 5 matched · 5 online · 2 on this Mac`); surface only the single count that answers the user's immediate question.
