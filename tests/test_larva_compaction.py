"""Managed compaction config and optional real-Larva disable-path check."""
import json
import os
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CONFIG = ROOT / "pi" / "larva" / "compaction.json"


def test_managed_compaction_config_has_boolean_activation():
    config = json.loads(CONFIG.read_text())
    assert isinstance(config, dict)
    assert type(config["enabled"]) is bool


def test_disabled_larva_hook_does_not_reach_model(tmp_path, node, larva_extension):
    disabled = tmp_path / "disabled.json"
    disabled.write_text('{"enabled":false}')
    enabled = tmp_path / "enabled.json"
    enabled.write_text('{"enabled":true}')
    script = r'''
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
const { handleLarvaSessionBeforeCompact } = await import(pathToFileURL(process.env.LARVA_EXTENSION_PATH).href);
const event = { signal: new AbortController().signal };
const ctx = {
  env: { LARVA_PI_COMPACTION_CONFIG_FILE: process.env.MANAGED_CONFIG },
  get model() { throw new Error("model access reached"); },
};
assert.equal(await handleLarvaSessionBeforeCompact(event, ctx, {}), undefined);
// Positive control: enabling focused compaction must reach the model path.
ctx.env.LARVA_PI_COMPACTION_CONFIG_FILE = process.env.ENABLED_CONFIG;
await assert.rejects(handleLarvaSessionBeforeCompact(event, ctx, {}), /model access reached/);
'''
    result = subprocess.run(
        [node, "--experimental-strip-types", "--input-type=module", "-e", script],
        cwd=tmp_path,
        env={
            **os.environ,
            "HOME": str(tmp_path),
            "PI_CODING_AGENT_DIR": str(tmp_path / "agent"),
            "LARVA_EXTENSION_PATH": str(larva_extension),
            "MANAGED_CONFIG": str(disabled),
            "ENABLED_CONFIG": str(enabled),
        },
        text=True, capture_output=True, timeout=60,
    )
    assert result.returncode == 0, result.stdout + result.stderr
