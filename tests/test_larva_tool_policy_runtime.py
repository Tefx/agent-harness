"""Optional integration against Larva's real Pi policy filter and call gate.

Run with LARVA_PI_EXTENSION=/absolute/path/to/contrib/pi-extension/larva.ts or
with npm:pi-larva installed under PI_CODING_AGENT_DIR.
Uses isolated temporary policy/CLI fixtures; never switches a live persona or
invokes MCP. Node must support TypeScript imports and Larva's dependencies.
"""

import json
import os
import subprocess
from pathlib import Path

from scripts.sync_larva import load_configuration, pi_runtime_policy

ROOT = Path(__file__).resolve().parents[1]


def test_tool_policy_and_gateway_boundary_in_real_larva(tmp_path, node, larva_extension):
    policies = {
        "reader": pi_runtime_policy({"allow": ["read"]}),
        "source-reader": pi_runtime_policy({"allow": ["read", "grep"]}),
        "writer": pi_runtime_policy({"allow": ["read", "write", "edit", "bash", "grep"]}),
        "deny-reader": pi_runtime_policy({"deny": ["write", "edit", "apply_patch", "multiedit"]}),
        "mcp-only": pi_runtime_policy({"allow": ["mcp__demo__lookup"]}),
    }
    current = load_configuration(ROOT, None).tools["personas"]
    policies["gate"] = current["gate-reviewer"]
    policy_file = tmp_path / "policy.json"
    policy_file.write_text(json.dumps({"personas": policies}))
    cli = tmp_path / "fake-larva.mjs"
    cli.write_text('''
const [, , command, id, flag] = process.argv;
if (command !== "resolve" || flag !== "--json") process.exit(3);
process.stdout.write(JSON.stringify({data: {
  id, description: "Policy fixture", prompt: "Policy fixture",
  model: "provider/model", capabilities: {}, spec_version: "0.1.0",
  spec_digest: "sha256:" + id, can_spawn: false
}}));
''')
    script = r'''
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
const mod = await import(pathToFileURL(process.env.LARVA_EXTENSION_PATH).href);
const docReads = ["toc", "read", "read_many", "find"].map(x => `mcp__invar__invar_doc_${x}`);
const docWrites = ["replace", "insert", "delete"].map(x => `mcp__invar__invar_doc_${x}`);
const baseline = ["read", "write", "edit", "bash", "grep", "webfetch", "apply_patch", "multiedit",
  "codemode", "tool_search", "mcp", "mcpScript", "mcp__invar", "mcp__demo__lookup", "mcp__demo__mutate",
  "nunc_memory_read", "nunc_memory_patch", ...docReads, ...docWrites];
const ctx = {
  env: {
    HOME: process.env.FIXTURE_HOME,
    LARVA_PI_TOOL_POLICY_FILE: process.env.FIXTURE_POLICY,
    LARVA_CLI_ARGV_JSON: JSON.stringify([process.execPath, process.env.FIXTURE_CLI]),
  },
  ui: { setStatus: async () => undefined },
  modelRegistry: { find: async () => ({id: "model"}) },
};
let active = [...baseline];
const pi = {
  getAllTools: async () => baseline,
  getActiveTools: async () => [...active],
  setActiveTools: async tools => { active = tools; return true; },
  setModel: async () => true,
};
for (const id of ["reader", "source-reader", "writer", "deny-reader", "gate"]) {
  const result = await mod.commitPersona(id, ctx, pi);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.ok(active.includes("read"), `${id}: read exposure`);
  assert.equal(mod.decideToolCall("read").action, "allow", `${id}: read gate`);
  assert.equal(active.includes("write"), id === "writer", `${id}: write exposure`);
  assert.equal(mod.decideToolCall("write").action, id === "writer" ? "allow" : "deny", `${id}: write gate`);
  assert.equal(mod.decideToolCall("grep").action, id === "reader" ? "deny" : "allow", `${id}: grep gate`);
  for (const name of ["nunc_memory_read", "nunc_memory_patch"]) {
    assert.ok(active.includes(name), `${id}: ${name} exposure`);
    assert.equal(mod.decideToolCall(name).action, "allow", `${id}: ${name} gate`);
  }
  for (const name of ["codemode", "tool_search"]) {
    assert.equal(mod.decideToolCall(name).action, "allow");
  }
  for (const name of docWrites) {
    assert.equal(mod.decideToolCall(name).action, "deny", `${id}: ${name} gate`);
  }
  for (const name of docReads) {
    const allowed = ["deny-reader", "gate"].includes(id);
    assert.equal(active.includes(name), allowed, `${id}: ${name} exposure`);
    assert.equal(mod.decideToolCall(name).action, allowed ? "allow" : "deny", `${id}: ${name} gate`);
  }
  for (const name of ["mcp", "mcpScript", "mcp__invar"]) {
    assert.equal(mod.decideToolCall(name).action, ["deny-reader", "gate"].includes(id) ? "allow" : "deny");
  }
}
const mcpOnlyResult = await mod.commitPersona("mcp-only", ctx, pi);
assert.equal(mcpOnlyResult.ok, true, JSON.stringify(mcpOnlyResult));
assert.equal(mod.decideToolCall("mcp__demo__lookup").action, "allow");
assert.equal(mod.decideToolCall("tool_search").action, "allow");
assert.equal(mod.decideToolCall("nunc_memory_read").action, "allow");
assert.equal(mod.decideToolCall("nunc_memory_patch").action, "allow");
for (const denied of ["read", "write", "bash", "codemode", "mcp__demo__mutate", ...docReads, ...docWrites]) {
  assert.equal(active.includes(denied), false, `mcp-only should hide ${denied}`);
  assert.equal(mod.decideToolCall(denied).action, "deny", `mcp-only should deny ${denied}`);
}
console.log("PASS: actual Larva activation/target gate across six role surfaces");
'''
    result = subprocess.run(
        [node, "--experimental-strip-types", "--input-type=module", "-e", script],
        cwd=tmp_path,
        env={
            **os.environ,
            "HOME": str(tmp_path),
            "PI_CODING_AGENT_DIR": str(tmp_path / "agent"),
            "LARVA_EXTENSION_PATH": str(larva_extension),
            "FIXTURE_HOME": str(tmp_path),
            "FIXTURE_POLICY": str(policy_file),
            "FIXTURE_CLI": str(cli),
        },
        text=True, capture_output=True, timeout=60,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    print(result.stdout.strip())
