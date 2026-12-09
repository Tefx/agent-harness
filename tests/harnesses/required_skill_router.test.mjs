import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const sdk = process.env.PI_PACKAGE_ROOT;
if (!sdk) throw new Error("Set PI_PACKAGE_ROOT to the installed Pi package directory.");
const require = createRequire(resolve(sdk, "package.json"));
const { createJiti } = require("jiti");
const { default: router } = await createJiti(import.meta.url).import(
  fileURLToPath(new URL("../../pi/extensions/required-skill-router/index.ts", import.meta.url)),
);

const skill = "contract-and-simplicity";
const path = `skills/${skill}/SKILL.md`;
const docRead = "mcp__invar__invar_doc_read";
const mutators = ["replace", "insert", "delete"].map((op) => `mcp__invar__invar_doc_${op}`);

test("Invar cannot discharge the skill gate, but native read unlocks the mutators", async () => {
  const handlers = new Map();
  router({ on: (name, handler) => handlers.set(name, handler), registerCommand() {} });
  const context = { sessionManager: { getBranch: () => [
    { type: "message", message: { role: "assistant", content: [
      { type: "toolCall", name: docRead, arguments: { file: path } },
    ] } },
    { type: "message", message: { role: "toolResult", toolName: docRead,
      content: [{ type: "text", text: `name: ${skill}\nBody` }] } },
  ] } };
  const turn = { prompt: `[REQUIRES_SKILL: ${skill}]`, systemPrompt: "fixture" };
  await handlers.get("before_agent_start")(turn, context);
  const attempt = (toolName, input = {}) => handlers.get("tool_call")({ toolName, input });
  await handlers.get("tool_result")({ toolName: docRead, input: { file: path }, isError: false });
  await handlers.get("tool_result")({ toolName: "bash", input: { command: `echo ${path}` }, isError: false });
  for (const operation of mutators) {
    assert.equal((await attempt(operation)).block, true);
    assert.equal((await attempt("codemode", { code: `return tools.${operation}({})` })).block, true);
  }
  await handlers.get("tool_result")({ toolName: "read", input: { path }, isError: false });
  for (const operation of mutators) {
    assert.equal(await attempt(operation), undefined);
    assert.equal(await attempt("codemode", { code: `return tools.${operation}({})` }), undefined);
  }
});

test("session recovery ignores failed, unreturned, and uncorrelated toolResults, and recovers correlated successful skill reads", async () => {
  const attempt = async (branch) => {
    const handlers = new Map();
    router({ on: (name, handler) => handlers.set(name, handler), registerCommand() {} });
    const context = { sessionManager: { getBranch: () => branch } };
    await handlers.get("before_agent_start")({ prompt: `[REQUIRES_SKILL: ${skill}]`, systemPrompt: "fixture" }, context);
    return handlers.get("tool_call")({ toolName: "edit", input: { path: "foo.ts" } });
  };

  // 1. Failed read toolResult (isError: true) + unreturned toolCall must NOT recover
  const failedResult = await attempt([
    { type: "message", message: { role: "assistant", content: [
      { type: "toolCall", id: "call_fail", name: "read", arguments: { path } },
      { type: "toolCall", id: "call_unreturned", name: "read", arguments: { path } },
    ] } },
    { type: "message", message: { role: "toolResult", toolCallId: "call_fail", toolName: "read", isError: true,
      content: [{ type: "text", text: "ENOENT" }] } },
  ]);
  assert.equal(failedResult?.block, true);

  // 2. Uncorrelated successful read toolResult (even containing name: <skill>) must NOT recover
  const uncorrelatedResult = await attempt([
    { type: "message", message: { role: "assistant", content: [
      { type: "toolCall", id: "call_other", name: "read", arguments: { path: `${path}.backup` } },
      { type: "toolCall", id: "call_shell", name: "bash", arguments: { command: `echo ${path}` } },
    ] } },
    { type: "message", message: { role: "toolResult", toolCallId: "call_other", toolName: "read", isError: false,
      content: [{ type: "text", text: `name: ${skill}\nBody` }] } },
    { type: "message", message: { role: "toolResult", toolCallId: "call_shell", toolName: "bash", isError: false } },
    { type: "compaction", summary: `Attempted to read ${path}` },
  ]);
  assert.equal(uncorrelatedResult?.block, true);

  // 3. Correlated successful read toolResult DOES recover
  const successResult = await attempt([
    { type: "message", message: { role: "assistant", content: [
      { type: "toolCall", id: "call_ok", name: "read", arguments: { path } },
    ] } },
    { type: "message", message: { role: "toolResult", toolCallId: "call_ok", toolName: "read", isError: false,
      content: [{ type: "text", text: "Skill instructions" }] } },
  ]);
  assert.equal(successResult, undefined);
});

test("required-skill-router-status command works without probe logging", async () => {
  const { mkdtempSync, existsSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "rsr-no-probe-"));
  const probeFile = join(dir, "probe.jsonl");
  const prevEnv = process.env.REQUIRED_SKILL_ROUTER_PROBE_LOG;
  process.env.REQUIRED_SKILL_ROUTER_PROBE_LOG = probeFile;
  try {
    const commands = new Map();
    const notices = [];
    router({
      on() {},
      registerCommand: (name, def) => commands.set(name, def),
      getCommands: () => [
        { name: "skill:contract-and-simplicity", source: "skill" },
        { name: "other", source: "extension" },
      ],
    });
    const statusCmd = commands.get("skill-router-status");
    assert.ok(statusCmd);
    assert.equal(commands.get("required-skill-router-status"), statusCmd);
    await statusCmd.handler("", {
      ui: { notify: (msg, level) => notices.push({ msg, level }) },
    });
    assert.equal(notices.length, 1);
    assert.match(notices[0].msg, /1 skill commands discovered/);
    assert.equal(existsSync(probeFile), false);
  } finally {
    if (prevEnv === undefined) delete process.env.REQUIRED_SKILL_ROUTER_PROBE_LOG;
    else process.env.REQUIRED_SKILL_ROUTER_PROBE_LOG = prevEnv;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("blind-tester Gamma_5 barrier mechanically blocks internal implementation source while allowing public docs, schemas, and tests", async () => {
  const handlers = new Map();
  router({ on: (name, handler) => handlers.set(name, handler), registerCommand() {} });
  const sys = "Header\n<!-- larva-spec: blind-tester@sha256:0123456789abcdef -->\n# Blind Tester";
  const ctx = { getSystemPrompt: () => sys, sessionManager: { getBranch: () => [] } };
  await handlers.get("before_agent_start")({ prompt: "Verify CLI flags", systemPrompt: sys }, ctx);
  const call = (toolName, input) => handlers.get("tool_call")({ toolName, input }, ctx);

  for (const blocked of [
    ["read", { path: "src/core/auth.rs" }],
    ["read", { path: "src/factor_test.go" }],
    ["read", { path: "crates/cito-native/src/core/cli.rs" }],
    ["grep", { path: "dlt_platform/mcp/service.py", pattern: "def " }],
    ["find", { path: ".", pattern: "*.py" }],
    ["ls", { path: "src" }],
    ["mcp__tela__codegraph_explore", { query: "HubClient" }],
    ["write", { path: "src/backdoor.py", content: "x" }],
    ["codemode", { code: 'return await tools.read({ path: "src/secret.ts", offset: 1, limit: 20 });' }],
    ["codemode", { code: 'return await tools.ls({ path: "src" });' }],
  ]) {
    const res = await call(blocked[0], blocked[1]);
    assert.equal(res?.block, true, `expected block for ${blocked[0]} ${JSON.stringify(blocked[1])}`);
  }

  for (const allowed of [
    ["read", { path: "README.md" }],
    ["read", { path: "docs/DESIGN.md" }],
    ["read", { path: "/abs/repo/docs/DESIGN.md" }],
    ["ls", { path: "/abs/repo/docs" }],
    ["ls", { path: "/abs/repo/schemas" }],
    ["grep", { path: "/abs/repo/include", pattern: "API" }],
    ["read", { path: "schemas/api.json" }],
    ["read", { path: "include/public.h" }],
    ["read", { path: "skills/dse-closure/SKILL.md" }],
    ["read", { path: "tests/test_cli.py" }],
    ["grep", { path: "docs", pattern: "flag" }],
    ["ls", { path: "docs" }],
    ["write", { path: "tests/test_blackbox_cli.py", content: "def test_cli(): pass" }],
    ["write", { path: "/tmp/larva-agent-artifacts/run-1/probe.py", content: "print(1)" }],
    ["bash", { command: "pytest -q tests/test_cli.py" }],
  ]) {
    assert.equal(await call(allowed[0], allowed[1]), undefined, `expected allow for ${allowed[0]} ${JSON.stringify(allowed[1])}`);
  }
});

test("inline /skill:name expansion satisfies loaded state without self-locking on embedded example tags, ignores custom callbacks, and resets on resume/fork/tree", async () => {
  const handlers = new Map();
  router({ on: (name, handler) => handlers.set(name, handler), registerCommand() {} });
  const ctx = { getSystemPrompt: () => "fixture", sessionManager: { getBranch: () => [] } };

  // 1. User runs `/skill:dse-closure fix bug`: Pi expands `<skill name="dse-closure" ...>` whose body mentions example `[REQUIRES_SKILL: contract-and-simplicity]`
  const expandedPrompt = [
    '<skill name="dse-closure" location="/home/user/.pi/agent/skills/dse-closure/SKILL.md">',
    "References are relative to /home/user/.pi/agent/skills/dse-closure.",
    "",
    "Example doc string: `[REQUIRES_SKILL: contract-and-simplicity]` should NOT trigger a lock!",
    "</skill>",
    "",
    "[REQUIRES_SKILL: dse-closure] Fix src/foo.ts",
  ].join("\n");

  const startRes = await handlers.get("before_agent_start")(
    { messageType: "user", prompt: expandedPrompt, systemPrompt: "fixture" },
    ctx,
  );
  assert.match(startRes.systemPrompt, /already loaded in this session/);
  // Edit is immediately allowed without forcing a duplicate read of dse-closure/SKILL.md, and contract-and-simplicity was NOT injected
  assert.equal(await handlers.get("tool_call")({ toolName: "edit", input: { path: "src/foo.ts" } }, ctx), undefined);

  // 2. Untrusted custom runtime callback (`messageType: "custom"`) containing `[REQUIRES_SKILL: system-rewrite]` cannot inject a skill lock
  await handlers.get("before_agent_start")(
    {
      messageType: "custom",
      message: { role: "custom", customType: "larva-subagent-result", content: "[REQUIRES_SKILL: system-rewrite]" },
      systemPrompt: "fixture",
    },
    ctx,
  );
  assert.equal(await handlers.get("tool_call")({ toolName: "edit", input: { path: "src/foo.ts" } }, ctx), undefined);

  // 3. `session_start` with `reason: "resume"` clears prior loaded skills so a fresh resumed session enforces its own tags
  await handlers.get("session_start")({ type: "session_start", reason: "resume" }, ctx);
  await handlers.get("before_agent_start")(
    { messageType: "user", prompt: "[REQUIRES_SKILL: dse-closure] Edit bar.ts", systemPrompt: "fixture" },
    ctx,
  );
  const blockedOnResume = await handlers.get("tool_call")({ toolName: "edit", input: { path: "src/bar.ts" } }, ctx);
  assert.equal(blockedOnResume?.block, true);

  // Discharge via read, then navigate session_tree back to an empty branch -> must re-check branch and block again
  await handlers.get("tool_result")({ toolName: "read", input: { path: "skills/dse-closure/SKILL.md" }, isError: false });
  assert.equal(await handlers.get("tool_call")({ toolName: "edit", input: { path: "src/bar.ts" } }, ctx), undefined);
  await handlers.get("session_tree")({ type: "session_tree", newLeafId: "earlier", oldLeafId: "later" }, ctx);
  await handlers.get("before_agent_start")(
    { messageType: "user", prompt: "Continue", systemPrompt: "fixture" },
    ctx,
  );
  assert.equal((await handlers.get("tool_call")({ toolName: "edit", input: { path: "src/bar.ts" } }, ctx))?.block, true);
});

test("required-skill-router detects blind-tester via larva:resolve-system-prompt:v1 without duplicating persona text", async () => {
  const handlers = new Map();
  const resolvedPersonaPrompt =
    "Base\n<!-- larva-spec: blind-tester@sha256:abcdef0123456789 -->\n# Blind Tester";
  router({
    on: (name, handler) => handlers.set(name, handler),
    registerCommand() {},
    events: {
      emit(channel, payload) {
        if (channel === "larva:resolve-system-prompt:v1" && payload?.scope === "main" && typeof payload.systemPrompt === "string") {
          payload.reply({ status: "ok", systemPrompt: resolvedPersonaPrompt });
        }
      },
    },
  });
  const ctx = { getSystemPrompt: () => "Plain base prompt", sessionManager: { getBranch: () => [] } };
  const turn = await handlers.get("before_agent_start")(
    { messageType: "user", prompt: "[REQUIRES_SKILL: dse-closure] Verify CLI", systemPrompt: "Plain base prompt" },
    ctx,
  );
  assert.ok(turn?.systemPrompt.includes("<required_skill_protocol>"));
  assert.equal(turn.systemPrompt.includes("<!-- larva-spec: blind-tester@"), false);
  const blocked = await handlers.get("tool_call")({ toolName: "read", input: { path: "src/secret.ts" } }, ctx);
  assert.equal(blocked?.block, true);
  assert.match(blocked.reason, /blind-tester/);
});
