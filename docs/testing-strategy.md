# Testing Strategy

This repository tests durable behavior at its public and safety boundaries. Tests are not a ledger of past migrations and do not freeze operator-selected models, prompt wording, document prose, file counts, or deleted filenames.

## What Must Be Tested

1. **Build and overlay resolution**
   - `python3 scripts/build.py [--overlay DIR|--no-overlay]` generates valid native Pi JSON, merged profile artifacts, and Larva runtime configuration;
   - `--no-overlay` builds cleanly from public static assets alone without requiring `private/`;
   - `--overlay DIR` merges overlay overrides deterministically without mutating public sources.
2. **Larva synchronization & policy generation**
   - `scripts/sync_larva.py` parses selected persona frontmatter, rejects invalid tools/models/variants, and preserves bodies;
   - Larva 0.10 integration tests use the built CLI and Pi extension with an isolated `LARVA_HOME` and `PI_CODING_AGENT_DIR`, verifying subagent runtime behavior, per-role tool/spawn policies, default `"switch_mode": "confirm"` confirmation gating, and `/tree` branch-switch continuity;
   - active definitions synchronize through `larva persona put` while preserving externally managed personas.
3. **Installation and managed files**
   - `install.sh [--overlay DIR|--no-overlay]` runs source checks before destination mutation;
   - managed links/copies point to durable canonical sources;
   - dangling-link cleanup is bounded, deterministic, and does not follow symlinked directories;
   - deployment tests use isolated homes rather than mutating the live developer environment.
4. **Runtime extensions and gates**
   - `pi/scripts/vectl_plan_mutation_admission.py` enforces immutable terminal/rejected Plan history, rejects retired `step.agent` assignments, blocks concurrent writable production-file collisions across unordered steps, and bounds runaway post-gate repair chains;
   - `pi/scripts/review_report_validator.py` enforces `gate.report.v2`, `verifier.report.v2`, and `review.report.binding.v1` contracts;
   - The public Pi extensions (`required-skill-router` including mechanical `blind-tester` $\Gamma_5$ source isolation, `provider-resilience`, and `reminder.ts` including `/reload` survival) have deterministic acceptance harnesses.
5. **Configuration invariants & public hygiene**
   - `models.yaml`, `agents.yaml`, `mcp/servers.json`, `pi/profile/*.base.json`, and `pi/larva/*.json` parse cleanly and satisfy schema invariants;
   - every active agent references a valid model slot/ID and persona variant;
   - public shipped files contain no machine-local paths, personal identifiers, or literal secrets.

## Running Tests

Run offline unit and harness checks via `uv` / `pytest`:

```bash
uv sync --locked --group dev
uv run pytest
```
