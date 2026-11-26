# Agent Harness

Public declarative configuration, persona contracts, skills, extensions, and runtime policies for **Pi Coding Agent**, **Larva**, and **Vectl**.

Tests protect durable build, installation, runtime, and schema boundaries; see [`docs/testing-strategy.md`](docs/testing-strategy.md) and [`docs/profile-config-management.md`](docs/profile-config-management.md).

## Quick Start

```bash
uv sync --locked
uv run python scripts/build.py --no-overlay
./install.sh --no-overlay
```

Omit `--no-overlay` to use a populated `private/` checkout automatically. Use `--overlay DIR` or `HARNESS_OVERLAY_DIR` to select a different directory. An explicitly selected missing directory is an error. For live Vectl Plan mutations, Pi must launch Vectl with a `python3` on `PATH` that has PyYAML (for example, with this checkout's virtual environment activated).

## Repository Structure

```text
agent-harness/
├── AGENTS.md                  # Repository entry point referencing pi/AGENTS.md
├── agents.yaml                # Active persona slot, variant, and thinking routes (21 personas)
├── models.yaml                # Semantic model slots + default fallback
├── agents/                    # 21 active persona behavior contracts
├── skills/                    # Shared skills (contract-and-simplicity, dse-closure, harness-rsi)
├── mcp/
│   └── servers.json           # Canonical public MCP server declarations (vectl)
├── pi/
│   ├── AGENTS.md              # Global Pi/Larva behavioral instructions
│   ├── extensions/            # Pi extensions (router, resilience, sticky-reader, reminder, latex, export)
│   ├── larva/                 # Larva compaction, subagent-runtime, and model-map configs
│   ├── profile/               # Base Pi profile (settings.base.json, models.base.json)
│   ├── prompts/               # 7 slash-command prompt templates
│   └── scripts/               # Executable Plan admission and report validator scripts
├── scripts/
│   ├── build.py               # Build .build/ artifacts from public base + optional overlay
│   └── sync_larva.py          # Larva registry and policy synchronization
├── docs/                      # Architecture and testing documentation
├── install.sh                 # Deploy Pi/Larva artifacts to ~/.pi/agent and ~/.larva/registry
├── .env                       # Local secrets (gitignored)
└── .build/                    # Generated artifacts (gitignored)
```

## Model Slots & Persona Routing

`models.yaml` defines six semantic model slots plus `default`:

| Slot | Default Target | Purpose |
|---|---|---|
| `frontier` | `openai/gpt-6.2-astra` | High-complexity reasoning, math/optimization, escalation |
| `coder` / `default` | `openai/gpt-6.2-sol` | General implementation, verification, doc parity |
| `auditor_deep` | `openrouter/openai/gpt-6.2-sol` | 1M-context vertical pathway, UI/UX, and gate audits |
| `auditor_graph` | `google-vertex/gemini-4-neon` | Structural matrix audits, planning, harness authoring |
| `architect_design` | `google-vertex/gemini-4-carbon` | System architecture and UI/UX design |
| `fast` | `google-vertex/gemini-4-hydrogen` | Fast execution, orchestration, and general routing |

`agents.yaml` assigns each of the 21 personas to a semantic slot, optional variant (`agents/<id>.<variant>.md`), and thinking level (`off|minimal|low|medium|high|xhigh|max`). Provider-level model remapping lives in `pi/larva/model-map.json` and `pi/larva/model-map.openrouter.json`.

## Build, Policy Sync & Installation

- **Build**: `python3 scripts/build.py [--overlay DIR|--no-overlay]` generates `.build/pi/mcp.json`, merged Pi profile settings/models, and generated Larva policy files from the public base plus any selected overlay.
- **Larva Sync & Policies**: `python3 scripts/sync_larva.py` synchronizes `agents/*.md`, `agents.yaml`, and `models.yaml` into `~/.larva/registry`. Use `--write-policies DIR` or `--check-policies DIR` to generate or drift-check `thinking-policy.json` and `tool-policy.json` in `DIR`.
- **Install**: `./install.sh [--overlay DIR|--no-overlay]` runs the build, deploys Pi instructions, extensions, prompts, scripts, profile files, and MCP config into `~/.pi/agent/` (or `$PI_CODING_AGENT_DIR`), and synchronizes Larva registry and policies.
- **Managed Assets**: `install.sh` reconciles harness-owned links and MCP servers, preserving unmanaged ones. It writes regular settings, models, MCP and Larva files; Pi settings retain host-owned fields while declarative package lists replace stale ones.
