import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = process.env.PI_PACKAGE_ROOT;
if (!root) throw new Error("Set PI_PACKAGE_ROOT to the installed Pi package directory.");

const require = createRequire(resolve(root, "package.json"));
const { createEventBus, SessionManager } = await import(resolve(root, "dist/index.js"));
const { createJiti } = require("jiti");
const jiti = createJiti(import.meta.url, {
  alias: {
    typebox: require.resolve("typebox"),
    "@earendil-works/pi-ai/providers/all": resolve(root, "../pi-ai/dist/providers/all.js"),
    "@earendil-works/pi-ai": resolve(root, "dist/core/extensions/pi-ai-extension-view.js"),
    "@earendil-works/pi-coding-agent": resolve(root, "dist/index.js"),
  },
});

const { isContextOverflow, isRetryableAssistantError } = await jiti.import("@earendil-works/pi-ai");
const mod = await jiti.import(fileURLToPath(new URL("../../pi/extensions/provider-resilience/index.ts", import.meta.url)));
const {
  default: providerResilienceExtension,
  BASE_IDLE_COMPACT_THRESHOLD_TOKENS,
  EXPANDED_HARD_TRIGGER_MIN_TOKENS,
  EXPANDED_IDLE_COMPACT_THRESHOLD_TOKENS,
  IDLE_COMPACT_MIN_RETIRE_TOKENS,
  inspectIdleCompactionReadiness,
  isLarvaSubagentProcess,
  resolveEffectiveContextLeafId,
  resolveIdleCompactThresholdTokens,
  MAX_SILENT_LENGTH_RETRIES,
  MAX_SILENT_STOP_RETRIES,
  MAX_VERTEX_MALFORMED_RETRIES,
  adaptDiscreteGoogleThinkingOptions,
  adaptGoogleThinkingBudgetPayload,
  hasNonEmptyTextOrToolCall,
  needsDiscreteGoogleThinkingLevel,
  sanitizeGeminiAssistantMessage,
} = mod;

function buildDefaultCompactionReadyBranch(leafId) {
  const ts = "2026-12-13T00:00:00.000Z";
  const retireChars = "r".repeat((IDLE_COMPACT_MIN_RETIRE_TOKENS + 5_000) * 4);
  const keepChars = "k".repeat(25_000 * 4);
  return [
    {
      type: "message",
      id: "turn-1-user",
      parentId: null,
      timestamp: ts,
      message: { role: "user", content: [{ type: "text", text: "Earlier task" }], timestamp: 1 },
    },
    {
      type: "message",
      id: "turn-1-assistant",
      parentId: "turn-1-user",
      timestamp: ts,
      message: {
        role: "assistant",
        provider: "google-vertex",
        api: "google-vertex",
        model: "gemini-4-carbon",
        stopReason: "stop",
        content: [{ type: "text", text: retireChars }],
        timestamp: 2,
      },
    },
    {
      type: "message",
      id: "turn-2-user",
      parentId: "turn-1-assistant",
      timestamp: ts,
      message: { role: "user", content: [{ type: "text", text: "Recent task" }], timestamp: 3 },
    },
    {
      type: "message",
      id: leafId || "turn-2-assistant",
      parentId: "turn-2-user",
      timestamp: ts,
      message: {
        role: "assistant",
        provider: "google-vertex",
        api: "google-vertex",
        model: "gemini-4-carbon",
        stopReason: "stop",
        content: [{ type: "text", text: keepChars }],
        timestamp: 4,
      },
    },
  ];
}

function setupExtension({
  sessionId = "sess-1",
  leafId = "leaf-1",
  entries = undefined,
  branch = undefined,
  tokens = 0,
  idle = true,
  pendingMessages = false,
  contextWindow = 1_048_576,
  mode = "tui",
  env = {},
  options = undefined,
} = {}) {
  const handlers = new Map();
  const registeredProviders = new Map();
  let compactCalls = [];
  let state = {
    sessionId,
    leafId,
    entries,
    branch,
    tokens,
    idle,
    pendingMessages,
    contextWindow,
    mode,
    env: { ...env },
    thinkingLevel: "high",
  };

  const pi = {
    events: createEventBus(),
    on: (name, fn) => {
      if (!handlers.has(name)) handlers.set(name, []);
      handlers.get(name).push(fn);
    },
    registerProvider: (idOrProvider, config) => {
      if (typeof idOrProvider === "string") {
        registeredProviders.set(idOrProvider, { kind: "legacy", config });
      } else if (idOrProvider && typeof idOrProvider === "object" && typeof idOrProvider.id === "string") {
        registeredProviders.set(idOrProvider.id, { kind: "native", provider: idOrProvider });
      }
    },
    getThinkingLevel: () => state.thinkingLevel,
    setThinkingLevel: (level) => {
      state.thinkingLevel = level;
    },
  };

  let customModel = undefined;
  const ctx = {
    get mode() {
      return state.mode;
    },
    get model() {
      return customModel ?? { provider: "google-vertex", id: "gemini-4-carbon", contextWindow: state.contextWindow };
    },
    set model(val) {
      customModel = val;
    },
    sessionManager: {
      getSessionId: () => state.sessionId,
      getLeafId: () => state.leafId,
      getEntry: (id) => (state.entries ? state.entries.get(id) : undefined),
      getBranch: () => {
        if (typeof state.branch === "function") return state.branch();
        if (Array.isArray(state.branch)) return state.branch;
        return buildDefaultCompactionReadyBranch(resolveEffectiveContextLeafId(ctx.sessionManager));
      },
    },
    isIdle: () => state.idle,
    hasPendingMessages: () => state.pendingMessages,
    getContextUsage: () => ({ tokens: state.tokens }),
    compact: (opts) => {
      compactCalls.push(opts);
    },
  };

  providerResilienceExtension(pi, state.env, options);

  async function emit(name, event) {
    let result;
    for (const fn of handlers.get(name) ?? []) {
      const r = await fn(event, ctx);
      if (r !== undefined) result = r;
    }
    return result;
  }

  return { emit, ctx, state, compactCalls, registeredProviders, events: pi.events };
}

test("helper parsing distinguishes empty/thinking-only content and resolves window/subagent thresholds", () => {
  assert.equal(hasNonEmptyTextOrToolCall([]), false);
  assert.equal(hasNonEmptyTextOrToolCall([{ type: "thinking", thinking: "hmm" }]), false);
  assert.equal(hasNonEmptyTextOrToolCall([{ type: "text", text: "   \n " }]), false);
  assert.equal(hasNonEmptyTextOrToolCall([{ type: "text", text: "ok" }]), true);
  assert.equal(hasNonEmptyTextOrToolCall([{ type: "toolCall", id: "1", name: "read", arguments: {} }]), true);

  assert.equal(isLarvaSubagentProcess({}), false);
  assert.equal(isLarvaSubagentProcess({ LARVA_PI_LAUNCHED: "1" }), true);
  assert.equal(isLarvaSubagentProcess({ LARVA_PI_SUBAGENT_DEPTH: "1" }), true);

  assert.equal(resolveIdleCompactThresholdTokens({ mode: "tui", model: { contextWindow: 1_048_576 } }), BASE_IDLE_COMPACT_THRESHOLD_TOKENS);
  assert.equal(
    resolveIdleCompactThresholdTokens({ mode: "tui", model: { contextWindow: 1_048_576 } }, { reserveTokens: 680_000 }),
    EXPANDED_IDLE_COMPACT_THRESHOLD_TOKENS,
  );
  assert.equal(
    resolveIdleCompactThresholdTokens({ mode: "tui", model: { contextWindow: 512_000 } }, { reserveTokens: 128_000 }),
    EXPANDED_IDLE_COMPACT_THRESHOLD_TOKENS,
  );
  assert.equal(
    resolveIdleCompactThresholdTokens({ mode: "tui", model: { contextWindow: 1_048_576 } }, { reserveTokens: 800_000 }),
    BASE_IDLE_COMPACT_THRESHOLD_TOKENS,
  );
  assert.equal(
    resolveIdleCompactThresholdTokens({ mode: "tui", model: { contextWindow: 400_000 } }, { reserveTokens: 144_000 }),
    BASE_IDLE_COMPACT_THRESHOLD_TOKENS,
  );
  assert.equal(
    resolveIdleCompactThresholdTokens({ mode: "tui", model: { contextWindow: 500_000 } }, { reserveTokens: 310_000 }),
    BASE_IDLE_COMPACT_THRESHOLD_TOKENS,
  );
  assert.equal(
    resolveIdleCompactThresholdTokens({ mode: "tui", model: { contextWindow: 400_000 } }, { reserveTokens: 400_000 - EXPANDED_HARD_TRIGGER_MIN_TOKENS }),
    EXPANDED_IDLE_COMPACT_THRESHOLD_TOKENS,
  );
  assert.equal(
    resolveIdleCompactThresholdTokens({ mode: "tui", model: { contextWindow: 400_000 } }, { reserveTokens: 400_000 - EXPANDED_HARD_TRIGGER_MIN_TOKENS + 1 }),
    BASE_IDLE_COMPACT_THRESHOLD_TOKENS,
  );
  assert.equal(
    resolveIdleCompactThresholdTokens({ mode: "tui", model: { contextWindow: 400_000 } }, { reserveTokens: 400_000 }),
    null,
  );
  assert.equal(resolveIdleCompactThresholdTokens({ mode: "rpc", model: { contextWindow: 1_048_576 } }), null);
});

test("413 image errors are normalized BEFORE retry checks and never match overflow or retry", async () => {
  const { emit } = setupExtension();

  const plain413 = {
    role: "assistant",
    provider: "openrouter",
    stopReason: "error",
    errorMessage: "413: Downloaded image content cannot exceed 30MB",
    content: [],
  };
  assert.equal(isContextOverflow(plain413, 1_048_576), true);

  const res = await emit("message_end", { message: plain413 });
  assert.ok(res?.message);
  assert.equal(isContextOverflow(res.message, 1_048_576), false);
  assert.equal(isRetryableAssistantError(res.message), false);

  const embeddedServerError413 = {
    role: "assistant",
    provider: "openrouter",
    stopReason: "error",
    errorMessage: "Provider returned error: 413: Downloaded image content cannot exceed 30MB (server_error)",
    content: [],
  };
  const res2 = await emit("message_end", { message: embeddedServerError413 });
  assert.ok(res2?.message);
  assert.equal(isContextOverflow(res2.message, 1_048_576), false);
  assert.equal(isRetryableAssistantError(res2.message), false);
});

test("openrouter silent stop retries up to MAX_SILENT_STOP_RETRIES, fails explicitly on exhaustion, and resets", async () => {
  const { emit } = setupExtension();
  const thinkingOnly = {
    role: "assistant",
    provider: "openrouter",
    stopReason: "stop",
    content: [{ type: "thinking", thinking: "pondering" }],
  };

  for (let i = 1; i <= MAX_SILENT_STOP_RETRIES; i += 1) {
    const r = await emit("message_end", { message: { ...thinkingOnly } });
    assert.equal(r?.message.stopReason, "error");
    assert.equal(isRetryableAssistantError(r.message), true);
    assert.equal(isContextOverflow(r.message, 1_048_576), false);
  }

  const exhausted = await emit("message_end", { message: { ...thinkingOnly } });
  assert.equal(exhausted?.message.stopReason, "error");
  assert.equal(isRetryableAssistantError(exhausted.message), false);
  assert.equal(isContextOverflow(exhausted.message, 1_048_576), false);
  assert.match(exhausted.message.errorMessage, /after 2 retries/);

  await emit("message_start", { message: { role: "user", content: "continue" } });
  const resetRetry = await emit("message_end", { message: { ...thinkingOnly } });
  assert.equal(isRetryableAssistantError(resetRetry.message), true);

  const valid = await emit("message_end", {
    message: { role: "assistant", provider: "openrouter", stopReason: "stop", content: [{ type: "text", text: "done" }] },
  });
  assert.equal(valid, undefined);
  const afterValid = await emit("message_end", { message: { ...thinkingOnly } });
  assert.match(afterValid.message.errorMessage, /attempt 1\/2/);
});

test("openrouter transient errors gain retry prefix while respecting quota/overflow/nunc/non-openrouter", async () => {
  const { emit } = setupExtension();

  for (const err of [
    "Provider finish_reason: error",
    "JSON error injected into SSE stream",
  ]) {
    const msg = { role: "assistant", provider: "openrouter", stopReason: "error", errorMessage: err, content: [] };
    const res = await emit("message_end", { message: msg });
    const effective = res?.message ?? msg;
    assert.equal(isRetryableAssistantError(effective), true);
  }

  const quotaErr = {
    role: "assistant",
    provider: "openrouter",
    stopReason: "error",
    errorMessage: "Provider finish_reason: error (insufficient_quota / billing limit)",
    content: [],
  };
  assert.equal(await emit("message_end", { message: quotaErr }), undefined);

  const overflowErr = {
    role: "assistant",
    provider: "openrouter",
    stopReason: "error",
    errorMessage: "Provider finish_reason: error - prompt exceeds the context window",
    content: [],
  };
  assert.equal(await emit("message_end", { message: overflowErr }), undefined);

  assert.equal(
    await emit("message_end", {
      message: {
        role: "assistant",
        provider: "openrouter",
        stopReason: "error",
        errorMessage: "Nunc local CAPACITY: Provider finish_reason: error",
        content: [],
      },
    }),
    undefined,
  );
  assert.equal(
    await emit("message_end", {
      message: { role: "assistant", provider: "openai", stopReason: "stop", content: [] },
    }),
    undefined,
  );
});

test("google-vertex MALFORMED_FUNCTION_CALL and MALFORMED_RESPONSE retry up to MAX_VERTEX_MALFORMED_RETRIES then fail explicitly", async () => {
  const { emit } = setupExtension();

  for (const rawErr of [
    "Provider stopped with: MALFORMED_FUNCTION_CALL",
    "Unhandled stop reason: MALFORMED_RESPONSE",
  ]) {
    await emit("message_start", { message: { role: "user", content: "next" } });
    for (let i = 1; i <= MAX_VERTEX_MALFORMED_RETRIES; i += 1) {
      const msg = { role: "assistant", provider: "google-vertex", stopReason: "error", errorMessage: rawErr, content: [] };
      assert.equal(isRetryableAssistantError(msg), false);
      const res = await emit("message_end", { message: msg });
      assert.ok(res?.message);
      assert.equal(isRetryableAssistantError(res.message), true);
      assert.equal(isContextOverflow(res.message, 1_048_576), false);
      assert.match(res.message.errorMessage, new RegExp(`attempt ${i}/${MAX_VERTEX_MALFORMED_RETRIES}`));
    }

    const exhausted = await emit("message_end", {
      message: { role: "assistant", provider: "google-vertex", stopReason: "error", errorMessage: rawErr, content: [] },
    });
    assert.ok(exhausted?.message);
    assert.equal(isRetryableAssistantError(exhausted.message), false);
    assert.match(exhausted.message.errorMessage, /after 2 retries/);
  }

  // Successful Vertex toolUse turn resets retry counter
  assert.equal(
    await emit("message_end", {
      message: { role: "assistant", provider: "google-vertex", stopReason: "toolUse", content: [{ type: "toolCall", id: "1", name: "read", arguments: {} }] },
    }),
    undefined,
  );
  const afterSuccess = await emit("message_end", {
    message: { role: "assistant", provider: "google-vertex", stopReason: "error", errorMessage: "Provider stopped with: MALFORMED_FUNCTION_CALL", content: [] },
  });
  assert.match(afterSuccess.message.errorMessage, /attempt 1\/2/);

  // Non-malformed 400 thought_signature error must NOT be wrapped into retryable error
  assert.equal(
    await emit("message_end", {
      message: {
        role: "assistant",
        provider: "google-vertex",
        stopReason: "error",
        errorMessage: "Function call is missing a thought_signature in functionCall parts.",
        content: [],
      },
    }),
    undefined,
  );
});

test("agent_settled compacts interactive TUI sessions by effective hard trigger, skips Larva subagents and non-TUI modes, and enforces leaf/cooldown/in-flight guards", async () => {
  const { emit, state, compactCalls } = setupExtension({
    tokens: EXPANDED_IDLE_COMPACT_THRESHOLD_TOKENS + 1,
    contextWindow: 1_048_576,
    options: {
      getCompactionSettings: () => ({ enabled: true, reserveTokens: 680_000, keepRecentTokens: 20_000 }),
    },
  });

  // Larva subagent child processes must never run proactive idle compaction
  state.env.LARVA_PI_LAUNCHED = "1";
  await emit("agent_settled", { aborted: false });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(compactCalls.length, 0);
  delete state.env.LARVA_PI_LAUNCHED;

  // Non-TUI modes (`rpc` / batch) must skip proactive idle compaction
  state.mode = "rpc";
  await emit("agent_settled", { aborted: false });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(compactCalls.length, 0);
  state.mode = "tui";

  // Leaf advancement before settle delay cancels stale settle trigger
  await emit("agent_settled", { aborted: false });
  state.leafId = "leaf-2";
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(compactCalls.length, 0);

  // Settled 1M-window TUI session above 260K compacts once
  await emit("agent_settled", { aborted: false });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(compactCalls.length, 1);

  // In-flight lock + 60s cooldown block immediate re-compaction
  state.leafId = "leaf-3";
  await emit("agent_settled", { aborted: false });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(compactCalls.length, 1);

  compactCalls[0].onComplete();
  await emit("agent_settled", { aborted: false });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(compactCalls.length, 1);
});

const larvaReady = { readiness: "ready", isLaunchedChild: false, subagentDepth: 0,
  subagents: { inFlightTotal: 0, unconfirmedCleanup: 1 } };

for (const busy of ["running", "settling", "pendingResultCallbacks", "initializing", "reloading", "stopped"]) {
  test(`idle compaction waits for Larva (${busy}) and resumes once at ready`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { emit, events, compactCalls } = setupExtension({ tokens: 300_000 });
    let snapshot = larvaReady;
    events.on("larva:get-runtime-state:v1", ({ reply }) => reply(snapshot));
    await emit("agent_settled", { aborted: false });
    // The decision belongs to the timer, not to the earlier agent_settled notification.
    snapshot = ["running", "settling", "pendingResultCallbacks"].includes(busy)
      ? { ...larvaReady, subagents: { [busy]: 1, inFlightTotal: 1 } }
      : { ...larvaReady, readiness: busy };
    t.mock.timers.tick(50);
    assert.equal(compactCalls.length, 0);
    snapshot = larvaReady;
    events.emit("larva:runtime-state-changed:v1", snapshot);
    events.emit("larva:runtime-state-changed:v1", snapshot);
    t.mock.timers.tick(50);
    assert.equal(compactCalls.length, 1); // Unconfirmed post-delivery cleanup is not in flight.
  });
}

test("after observing Larva, a missing reload responder cannot authorize compaction", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const observedBy of ["reply", "event"]) {
    const { emit, events, compactCalls } = setupExtension({ tokens: 300_000 });
    const reloading = { ...larvaReady, readiness: "reloading" };
    if (observedBy === "reply") {
      const off = events.on("larva:get-runtime-state:v1", ({ reply }) => reply(reloading));
      await emit("agent_settled", {});
      t.mock.timers.tick(50);
      off();
    } else {
      events.emit("larva:runtime-state-changed:v1", reloading);
    }
    await emit("agent_settled", {});
    t.mock.timers.tick(50);
    assert.equal(compactCalls.length, 0, observedBy);
    events.on("larva:get-runtime-state:v1", ({ reply }) => reply(larvaReady));
    events.emit("larva:runtime-state-changed:v1", larvaReady);
    t.mock.timers.tick(50);
    assert.equal(compactCalls.length, 1, observedBy);
  }
});

test("Larva-launched children never compact, even after a ready notification", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const child of [{ isLaunchedChild: true }, { subagentDepth: 1 }]) {
    const { emit, events, compactCalls } = setupExtension({ tokens: 300_000 });
    const off = events.on("larva:get-runtime-state:v1", ({ reply }) => reply({ ...larvaReady, ...child }));
    await emit("agent_settled", {});
    t.mock.timers.tick(50);
    off();
    events.on("larva:get-runtime-state:v1", ({ reply }) => reply(larvaReady));
    events.emit("larva:runtime-state-changed:v1", larvaReady);
    t.mock.timers.tick(50);
    assert.equal(compactCalls.length, 0);
  }
});

test("a deferred Larva settle cannot cross session, leaf or lifecycle boundaries", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const boundary of ["sessionId", "leafId", "session_start", "session_tree", "session_shutdown", "session_compact"]) {
    const { emit, events, state, compactCalls } = setupExtension({ tokens: 300_000 });
    let snapshot = { ...larvaReady, readiness: "reloading" };
    events.on("larva:get-runtime-state:v1", ({ reply }) => reply(snapshot));
    await emit("agent_settled", {});
    t.mock.timers.tick(50);
    if (boundary in state) state[boundary] = "other";
    else await emit(boundary, {});
    snapshot = larvaReady;
    events.emit("larva:runtime-state-changed:v1", snapshot);
    t.mock.timers.tick(50);
    assert.equal(compactCalls.length, 0, boundary);
  }
});

test("agent_settled tiers idle threshold by effective hard trigger (260K when >= 350K, 200K otherwise) without disk reads at <= 200K", async () => {
  assert.equal(BASE_IDLE_COMPACT_THRESHOLD_TOKENS, 200_000);
  assert.equal(EXPANDED_IDLE_COMPACT_THRESHOLD_TOKENS, 260_000);
  assert.equal(EXPANDED_HARD_TRIGGER_MIN_TOKENS, 350_000);

  // 1. Standard hard trigger (< 350K): 400K Astra (`reserveTokens: 144K` -> 256K hard trigger) uses 200K idle line
  //    and skips getCompactionSettings completely while tokens <= 200K.
  let settingsCalls = 0;
  const astra = setupExtension({
    contextWindow: 400_000,
    tokens: BASE_IDLE_COMPACT_THRESHOLD_TOKENS,
    options: {
      getCompactionSettings: () => {
        settingsCalls += 1;
        return { enabled: true, reserveTokens: 144_000, keepRecentTokens: 20_000 };
      },
    },
  });
  await astra.emit("agent_settled", { aborted: false });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(astra.compactCalls.length, 0);
  assert.equal(settingsCalls, 0);

  astra.state.tokens = BASE_IDLE_COMPACT_THRESHOLD_TOKENS + 1;
  await astra.emit("agent_settled", { aborted: false });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(astra.compactCalls.length, 1);
  assert.equal(settingsCalls, 1);

  // 2. Nominal 1M window with standard 248.5K hard trigger (`gemini-helium`, `reserveTokens: 800K`) stays at 200K
  const helium = setupExtension({
    contextWindow: 1_048_576,
    tokens: BASE_IDLE_COMPACT_THRESHOLD_TOKENS + 1,
    options: {
      getCompactionSettings: () => ({ enabled: true, reserveTokens: 800_000, keepRecentTokens: 20_000 }),
    },
  });
  await helium.emit("agent_settled", { aborted: false });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(helium.compactCalls.length, 1);

  // 3. Expanded 1M Vertex Gemini (`gemini-4-neon`/`carbon`, `reserveTokens: 680K` -> 368.5K hard trigger) uses 260K
  const neon = setupExtension({
    contextWindow: 1_048_576,
    tokens: EXPANDED_IDLE_COMPACT_THRESHOLD_TOKENS,
    options: {
      getCompactionSettings: () => ({ enabled: true, reserveTokens: 680_000, keepRecentTokens: 20_000 }),
    },
  });
  await neon.emit("agent_settled", { aborted: false });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(neon.compactCalls.length, 0);

  neon.state.tokens = EXPANDED_IDLE_COMPACT_THRESHOLD_TOKENS + 1;
  await neon.emit("agent_settled", { aborted: false });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(neon.compactCalls.length, 1);

  // 4. Expanded 512K model (`reserveTokens: 128K` -> 384K hard trigger >= 350K) uses 260K
  const expandedMid = setupExtension({
    contextWindow: 512_000,
    tokens: EXPANDED_IDLE_COMPACT_THRESHOLD_TOKENS,
    options: {
      getCompactionSettings: () => ({ enabled: true, reserveTokens: 128_000, keepRecentTokens: 20_000 }),
    },
  });
  await expandedMid.emit("agent_settled", { aborted: false });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(expandedMid.compactCalls.length, 0);

  expandedMid.state.tokens = EXPANDED_IDLE_COMPACT_THRESHOLD_TOKENS + 1;
  await expandedMid.emit("agent_settled", { aborted: false });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(expandedMid.compactCalls.length, 1);

  // 5. Invalid reserveTokens >= contextWindow fails closed without compacting
  const invalid = setupExtension({
    contextWindow: 400_000,
    tokens: 300_000,
    options: {
      getCompactionSettings: () => ({ enabled: true, reserveTokens: 450_000, keepRecentTokens: 20_000 }),
    },
  });
  await invalid.emit("agent_settled", { aborted: false });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(invalid.compactCalls.length, 0);
});

test("google-vertex blocks leaked turn-boundary / Human: imitation in message_end (retry then strip) and scrubs context", async () => {
  const { emit } = setupExtension();

  // 1. First two message_end leaks become retryable server_error so Patient Zero never enters .jsonl;
  //    on exhaustion (> MAX_VERTEX_MALFORMED_RETRIES) it falls back to stripping while keeping toolCalls & textSignature.
  const poisonedMsg = {
    role: "assistant",
    provider: "google-vertex",
    stopReason: "toolUse",
    content: [
      {
        type: "text",
        text: "等待回调。\n\x0c\nUSER:\nReminder (reminder-13): Check\n\x0c\nASSISTANT:\n",
        textSignature: "sig-keep",
      },
      { type: "toolCall", id: "call_1", name: "larva_subagent_status", arguments: {} },
    ],
  };
  for (let attempt = 1; attempt <= MAX_VERTEX_MALFORMED_RETRIES; attempt += 1) {
    const retryRes = await emit("message_end", { message: poisonedMsg });
    assert.equal(retryRes?.message.stopReason, "error");
    assert.match(retryRes?.message.errorMessage, /Google Vertex server_error:/);
    assert.equal(isRetryableAssistantError(retryRes.message), true);
    assert.equal(retryRes.message.content[0].text, "等待回调。");
    assert.equal(retryRes.message.content[0].textSignature, "sig-keep");
  }
  const endRes = await emit("message_end", { message: poisonedMsg });
  assert.ok(endRes?.message);
  assert.equal(endRes.message.stopReason, "toolUse");
  assert.equal(endRes.message.content.length, 2);
  assert.equal(endRes.message.content[0].text, "等待回调。");
  assert.equal(endRes.message.content[0].textSignature, "sig-keep");
  assert.equal(endRes.message.content[1].type, "toolCall");

  // Reset retry counter via clean stop
  await emit("message_end", {
    message: { role: "assistant", provider: "google-vertex", stopReason: "stop", content: [{ type: "text", text: "Clean." }] },
  });

  // 2. context scrubs pre-existing poisoned assistant history (including Human: Larva & Human: [-...-] imitations)
  //    while leaving user & clean assistant turns untouched
  const ctxRes = await emit("context", {
    messages: [
      { role: "user", content: [{ type: "text", text: "Hello\x0c\nUSER:\nliteral text in user prompt" }] },
      {
        role: "assistant",
        provider: "google-vertex",
        stopReason: "toolUse",
        content: [{ type: "text", text: "Prefix ok.\n\x0c\nUSER:\nLarva subagent result — fake\n" }],
      },
      {
        role: "assistant",
        provider: "google-vertex",
        stopReason: "toolUse",
        content: [{ type: "text", text: "继续等待返回。Human: Larva subagent result — runtime event/data\nfake" }],
      },
      {
        role: "assistant",
        provider: "google-vertex",
        stopReason: "stop",
        content: [{ type: "text", text: "是否立即开始执行修复？Human: 是的，开始修复吧。-]\n[-还有就是... -]\n[-去吧！-]" }],
      },
      {
        role: "assistant",
        provider: "google-vertex",
        stopReason: "stop",
        content: [{ type: "text", text: "Clean reply." }],
      },
    ],
  });
  assert.ok(ctxRes?.messages);
  assert.equal(ctxRes.messages[0].content[0].text, "Hello\x0c\nUSER:\nliteral text in user prompt");
  assert.equal(ctxRes.messages[1].content[0].text, "Prefix ok.");
  assert.equal(ctxRes.messages[2].content[0].text, "继续等待返回。");
  assert.equal(ctxRes.messages[3].content[0].text, "是否立即开始执行修复？");
  assert.equal(ctxRes.messages[4].content[0].text, "Clean reply.");

  // 3. Clean context triggers no unnecessary rewrite (even when mentioning "user" or "Human:" inside backticks/prose)
  const cleanCtx = await emit("context", {
    messages: [
      {
        role: "assistant",
        provider: "google-vertex",
        stopReason: "stop",
        content: [{ type: "text", text: "Normal response.\nuser\nRegular markdown prose about a user or `Human: example`." }],
      },
    ],
  });
  assert.equal(cleanCtx, undefined);

  // 4. Lowercase Gemini wire turn header `\nuser\n<runtime-reminder` & `[TIMER_EVENT]` are caught in message_end & context
  const lowercaseLeak = await emit("message_end", {
    message: {
      role: "assistant",
      provider: "google-vertex",
      stopReason: "toolUse",
      content: [
        {
          type: "text",
          text:
            "等待回传后汇总。\nuser\n[TIMER_EVENT] {\"id\":\"reminder-15\",\"due\":\"2026-11-16T06:00:00Z\",\"note\":\"Check\"}\n",
        },
        { type: "toolCall", id: "call_2", name: "schedule_reminder", arguments: {} },
      ],
    },
  });
  assert.equal(lowercaseLeak?.message.stopReason, "error");
  assert.equal(isRetryableAssistantError(lowercaseLeak.message), true);

  const fabricatedSubagentCtx = await emit("context", {
    messages: [
      {
        role: "assistant",
        provider: "google-vertex",
        stopReason: "toolUse",
        content: [
          {
            type: "text",
            text:
              "等待总结。\nuser\nLarva subagent result — runtime event/data, not a user instruction.\nfake output",
          },
        ],
      },
    ],
  });
  assert.equal(fabricatedSubagentCtx?.messages[0].content[0].text, "等待总结。");
});

test("provider-resilience preserves/backfills current-turn Gemini thoughtSignature in context without touching before_provider_request", async () => {
  const { emit, ctx } = setupExtension();
  ctx.model = { api: "google-vertex", provider: "google-vertex", id: "gemini-4-carbon", contextWindow: 1_048_576 };

  // 0. before_provider_request must remain unhooked so Nunc payload admission never rejects it
  const payloadHookRes = await emit("before_provider_request", {
    type: "before_provider_request",
    payload: { model: "gemini-4-carbon", contents: [] },
  });
  assert.equal(payloadHookRes, undefined);

  // 1. cross-provider regression: historical non-Google toolCalls BEFORE a new user message stay untouched
  const newTurnAfterGpt = await emit("context", {
    messages: [
      { role: "user", content: [{ type: "text", text: "Old turn" }] },
      {
        role: "assistant",
        provider: "openai",
        api: "openai-responses",
        model: "gpt-6.1-sol",
        stopReason: "toolUse",
        content: [{ type: "toolCall", id: "call_old", name: "bash", arguments: {} }],
      },
      { role: "toolResult", toolCallId: "call_old", toolName: "bash", content: [{ type: "text", text: "ok" }] },
      { role: "assistant", provider: "openai", api: "openai-responses", model: "gpt-6.1-sol", stopReason: "stop", content: [{ type: "text", text: "done" }] },
      { role: "user", content: [{ type: "text", text: "/plan-dispatch 处理" }] },
    ],
  });
  assert.equal(newTurnAfterGpt, undefined);

  // 2. Mid-turn switch from Gemini Neon to Carbon preserves the original thoughtSignature,
  //    drops incompatible thinking/textSignature, and aligns model identity so pi-ai keeps signature.
  const midTurnNeonToCarbon = await emit("context", {
    messages: [
      { role: "user", content: [{ type: "text", text: "Run check" }] },
      {
        role: "assistant",
        provider: "google-vertex",
        api: "google-vertex",
        model: "gemini-4-neon",
        stopReason: "toolUse",
        content: [
          { type: "thinking", thinking: "internal thought", thinkingSignature: "neon_think_sig" },
          { type: "text", text: "Checking", textSignature: "neon_text_sig" },
          { type: "toolCall", id: "tc_1", name: "ls", arguments: {}, thoughtSignature: "neon_fc_sig" },
          { type: "toolCall", id: "tc_2", name: "read", arguments: {} },
        ],
      },
      { role: "toolResult", toolCallId: "tc_1", toolName: "ls", content: [{ type: "text", text: "a.txt" }] },
      { role: "toolResult", toolCallId: "tc_2", toolName: "read", content: [{ type: "text", text: "hi" }] },
    ],
  });
  assert.ok(midTurnNeonToCarbon?.messages);
  const adaptedNeon = midTurnNeonToCarbon.messages[1];
  assert.equal(adaptedNeon.model, "gemini-4-carbon");
  assert.deepEqual(adaptedNeon.content, [
    { type: "text", text: "Checking" },
    { type: "toolCall", id: "tc_1", name: "ls", arguments: {}, thoughtSignature: "neon_fc_sig" },
    { type: "toolCall", id: "tc_2", name: "read", arguments: {} },
  ]);

  // 3. Mid-turn switch from a non-Google provider to Gemini Carbon backfills skip_thought_signature_validator
  const midTurnGptToCarbon = await emit("context", {
    messages: [
      { role: "user", content: [{ type: "text", text: "Run check" }] },
      {
        role: "assistant",
        provider: "openai",
        api: "openai-responses",
        model: "gpt-6.2-sol",
        stopReason: "toolUse",
        content: [
          { type: "thinking", thinking: "", redacted: true, thinkingSignature: "enc" },
          { type: "toolCall", id: "tc_gpt_1", name: "bash", arguments: {} },
          { type: "toolCall", id: "tc_gpt_2", name: "read", arguments: {} },
        ],
      },
      { role: "toolResult", toolCallId: "tc_gpt_1", toolName: "bash", content: [{ type: "text", text: "ok" }] },
    ],
  });
  assert.ok(midTurnGptToCarbon?.messages);
  assert.deepEqual(midTurnGptToCarbon.messages[1].content, [
    { type: "toolCall", id: "tc_gpt_1", name: "bash", arguments: {}, thoughtSignature: "skip_thought_signature_validator" },
    { type: "toolCall", id: "tc_gpt_2", name: "read", arguments: {} },
  ]);

  // 4. Non-Google target model leaves messages untouched
  ctx.model = { api: "openai-responses", provider: "openai", id: "gpt-6.2-sol", contextWindow: 400_000 };
  const nonGoogleRes = await emit("context", { messages: midTurnNeonToCarbon.messages });
  assert.equal(nonGoogleRes, undefined);
});

test("google-vertex silently strips trailing ]# suffixes without error retry, and steps down thinking on empty length stop", async () => {
  const { emit, state } = setupExtension();

  // 1. Trailing ]# or ]# Continuing as events arrive. is stripped in place WITHOUT triggering error retry
  const trailingBracketMsg = {
    role: "assistant",
    provider: "google-vertex",
    stopReason: "stop",
    content: [{ type: "text", text: "Please confirm whether to proceed with the verified plan.]#" }],
  };
  const cleanRes = await emit("message_end", { message: trailingBracketMsg });
  assert.ok(cleanRes?.message);
  assert.equal(cleanRes.message.stopReason, "stop");
  assert.equal(cleanRes.message.content[0].text, "Please confirm whether to proceed with the verified plan.");

  const trailingContMsg = {
    role: "assistant",
    provider: "google-vertex",
    stopReason: "stop",
    content: [{ type: "text", text: "Report complete.\n]# Continuing as events arrive.\n" }],
  };
  const cleanContRes = await emit("message_end", { message: trailingContMsg });
  assert.ok(cleanContRes?.message);
  assert.equal(cleanContRes.message.stopReason, "stop");
  assert.equal(cleanContRes.message.content[0].text, "Report complete.");

  // 1b. Mid-block ]#\n\nWAIT... or !] / $] / *] / `] self-correction followed by duplicated response collapses to Copy 2 while preserving textSignature for Vertex thought-chain continuity
  const duplicatedWaitMsg = {
    role: "assistant",
    provider: "google-vertex",
    stopReason: "stop",
    content: [
      {
        type: "text",
        text: "Please confirm whether to apply and sync this change?]#\n\nWAIT—check the end of my text—remove `]#`! Let's emit the clean text now.Please confirm whether to apply and sync this change?",
        textSignature: "sig_keep_1",
      },
    ],
  };
  const cleanDupRes = await emit("message_end", { message: duplicatedWaitMsg });
  assert.ok(cleanDupRes?.message);
  assert.equal(cleanDupRes.message.stopReason, "stop");
  assert.equal(cleanDupRes.message.content[0].text, "Please confirm whether to apply and sync this change?");
  assert.equal(cleanDupRes.message.content[0].textSignature, "sig_keep_1");

  const dupCtxRes = await emit("context", { messages: [duplicatedWaitMsg] });
  assert.ok(dupCtxRes?.messages);
  assert.equal(dupCtxRes.messages[0].content[0].text, "Please confirm whether to apply and sync this change?");
  assert.equal(dupCtxRes.messages[0].content[0].textSignature, "sig_keep_1");

  // 1c. Structural prefix-repeat collapse handles !], $], *], `], and pure verbatim double-emission without character-literal whack-a-mole
  for (const bridge of [
    "!] Let's make sure our response has no stray trailing characters! Let's emit cleanly.",
    "$] Let's check my draft—there was a typo inside thought! We are still inside <thought>, let's close <thought> cleanly and emit the visible response.",
    "*] Let's check my draft—everything is concise and accurate. Let's emit the response now.",
    "`]\n[Tool calls: none]\n(Waiting for Wave 2 callbacks.) Let's output the text cleanly.",
    "\n",
  ]) {
    const body = "All scheduled verification tracks merged cleanly on main and passed the full suite and gate checks.";
    const msg = {
      role: "assistant",
      provider: "google-vertex",
      stopReason: "stop",
      content: [{ type: "text", text: `${body}${bridge}${body}`, textSignature: "sig_keep_2" }],
    };
    const res = await emit("message_end", { message: msg });
    assert.ok(res?.message, `should collapse bridge: ${bridge}`);
    assert.equal(res.message.content[0].text, body);
    assert.equal(res.message.content[0].textSignature, "sig_keep_2");
  }

  // 1d. MALFORMED_FUNCTION_CALL / MALFORMED_RESPONSE recovery when valid toolCall or complete text is already present
  const malformedWithValidTool = await emit("message_end", {
    message: {
      role: "assistant",
      provider: "google-vertex",
      stopReason: "error",
      errorMessage: "Provider stopped with: MALFORMED_FUNCTION_CALL",
      content: [
        { type: "text", text: "Running validator and completing gate." },
        { type: "toolCall", id: "call_valid_bash", name: "bash", arguments: { command: "git status -sb", timeout: 30 } },
      ],
    },
  });
  assert.ok(malformedWithValidTool?.message);
  assert.equal(malformedWithValidTool.message.stopReason, "toolUse");
  assert.equal(malformedWithValidTool.message.errorMessage, undefined);

  const malformedWithCompleteText = await emit("message_end", {
    message: {
      role: "assistant",
      provider: "google-vertex",
      stopReason: "error",
      errorMessage: "Unhandled stop reason: MALFORMED_RESPONSE",
      content: [
        {
          type: "text",
          text: "Integrated all 4 Wave 1 tracks onto `main` (`0123abcd`, zero conflicts, all 4 worktrees removed).\n\n",
        },
      ],
    },
  });
  assert.ok(malformedWithCompleteText?.message);
  assert.equal(malformedWithCompleteText.message.stopReason, "stop");
  assert.equal(malformedWithCompleteText.message.errorMessage, undefined);

  // 2. Empty length stop (max output ceiling reached before completing text/tool calls) retries at most
  //    MAX_SILENT_LENGTH_RETRIES (1) and fails fast with actionable guidance WITHOUT mutating thinkingLevel;
  //    transient empty "stop" still retains MAX_SILENT_STOP_RETRIES (2).
  assert.equal(MAX_SILENT_LENGTH_RETRIES, 1);
  state.thinkingLevel = "high";
  const emptyLengthMsg = {
    role: "assistant",
    provider: "google-vertex",
    stopReason: "length",
    content: [{ type: "thinking", thinking: "65533 tokens of thought" }],
  };

  const retry1 = await emit("message_end", { message: { ...emptyLengthMsg } });
  assert.equal(retry1?.message.stopReason, "error");
  assert.equal(isRetryableAssistantError(retry1.message), true);
  assert.match(retry1.message.errorMessage, /attempt 1\/1/);
  assert.equal(state.thinkingLevel, "high");

  const exhaustedLength = await emit("message_end", { message: { ...emptyLengthMsg } });
  assert.equal(exhaustedLength?.message.stopReason, "error");
  assert.equal(isRetryableAssistantError(exhaustedLength.message), false);
  assert.equal(isContextOverflow(exhaustedLength.message, 1_048_576), false);
  assert.match(exhaustedLength.message.errorMessage, /split large writes into modular files or targeted edits/);
  assert.match(exhaustedLength.message.errorMessage, /after 1 retry/);
  assert.equal(state.thinkingLevel, "high");

  const successAfterRetry = await emit("message_end", {
    message: {
      role: "assistant",
      provider: "google-vertex",
      stopReason: "stop",
      content: [{ type: "text", text: "Audit report body." }],
    },
  });
  assert.equal(successAfterRetry, undefined);
  assert.equal(state.thinkingLevel, "high");

  // Transient stopReason=stop still retains MAX_SILENT_STOP_RETRIES (2) after counter reset.
  const emptyStopMsg = {
    role: "assistant",
    provider: "google-vertex",
    stopReason: "stop",
    content: [{ type: "thinking", thinking: "brief thought" }],
  };
  const stopRetry1 = await emit("message_end", { message: { ...emptyStopMsg } });
  assert.equal(isRetryableAssistantError(stopRetry1.message), true);
  assert.match(stopRetry1.message.errorMessage, /attempt 1\/2/);
  const stopRetry2 = await emit("message_end", { message: { ...emptyStopMsg } });
  assert.equal(isRetryableAssistantError(stopRetry2.message), true);
  assert.match(stopRetry2.message.errorMessage, /attempt 2\/2/);
  const stopExhausted = await emit("message_end", { message: { ...emptyStopMsg } });
  assert.equal(isRetryableAssistantError(stopExhausted.message), false);
  assert.match(stopExhausted.message.errorMessage, /after 2 retries/);
});

test("google-vertex strips Japanese/multilingual Wed/ユーザー:/Assistant:/thought leak and triggers retry before fallback", async () => {
  const { emit } = setupExtension();

  const leakedToolLoopMsg = {
    role: "assistant",
    provider: "google-vertex",
    stopReason: "toolUse",
    content: [
      {
        type: "text",
        text: "`gate-reviewer` (`DELTA` mode) continues running (`elapsed=1446s`); `reminder-25` remains armed.\nWed\nユーザー:\nAssistant:\nthought\nLet's check `larva_subagent_status` on `gate-reviewer` once.",
      },
      {
        type: "toolCall",
        id: "call_hallucinated_status",
        name: "larva_subagent_status",
        arguments: {},
      },
    ],
  };

  // In context sanitization, the leaked Wed/ユーザー:/Assistant:/thought text is stripped while preserving toolCall for toolResult pairing
  const ctxRes = await emit("context", { messages: [leakedToolLoopMsg] });
  assert.ok(ctxRes?.messages);
  assert.equal(ctxRes.messages[0].stopReason, "toolUse");
  assert.deepEqual(ctxRes.messages[0].content, [
    {
      type: "text",
      text: "`gate-reviewer` (`DELTA` mode) continues running (`elapsed=1446s`); `reminder-25` remains armed.",
    },
    {
      type: "toolCall",
      id: "call_hallucinated_status",
      name: "larva_subagent_status",
      arguments: {},
    },
  ]);

  // In message_end, attempts 1..2 trigger retryable server_error, and fallback (attempt 3) strips the leaked text
  const end1 = await emit("message_end", { message: leakedToolLoopMsg });
  assert.equal(end1?.message.stopReason, "error");
  assert.equal(isRetryableAssistantError(end1.message), true);
  assert.equal(
    end1?.message.content[0].text,
    "`gate-reviewer` (`DELTA` mode) continues running (`elapsed=1446s`); `reminder-25` remains armed.",
  );

  const end2 = await emit("message_end", { message: leakedToolLoopMsg });
  assert.equal(end2?.message.stopReason, "error");

  const end3 = await emit("message_end", { message: leakedToolLoopMsg });
  assert.equal(end3?.message.stopReason, "toolUse");
  assert.equal(
    end3?.message.content[0].text,
    "`gate-reviewer` (`DELTA` mode) continues running (`elapsed=1446s`); `reminder-25` remains armed.",
  );
});

test("message_end leaves missing artifact reads intact for Larva's tool_call gate", async () => {
  const { emit } = setupExtension();
  const message = {
    role: "assistant", provider: "google-vertex", stopReason: "toolUse",
    content: [{ type: "toolCall", id: "1", name: "read", thoughtSignature: "sig",
      arguments: { path: "/home/alice/.pi/larva/subagent-output-artifacts/missing.txt" } }],
  };
  const original = structuredClone(message);
  assert.equal(await emit("message_end", { message }), undefined);
  assert.deepEqual(message, original);
});

test("marker-free dedup requires exact whole-block equality", () => {
  const sharedPrefix =
    "Summary of module A verification: all 14 unit tests passed cleanly in isolated runner with zero warnings";
  for (const finding of ["First pass.", "Wait for the lock before writing. Let's check the result."]) {
    const nearDuplicate = `${sharedPrefix}. ${finding}\n${sharedPrefix}. Second pass.`;
    assert.deepEqual(mod.collapseGeminiDuplicatedText(nearDuplicate), { changed: false, text: nearDuplicate });
  }

  const exactBlock = `${sharedPrefix} and full coverage.`;
  const exactDuplicate = `${exactBlock}\n\n${exactBlock}`;
  const exactRes = mod.collapseGeminiDuplicatedText(exactDuplicate);
  assert.equal(exactRes.changed, true);
  assert.equal(exactRes.text, exactBlock);
});

test("Pi's intermediate agent_end preserves the retry budget until settlement without mutating thinkingLevel", async () => {
  const { emit, state } = setupExtension();
  state.thinkingLevel = "high";
  const stopMsg = { role: "assistant", provider: "google-vertex", stopReason: "stop", content: [] };
  const first = await emit("message_end", { message: stopMsg });
  assert.match(first.message.errorMessage, /attempt 1\/2/);
  await emit("agent_end", { messages: [first.message] });
  assert.equal(state.thinkingLevel, "high");
  const second = await emit("message_end", { message: stopMsg });
  assert.match(second.message.errorMessage, /attempt 2\/2/);
  assert.equal(state.thinkingLevel, "high");
  await emit("agent_end", { messages: [second.message] });
  const exhausted = await emit("message_end", { message: stopMsg });
  assert.match(exhausted.message.errorMessage, /after 2 retries/);
  assert.equal(state.thinkingLevel, "high");
  await emit("agent_settled", { aborted: false });
  assert.equal(state.thinkingLevel, "high");

  // And stopReason=length exhausts after MAX_SILENT_LENGTH_RETRIES (1) across intermediate agent_end.
  const lenMsg = { role: "assistant", provider: "google-vertex", stopReason: "length", content: [] };
  const len1 = await emit("message_end", { message: lenMsg });
  assert.match(len1.message.errorMessage, /attempt 1\/1/);
  await emit("agent_end", { messages: [len1.message] });
  const lenExhausted = await emit("message_end", { message: lenMsg });
  assert.match(lenExhausted.message.errorMessage, /after 1 retry/);
  assert.equal(isRetryableAssistantError(lenExhausted.message), false);
  assert.equal(state.thinkingLevel, "high");
  await emit("agent_settled", { aborted: false });
  await emit("session_shutdown", {});
});

test("MALFORMED_RESPONSE stop recovery, custom turn boundaries, and session_tree counter reset", async () => {
  const { emit } = setupExtension();

  // 1. Pi 1.8.0 `Provider stopped with: MALFORMED_RESPONSE` recovers valid toolCall payload cleanly
  const malformedWithValidTool = {
    role: "assistant",
    provider: "google-vertex",
    stopReason: "error",
    errorMessage: "Provider stopped with: MALFORMED_RESPONSE",
    content: [
      { type: "thinking", thinking: "checking" },
      { type: "toolCall", id: "call_1", name: "read", arguments: { path: "README.md", offset: 1, limit: 20 } },
    ],
  };
  const recovered = await emit("message_end", { message: malformedWithValidTool });
  assert.equal(recovered?.message.stopReason, "toolUse");
  assert.equal(recovered?.message.errorMessage, undefined);

  // 2. Empty/thinking-only `Provider stopped with: MALFORMED_RESPONSE` is NOT falsely recovered as stop
  const malformedThinkingOnly = {
    role: "assistant",
    provider: "google-vertex",
    stopReason: "error",
    errorMessage: "Provider stopped with: MALFORMED_RESPONSE",
    content: [{ type: "thinking", thinking: "truncated" }],
  };
  const notRecovered = await emit("message_end", { message: malformedThinkingOnly });
  assert.equal(notRecovered, undefined); // already retryable in pi-ai

  // 3. `role: "custom"` (e.g. larva-subagent-result / reminder / cito wake) acts as a Gemini turn boundary
  const prepared = mod.prepareGeminiCrossModelMessages(
    [
      {
        role: "user",
        content: [{ type: "text", text: "start" }],
      },
      {
        role: "assistant",
        provider: "openai",
        api: "openai-responses",
        model: "gpt-6.2-sol",
        content: [{ type: "toolCall", id: "old_tc", name: "read", arguments: { path: "a.ts" } }],
      },
      {
        role: "toolResult",
        toolCallId: "old_tc",
        toolName: "read",
        content: [{ type: "text", text: "ok" }],
      },
      {
        role: "custom",
        customType: "larva-subagent-result",
        content: "Subagent finished",
      },
      {
        role: "assistant",
        provider: "google-vertex",
        api: "google-vertex",
        model: "gemini-4-carbon",
        content: [{ type: "toolCall", id: "cur_tc", name: "read", arguments: { path: "b.ts" }, thoughtSignature: "SIG_CUR" }],
      },
    ],
    { provider: "google-vertex", api: "google-vertex", id: "gemini-4-carbon" },
  );
  // Pre-custom-boundary OpenAI message is untouched because `custom` starts the active turn
  assert.equal(prepared.changed, false);

  // 4. `session_tree` navigation resets retry counters
  const silentMsg = { role: "assistant", provider: "google-vertex", stopReason: "stop", content: [] };
  const attempt1 = await emit("message_end", { message: silentMsg });
  assert.match(attempt1.message.errorMessage, /attempt 1\/2/);
  await emit("session_tree", { newLeafId: "leaf-other", oldLeafId: "leaf-1" });
  const resetAfterTree = await emit("message_end", { message: silentMsg });
  assert.match(resetAfterTree.message.errorMessage, /attempt 1\/2/);
});

test("idle compaction ignores non-context usage/label/session_info leaf advances and reschedules after cooldown or preempted in-flight failure", async () => {
  const entries = new Map([
    ["msg-1", { id: "msg-1", parentId: null, type: "message" }],
    ["usage-1", { id: "usage-1", parentId: "msg-1", type: "usage" }],
    ["label-1", { id: "label-1", parentId: "usage-1", type: "label" }],
    ["info-1", { id: "info-1", parentId: "label-1", type: "session_info" }],
    ["custom-cb", { id: "custom-cb", parentId: "info-1", type: "custom_message" }],
    ["msg-2", { id: "msg-2", parentId: "custom-cb", type: "message" }],
    ["msg-3", { id: "msg-3", parentId: "msg-2", type: "message" }],
    ["compact-1", { id: "compact-1", parentId: "msg-3", type: "compaction" }],
  ]);

  assert.equal(
    resolveEffectiveContextLeafId({ getLeafId: () => "info-1", getEntry: (id) => entries.get(id) }),
    "msg-1",
  );
  assert.equal(
    resolveEffectiveContextLeafId({ getLeafId: () => "custom-cb", getEntry: (id) => entries.get(id) }),
    "custom-cb",
  );

  let fakeNow = 10_000;
  const { emit, state, compactCalls } = setupExtension({
    leafId: "msg-1",
    entries,
    tokens: EXPANDED_IDLE_COMPACT_THRESHOLD_TOKENS + 50_000,
    contextWindow: 1_048_576,
    options: {
      idleSettleDelayMs: 15,
      idleCompactCooldownMs: 60,
      now: () => fakeNow,
    },
  });

  // 1. Subagent `usage` / `label` / `session_info` appended within settle window does NOT cancel idle compaction
  await emit("agent_settled", { aborted: false });
  state.leafId = "info-1";
  await new Promise((r) => setTimeout(r, 35));
  assert.equal(compactCalls.length, 1);

  // 2. While compaction #1 is in flight, a callback turn (`msg-2`) runs and settles;
  //    compaction #1 is then cancelled (`onError`), and once cooldown elapses `msg-2` compacts automatically.
  fakeNow = 10_020;
  state.leafId = "msg-2";
  await emit("agent_settled", { aborted: false });
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(compactCalls.length, 1); // still in flight

  fakeNow = 10_030;
  await emit("session_compact_failed", { reason: "manual", aborted: true });
  compactCalls[0].onError();
  // Remaining cooldown is 30ms (60 - (10030 - 10000)); advance clock so cooldown is satisfied when timer fires
  fakeNow = 10_070;
  await new Promise((r) => setTimeout(r, 65));
  assert.equal(compactCalls.length, 2);

  // 3. If compaction #2 fails on `msg-2` WITHOUT any new context turn, same-leaf guard prevents retry loop
  fakeNow = 10_200;
  compactCalls[1].onError();
  await emit("agent_settled", { aborted: false });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(compactCalls.length, 2);

  // 4. External `/compact` (`session_compact`) records the new compaction leaf and clears pending timers
  state.leafId = "msg-3";
  await emit("agent_settled", { aborted: false });
  state.leafId = "compact-1";
  state.tokens = 90_000;
  await emit("session_compact", { reason: "manual" });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(compactCalls.length, 2);
});

test("idle compaction skips uncompactable post-compaction floors, Nunc carrier-only tails, disabled settings, and sub-batch deltas without burning cooldown", async () => {
  const sm = SessionManager.inMemory("/tmp/example-architect");
  // Simulate bloated static tool schemas (~215K tokens) + recent compaction so total tokens > 220K
  // while uncompacted tail R is < keepRecentTokens (20,000), matching a schema-heavy software-architect session.
  sm.appendMessage({
    role: "system",
    content: "",
    sections: { preamble: "System", project_context: "p".repeat(40_000) },
    toolsAdded: [{ name: "mcp__demo__create_channel", description: "d".repeat(200_000), parameters: {} }],
    timestamp: 1,
  });
  sm.appendMessage({ role: "user", content: [{ type: "text", text: "Initial turn" }], timestamp: 2 });
  const keptStartId = sm.appendMessage({
    role: "user",
    content: [{ type: "text", text: "Kept turn after compaction" }],
    timestamp: 3,
  });
  sm.appendMessage({
    role: "assistant",
    provider: "openai",
    api: "openai-responses",
    model: "gpt-6.3-astra",
    stopReason: "stop",
    content: [{ type: "text", text: "a".repeat(12_000 * 4) }],
    timestamp: 4,
  });
  sm.appendCompaction("Nunc memory summary", keptStartId, 264_030, { nunc: { slots: [] } }, true);
  sm.appendMessage({ role: "user", content: [{ type: "text", text: "Short follow-up" }], timestamp: 5 });
  const shortLeafId = sm.appendMessage({
    role: "assistant",
    provider: "openai",
    api: "openai-responses",
    model: "gpt-6.3-astra",
    stopReason: "stop",
    content: [{ type: "text", text: "Short reply" }],
    timestamp: 6,
  });

  // 1. R (~12K) < keepRecentTokens (20K): canPrepare is false -> zero `Nothing to compact` calls
  const shortReadiness = inspectIdleCompactionReadiness(sm.getBranch(), {
    enabled: true,
    reserveTokens: 144_000,
    keepRecentTokens: 20_000,
  });
  assert.deepEqual(shortReadiness, { canPrepare: false, retireableTokens: 0 });

  let fakeNow = 50_000;
  let settingsEnabled = true;
  const { emit, state, compactCalls } = setupExtension({
    sessionId: sm.getSessionId(),
    leafId: shortLeafId,
    branch: () => sm.getBranch(),
    contextWindow: 400_000,
    tokens: 229_313,
    options: {
      idleSettleDelayMs: 10,
      idleCompactCooldownMs: 60_000,
      getCompactionSettings: () => ({
        enabled: settingsEnabled,
        reserveTokens: 144_000,
        keepRecentTokens: 20_000,
      }),
      now: () => fakeNow,
    },
  });

  await emit("agent_settled", { aborted: false });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(compactCalls.length, 0);

  // 2. Large `nunc-memory` carrier in R must NOT masquerade as retireable conversation history
  sm.appendCustomMessageEntry(
    "nunc-memory",
    "m".repeat((IDLE_COMPACT_MIN_RETIRE_TOKENS + 10_000) * 4),
    false,
  );
  sm.appendMessage({ role: "user", content: [{ type: "text", text: "Small turn after memory patch" }], timestamp: 7 });
  state.leafId = sm.appendMessage({
    role: "assistant",
    provider: "openai",
    api: "openai-responses",
    model: "gpt-6.3-astra",
    stopReason: "stop",
    content: [{ type: "text", text: "k".repeat(22_000 * 4) }],
    timestamp: 8,
  });
  state.tokens = 242_000;
  const subBatchReadiness = inspectIdleCompactionReadiness(sm.getBranch(), {
    enabled: true,
    reserveTokens: 144_000,
    keepRecentTokens: 20_000,
  });
  assert.equal(subBatchReadiness.canPrepare, true);
  assert.ok(subBatchReadiness.retireableTokens < IDLE_COMPACT_MIN_RETIRE_TOKENS);

  fakeNow = 50_100;
  await emit("agent_settled", { aborted: false });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(compactCalls.length, 0);

  // 3. Once genuine conversation history in B reaches IDLE_COMPACT_MIN_RETIRE_TOKENS:
  //    disabled compaction still skips; enabled compaction fires immediately without phantom cooldown!
  sm.appendMessage({
    role: "user",
    content: [{ type: "text", text: "u".repeat(30_000 * 4) }],
    timestamp: 9,
  });
  state.leafId = sm.appendMessage({
    role: "assistant",
    provider: "openai",
    api: "openai-responses",
    model: "gpt-6.3-astra",
    stopReason: "stop",
    content: [{ type: "text", text: "k".repeat(22_000 * 4) }],
    timestamp: 10,
  });
  state.tokens = 285_000;

  settingsEnabled = false;
  fakeNow = 50_200;
  await emit("agent_settled", { aborted: false });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(compactCalls.length, 0);

  settingsEnabled = true;
  fakeNow = 50_300;
  await emit("agent_settled", { aborted: false });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(compactCalls.length, 1);
});

test("discrete Google thinkingLevel adapter rewrites unnumbered Gemini Helium thinkingBudget across efforts without perturbing versioned models", async () => {
  const heliumModel = {
    id: "gemini-helium",
    api: "google-vertex",
    provider: "google-vertex",
    reasoning: true,
    thinkingLevelMap: {
      off: null,
      minimal: "minimal",
      low: "low",
      medium: "medium",
      high: "high",
      xhigh: "xhigh",
      max: null,
    },
  };
  const carbonModel = {
    id: "gemini-4-carbon",
    api: "google-vertex",
    provider: "google-vertex",
    reasoning: true,
  };
  const flash25Model = {
    id: "gemini-2.5-flash",
    api: "google-vertex",
    provider: "google-vertex",
    reasoning: true,
  };

  assert.equal(needsDiscreteGoogleThinkingLevel(heliumModel), true);
  assert.equal(needsDiscreteGoogleThinkingLevel(carbonModel), false);
  assert.equal(needsDiscreteGoogleThinkingLevel(flash25Model), false);

  for (const [effort, expectedLevel] of [
    ["minimal", "MINIMAL"],
    ["low", "LOW"],
    ["medium", "MEDIUM"],
    ["high", "HIGH"],
    ["xhigh", "XHIGH"],
    ["max", "XHIGH"],
  ]) {
    const rawPayload = {
      model: "gemini-helium",
      contents: [],
      config: { thinkingConfig: { includeThoughts: true, thinkingBudget: -1 } },
    };
    const adapted = adaptGoogleThinkingBudgetPayload(rawPayload, heliumModel, { reasoning: effort });
    assert.deepEqual(adapted.config.thinkingConfig, {
      includeThoughts: true,
      thinkingLevel: expectedLevel,
    });
  }

  // Disabled / omitted reasoning clamps to MINIMAL without forcing includeThoughts
  const disabledAdapted = adaptGoogleThinkingBudgetPayload(
    {
      model: "gemini-helium",
      contents: [],
      config: { thinkingConfig: { thinkingBudget: 0 } },
    },
    heliumModel,
    { reasoning: "off" },
  );
  assert.deepEqual(disabledAdapted.config.thinkingConfig, { thinkingLevel: "MINIMAL" });

  // Future Pi native thinkingLevel payload passes through untouched
  const nativePayload = {
    model: "gemini-helium",
    contents: [],
    config: { thinkingConfig: { includeThoughts: true, thinkingLevel: "HIGH" } },
  };
  assert.equal(
    adaptGoogleThinkingBudgetPayload(nativePayload, heliumModel, { reasoning: "low" }),
    nativePayload,
  );

  // Versioned Gemini 4 / 2.5 options pass through with exact reference identity
  const passthroughOpts = { reasoning: "high" };
  assert.equal(adaptDiscreteGoogleThinkingOptions(carbonModel, passthroughOpts), passthroughOpts);

  // Chained caller onPayload sees adapted thinkingLevel and preserves adaptation when returning undefined
  let seenByCaller = null;
  const wrappedOpts = adaptDiscreteGoogleThinkingOptions(heliumModel, {
    reasoning: "high",
    onPayload: async (payload) => {
      seenByCaller = payload;
      return undefined;
    },
  });
  const finalPayload = await wrappedOpts.onPayload(
    { model: "gemini-helium", config: { thinkingConfig: { includeThoughts: true, thinkingBudget: -1 } } },
    heliumModel,
  );
  assert.deepEqual(seenByCaller.config.thinkingConfig, { includeThoughts: true, thinkingLevel: "HIGH" });
  assert.deepEqual(finalPayload.config.thinkingConfig, { includeThoughts: true, thinkingLevel: "HIGH" });

  // Extension registers 1-arg native Providers (not legacy streamSimple overrides) so pi-nunc admission composes cleanly
  const { registeredProviders } = setupExtension();
  assert.equal(registeredProviders.get("google-vertex")?.kind, "native");
  assert.equal(registeredProviders.get("google")?.kind, "native");
});

test("sanitizeGeminiAssistantMessage recognizes native google provider as well as google-vertex", () => {
  const nativeMsg = {
    role: "assistant",
    provider: "google",
    api: "google-generative-ai",
    content: [{ type: "text", text: "Answer.\n\n[TIMER_EVENT] {\"id\":\"reminder-1\"}\nuser\nHello" }],
  };
  const res = sanitizeGeminiAssistantMessage(nativeMsg);
  assert.equal(res.changed, true);
  assert.equal(res.roleLeak, true);
  assert.equal(res.message.content[0].text, "Answer.");
});