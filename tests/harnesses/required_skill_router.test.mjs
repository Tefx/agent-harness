import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const sdk = process.env.PI_PACKAGE_ROOT;
if (!sdk) throw new Error("Set PI_PACKAGE_ROOT to the installed Pi package directory.");
const require = createRequire(resolve(sdk, "package.json"));
const { createJiti } = require("jiti");
const {
  default: router,
  extractRequiredSkills,
  isAllowedBlindTesterPath,
  resolveLarvaActivePersonaId,
  shouldBlockBlindTesterToolCall,
  shouldBlockUniversalToolAdmission,
  shouldBlockUntilRequiredSkillsLoaded,
} = await createJiti(import.meta.url).import(
  fileURLToPath(new URL("../../pi/extensions/required-skill-router/index.ts", import.meta.url)),
);

const skill = "contract-and-simplicity";
const path = `skills/${skill}/SKILL.md`;
const docRead = "mcp__demo__doc_read";
const mutators = ["edit", "write"];

test("non-native readers cannot discharge the skill gate, while native read unlocks mutators", async () => {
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
    assert.equal((await attempt(operation, { path: "src/app.ts" })).block, true);
    assert.equal((await attempt("codemode", { code: `return tools.${operation}({})` })).block, true);
  }
  await handlers.get("tool_result")({ toolName: "read", input: { path }, isError: false });
  for (const operation of mutators) {
    assert.equal(await attempt(operation, { path: "src/app.ts" }), undefined);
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
    ["read", { path: "crates/acme-core/src/core/cli.rs" }],
    ["grep", { path: "acme_service/mcp/service.py", pattern: "def " }],
    ["find", { path: ".", pattern: "*.py" }],
    ["ls", { path: "src" }],
    ["mcp__gateway__codegraph_explore", { query: "ServiceClient" }],
    ["mcp__codegraph__codegraph_explore", { query: "ServiceClient" }],
    ["codemode", { code: 'return await tools.mcp__codegraph__codegraph_explore({ query: "ServiceClient", projectPath: "/abs/repo" });' }],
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
  const sectionEvent = {
    messageType: "user",
    prompt: "[REQUIRES_SKILL: dse-closure] Verify CLI",
    systemPrompt: "Plain base prompt",
    systemPromptOptions: { sections: {} },
  };
  const turn = await handlers.get("before_agent_start")(sectionEvent, ctx);
  // Must write into structured systemPromptOptions.sections and return undefined so Pi never sets forceSystemPrompt (which strips larva_persona).
  assert.equal(turn, undefined);
  assert.ok(sectionEvent.systemPromptOptions.sections.required_skills_protocol?.includes("<required_skill_protocol>"));
  assert.equal(sectionEvent.systemPromptOptions.sections.required_skills_protocol?.includes("<!-- larva-spec: blind-tester@"), false);
  const blocked = await handlers.get("tool_call")({ toolName: "read", input: { path: "src/secret.ts" } }, ctx);
  assert.equal(blocked?.block, true);
  assert.match(blocked.reason, /blind-tester/);

  // Once the skill is read and a subsequent non-tagged turn runs, the protocol section is cleared cleanly.
  await handlers.get("tool_result")({ toolName: "read", input: { path: "skills/dse-closure/SKILL.md" }, isError: false });
  const followUpEvent = {
    messageType: "user",
    prompt: "Proceed without tags",
    systemPrompt: "Plain base prompt",
    systemPromptOptions: { sections: { ...sectionEvent.systemPromptOptions.sections } },
  };
  assert.equal(await handlers.get("before_agent_start")(followUpEvent, ctx), undefined);
  assert.equal("required_skills_protocol" in followUpEvent.systemPromptOptions.sections, false);
});

test("resolveLarvaActivePersonaId returns persona id for ready/reloading, null for activePersona:null/stopped, and undefined for initializing/no reply", () => {
  const emitWith = (runtimeState) => ({
    events: {
      emit(channel, payload) {
        if (channel === "larva:get-runtime-state:v1" && runtimeState !== undefined) {
          payload.reply(runtimeState);
        }
      },
    },
  });

  for (const readiness of ["ready", "reloading"]) {
    assert.equal(
      resolveLarvaActivePersonaId(emitWith({ schemaVersion: 1, readiness, activePersona: { id: "executor", specDigest: "sha256:111" } })),
      "executor",
    );
    assert.equal(
      resolveLarvaActivePersonaId(emitWith({ schemaVersion: 1, readiness, activePersona: null })),
      null,
    );
  }

  assert.equal(
    resolveLarvaActivePersonaId(emitWith({ schemaVersion: 1, readiness: "stopped", activePersona: { id: "blind-tester", specDigest: "sha256:222" } })),
    null,
  );
  assert.equal(
    resolveLarvaActivePersonaId(emitWith({ schemaVersion: 1, readiness: "initializing", activePersona: null })),
    undefined,
  );
  assert.equal(resolveLarvaActivePersonaId(emitWith(undefined)), undefined);
});

test("required-skill-router enforces blind-tester via runtime-state authority, falls back only on initializing/no reply, and respects persona transitions in tool_call", async () => {
  const blindPrompt = "Header\n<!-- larva-spec: blind-tester@sha256:0123456789abcdef -->\n# Blind Tester";

  // 1. ready + activePersona.id === "blind-tester" blocks even with plain prompt and no resolve-system-prompt responder
  {
    const handlers = new Map();
    router({
      on: (name, handler) => handlers.set(name, handler),
      registerCommand() {},
      events: {
        emit(channel, payload) {
          if (channel === "larva:get-runtime-state:v1") {
            payload.reply({ schemaVersion: 1, readiness: "ready", activePersona: { id: "blind-tester", specDigest: "sha256:abc" } });
          }
        },
      },
    });
    const ctx = { getSystemPrompt: () => "Plain base prompt", sessionManager: { getBranch: () => [] } };
    await handlers.get("before_agent_start")({ messageType: "user", prompt: "Check CLI", systemPrompt: "Plain base prompt" }, ctx);
    const blocked = await handlers.get("tool_call")({ toolName: "read", input: { path: "src/secret.ts" } }, ctx);
    assert.equal(blocked?.block, true);
    assert.match(blocked.reason, /blind-tester/);
  }

  // 2. ready + activePersona: null and stopped do NOT fall back to blind-tester prompt
  for (const snapshot of [
    { schemaVersion: 1, readiness: "ready", activePersona: null },
    { schemaVersion: 1, readiness: "stopped", activePersona: { id: "blind-tester", specDigest: "sha256:abc" } },
  ]) {
    const handlers = new Map();
    router({
      on: (name, handler) => handlers.set(name, handler),
      registerCommand() {},
      events: {
        emit(channel, payload) {
          if (channel === "larva:get-runtime-state:v1") payload.reply(snapshot);
          else if (channel === "larva:resolve-system-prompt:v1") payload.reply({ status: "ok", systemPrompt: blindPrompt });
        },
      },
    });
    const ctx = { getSystemPrompt: () => blindPrompt, sessionManager: { getBranch: () => [] } };
    await handlers.get("before_agent_start")({ messageType: "user", prompt: "Check CLI", systemPrompt: blindPrompt }, ctx);
    assert.equal(await handlers.get("tool_call")({ toolName: "read", input: { path: "src/secret.ts" } }, ctx), undefined);
  }

  // 3. initializing falls back to prompt and retains cached turn boolean while still initializing,
  //    but authoritative state transition before tool_call overrides cached blindTesterActive
  {
    let runtimeState = { schemaVersion: 1, readiness: "initializing", activePersona: null };
    const handlers = new Map();
    router({
      on: (name, handler) => handlers.set(name, handler),
      registerCommand() {},
      events: {
        emit(channel, payload) {
          if (channel === "larva:get-runtime-state:v1") payload.reply(runtimeState);
          else if (channel === "larva:resolve-system-prompt:v1") payload.reply({ status: "ok", systemPrompt: blindPrompt });
        },
      },
    });
    await handlers.get("before_agent_start")(
      { messageType: "user", prompt: "Check CLI", systemPrompt: "Plain" },
      { getSystemPrompt: () => "Plain", sessionManager: { getBranch: () => [] } },
    );
    // Still initializing without getSystemPrompt -> cached turn boolean blocks
    assert.equal((await handlers.get("tool_call")({ toolName: "read", input: { path: "src/secret.ts" } }, {}))?.block, true);

    // Transitions to ready with a different persona -> authoritative state overrides cached blindTesterActive
    runtimeState = { schemaVersion: 1, readiness: "ready", activePersona: { id: "executor", specDigest: "sha256:def" } };
    assert.equal(await handlers.get("tool_call")({ toolName: "read", input: { path: "src/secret.ts" } }, {}), undefined);

    // Transitions to stopped -> authoritative null overrides cached blindTesterActive
    runtimeState = { schemaVersion: 1, readiness: "stopped", activePersona: { id: "blind-tester", specDigest: "sha256:abc" } };
    assert.equal(await handlers.get("tool_call")({ toolName: "read", input: { path: "src/secret.ts" } }, {}), undefined);

    // Transitions to ready with blind-tester -> blocks even if before_agent_start was non-blind
    runtimeState = { schemaVersion: 1, readiness: "ready", activePersona: { id: "blind-tester", specDigest: "sha256:abc" } };
    assert.equal((await handlers.get("tool_call")({ toolName: "read", input: { path: "src/secret.ts" } }, {}))?.block, true);
  }
});

test("universal closed-world tool admission guards enforce absolute projectPath on codegraph_explore and reject only new patch-stamped test files", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "rsr-universal-guard-"));
  try {
    mkdirSync(join(dir, "tests"), { recursive: true });
    writeFileSync(join(dir, "tests", "test_wave1_closure.py"), "# existing tracked legacy file\n");

    const handlers = new Map();
    router({ on: (name, handler) => handlers.set(name, handler), registerCommand() {} });
    const ctx = { cwd: dir, getSystemPrompt: () => "Plain", sessionManager: { getBranch: () => [] } };
    const call = (toolName, input) => handlers.get("tool_call")({ toolName, input }, ctx);

    // 1. codegraph_explore requires explicit absolute projectPath
    assert.equal((await call("mcp__gateway__codegraph_explore", { query: "Foo" }))?.block, true);
    assert.equal((await call("codegraph_explore", { query: "Foo", projectPath: "relative/repo" }))?.block, true);
    assert.equal((await call("codemode", { code: 'return await tools.mcp__gateway__codegraph_explore({ query: "Foo" });' }))?.block, true);
    assert.equal(await call("mcp__gateway__codegraph_explore", { query: "Foo", projectPath: "/opt/workspace/repo" }), undefined);
    assert.equal(await call("codemode", { code: 'return await tools.mcp__gateway__codegraph_explore({ query: "Foo", projectPath: "/opt/workspace/repo" });' }), undefined);

    // 2. Brand-new patch/wave/gate-stamped grab-bag test files are blocked on write
    for (const bad of [
      "tests/test_wave25_closure.py",
      "tests/test_gate_remediation.py",
      "tests/test_r6_hardening.rs",
      "web/src/Stream.bugfix-regression.test.tsx",
      "tests/remediation_tests.ts",
    ]) {
      const res = await call("write", { path: bad, content: "x" });
      assert.equal(res?.block, true, `expected block for new grab-bag file ${bad}`);
    }
    assert.equal(
      (await call("codemode", { code: 'return await tools.write({ path: "tests/test_wave2_audit.py", content: "x" });' }))?.block,
      true,
    );

    // 3. Domain-named test files, existing tracked files, edit calls, and /tmp scratch are never blocked
    for (const ok of [
      "tests/test_audit_log.py",
      "tests/test_dse_closure.py",
      "tests/test_lexical_closure.rs",
      "tests/test_plan_mutation_admission.py",
      "tests/test_wave1_closure.py", // already exists on disk!
      "/tmp/test_wave99_closure.py",
    ]) {
      assert.equal(await call("write", { path: ok, content: "x" }), undefined, `expected allow for ${ok}`);
    }
    assert.equal(await call("edit", { path: "tests/test_wave25_closure.py", edits: [] }), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("extractRequiredSkills handles uppercase required_skills and blind-tester enforces /tmp src barrier and absolute test roots", () => {
  assert.deepEqual(
    extractRequiredSkills("required_skills: [DSE-CLOSURE, Contract-And-Simplicity]\n").map((s) => s.name),
    ["dse-closure", "contract-and-simplicity"],
  );
  assert.equal(isAllowedBlindTesterPath("/tmp/worktree/src/app.py", "read"), false);
  assert.equal(isAllowedBlindTesterPath("/tmp/worktree/src", "search"), false);
  assert.equal(isAllowedBlindTesterPath("tests/../lib/internal.py", "read"), false);
  assert.equal(isAllowedBlindTesterPath("/tmp/probe.py", "read"), true);
  assert.equal(isAllowedBlindTesterPath("/abs/worktree/tests", "search"), true);
  assert.equal(isAllowedBlindTesterPath("/abs/worktree/specs/helper.ts", "read"), true);

  // Codemode blind-tester & universal admission fail closed on omitted/relative paths
  assert.equal(
    shouldBlockBlindTesterToolCall("codemode", { code: 'return await tools.grep({ pattern: "secret" });' }).block,
    true,
  );
  assert.equal(
    shouldBlockUniversalToolAdmission("codemode", { code: 'return await tools.codegraph_explore({ query: "x", projectPath: "." });' }).block,
    true,
  );

  // Codemode tools.bash mutation gate: read-only literal allowed, mutating/dynamic/interpolated blocked until required skill loaded
  assert.equal(
    shouldBlockUntilRequiredSkillsLoaded("codemode", { code: 'await tools.bash({ command: "git status" })' }, ["dse-closure"], []).block,
    false,
  );
  assert.equal(
    shouldBlockUntilRequiredSkillsLoaded("codemode", { code: 'await tools.bash({ command: "git add -A" })' }, ["dse-closure"], []).block,
    true,
  );
  assert.equal(
    shouldBlockUntilRequiredSkillsLoaded("codemode", { code: "await tools.bash({ command: `${cmd}` })" }, ["dse-closure"], []).block,
    true,
  );
  assert.equal(
    shouldBlockUntilRequiredSkillsLoaded("codemode", { code: 'await tools.bash({ command: "rm -rf /tmp/foo" })' }, ["dse-closure"], []).block,
    true,
  );
  assert.equal(
    shouldBlockUntilRequiredSkillsLoaded("codemode", { code: "const cmd = x; await tools.bash({ command: cmd })" }, ["dse-closure"], []).block,
    true,
  );
  assert.equal(
    shouldBlockUntilRequiredSkillsLoaded("codemode", { code: 'await tools.bash({ command: "rm -rf /tmp/foo" })' }, ["dse-closure"], ["dse-closure"]).block,
    false,
  );

  // Read-only hyphenated git subcommands and stash inspection must NOT be false-blocked before skill load
  assert.equal(
    shouldBlockUntilRequiredSkillsLoaded(
      "bash",
      {
        command:
          "cd .vectl/worktrees/p71 && git status -sb && git merge-base --is-ancestor main HEAD && git merge-tree HEAD main && git commit-graph verify && git stash list && git stash show",
      },
      ["dse-closure"],
      [],
    ).block,
    false,
  );
  assert.equal(
    shouldBlockUntilRequiredSkillsLoaded("bash", { command: "git merge feature/x" }, ["dse-closure"], []).block,
    true,
  );
  assert.equal(
    shouldBlockUntilRequiredSkillsLoaded("bash", { command: "git stash push -m wip" }, ["dse-closure"], []).block,
    true,
  );
  assert.equal(
    shouldBlockUntilRequiredSkillsLoaded("bash", { command: "git stash" }, ["dse-closure"], []).block,
    true,
  );

  // Blind-tester: external /tmp black-box probe packages with nested src/ layout are allowed when disjoint from cwd,
  // while target worktree /tmp/worktree/src/**, parent repo from .vectl/worktrees, and ancestor /tmp searches remain blocked.
  assert.equal(
    shouldBlockBlindTesterToolCall(
      "read",
      { path: "/tmp/v029-bb-probes/blackbox/src/blackbox/catalog.py" },
      "/home/user/Projects/Utinni-Next/.vectl/worktrees/v029",
    ).block,
    false,
  );
  assert.equal(
    shouldBlockBlindTesterToolCall(
      "read",
      { path: "/tmp/v029-bb-probes/blackbox/src/blackbox/catalog.py" },
      "/tmp/worktree",
    ).block,
    false,
  );
  assert.equal(
    shouldBlockBlindTesterToolCall("read", { path: "/tmp/worktree/src/app.py" }, "/tmp/worktree").block,
    true,
  );
  assert.equal(
    shouldBlockBlindTesterToolCall(
      "read",
      { path: "/tmp/worktree/src/app.py" },
      "/tmp/worktree/.vectl/worktrees/step1",
    ).block,
    true,
  );
  assert.equal(
    shouldBlockBlindTesterToolCall("grep", { path: "/tmp", pattern: "secret" }, "/tmp/worktree").block,
    true,
  );

  // Public .pyi type stubs outside src/ are allowed; private src/**/_native.pyi remains blocked.
  assert.equal(
    shouldBlockBlindTesterToolCall(
      "read",
      { path: "engine/bindings/python/python/chrnx/__init__.pyi" },
      "/home/user/Projects/chrnx",
    ).block,
    false,
  );
  assert.equal(
    shouldBlockBlindTesterToolCall(
      "read",
      { path: "packages/utinni/src/utinni/_native.pyi" },
      "/home/user/Projects/Utinni-Next",
    ).block,
    true,
  );

  // Scoped grep/find globs restricted to concrete allowed anchors pass; wildcards that could descend into src/** fail.
  assert.equal(
    shouldBlockBlindTesterToolCall(
      "grep",
      { path: "engine/bindings/python", glob: "tests/*.py", pattern: "Cancellation" },
      "/home/user/Projects/chrnx",
    ).block,
    false,
  );
  assert.equal(
    shouldBlockBlindTesterToolCall(
      "grep",
      { path: ".", glob: "{README.md,docs/**/*.md,tests/**,plan.yaml}", pattern: "save_scenario" },
      "/home/user/Projects/RCATwin",
    ).block,
    false,
  );
  assert.equal(
    shouldBlockBlindTesterToolCall("find", { path: ".", pattern: "docs/**/*.md" }, "/home/user/Projects/RCATwin").block,
    false,
  );
  assert.equal(
    shouldBlockBlindTesterToolCall(
      "grep",
      { path: ".", glob: "{README.md,src/**}", pattern: "save_scenario" },
      "/home/user/Projects/RCATwin",
    ).block,
    true,
  );
  assert.equal(
    shouldBlockBlindTesterToolCall(
      "grep",
      { path: "engine/crates", glob: "**/tests/**", pattern: "Tickloom" },
      "/home/user/Projects/chrnx",
    ).block,
    true,
  );
  assert.equal(
    shouldBlockBlindTesterToolCall("grep", { path: ".", glob: "*.pyi", pattern: "class " }, "/home/user/Projects/Utinni-Next")
      .block,
    true,
  );
});
