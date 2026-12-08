import { existsSync } from "node:fs";
import { isContextOverflow, isRetryableAssistantError } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

export const LARGE_WINDOW_COMPACT_THRESHOLD_TOKENS = 260_000;
export const MEDIUM_WINDOW_COMPACT_THRESHOLD_TOKENS = 220_000;
export const LARGE_WINDOW_MIN_CONTEXT_TOKENS = 800_000;
export const IDLE_COMPACT_COOLDOWN_MS = 60_000;
export const IDLE_SETTLE_DELAY_MS = 50;
export const MAX_SILENT_STOP_RETRIES = 2;
export const MAX_VERTEX_MALFORMED_RETRIES = 2;

const IMAGE_SIZE_ERROR_RE = /\b413\b[\s\S]*Downloaded image content cannot exceed/i;
const LEADING_413_PREFIX_RE = /^(?:(?:OpenRouter|Provider|Google|Vertex|[\w -]+)\s+API\s+error\s*\(413\):\s*|413(?:\s*:|\s+|$))/i;
const OPENROUTER_RETRYABLE_GAP_RE = /Provider finish_reason:\s*error|JSON error injected into SSE stream/i;
const VERTEX_MALFORMED_RE =
  /Provider stopped with:\s*(?:MALFORMED_FUNCTION_CALL|MALFORMED_RESPONSE)|Unhandled stop reason:\s*MALFORMED_RESPONSE/i;
const GEMINI_TURN_MARKER_LEAK_RE =
  /[ \t]*\r?\n?\x0c(?:\r?\n)*(?:USER|ASSISTANT):(?:\r?\n|$)|[ \t]*\r?\n(?:user|model|assistant)[ \t]*\r?\n(?=(?:<runtime-reminder\b|Larva subagent result\b|Reminder \(|\[TIMER_EVENT\]|\[cito\]|\[agent-network\]))|(?<=[。？！.!?\r\n])[ \t]*(?:Human|User|ユーザー|用户):[ \t]*(?=(?:<runtime-reminder\b|Larva subagent result\b|Reminder \(|\[TIMER_EVENT\]|\[cito\]|\[agent-network\]|[^\n]*-\]\s*\r?\n\s*\[-|[^\n]{0,200}-\]\s*$))|[ \t]*\r?\n(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[ \t]*\r?\n)?(?:ユーザー|アシスタント|用户|助手|User|Human|USER):[ \t]*\r?\n+(?:(?:Assistant|ASSISTANT|アシスタント|助手):[ \t]*\r?\n+)?(?:thought\b|<runtime-reminder\b|Larva subagent result\b|\[TIMER_EVENT\])|[ \t]*\r?\n(?=<runtime-reminder\b[^>]*>|Larva subagent result — runtime event\/data\b|\[TIMER_EVENT\] \{"id":)/;
const GEMINI_TRAILING_SUFFIX_LEAK_RE =
  /(?:[ \t]*(?:\]#|[!$*`]\])(?:\s*(?:WAIT|Wait|Let's\s+(?:make\s+sure|check|emit|output|remove)|Continuing as events arrive\.)[\s\S]*|[ \t]*\.\.\.)?)[ \t\r\n]*$/;
const GEMINI_DRAFT_BRIDGE_HINT_RE =
  /(?:\]#|[!$*`]\])\s*(?:WAIT\b|Wait\b|Let's\s+(?:make\s+sure|check|emit|output|remove)\b|\[Tool calls:\s*none\])|<\/?thought>/;
const COMPLETE_TEXT_TERMINAL_RE = /[。？！.!?”’"'`)\]}]\s*$/;
const SUBAGENT_OUTPUT_ARTIFACT_PATH_RE = /(?:^|[\\/])subagent-output-artifacts[\\/][^\\/]+\.txt$/;

export const GOOGLE_SKIP_THOUGHT_SIGNATURE = "skip_thought_signature_validator";
const GOOGLE_THOUGHT_SIGNATURE_APIS = new Set(["google-vertex", "google-generative-ai", "google-gemini-cli"]);

type TargetModelLike = {
  id?: unknown;
  provider?: unknown;
  api?: unknown;
};

type ContentBlockLike = {
  type?: unknown;
  thoughtSignature?: unknown;
  textSignature?: unknown;
  [key: string]: unknown;
};

type ContextMessageLike = AssistantMessageLike & {
  api?: unknown;
  model?: unknown;
  excludeFromContext?: unknown;
};

function isGeminiTurnBoundary(msg: ContextMessageLike): boolean {
  if (
    msg.role === "user" ||
    msg.role === "custom" ||
    msg.role === "branchSummary" ||
    msg.role === "compactionSummary"
  ) {
    return true;
  }
  if (msg.role === "bashExecution" && msg.excludeFromContext !== true) {
    return true;
  }
  return false;
}

export function prepareGeminiCrossModelMessages<T extends ContextMessageLike>(
  messages: readonly T[],
  targetModel?: TargetModelLike | null,
): { messages: T[]; changed: boolean } {
  if (
    !targetModel ||
    typeof targetModel.api !== "string" ||
    !GOOGLE_THOUGHT_SIGNATURE_APIS.has(targetModel.api) ||
    typeof targetModel.provider !== "string" ||
    typeof targetModel.id !== "string"
  ) {
    return { messages: [...messages], changed: false };
  }

  let turnStart = 0;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg && typeof msg === "object" && isGeminiTurnBoundary(msg)) {
      turnStart = i + 1;
      break;
    }
  }

  let changed = false;
  const nextMessages = [...messages];
  for (let i = turnStart; i < messages.length; i += 1) {
    const msg = messages[i];
    if (!msg || typeof msg !== "object" || msg.role !== "assistant" || !Array.isArray(msg.content)) {
      continue;
    }
    const isSameModel =
      msg.provider === targetModel.provider && msg.api === targetModel.api && msg.model === targetModel.id;
    if (isSameModel) {
      continue;
    }
    const hasToolCall = msg.content.some(
      (block) => Boolean(block && typeof block === "object" && (block as ContentBlockLike).type === "toolCall"),
    );
    if (!hasToolCall) {
      continue;
    }

    const sameGoogleSource = msg.provider === targetModel.provider && msg.api === targetModel.api;
    let seenFirstToolCall = false;
    const nextContent: unknown[] = [];
    for (const rawBlock of msg.content) {
      if (!rawBlock || typeof rawBlock !== "object") {
        nextContent.push(rawBlock);
        continue;
      }
      const block = rawBlock as ContentBlockLike;
      if (block.type === "thinking") {
        continue;
      }
      if (block.type === "text") {
        if ("textSignature" in block) {
          const { textSignature: _dropped, ...rest } = block;
          nextContent.push(rest);
        } else {
          nextContent.push(block);
        }
        continue;
      }
      if (block.type === "toolCall") {
        if (!seenFirstToolCall) {
          seenFirstToolCall = true;
          const keepSig =
            sameGoogleSource && typeof block.thoughtSignature === "string" && block.thoughtSignature.length > 0;
          nextContent.push({
            ...block,
            thoughtSignature: keepSig ? block.thoughtSignature : GOOGLE_SKIP_THOUGHT_SIGNATURE,
          });
        } else if ("thoughtSignature" in block) {
          const { thoughtSignature: _dropped, ...rest } = block;
          nextContent.push(rest);
        } else {
          nextContent.push(block);
        }
        continue;
      }
      nextContent.push(block);
    }

    nextMessages[i] = {
      ...msg,
      provider: targetModel.provider,
      api: targetModel.api,
      model: targetModel.id,
      content: nextContent,
    };
    changed = true;
  }

  return { messages: nextMessages, changed };
}

export function collapseGeminiDuplicatedText(text: string): { text: string; changed: boolean } {
  const trimmed = text.trimStart();
  if (trimmed.length < 24) {
    return { text, changed: false };
  }
  const leadWs = text.slice(0, text.length - trimmed.length);
  const anchorLen = Math.min(64, Math.max(12, Math.floor(trimmed.length / 6)));
  const anchor = trimmed.slice(0, anchorLen);
  const secondIdx = trimmed.indexOf(anchor, Math.max(16, anchorLen));
  if (secondIdx < 0) {
    return { text, changed: false };
  }
  const firstPart = trimmed.slice(0, secondIdx);
  const secondPart = trimmed.slice(secondIdx).trimEnd();
  if (secondPart.length < 16 || firstPart.length > secondPart.length * 2 + 360) {
    return { text, changed: false };
  }
  const bridgeTail = firstPart.slice(Math.max(0, firstPart.length - 360));
  const hasBridgeHint = GEMINI_DRAFT_BRIDGE_HINT_RE.test(bridgeTail);
  const isVerbatimDouble = firstPart.trimEnd() === secondPart;
  if (!hasBridgeHint && !isVerbatimDouble) {
    return { text, changed: false };
  }
  return { text: leadWs + secondPart, changed: true };
}

export function stripGeminiTurnMarkerLeakText(
  text: string,
): { text: string; changed: boolean; roleLeak: boolean } {
  let current = text;
  let changed = false;
  let roleLeak = false;

  const collapsed = collapseGeminiDuplicatedText(current);
  if (collapsed.changed) {
    current = collapsed.text;
    changed = true;
  }

  const match = GEMINI_TURN_MARKER_LEAK_RE.exec(current);
  if (match && match.index !== undefined) {
    current = current.slice(0, match.index).replace(/[ \t\r\n]+$/, "");
    changed = true;
    roleLeak = true;
  }

  const suffixMatch = GEMINI_TRAILING_SUFFIX_LEAK_RE.exec(current);
  if (suffixMatch && suffixMatch.index !== undefined) {
    current = current.slice(0, suffixMatch.index).replace(/[ \t\r\n]+$/, "");
    changed = true;
  }

  return { text: current, changed, roleLeak };
}

export function sanitizeGeminiAssistantMessage<T extends AssistantMessageLike>(
  msg: T,
): { message: T; changed: boolean; roleLeak: boolean } {
  if (
    !msg ||
    msg.role !== "assistant" ||
    (msg.provider !== "google-vertex" &&
      msg.provider !== "google-generative-ai" &&
      msg.provider !== "google-gemini-cli")
  ) {
    return { message: msg, changed: false, roleLeak: false };
  }
  if (typeof msg.content === "string") {
    const res = stripGeminiTurnMarkerLeakText(msg.content);
    if (!res.changed) return { message: msg, changed: false, roleLeak: false };
    return { message: { ...msg, content: res.text }, changed: true, roleLeak: res.roleLeak };
  }
  if (!Array.isArray(msg.content)) {
    return { message: msg, changed: false, roleLeak: false };
  }
  let changed = false;
  let roleLeak = false;
  const nextContent: unknown[] = [];
  for (const block of msg.content) {
    if (!block || typeof block !== "object") {
      nextContent.push(block);
      continue;
    }
    const typed = block as { type?: unknown; text?: unknown; textSignature?: unknown; [key: string]: unknown };
    if (typed.type === "text" && typeof typed.text === "string") {
      const res = stripGeminiTurnMarkerLeakText(typed.text);
      if (res.changed) {
        changed = true;
        if (res.roleLeak) roleLeak = true;
        if (res.text.length > 0 || typed.textSignature) {
          nextContent.push({ ...typed, text: res.text });
        }
        continue;
      }
    }
    nextContent.push(block);
  }
  if (!changed) {
    return { message: msg, changed: false, roleLeak: false };
  }
  return { message: { ...msg, content: nextContent }, changed: true, roleLeak };
}

export function stripGeminiHallucinatedSubagentArtifactReads<T extends AssistantMessageLike>(
  msg: T,
  fileExists: (path: string) => boolean = existsSync,
): { message: T; changed: boolean } {
  if (
    !msg ||
    msg.role !== "assistant" ||
    (msg.provider !== "google-vertex" &&
      msg.provider !== "google-generative-ai" &&
      msg.provider !== "google-gemini-cli") ||
    !Array.isArray(msg.content)
  ) {
    return { message: msg, changed: false };
  }

  let strippedCount = 0;
  let inheritedThoughtSignature: string | undefined;
  const keptBlocks: ContentBlockLike[] = [];

  for (const rawBlock of msg.content) {
    if (!rawBlock || typeof rawBlock !== "object") {
      keptBlocks.push(rawBlock as ContentBlockLike);
      continue;
    }
    const block = rawBlock as ContentBlockLike & {
      name?: unknown;
      arguments?: { path?: unknown } | null;
      text?: unknown;
    };
    const pathArg =
      block.type === "toolCall" &&
      block.name === "read" &&
      block.arguments &&
      typeof block.arguments === "object" &&
      typeof block.arguments.path === "string"
        ? block.arguments.path
        : null;

    if (pathArg && SUBAGENT_OUTPUT_ARTIFACT_PATH_RE.test(pathArg) && !fileExists(pathArg)) {
      strippedCount += 1;
      if (
        inheritedThoughtSignature === undefined &&
        typeof block.thoughtSignature === "string" &&
        block.thoughtSignature.length > 0
      ) {
        inheritedThoughtSignature = block.thoughtSignature;
      }
      continue;
    }
    keptBlocks.push(block);
  }

  if (strippedCount === 0) {
    return { message: msg, changed: false };
  }

  let survivingToolCalls = 0;
  let hasVisibleText = false;
  let signatureAttached = false;
  const nextContent = keptBlocks.map((block) => {
    if (!block || typeof block !== "object") return block;
    if (block.type === "text" && typeof (block as { text?: unknown }).text === "string") {
      if (((block as { text: string }).text).trim().length > 0) {
        hasVisibleText = true;
      }
      return block;
    }
    if (block.type === "toolCall") {
      survivingToolCalls += 1;
      if (!signatureAttached) {
        signatureAttached = true;
        if (
          inheritedThoughtSignature &&
          (typeof block.thoughtSignature !== "string" || block.thoughtSignature.length === 0)
        ) {
          return { ...block, thoughtSignature: inheritedThoughtSignature };
        }
      }
    }
    return block;
  });

  if (survivingToolCalls > 0) {
    return {
      message: { ...msg, content: nextContent },
      changed: true,
    };
  }

  if (!hasVisibleText) {
    nextContent.push({
      type: "text",
      text: "Subagent run(s) in progress; yielding for completion callbacks.",
    });
  }

  return {
    message: {
      ...msg,
      stopReason: msg.stopReason === "toolUse" ? "stop" : msg.stopReason,
      content: nextContent,
    },
    changed: true,
  };
}

type AssistantMessageLike = {
  role?: unknown;
  provider?: unknown;
  stopReason?: unknown;
  errorMessage?: unknown;
  content?: unknown;
  [key: string]: unknown;
};

export function hasNonEmptyTextOrToolCall(content: unknown): boolean {
  if (typeof content === "string") {
    return content.trim().length > 0;
  }
  if (!Array.isArray(content)) {
    return false;
  }
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const typed = block as { type?: unknown; text?: unknown };
    if (typed.type === "toolCall") {
      return true;
    }
    if (typed.type === "text" && typeof typed.text === "string" && typed.text.trim().length > 0) {
      return true;
    }
  }
  return false;
}

export function recoverGeminiMalformedStopPayload<T extends AssistantMessageLike>(
  msg: T,
): { message: T; recovered: boolean } {
  if (!Array.isArray(msg.content) || msg.content.length === 0) {
    return { message: msg, recovered: false };
  }
  let toolCallCount = 0;
  let allToolCallsValid = true;
  let combinedText = "";
  for (const block of msg.content) {
    if (!block || typeof block !== "object") continue;
    const typed = block as { type?: unknown; name?: unknown; arguments?: unknown; text?: unknown };
    if (typed.type === "toolCall") {
      toolCallCount += 1;
      if (
        typeof typed.name !== "string" ||
        typed.name.trim().length === 0 ||
        !typed.arguments ||
        typeof typed.arguments !== "object" ||
        Array.isArray(typed.arguments)
      ) {
        allToolCallsValid = false;
      }
    } else if (typed.type === "text" && typeof typed.text === "string") {
      combinedText += typed.text;
    }
  }

  if (toolCallCount > 0 && allToolCallsValid) {
    const { errorMessage: _dropped, ...rest } = msg;
    return {
      message: { ...(rest as T), stopReason: "toolUse" },
      recovered: true,
    };
  }

  const trimmedText = combinedText.trim();
  if (toolCallCount === 0 && trimmedText.length >= 40 && COMPLETE_TEXT_TERMINAL_RE.test(trimmedText)) {
    const { errorMessage: _dropped, ...rest } = msg;
    return {
      message: { ...(rest as T), stopReason: "stop" },
      recovered: true,
    };
  }

  return { message: msg, recovered: false };
}

export function normalizeOversizedImageError(errorMessage: string): string {
  const stripped = errorMessage.replace(LEADING_413_PREFIX_RE, "").replace(/\b413\b/g, "HTTP_413").trim();
  return `OpenRouter image payload rejected (HTTP_413_IMAGE_LIMIT): ${stripped || "Downloaded image content exceeds provider limit."}`;
}

export function isLarvaSubagentProcess(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.LARVA_PI_LAUNCHED === "1" || Number(env.LARVA_PI_SUBAGENT_DEPTH) > 0;
}

const NON_CONTEXT_LEAF_ENTRY_TYPES = new Set(["usage", "label", "session_info"]);

export type SessionLeafLookup = {
  getLeafId: () => string | null | undefined;
  getEntry?: (id: string) => { id: string; parentId: string | null; type: string } | undefined;
};

export function resolveEffectiveContextLeafId(sessionManager: SessionLeafLookup): string {
  const rawLeafId = sessionManager.getLeafId() ?? "";
  if (!rawLeafId || typeof sessionManager.getEntry !== "function") {
    return rawLeafId;
  }
  const visited = new Set<string>();
  let currentId: string | null = rawLeafId;
  while (currentId && !visited.has(currentId)) {
    visited.add(currentId);
    const entry = sessionManager.getEntry(currentId);
    if (!entry) break;
    if (!NON_CONTEXT_LEAF_ENTRY_TYPES.has(entry.type)) {
      return entry.id;
    }
    currentId = entry.parentId;
  }
  return currentId ?? "";
}

export function resolveIdleCompactThresholdTokens(
  ctx: Pick<ExtensionContext, "model"> & { mode?: unknown },
  env: NodeJS.ProcessEnv = process.env,
): number | null {
  if (isLarvaSubagentProcess(env)) return null;
  if (ctx.mode !== undefined && ctx.mode !== "tui") return null;
  const contextWindow = ctx.model?.contextWindow;
  if (typeof contextWindow !== "number" || !Number.isFinite(contextWindow) || contextWindow <= 0) {
    return null;
  }
  return contextWindow >= LARGE_WINDOW_MIN_CONTEXT_TOKENS
    ? LARGE_WINDOW_COMPACT_THRESHOLD_TOKENS
    : MEDIUM_WINDOW_COMPACT_THRESHOLD_TOKENS;
}

export type ProviderResilienceOptions = {
  idleCompactCooldownMs?: number;
  idleSettleDelayMs?: number;
  now?: () => number;
};

export default function providerResilienceExtension(
  pi: ExtensionAPI,
  env: NodeJS.ProcessEnv = process.env,
  options: ProviderResilienceOptions = {},
) {
  const idleCompactCooldownMs = options.idleCompactCooldownMs ?? IDLE_COMPACT_COOLDOWN_MS;
  const idleSettleDelayMs = options.idleSettleDelayMs ?? IDLE_SETTLE_DELAY_MS;
  const getNow = options.now ?? Date.now;

  let silentStopRetries = 0;
  let vertexMalformedRetries = 0;
  let geminiRoleLeakRetries = 0;
  let compactionInFlight = false;
  let lastCompactLeafId: string | undefined;
  let lastCompactAttemptAt = 0;
  let pendingSettleTimer: ReturnType<typeof setTimeout> | undefined;
  let deferredSettleAfterCompact:
    | { ctx: ExtensionContext; sessionId: string; contextLeafId: string }
    | undefined;

  const clearPendingSettleTimer = () => {
    if (pendingSettleTimer !== undefined) {
      clearTimeout(pendingSettleTimer);
      pendingSettleTimer = undefined;
    }
  };

  const resetRetryCounters = () => {
    silentStopRetries = 0;
    vertexMalformedRetries = 0;
    geminiRoleLeakRetries = 0;
  };

  const resetSessionState = () => {
    clearPendingSettleTimer();
    deferredSettleAfterCompact = undefined;
    resetRetryCounters();
    compactionInFlight = false;
    lastCompactLeafId = undefined;
    lastCompactAttemptAt = 0;
  };

  pi.on("session_start", async () => {
    resetSessionState();
  });

  pi.on("session_tree", async () => {
    clearPendingSettleTimer();
    deferredSettleAfterCompact = undefined;
    resetRetryCounters();
  });

  pi.on("session_shutdown", async () => {
    clearPendingSettleTimer();
    deferredSettleAfterCompact = undefined;
    compactionInFlight = false;
    resetRetryCounters();
  });

  pi.on("agent_end", async (event, ctx) => {
    // Pi also emits agent_end between attempts, before deciding on native retry.
    // Keep the retry counters until that retry sequence settles.
    const last = event.messages.findLast((message) => message.role === "assistant");
    if (last?.role === "assistant" && last.stopReason === "error" &&
        !isContextOverflow(last, ctx.model?.contextWindow) && isRetryableAssistantError(last)) {
      return;
    }
    resetRetryCounters();
  });

  pi.on("message_start", async (event) => {
    const msg = (event as { message?: { role?: unknown } }).message;
    if (msg?.role === "user") {
      resetRetryCounters();
    }
  });

  pi.on("context", async (event, ctx) => {
    const messages = (event as { messages?: unknown[] }).messages;
    if (!Array.isArray(messages) || messages.length === 0) {
      return;
    }
    let anyChanged = false;
    const sanitized = messages.map((raw) => {
      if (!raw || typeof raw !== "object") return raw;
      const res = sanitizeGeminiAssistantMessage(raw as AssistantMessageLike);
      if (res.changed) anyChanged = true;
      return res.message;
    });
    const prepared = prepareGeminiCrossModelMessages(sanitized as ContextMessageLike[], ctx.model);
    if (prepared.changed) {
      anyChanged = true;
    }
    if (anyChanged) {
      return { messages: prepared.messages as typeof event.messages };
    }
  });

  pi.on("message_end", async (event, ctx) => {
    const msg = (event as { message?: AssistantMessageLike }).message;
    if (!msg || msg.role !== "assistant") {
      return;
    }

    if (msg.stopReason === "aborted") {
      resetRetryCounters();
      return;
    }

    const errorMessage = typeof msg.errorMessage === "string" ? msg.errorMessage : "";
    if (errorMessage.includes("Nunc local ")) {
      return;
    }

    if (msg.provider === "openrouter") {
      // 1. Normalize 413 image-size errors BEFORE generic retry handling so overflow.js
      //    does not misclassify image byte limits as context-window exhaustion.
      if (msg.stopReason === "error" && IMAGE_SIZE_ERROR_RE.test(errorMessage)) {
        let rewrittenError = normalizeOversizedImageError(errorMessage);
        let candidate = { ...msg, errorMessage: rewrittenError } as Parameters<typeof isRetryableAssistantError>[0];
        if (isRetryableAssistantError(candidate) || isContextOverflow(candidate, ctx.model?.contextWindow)) {
          rewrittenError = "OpenRouter image payload rejected (HTTP_413_IMAGE_LIMIT): Downloaded image content exceeds provider byte limit.";
          candidate = { ...msg, errorMessage: rewrittenError } as Parameters<typeof isRetryableAssistantError>[0];
        }
        return { message: candidate as unknown as typeof event.message };
      }

      // 2. Bounded recovery for silent empty "stop" exits (empty content or thinking-only).
      if (msg.stopReason === "stop") {
        if (hasNonEmptyTextOrToolCall(msg.content)) {
          resetRetryCounters();
          return;
        }

        silentStopRetries += 1;
        if (silentStopRetries <= MAX_SILENT_STOP_RETRIES) {
          return {
            message: {
              ...msg,
              stopReason: "error",
              errorMessage: `OpenRouter server_error: silent empty stop response (attempt ${silentStopRetries}/${MAX_SILENT_STOP_RETRIES})`,
            } as unknown as typeof event.message,
          };
        }

        return {
          message: {
            ...msg,
            stopReason: "error",
            errorMessage: `OpenRouter empty response: model returned stopReason=stop with no text or tool calls after ${MAX_SILENT_STOP_RETRIES} retries`,
          } as unknown as typeof event.message,
        };
      }

      if (msg.stopReason === "toolUse" || msg.stopReason === "length") {
        resetRetryCounters();
        return;
      }

      // 3. Route transient OpenRouter stream errors missing from pi-ai's retry regex
      //    into Pi's native backoff retry, while honoring overflow and quota/billing exclusions.
      if (msg.stopReason === "error" && OPENROUTER_RETRYABLE_GAP_RE.test(errorMessage)) {
        const original = msg as Parameters<typeof isRetryableAssistantError>[0];
        if (isContextOverflow(original, ctx.model?.contextWindow)) {
          return;
        }
        if (isRetryableAssistantError(original)) {
          return;
        }
        const prefixed = {
          ...msg,
          errorMessage: `OpenRouter server_error: ${errorMessage}`,
        } as Parameters<typeof isRetryableAssistantError>[0];
        if (isRetryableAssistantError(prefixed)) {
          return { message: prefixed as unknown as typeof event.message };
        }
      }
      return;
    }

    if (
      msg.provider === "google-vertex" ||
      msg.provider === "google-generative-ai" ||
      msg.provider === "google-gemini-cli"
    ) {
      const sanitized = sanitizeGeminiAssistantMessage(msg);
      const artifactFiltered = stripGeminiHallucinatedSubagentArtifactReads(sanitized.message);
      const effectiveMsg = artifactFiltered.message;
      const effectiveChanged = sanitized.changed || artifactFiltered.changed;

      if (sanitized.roleLeak && (msg.stopReason === "stop" || msg.stopReason === "toolUse")) {
        geminiRoleLeakRetries += 1;
        if (geminiRoleLeakRetries <= MAX_VERTEX_MALFORMED_RETRIES) {
          const candidate = {
            ...msg,
            stopReason: "error",
            errorMessage: `Google Vertex server_error: Gemini leaked turn boundary or fabricated runtime event (attempt ${geminiRoleLeakRetries}/${MAX_VERTEX_MALFORMED_RETRIES})`,
          } as Parameters<typeof isRetryableAssistantError>[0];
          if (isRetryableAssistantError(candidate)) {
            return { message: candidate as unknown as typeof event.message };
          }
        }
        return { message: effectiveMsg as unknown as typeof event.message };
      }

      if (effectiveMsg.stopReason === "stop" || effectiveMsg.stopReason === "length") {
        if (hasNonEmptyTextOrToolCall(effectiveMsg.content)) {
          resetRetryCounters();
          if (effectiveChanged) {
            return { message: effectiveMsg as unknown as typeof event.message };
          }
          return;
        }

        silentStopRetries += 1;
        if (silentStopRetries <= MAX_SILENT_STOP_RETRIES) {
          return {
            message: {
              ...effectiveMsg,
              stopReason: "error",
              errorMessage: `Google Vertex server_error: silent empty ${effectiveMsg.stopReason} response (attempt ${silentStopRetries}/${MAX_SILENT_STOP_RETRIES})`,
            } as unknown as typeof event.message,
          };
        }

        return {
          message: {
            ...effectiveMsg,
            stopReason: "error",
            errorMessage: `Google Vertex empty response: model returned stopReason=${effectiveMsg.stopReason} with no text or tool calls after ${MAX_SILENT_STOP_RETRIES} retries`,
          } as unknown as typeof event.message,
        };
      }

      if (effectiveMsg.stopReason === "toolUse") {
        resetRetryCounters();
        if (effectiveChanged) {
          return { message: effectiveMsg as unknown as typeof event.message };
        }
        return;
      }

      if (msg.stopReason === "error") {
        if (VERTEX_MALFORMED_RE.test(errorMessage)) {
          const recovered = recoverGeminiMalformedStopPayload(effectiveMsg);
          if (recovered.recovered) {
            resetRetryCounters();
            return { message: recovered.message as unknown as typeof event.message };
          }

          const original = msg as Parameters<typeof isRetryableAssistantError>[0];
          if (isContextOverflow(original, ctx.model?.contextWindow)) {
            return;
          }
          if (isRetryableAssistantError(original)) {
            return;
          }

          vertexMalformedRetries += 1;
          if (vertexMalformedRetries <= MAX_VERTEX_MALFORMED_RETRIES) {
            const prefixed = {
              ...msg,
              errorMessage: `Google Vertex server_error: ${errorMessage} (attempt ${vertexMalformedRetries}/${MAX_VERTEX_MALFORMED_RETRIES})`,
            } as Parameters<typeof isRetryableAssistantError>[0];
            if (isRetryableAssistantError(prefixed)) {
              return { message: prefixed as unknown as typeof event.message };
            }
          }

          return {
            message: {
              ...msg,
              errorMessage: `${errorMessage} (after ${MAX_VERTEX_MALFORMED_RETRIES} retries)`,
            } as unknown as typeof event.message,
          };
        }
      }
    }
  });

  const finishCompactionAttempt = () => {
    compactionInFlight = false;
    const deferred = deferredSettleAfterCompact;
    deferredSettleAfterCompact = undefined;
    if (
      deferred &&
      deferred.ctx.sessionManager.getSessionId() === deferred.sessionId &&
      resolveEffectiveContextLeafId(deferred.ctx.sessionManager) === deferred.contextLeafId &&
      deferred.contextLeafId !== lastCompactLeafId
    ) {
      scheduleIdleCompact(deferred.ctx, deferred.sessionId, deferred.contextLeafId, idleSettleDelayMs);
    }
  };

  const scheduleIdleCompact = (
    ctx: ExtensionContext,
    sessionId: string,
    expectedContextLeafId: string,
    delayMs: number,
  ) => {
    clearPendingSettleTimer();
    pendingSettleTimer = setTimeout(() => {
      pendingSettleTimer = undefined;
      if (ctx.sessionManager.getSessionId() !== sessionId) return;
      const currentContextLeafId = resolveEffectiveContextLeafId(ctx.sessionManager);
      if (currentContextLeafId !== expectedContextLeafId) return;
      if (compactionInFlight) {
        deferredSettleAfterCompact = { ctx, sessionId, contextLeafId: currentContextLeafId };
        return;
      }
      if (!ctx.isIdle() || ctx.hasPendingMessages()) return;
      const thresholdTokens = resolveIdleCompactThresholdTokens(ctx, env);
      if (thresholdTokens === null) return;

      const tokens = ctx.getContextUsage()?.tokens ?? 0;
      if (tokens <= thresholdTokens) return;
      if (currentContextLeafId === lastCompactLeafId) return;

      const now = getNow();
      const elapsed = now - lastCompactAttemptAt;
      if (lastCompactAttemptAt > 0 && elapsed < idleCompactCooldownMs) {
        scheduleIdleCompact(
          ctx,
          sessionId,
          currentContextLeafId,
          Math.max(idleSettleDelayMs, idleCompactCooldownMs - elapsed),
        );
        return;
      }

      compactionInFlight = true;
      deferredSettleAfterCompact = undefined;
      lastCompactLeafId = currentContextLeafId;
      lastCompactAttemptAt = now;

      try {
        ctx.compact({
          onComplete: finishCompactionAttempt,
          onError: finishCompactionAttempt,
        });
      } catch {
        finishCompactionAttempt();
      }
    }, delayMs);
    pendingSettleTimer.unref?.();
  };

  pi.on("session_before_compact", async () => {
    compactionInFlight = true;
  });

  pi.on("session_compact", async (_event, ctx) => {
    clearPendingSettleTimer();
    deferredSettleAfterCompact = undefined;
    compactionInFlight = false;
    lastCompactAttemptAt = getNow();
    if (ctx?.sessionManager) {
      lastCompactLeafId = resolveEffectiveContextLeafId(ctx.sessionManager);
    }
  });

  pi.on("session_compact_failed", async () => {
    finishCompactionAttempt();
  });

  pi.on("agent_settled", async (event, ctx) => {
    clearPendingSettleTimer();
    resetRetryCounters();
    if (event.aborted) return;

    const sessionId = ctx.sessionManager.getSessionId();
    const contextLeafId = resolveEffectiveContextLeafId(ctx.sessionManager);
    scheduleIdleCompact(ctx, sessionId, contextLeafId, idleSettleDelayMs);
  });
}
