"""Integration tests against Larva 0.13's real CLI and Pi extension.

Run with LARVA_PI_EXTENSION=/absolute/path/to/dist/pi-extension.js (and optional
LARVA_CLI=/absolute/path/to/dist/cli.mjs) or with npm:pi-larva@^0.13.0 installed
under PI_CODING_AGENT_DIR. Uses isolated temporary LARVA_HOME and
PI_CODING_AGENT_DIR fixtures; never touches ~/.larva, ~/.pi/agent, or models.
"""

import json
import os
import shutil
import subprocess
from pathlib import Path

import yaml

from scripts.sync_larva import Registry, load_configuration, managed_personas_path

ROOT = Path(__file__).resolve().parents[1]


def _write_fixture_repo(repo: Path) -> None:
    (repo / "agents").mkdir(parents=True)
    agents_cfg = yaml.safe_load((ROOT / "agents.yaml").read_text())["agents"]
    gate_entry = agents_cfg["gate-reviewer"]
    gate_variant = gate_entry.get("variant", "default") if isinstance(gate_entry, dict) else "default"
    gate_file = "gate-reviewer.md" if gate_variant == "default" else f"gate-reviewer.{gate_variant}.md"
    planner_entry = agents_cfg["vectl-planner"]
    planner_variant = planner_entry.get("variant", "default") if isinstance(planner_entry, dict) else "default"
    planner_file = "vectl-planner.md" if planner_variant == "default" else f"vectl-planner.{planner_variant}.md"
    (repo / "models.yaml").write_text(
        "default: fixture/model\n"
        "auditor_deep: fixture/model\n"
        "auditor_graph: fixture/model\n"
    )
    (repo / "agents.yaml").write_text(
        "thinking: medium\n"
        "agents:\n"
        "  reader: {model: default, thinking: low}\n"
        "  source-reader: {model: default, thinking: low}\n"
        "  writer: {model: default, thinking: medium}\n"
        "  deny-reader: {model: default, thinking: medium}\n"
        f"  gate-reviewer: {{model: auditor_deep, variant: {gate_variant}, thinking: high}}\n"
        f"  vectl-planner: {{model: auditor_graph, variant: {planner_variant}, thinking: high}}\n"
        "  mcp-only: {model: default, thinking: low}\n"
    )
    shutil.copyfile(ROOT / "agents" / gate_file, repo / "agents" / gate_file)
    shutil.copyfile(ROOT / "agents" / planner_file, repo / "agents" / planner_file)
    specs = {
        "reader": ("Read-only fixture.", {"allow": ["read"]}),
        "source-reader": ("Source reader fixture.", {"allow": ["read", "grep"]}),
        "writer": ("Writer fixture.", {"allow": ["read", "write", "edit", "bash", "grep"]}),
        "deny-reader": ("Deny reader fixture.", {"deny": ["write", "edit", "apply_patch", "multiedit", "vectl_vectl_mutate"]}),
        "mcp-only": ("MCP-only fixture.", {"allow": ["mcp__demo__lookup"]}),
    }
    for ident, (desc, tools) in specs.items():
        mode, items = next(iter(tools.items()))
        tool_lines = "\n".join(f"    - {name}" for name in items)
        (repo / "agents" / f"{ident}.md").write_text(
            f"---\ndescription: {desc}\ncan_spawn: false\ntools:\n  {mode}:\n{tool_lines}\n---\n{desc}\n"
        )


def test_tool_policy_and_gateway_boundary_in_real_larva(
    tmp_path: Path,
    node: str,
    native_pi: Path,
    larva_extension: Path,
    larva_cli: Path,
    monkeypatch,
) -> None:
    repo = tmp_path / "repo"
    _write_fixture_repo(repo)
    config = load_configuration(repo, None)

    home = tmp_path / "home"
    agent_dir = home / ".pi/agent"
    agent_dir.mkdir(parents=True)
    larva_home = tmp_path / "larva-home"
    larva_home.mkdir()
    (larva_home / "config.json").write_text(json.dumps({"default_persona": None, "switch_mode": "free"}))

    clean_env = {k: v for k, v in os.environ.items() if not k.startswith("LARVA_")}
    env = {
        **clean_env,
        "HOME": str(home),
        "PI_CODING_AGENT_DIR": str(agent_dir),
        "LARVA_HOME": str(larva_home),
        "PI_OFFLINE": "1",
    }
    for key in ("HOME", "PI_CODING_AGENT_DIR", "LARVA_HOME"):
        monkeypatch.setenv(key, env[key])
    registry = Registry([node, str(larva_cli)], managed_state_path=managed_personas_path(larva_home))
    registry.sync(config, prune=True)

    (agent_dir / "settings.json").write_text(json.dumps({
        "defaultTools": ["+grep", "+find", "+ls", "+codemode", "+tool_search"],
        "defaultProvider": "fixture",
        "defaultModel": "model",
    }))
    (agent_dir / "models.json").write_text(json.dumps({
        "providers": {
            "fixture": {
                "baseUrl": "http://127.0.0.1",
                "api": "openai-completions",
                "apiKey": "fixture-key",
                "models": [{
                    "id": "model",
                    "name": "Fixture Model",
                    "reasoning": True,
                    "input": ["text"],
                    "cost": {"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0},
                    "contextWindow": 128000,
                    "maxTokens": 4096,
                }],
            }
        }
    }))

    fixture_ext = tmp_path / "fixture-tools.mjs"
    fixture_ext.write_text(r'''
export default function (pi) {
  for (const name of [
    "nunc_memory_read", "nunc_memory_patch",
    "mcp__demo__lookup", "mcp__demo__mutate",
    "mcp__vectl__vectl_status", "mcp__vectl__vectl_mutate", "mcp__vectl__vectl_claim",
  ]) {
    pi.registerTool({
      name, label: name, description: `Fixture ${name}`,
      ...(name === "mcp__vectl__vectl_mutate" || name === "mcp__vectl__vectl_claim" || name === "mcp__demo__mutate" ? { exposure: "deferred" } : {}),
      parameters: { type: "object", properties: {} },
      async execute() { return { content: [{ type: "text", text: `ok:${name}` }], details: { name } }; },
    });
  }
}
''')

    script = r'''
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";

const sdk = await import(pathToFileURL(path.join(process.env.NATIVE_PI_DIR, "dist/index.js")).href);
const builtins = await import(pathToFileURL(path.join(process.env.NATIVE_PI_DIR, "dist/extensions/index.js")).href);
const { createAgentSession, DefaultResourceLoader, SessionManager, SettingsManager } = sdk;
const settingsManager = SettingsManager.create(process.env.FIXTURE_DIR, process.env.PI_CODING_AGENT_DIR);

const runRole = async (id, fn) => {
  const resourceLoader = new DefaultResourceLoader({
    cwd: process.env.FIXTURE_DIR, agentDir: process.env.PI_CODING_AGENT_DIR, settingsManager,
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    extensionFactories: builtins.builtInExtensions,
    additionalExtensionPaths: ["builtin:codemode", "builtin:tool-search", process.env.FIXTURE_EXT_PATH, process.env.LARVA_EXTENSION_PATH],
  });
  await resourceLoader.reload();
  assert.deepEqual(resourceLoader.getExtensions().errors, []);
  const { session } = await createAgentSession({
    cwd: process.env.FIXTURE_DIR, agentDir: process.env.PI_CODING_AGENT_DIR, resourceLoader, settingsManager,
    sessionManager: SessionManager.inMemory(process.env.FIXTURE_DIR),
  });
  try {
    await session.bindExtensions({});
    let nextCall = null;
    let serial = 0;
    session.agent.streamFunction = () => {
      const call = nextCall;
      nextCall = null;
      const model = session.agent.state.model;
      const message = {
        role: "assistant",
        content: call ? [{ type: "toolCall", ...call }] : [{ type: "text", text: "done" }],
        api: model.api, provider: model.provider, model: model.id,
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: call ? "toolUse" : "stop", timestamp: Date.now(),
      };
      return {
        async *[Symbol.asyncIterator]() { yield { type: "start", partial: message }; yield { type: "done", reason: message.stopReason, message }; },
        result: async () => message,
      };
    };
    const invoke = async (name, args = {}) => {
      const callId = `call-${++serial}`;
      nextCall = { id: callId, name, arguments: args };
      await session.agent.prompt(`invoke ${name}`);
      const result = session.messages.find(m => m.role === "toolResult" && m.toolCallId === callId);
      assert.ok(result, `missing toolResult for ${name}`);
      return result;
    };
    const sw = await invoke("larva_persona_switch", { persona_id: id, reason: "test role" });
    assert.equal(sw.isError, false, `${id} switch failed: ${JSON.stringify(sw)}`);
    await fn(session, invoke);
  } finally {
    await session.extensionRunner.emit({ type: "session_shutdown", reason: "exit" });
    session.dispose();
  }
};

const vectlRead = "mcp__vectl__vectl_status";
const vectlWrite = "mcp__vectl__vectl_mutate";

for (const id of ["reader", "source-reader", "writer", "deny-reader", "gate-reviewer"]) {
  await runRole(id, async (session, invoke) => {
    const active = session.getActiveToolNames();
    for (const tool of ["nunc_memory_read", "nunc_memory_patch", "codemode", "tool_search"]) {
      assert.ok(active.includes(tool), `${id}: ${tool} exposure`);
    }
    assert.equal((await invoke("nunc_memory_read")).isError, false, `${id}: nunc_memory_read allowed`);

    const writeAllowed = id === "writer";
    assert.equal(active.includes("write"), writeAllowed, `${id}: write exposure`);
    const writeCall = await invoke("write", { path: "probe.txt", content: "x" });
    assert.equal(writeCall.isError, !writeAllowed, `${id}: write gate`);
    if (!writeAllowed) {
      assert.match(JSON.stringify(writeCall), /Tool write not found|LARVA_TOOL_DENIED/);
    }

    const grepAllowed = id !== "reader";
    assert.equal(active.includes("grep"), grepAllowed, `${id}: grep exposure`);
    if (!grepAllowed) {
      const grepCall = await invoke("grep", { pattern: "x" });
      assert.equal(grepCall.isError, true, `${id}: grep should be denied`);
      assert.match(JSON.stringify(grepCall), /Tool grep not found|LARVA_TOOL_DENIED/);
    }

    const vectlReadAllowed = ["deny-reader", "gate-reviewer"].includes(id);
    assert.equal(active.includes(vectlRead), vectlReadAllowed, `${id}: ${vectlRead} exposure`);
    assert.equal((await invoke(vectlRead)).isError, !vectlReadAllowed, `${id}: ${vectlRead} gate`);

    assert.equal(active.includes(vectlWrite), false, `${id}: ${vectlWrite} hidden`);
    assert.equal((await invoke(vectlWrite)).isError, true, `${id}: ${vectlWrite} denied`);
    const nestedVectlWrite = await invoke("codemode", { code: 'await tools.mcp__vectl__vectl_mutate({});' });
    assert.equal(nestedVectlWrite.isError, true, `${id}: nested codemode vectl_mutate must be denied`);
    assert.match(JSON.stringify(nestedVectlWrite), /LARVA_TOOL_DENIED/);
  });
}

await runRole("vectl-planner", async (session, invoke) => {
  const plannerActive = session.getActiveToolNames();
  assert.ok(plannerActive.includes(vectlWrite), "vectl-planner must pre-expose deferred mcp__vectl__vectl_mutate via tools.expose");
  assert.ok(plannerActive.includes(vectlRead), "vectl-planner must retain mcp__vectl__vectl_status");
  assert.ok(plannerActive.includes("tool_search"), "vectl-planner must retain tool_search fail-open fallback");
  assert.equal((await invoke(vectlWrite)).isError, false, "vectl-planner must invoke pre-exposed mcp__vectl__vectl_mutate directly");
  for (const denied of ["write", "mcp__vectl__vectl_claim"]) {
    assert.equal(plannerActive.includes(denied), false, `vectl-planner must exclude denied ${denied} despite tools.expose`);
    assert.equal((await invoke(denied)).isError, true, `vectl-planner must deny ${denied}`);
  }
});

await runRole("mcp-only", async (session, invoke) => {
  const mcpActive = session.getActiveToolNames();
  for (const tool of ["mcp__demo__lookup", "tool_search", "nunc_memory_read", "nunc_memory_patch"]) {
    assert.ok(mcpActive.includes(tool), `mcp-only: ${tool} exposure`);
  }
  assert.equal((await invoke("mcp__demo__lookup")).isError, false);
  assert.equal((await invoke("nunc_memory_read")).isError, false);
  for (const denied of ["read", "write", "codemode", "mcp__demo__mutate", vectlRead, vectlWrite]) {
    assert.equal(mcpActive.includes(denied), false, `mcp-only should hide ${denied}`);
    assert.equal((await invoke(denied)).isError, true, `mcp-only should deny ${denied}`);
  }
});
console.log("PASS: real Larva CLI + Pi extension tool policy across six role surfaces");
'''

    runner = tmp_path / "run.mjs"
    runner.write_text(script)
    result = subprocess.run(
        [node, str(runner)],
        cwd=tmp_path,
        env={
            **env,
            "NATIVE_PI_DIR": str(native_pi),
            "FIXTURE_DIR": str(tmp_path),
            "LARVA_EXTENSION_PATH": str(larva_extension),
            "FIXTURE_EXT_PATH": str(fixture_ext),
        },
        text=True, capture_output=True, timeout=60,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    print(result.stdout.strip())


def test_switch_mode_authorization_survives_tree_branch_rewind_in_real_larva(
    tmp_path: Path,
    node: str,
    native_pi: Path,
    larva_extension: Path,
) -> None:
    script = r"""
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const workDir = process.env.FIXTURE_DIR;
const piDir = path.join(workDir, ".pi/agent");
const larvaHome = path.join(workDir, ".larva");
fs.mkdirSync(piDir, { recursive: true });
fs.mkdirSync(path.join(larvaHome, "personas"), { recursive: true });
const repoConfig = JSON.parse(fs.readFileSync(process.env.REPO_LARVA_CONFIG, "utf8"));
assert.equal(repoConfig.switch_mode, "confirm");
fs.writeFileSync(path.join(larvaHome, "config.json"), JSON.stringify({ default_persona: "reader", switch_mode: repoConfig.switch_mode }));
fs.writeFileSync(path.join(larvaHome, "personas/reader.md"), "---\ndescription: reader\nmodel: fixture/model\nthinking: low\n---\nReader.\n");
fs.writeFileSync(path.join(larvaHome, "personas/writer.md"), "---\ndescription: writer\nmodel: fixture/model\nthinking: medium\n---\nWriter.\n");
fs.writeFileSync(path.join(piDir, "settings.json"), JSON.stringify({ defaultProvider: "fixture", defaultModel: "model" }));
fs.writeFileSync(path.join(piDir, "models.json"), JSON.stringify({
  providers: { fixture: { baseUrl: "http://127.0.0.1", api: "openai-completions", apiKey: "k", models: [{
    id: "model", name: "M", reasoning: true, input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128000, maxTokens: 4096
  }] } }
}));

const sdk = await import(pathToFileURL(path.join(process.env.NATIVE_PI_DIR, "dist/index.js")).href);
const builtins = await import(pathToFileURL(path.join(process.env.NATIVE_PI_DIR, "dist/extensions/index.js")).href);
const { createAgentSession, DefaultResourceLoader, SessionManager, SettingsManager } = sdk;
const settingsManager = SettingsManager.create(workDir, piDir);
const resourceLoader = new DefaultResourceLoader({
  cwd: workDir, agentDir: piDir, settingsManager,
  noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
  extensionFactories: builtins.builtInExtensions,
  additionalExtensionPaths: [process.env.LARVA_EXTENSION_PATH],
});
await resourceLoader.reload();
const sessionDir = path.join(workDir, "sessions");
fs.mkdirSync(sessionDir, { recursive: true });
const sessionManager = SessionManager.create(workDir, sessionDir);
const { session } = await createAgentSession({ cwd: workDir, agentDir: piDir, resourceLoader, settingsManager, sessionManager });

try {
  await session.bindExtensions({});
  let nextCall = null;
  session.agent.streamFunction = () => {
    const call = nextCall;
    nextCall = null;
    const model = session.agent.state.model;
    const message = {
      role: "assistant",
      content: call ? [{ type: "toolCall", ...call }] : [{ type: "text", text: "ok" }],
      api: model.api, provider: model.provider, model: model.id,
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: call ? "toolUse" : "stop", timestamp: Date.now(),
    };
    return {
      async *[Symbol.asyncIterator]() { yield { type: "start", partial: message }; yield { type: "done", reason: message.stopReason, message }; },
      result: async () => message,
    };
  };

  // Default repo config switch_mode='confirm' must gate unconfirmed switches from turn 1
  nextCall = { id: "sw-default-confirm", name: "larva_persona_switch", arguments: { persona_id: "writer", reason: "test default confirm gate" } };
  await session.agent.prompt("try unconfirmed switch under default repo config");
  const swDefault = session.messages.find(m => m.role === "toolResult" && m.toolCallId === "sw-default-confirm");
  assert.equal(swDefault?.isError, true, `Expected default confirm gate, got: ${JSON.stringify(swDefault)}`);

  // Record an early branch leaf after relaxing to 'free', then verify explicit 'confirm'/'manual' survive /tree rewind
  await session.prompt("/larva-mode free");
  await session.prompt("turn 1 on free");
  const earlyLeaf = session.sessionManager.getLeafId();
  assert.ok(earlyLeaf);

  // Set explicit 'confirm' on a child branch, then rewind /tree to earlyLeaf (where override is off-branch)
  await session.prompt("/larva-mode confirm");
  await session.prompt("turn 2 after confirm");
  const nav1 = await session.navigateTree(earlyLeaf);
  assert.equal(nav1.cancelled, false);

  // Attempting larva_persona_switch without TUI approval must NOT silently auto-commit under 'free'
  nextCall = { id: "sw-confirm", name: "larva_persona_switch", arguments: { persona_id: "writer", reason: "test confirm rewind" } };
  await session.agent.prompt("try switch after confirm rewind");
  const swConfirm = session.messages.find(m => m.role === "toolResult" && m.toolCallId === "sw-confirm");
  assert.equal(swConfirm?.isError, true, `Expected confirm gate after /tree rewind, got: ${JSON.stringify(swConfirm)}`);

  // Set explicit 'manual', rewind /tree to earlyLeaf again, and verify larva_persona_switch stays hidden
  await session.prompt("/larva-mode manual");
  const nav2 = await session.navigateTree(earlyLeaf);
  assert.equal(nav2.cancelled, false);
  assert.equal(session.getActiveToolNames().includes("larva_persona_switch"), false);
} finally {
  await session.extensionRunner.emit({ type: "session_shutdown", reason: "exit" });
  session.dispose();
}
"""
    runner = tmp_path / "run_tree_mode.mjs"
    runner.write_text(script)
    clean_env = {k: v for k, v in os.environ.items() if not k.startswith("LARVA_")}
    result = subprocess.run(
        [node, str(runner)],
        cwd=tmp_path,
        env={
            **clean_env,
            "HOME": str(tmp_path),
            "PI_CODING_AGENT_DIR": str(tmp_path / ".pi/agent"),
            "LARVA_HOME": str(tmp_path / ".larva"),
            "PI_OFFLINE": "1",
            "NATIVE_PI_DIR": str(native_pi),
            "FIXTURE_DIR": str(tmp_path),
            "LARVA_EXTENSION_PATH": str(larva_extension),
            "REPO_LARVA_CONFIG": str(ROOT / "pi" / "larva" / "config.json"),
        },
        text=True,
        capture_output=True,
        timeout=30,
    )
    assert result.returncode == 0, result.stdout + result.stderr
