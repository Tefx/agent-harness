// purpose: Exercise installed Pi native MCP loading with managed child sources, without model requests.
// usage: node native_mcp_loading.mjs <pi-package-dir> <fixture-dir> <child-config> <profile-settings> <mode> [larva-extension]
// effects: Fixture-only stdio MCP children and files; no network/model or live configuration writes.
// requires: Installed native Pi SDK, Node, an isolated HOME and PI_CODING_AGENT_DIR.
import assert from "node:assert/strict";
import { readFile, writeFile, mkdir, realpath } from "node:fs/promises";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import path from "node:path";

if (process.argv[2] === "--server") {
  const tools = ["direct_query", "deferred_mutate", "hidden_admin", "other_query"];
  const lines = createInterface({ input: process.stdin });
  lines.on("line", line => {
    const request = JSON.parse(line);
    if (request.id === undefined) return;
    let result = {};
    switch (request.method) {
      case "initialize":
        result = { protocolVersion: "2025-03-26", capabilities: { tools: {}, resources: {} }, serverInfo: { name: "native-fixture", version: "1" } };
        break;
      case "tools/list":
        result = { tools: tools.map(name => ({ name, description: `Fixture ${name}`, inputSchema: { type: "object", properties: {} } })) };
        break;
      case "tools/call":
        result = { content: [{ type: "text", text: `called:${request.params.name}` }] };
        break;
      case "resources/list":
        result = { resources: [{ uri: "fixture://notes", name: "notes", mimeType: "text/plain" }] };
        break;
      case "resources/templates/list":
        result = { resourceTemplates: [] };
        break;
      case "resources/read":
        result = { contents: [{ uri: request.params.uri, mimeType: "text/plain", text: "fixture notes" }] };
        break;
    }
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n");
  });
} else {
  const [packageDir, fixture, childConfig, profileSettings, mode, larvaExtension] = process.argv.slice(2);
  const sdk = await import(pathToFileURL(path.join(packageDir, "dist/index.js")));
  const builtins = await import(pathToFileURL(path.join(packageDir, "dist/extensions/index.js")));
  const { createAgentSession, DefaultResourceLoader, SessionManager, SettingsManager } = sdk;
  const profile = JSON.parse(await readFile(profileSettings, "utf8"));
  const agentDir = process.env.PI_CODING_AGENT_DIR;
  await mkdir(agentDir, { recursive: true });
  // Consume source default tools and Nunc settings/package only. Ambient
  // packages and host models/credentials stay absent from this fixture.
  const nuncSource = profile.packages.find(p => p === "npm:pi-nunc" || (typeof p === "string" && p.startsWith("npm:pi-nunc@")));
  assert.ok(nuncSource, "main profile must select the npm:pi-nunc package");
  await writeFile(path.join(agentDir, "settings.json"), JSON.stringify({ defaultTools: profile.defaultTools, defaultProjectTrust: "always", nunc: profile.nunc, packages: mode === "main" ? [nuncSource] : [] }));
  const settingsManager = SettingsManager.create(fixture, agentDir);
  let sources = [];
  if (mode === "child") {
    const { loadSubagentRuntimeConfig } = await import(pathToFileURL(larvaExtension));
    const config = loadSubagentRuntimeConfig({
      PI_CODING_AGENT_DIR: agentDir,
      LARVA_PI_SUBAGENT_CONFIG_FILE: childConfig,
    });
    assert.ok(Array.isArray(config.extension_sources), JSON.stringify(config));
    sources = config.extension_sources;
  }
  const resourceLoader = new DefaultResourceLoader({
    cwd: fixture, agentDir, settingsManager, noExtensions: mode !== "main",
    noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    extensionFactories: builtins.builtInExtensions,
    additionalExtensionPaths: sources,
  });
  await resourceLoader.reload();
  assert.deepEqual(resourceLoader.getExtensions().errors, []);
  const loaded = resourceLoader.getExtensions().extensions.map(e => e.path);
  for (const source of sources) assert.ok(loaded.some(p => p === source || p.startsWith(source + path.sep)), `missing source ${source}: ${loaded}`);
  const nuncEntry = await realpath(path.join(agentDir, "npm/node_modules/pi-nunc", "dist/src/index.js"));
  const localEntries = await Promise.all(loaded.filter(p => path.isAbsolute(p)).map(p => realpath(p)));
  assert.equal(localEntries.filter(p => p === nuncEntry).length, 1, `${mode}: Nunc loads once`);
  const { session } = await createAgentSession({ cwd: fixture, agentDir, resourceLoader, settingsManager, sessionManager: SessionManager.create(fixture, path.join(agentDir, "sessions")) });
  const nested = [];
  session.subscribe(event => {
    if (event.type === "tool_execution_start") nested.push(event.toolName);
  });
  try {
    await session.bindExtensions({});
    // Drive Pi's real assistant/tool pipeline using deterministic in-process
    // stream events. No provider, credentials or external model is consulted.
    session.agent.state.model = { id: "fixture", name: "fixture", api: "openai-completions", provider: "fixture", baseUrl: "http://127.0.0.1", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 262144, maxTokens: 8192 };
    let nextCall = null;
    let serial = 0;
    session.agent.streamFunction = () => {
      const call = nextCall;
      nextCall = null;
      const message = { role: "assistant", content: call ? [{ type: "toolCall", ...call }] : [{ type: "text", text: "fixture end" }], api: "openai-completions", provider: "fixture", model: "fixture", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: call ? "toolUse" : "stop", timestamp: Date.now() };
      return { async *[Symbol.asyncIterator]() { yield { type: "start", partial: message }; yield { type: "done", reason: message.stopReason, message }; }, result: async () => message };
    };
    const execute = async (name, args, expectError = false) => {
      const id = `fixture-${++serial}`;
      nextCall = { id, name, arguments: args };
      await session.agent.prompt("fixture operation");
      const result = session.messages.find(m => m.role === "toolResult" && m.toolCallId === id);
      assert.ok(result, `missing result for ${name}`);
      assert.equal(Boolean(result.isError), expectError, JSON.stringify(result));
      return result;
    };
    // Main defaults and isolated child sources must both register working local
    // memory tools. CRUD uses only this persistent fixture session, never a model.
    const initial = (await execute("nunc_memory_read", {})).details;
    assert.deepEqual(initial.slots, []);
    await execute("nunc_memory_patch", { expectedRevision: initial.revision, add: [{ key: "fixture", text: "Preserve this fixture obligation" }] });
    const saved = (await execute("nunc_memory_read", {})).details;
    assert.equal(saved.slots.length, 1);
    assert.equal(saved.slots[0].text, "Preserve this fixture obligation");
    await execute("nunc_memory_patch", { expectedRevision: initial.revision, add: [{ key: "stale", text: "Must not be saved" }] }, true);
    const historyRead = (await execute("nunc_memory_read", { query: "fixture", limit: 5 })).details;
    assert.deepEqual(historyRead.slots, saved.slots);
    assert.deepEqual(historyRead.history, { matches: [], entries: [] });
    // Native discovery waits for all startup connections. Exact loading asserts
    // deferred targets were absent before searching and declared afterward.
    const active = session.getActiveToolNames();
    for (const name of ["read", "bash", "edit", "write", "grep", "find", "ls", "codemode", "tool_search", "nunc_memory_read", "nunc_memory_patch"]) assert.ok(active.includes(name), name);
    assert.ok(!active.includes("mcp__alpha__deferred_mutate"));
    assert.ok(!active.includes("mcp__alpha__hidden_admin"));
    await execute("tool_search", { query: "deferred_mutate" });
    const registry = session.extensionRunner.getAllRegisteredTools().map(t => t.definition);
    assert.equal(registry.find(t => t.name === "mcp__alpha__direct_query")?.exposure, "direct");
    assert.equal(registry.find(t => t.name === "mcp__beta__direct_query")?.exposure, "direct");
    assert.equal(registry.find(t => t.name === "mcp__alpha__deferred_mutate")?.exposure, "deferred");
    assert.equal(registry.find(t => t.name === "mcp__alpha__hidden_admin")?.exposure, "hidden");
    const activeAfterConnect = session.getActiveToolNames();
    assert.ok(activeAfterConnect.includes("mcp__alpha__direct_query"));
    assert.ok(activeAfterConnect.includes("mcp__beta__direct_query"));
    assert.ok(activeAfterConnect.includes("mcp__alpha__deferred_mutate"));
    assert.ok(!activeAfterConnect.includes("mcp__alpha__hidden_admin"));
    const read = await execute("mcp__alpha__direct_query", {});
    assert.ok(JSON.stringify(read).includes("called:direct_query"));
    const script = await execute("codemode", { code: 'const r = await tools.mcp__beta__other_query({}); text(r.content[0].text);' });
    assert.ok(JSON.stringify(script).includes("called:other_query"), JSON.stringify(script));
    assert.ok(nested.includes("mcp__beta__other_query"));
    await execute("tool_search", { query: "read_mcp_resource" });
    const resource = await execute("read_mcp_resource", { server: "alpha", uri: "fixture://notes" });
    assert.ok(JSON.stringify(resource).includes("fixture notes"));
    console.log(JSON.stringify({ status: "PASS", pi: JSON.parse(await readFile(path.join(packageDir, "package.json"), "utf8")).version, loaded, mode, observations: ["Nunc loads once", "session-local memory CRUD and stale revision rejection", "native child sources load", "defaultTools inherited", "direct exceptions", "deferred discovery activation", "direct call", "nested codemode call", "ordinary resource read"] }));
  } finally {
    await session.extensionRunner.emit({ type: "session_shutdown", reason: "exit" });
    session.dispose();
  }
}
