import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = process.env.PI_PACKAGE_ROOT;
if (!root) throw new Error("Set PI_PACKAGE_ROOT to the installed Pi package directory.");

const require = createRequire(resolve(root, "package.json"));
const { createJiti } = require("jiti");
const jiti = createJiti(import.meta.url, {
  alias: {
    typebox: require.resolve("typebox"),
    "@earendil-works/pi-ai": resolve(root, "dist/core/extensions/pi-ai-extension-view.js"),
    "@earendil-works/pi-coding-agent": resolve(root, "dist/index.js"),
  },
});

const { isContextOverflow, isRetryableAssistantError } = await jiti.import("@earendil-works/pi-ai");
const mod = await jiti.import(fileURLToPath(new URL("../../pi/extensions/provider-resilience/index.ts", import.meta.url)));
const {
  default: providerResilienceExtension,
  ORCHESTRATOR_COMPACT_THRESHOLD_TOKENS,
  ORCHESTRATOR_PERSONA_ID,
  ARCHITECT_COMPACT_THRESHOLD_TOKENS,
  ARCHITECT_PERSONA_ID,
  activePersonaCompactThreshold,
  MAX_SILENT_STOP_RETRIES,
  MAX_VERTEX_MALFORMED_RETRIES,
  hasNonEmptyTextOrToolCall,
  latestCommittedPersonaId,
  extractActivePersonaSpecId,
} = mod;

function setupExtension({
  branch = [],
  resolvedSystemPrompt = null,
  sessionId = "sess-1",
  leafId = "leaf-1",
  tokens = 0,
  idle = true,
  pendingMessages = false,
  contextWindow = 1_048_576,
} = {}) {
  const handlers = new Map();
  const eventListeners = new Map();
  let compactCalls = [];
  let state = {
    branch,
    resolvedSystemPrompt,
    sessionId,
    leafId,
    tokens,
    idle,
    pendingMessages,
    contextWindow,
    thinkingLevel: "high",
  };

  const pi = {
    on: (name, fn) => {
      if (!handlers.has(name)) handlers.set(name, []);
      handlers.get(name).push(fn);
    },
    getThinkingLevel: () => state.thinkingLevel,
    setThinkingLevel: (level) => {
      state.thinkingLevel = level;
    },
    events: {
      on: (name, fn) => {
        if (!eventListeners.has(name)) eventListeners.set(name, []);
        eventListeners.get(name).push(fn);
      },
      emit: (name, payload) => {
        if (name === "larva:resolve-system-prompt:v1" && state.resolvedSystemPrompt !== null) {
          payload.reply(state.resolvedSystemPrompt);
        }
        for (const fn of eventListeners.get(name) ?? []) {
          fn(payload);
        }
      },
    },
  };

  const ctx = {
    model: { provider: "google-vertex", id: "gemini-4-hydrogen", contextWindow: state.contextWindow },
    sessionManager: {
      getBranch: () => state.branch,
      getSessionId: () => state.sessionId,
      getLeafId: () => state.leafId,
    },
    getSystemPrompt: () => "base prompt",
    isIdle: () => state.idle,
    hasPendingMessages: () => state.pendingMessages,
    getContextUsage: () => ({ tokens: state.tokens }),
    compact: (opts) => {
      compactCalls.push(opts);
    },
  };

  providerResilienceExtension(pi);

  async function emit(name, event) {
    let result;
    for (const fn of handlers.get(name) ?? []) {
      const r = await fn(event, ctx);
      if (r !== undefined) result = r;
    }
    return result;
  }

  return { emit, ctx, state, compactCalls };
}

function activePromptWithPersona(personaId) {
  return `preamble\n<!-- larva:active-persona:begin -->\n<!-- larva-spec: ${personaId}@sha256:abc -->\n<!-- larva:active-persona:end -->`;
}

test("helper parsing distinguishes empty/thinking-only content from text/tool calls", () => {
  assert.equal(hasNonEmptyTextOrToolCall([]), false);
  assert.equal(hasNonEmptyTextOrToolCall([{ type: "thinking", thinking: "hmm" }]), false);
  assert.equal(hasNonEmptyTextOrToolCall([{ type: "text", text: "   \n " }]), false);
  assert.equal(hasNonEmptyTextOrToolCall([{ type: "text", text: "ok" }]), true);
  assert.equal(hasNonEmptyTextOrToolCall([{ type: "toolCall", id: "1", name: "read", arguments: {} }]), true);

  assert.equal(
    latestCommittedPersonaId([
      { type: "custom", customType: "larva-active-persona-commit", data: { persona_id: "general" } },
      { type: "custom", customType: "larva-active-persona-commit", data: { persona_id: "vectl-orchestrator" } },
    ]),
    "vectl-orchestrator",
  );
  assert.equal(
    extractActivePersonaSpecId("<!-- larva-spec: vectl-orchestrator@abc -->\n" + activePromptWithPersona("structural-auditor")),
    "structural-auditor",
  );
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

test("agent_settled enforces dual orchestrator verification, temporary-borrow fail-closed, delay, leaf guard, and callback lock", async () => {
  const { emit, state, compactCalls } = setupExtension({
    branch: [{ type: "custom", customType: "larva-active-persona-commit", data: { persona_id: ORCHESTRATOR_PERSONA_ID } }],
    resolvedSystemPrompt: { status: "ok", systemPrompt: activePromptWithPersona(ORCHESTRATOR_PERSONA_ID) },
    tokens: ORCHESTRATOR_COMPACT_THRESHOLD_TOKENS + 1,
  });

  state.resolvedSystemPrompt = { status: "ok", systemPrompt: activePromptWithPersona("structural-auditor") };
  await emit("agent_settled", { aborted: false });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(compactCalls.length, 0);

  state.resolvedSystemPrompt = null;
  await emit("agent_settled", { aborted: false });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(compactCalls.length, 0);

  state.resolvedSystemPrompt = { status: "ok", systemPrompt: activePromptWithPersona(ORCHESTRATOR_PERSONA_ID) };
  await emit("agent_settled", { aborted: false });
  state.leafId = "leaf-2";
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(compactCalls.length, 0);

  await emit("agent_settled", { aborted: false });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(compactCalls.length, 1);

  state.leafId = "leaf-3";
  await emit("agent_settled", { aborted: false });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(compactCalls.length, 1);

  compactCalls[0].onComplete();
  await emit("agent_settled", { aborted: false });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(compactCalls.length, 1);
});

test("agent_settled applies higher ARCHITECT_COMPACT_THRESHOLD_TOKENS for software-architect", async () => {
  const { emit, state, compactCalls } = setupExtension({
    branch: [{ type: "custom", customType: "larva-active-persona-commit", data: { persona_id: ARCHITECT_PERSONA_ID } }],
    resolvedSystemPrompt: { status: "ok", systemPrompt: activePromptWithPersona(ARCHITECT_PERSONA_ID) },
    tokens: ORCHESTRATOR_COMPACT_THRESHOLD_TOKENS + 50_000,
  });

  // Below architect threshold (400K < 500K): must not compact
  await emit("agent_settled", { aborted: false });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(compactCalls.length, 0);

  // Above architect threshold (500_001 > 500K): must compact once
  state.tokens = ARCHITECT_COMPACT_THRESHOLD_TOKENS + 1;
  await emit("agent_settled", { aborted: false });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(compactCalls.length, 1);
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
  ctx.model = { api: "google-vertex", provider: "google-vertex", id: "gemini-4-hydrogen", contextWindow: 1_048_576 };

  // 0. before_provider_request must remain unhooked so Nunc payload admission never rejects it
  const payloadHookRes = await emit("before_provider_request", {
    type: "before_provider_request",
    payload: { model: "gemini-4-hydrogen", contents: [] },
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

  // 2. Mid-turn switch from gemini-4-argon -> gemini-4-hydrogen preserves original thoughtSignature,
  //    drops incompatible thinking/textSignature, and aligns model identity so pi-ai keeps signature.
  const midTurnArgonToHydro = await emit("context", {
    messages: [
      { role: "user", content: [{ type: "text", text: "Run check" }] },
      {
        role: "assistant",
        provider: "google-vertex",
        api: "google-vertex",
        model: "gemini-4-argon",
        stopReason: "toolUse",
        content: [
          { type: "thinking", thinking: "argon internal thought", thinkingSignature: "argon_think_sig" },
          { type: "text", text: "Checking", textSignature: "argon_text_sig" },
          { type: "toolCall", id: "tc_1", name: "ls", arguments: {}, thoughtSignature: "argon_fc_sig" },
          { type: "toolCall", id: "tc_2", name: "read", arguments: {} },
        ],
      },
      { role: "toolResult", toolCallId: "tc_1", toolName: "ls", content: [{ type: "text", text: "a.txt" }] },
      { role: "toolResult", toolCallId: "tc_2", toolName: "read", content: [{ type: "text", text: "hi" }] },
    ],
  });
  assert.ok(midTurnArgonToHydro?.messages);
  const adaptedArgon = midTurnArgonToHydro.messages[1];
  assert.equal(adaptedArgon.model, "gemini-4-hydrogen");
  assert.deepEqual(adaptedArgon.content, [
    { type: "text", text: "Checking" },
    { type: "toolCall", id: "tc_1", name: "ls", arguments: {}, thoughtSignature: "argon_fc_sig" },
    { type: "toolCall", id: "tc_2", name: "read", arguments: {} },
  ]);

  // 3. Mid-turn switch from non-Google provider -> gemini-4-hydrogen backfills skip_thought_signature_validator
  const midTurnGptToHydro = await emit("context", {
    messages: [
      { role: "user", content: [{ type: "text", text: "Run check" }] },
      {
        role: "assistant",
        provider: "openai",
        api: "openai-responses",
        model: "gpt-6.1-sol",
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
  assert.ok(midTurnGptToHydro?.messages);
  assert.deepEqual(midTurnGptToHydro.messages[1].content, [
    { type: "toolCall", id: "tc_gpt_1", name: "bash", arguments: {}, thoughtSignature: "skip_thought_signature_validator" },
    { type: "toolCall", id: "tc_gpt_2", name: "read", arguments: {} },
  ]);

  // 4. Non-Google target model leaves messages untouched
  ctx.model = { api: "openai-responses", provider: "openai", id: "gpt-6.1-sol", contextWindow: 1_048_576 };
  const nonGoogleRes = await emit("context", { messages: midTurnArgonToHydro.messages });
  assert.equal(nonGoogleRes, undefined);
});

test("google-vertex silently strips trailing ]# suffixes without error retry, and steps down thinking on empty length stop", async () => {
  const { emit, state } = setupExtension();

  // 1. Trailing ]# or ]# Continuing as events arrive. is stripped in place WITHOUT triggering error retry
  const trailingBracketMsg = {
    role: "assistant",
    provider: "google-vertex",
    stopReason: "stop",
    content: [{ type: "text", text: "请确认是否按这个核实后的范围实施！]#" }],
  };
  const cleanRes = await emit("message_end", { message: trailingBracketMsg });
  assert.ok(cleanRes?.message);
  assert.equal(cleanRes.message.stopReason, "stop");
  assert.equal(cleanRes.message.content[0].text, "请确认是否按这个核实后的范围实施！");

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
        text: "请确认是否按此方案正式落地并同步双机？]#\n\nWAIT—check the end of my text—remove `]#`! Let's emit the clean text now.请确认是否按此方案正式落地并同步双机？",
        textSignature: "sig_keep_1",
      },
    ],
  };
  const cleanDupRes = await emit("message_end", { message: duplicatedWaitMsg });
  assert.ok(cleanDupRes?.message);
  assert.equal(cleanDupRes.message.stopReason, "stop");
  assert.equal(cleanDupRes.message.content[0].text, "请确认是否按此方案正式落地并同步双机？");
  assert.equal(cleanDupRes.message.content[0].textSignature, "sig_keep_1");

  const dupCtxRes = await emit("context", { messages: [duplicatedWaitMsg] });
  assert.ok(dupCtxRes?.messages);
  assert.equal(dupCtxRes.messages[0].content[0].text, "请确认是否按此方案正式落地并同步双机？");
  assert.equal(dupCtxRes.messages[0].content[0].textSignature, "sig_keep_1");

  // 1c. Structural prefix-repeat collapse handles !], $], *], `], and pure verbatim double-emission without character-literal whack-a-mole
  for (const bridge of [
    "!] Let's make sure our response has no stray trailing characters! Let's emit cleanly.",
    "$] Let's check my draft—there was a typo inside thought! We are still inside <thought>, let's close <thought> cleanly and emit the visible response.",
    "*] Let's check my draft—everything is concise and accurate. Let's emit the response now.",
    "`]\n[Tool calls: none]\n(Waiting for Wave 2 callbacks.) Let's output the text cleanly.",
    "\n",
  ]) {
    const body = "远端 `pi-nunc` 第七轮（`nunc-seventh-contract-and-debloat-closure`）已全部完成合入并通过全量测试与门禁。";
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
          text: "Integrated all 12 Wave 1 tracks onto `main` (`5bb4cbc7`, zero conflicts, all 12 worktrees removed).\n\n",
        },
      ],
    },
  });
  assert.ok(malformedWithCompleteText?.message);
  assert.equal(malformedWithCompleteText.message.stopReason, "stop");
  assert.equal(malformedWithCompleteText.message.errorMessage, undefined);

  // 2. Empty length stop (thinking consumed all 65,536 tokens, text=0) steps down thinking high -> medium -> low,
  //    converts to retryable server_error, and restores original thinking level on success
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
  assert.equal(state.thinkingLevel, "medium");

  const retry2 = await emit("message_end", { message: { ...emptyLengthMsg } });
  assert.equal(retry2?.message.stopReason, "error");
  assert.equal(isRetryableAssistantError(retry2.message), true);
  assert.equal(state.thinkingLevel, "low");

  // Once the retry succeeds with non-empty text, original thinking level ("high") is restored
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

  const end2 = await emit("message_end", { message: leakedToolLoopMsg });
  assert.equal(end2?.message.stopReason, "error");

  const end3 = await emit("message_end", { message: leakedToolLoopMsg });
  assert.equal(end3?.message.stopReason, "toolUse");
  assert.equal(
    end3?.message.content[0].text,
    "`gate-reviewer` (`DELTA` mode) continues running (`elapsed=1446s`); `reminder-25` remains armed.",
  );
});

test("google-vertex strips hallucinated non-existent subagent-output-artifacts read toolCalls at message_end while preserving valid sibling toolCalls and thoughtSignature", async () => {
  const { emit } = setupExtension();
  const existingArtifactPath = new URL(import.meta.url).pathname;

  // Case 1: Mixed batch — hallucinated first read toolCall holds thoughtSignature, followed by valid read toolCall
  const mixedBatchMsg = {
    role: "assistant",
    provider: "google-vertex",
    stopReason: "toolUse",
    content: [
      {
        type: "thinking",
        thinking: "**Processing Child Session Data**\nI'm focusing on interpreting the output from child sessions...",
      },
      {
        type: "toolCall",
        id: "call_hallucinated_artifact",
        name: "read",
        arguments: {
          path: "/home/alice/.pi/larva/subagent-output-artifacts/2026-11-23T07-40-14-700Z-fake.js-26c6244f12beac82.txt",
          offset: 1,
          limit: 100,
        },
        thoughtSignature: "SIG_FROM_FIRST_TOOL_CALL",
      },
      {
        type: "toolCall",
        id: "call_valid_source_read",
        name: "read",
        arguments: {
          path: existingArtifactPath,
          offset: 1,
          limit: 40,
        },
      },
    ],
  };

  const mixedRes = await emit("message_end", { message: mixedBatchMsg });
  assert.ok(mixedRes?.message);
  assert.equal(mixedRes.message.stopReason, "toolUse");
  assert.equal(mixedRes.message.content.length, 2);
  assert.equal(mixedRes.message.content[1].id, "call_valid_source_read");
  assert.equal(mixedRes.message.content[1].thoughtSignature, "SIG_FROM_FIRST_TOOL_CALL");

  // Case 2: Pure hallucinated artifact read turn — stripped and converted to stopReason="stop" so the turn yields cleanly
  const pureHallucinationMsg = {
    role: "assistant",
    provider: "google-vertex",
    stopReason: "toolUse",
    content: [
      {
        type: "thinking",
        thinking: "**Processing Child Outputs**\nI'm focusing on interpreting the output from subagents...",
      },
      {
        type: "toolCall",
        id: "call_only_hallucinated_artifact",
        name: "read",
        arguments: {
          path: "/home/alice/.pi/larva/subagent-output-artifacts/2026-11-23T07-50-19-048Z-fake.js-b9be0f82c155dd38.txt",
          offset: 1,
          limit: 150,
        },
        thoughtSignature: "SIG_ONLY",
      },
    ],
  };

  const pureRes = await emit("message_end", { message: pureHallucinationMsg });
  assert.ok(pureRes?.message);
  assert.equal(pureRes.message.stopReason, "stop");
  assert.equal(
    pureRes.message.content.some((b) => b.type === "toolCall"),
    false,
  );
  assert.equal(
    pureRes.message.content.some((b) => b.type === "text" && b.text.includes("yielding for completion callbacks")),
    true,
  );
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

test("Pi's intermediate agent_end preserves the retry budget and downgrade until settlement", async () => {
  const { emit, state } = setupExtension();
  state.thinkingLevel = "high";
  const message = { role: "assistant", provider: "google-vertex", stopReason: "length", content: [] };
  const first = await emit("message_end", { message });
  assert.match(first.message.errorMessage, /attempt 1\//);
  await emit("agent_end", { messages: [first.message] });
  assert.equal(state.thinkingLevel, "medium");
  const second = await emit("message_end", { message });
  assert.match(second.message.errorMessage, /attempt 2\//);
  assert.equal(state.thinkingLevel, "low");
  await emit("agent_end", { messages: [second.message] });
  await emit("agent_settled", { aborted: false });
  assert.equal(state.thinkingLevel, "high");
  await emit("session_shutdown", {});
});

test("run-scoped Gemini length downgrade restores original thinking level on abort, terminal error, agent_end, session_shutdown iff still at extension-set level", async () => {
  const emptyLengthMsg = {
    role: "assistant",
    provider: "google-vertex",
    stopReason: "length",
    content: [{ type: "thinking", thinking: "thought" }],
  };

  // 1. Restore on abort (stopReason: "aborted")
  {
    const { emit, state } = setupExtension();
    state.thinkingLevel = "high";
    await emit("message_end", { message: { ...emptyLengthMsg } });
    assert.equal(state.thinkingLevel, "medium");
    await emit("message_end", { message: { role: "assistant", provider: "google-vertex", stopReason: "aborted", content: [] } });
    assert.equal(state.thinkingLevel, "high");
  }

  // 2. Restore on terminal error (non-retryable error)
  {
    const { emit, state } = setupExtension();
    state.thinkingLevel = "high";
    await emit("message_end", { message: { ...emptyLengthMsg } });
    assert.equal(state.thinkingLevel, "medium");
    await emit("message_end", {
      message: {
        role: "assistant",
        provider: "google-vertex",
        stopReason: "error",
        errorMessage: "400 Bad Request: invalid argument",
        content: [],
      },
    });
    assert.equal(state.thinkingLevel, "high");
  }

  // 3. Restore on agent_end
  {
    const { emit, state } = setupExtension();
    state.thinkingLevel = "high";
    await emit("message_end", { message: { ...emptyLengthMsg } });
    assert.equal(state.thinkingLevel, "medium");
    await emit("agent_end", { messages: [] });
    assert.equal(state.thinkingLevel, "high");
  }

  // 4. Restore on session_shutdown
  {
    const { emit, state } = setupExtension();
    state.thinkingLevel = "high";
    await emit("message_end", { message: { ...emptyLengthMsg } });
    assert.equal(state.thinkingLevel, "medium");
    await emit("session_shutdown", { reason: "quit" });
    assert.equal(state.thinkingLevel, "high");
  }

  // 5. Do NOT overwrite if thinking level was changed away from extension-set level
  for (const trigger of [
    async (emit) => emit("message_end", { message: { role: "assistant", provider: "google-vertex", stopReason: "aborted", content: [] } }),
    async (emit) => emit("message_end", { message: { role: "assistant", provider: "google-vertex", stopReason: "error", errorMessage: "400 Bad Request", content: [] } }),
    async (emit) => emit("agent_end", { messages: [] }),
    async (emit) => emit("session_shutdown", { reason: "quit" }),
  ]) {
    const { emit, state } = setupExtension();
    state.thinkingLevel = "high";
    await emit("message_end", { message: { ...emptyLengthMsg } });
    assert.equal(state.thinkingLevel, "medium");
    state.thinkingLevel = "xhigh";
    await emit("message_end", { message: { ...emptyLengthMsg } });
    assert.equal(state.thinkingLevel, "xhigh");
    await trigger(emit);
    assert.equal(state.thinkingLevel, "xhigh");
  }
});