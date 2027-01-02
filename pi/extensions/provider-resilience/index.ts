import {
  clampThinkingLevel,
  isContextOverflow,
  isRetryableAssistantError,
  type Api,
  type Model,
  type Provider,
  type ProviderStreamOptions,
  type SimpleStreamOptions,
  type ThinkingLevel,
} from "@earendil-works/pi-ai";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import {
  buildSessionProjection,
  DEFAULT_COMPACTION_SETTINGS,
  estimateTokens,
  getAgentDir,
  sessionEntryToContextMessages,
  SettingsManager,
  type CompactionSettings,
  type ExtensionAPI,
  type ExtensionContext,
  type ProjectedSessionEntry,
  type SessionEntry,
} from "@earendil-works/pi-coding-agent";

export const BASE_IDLE_COMPACT_THRESHOLD_TOKENS = 200_000;
export const EXPANDED_IDLE_COMPACT_THRESHOLD_TOKENS = 260_000;
export const EXPANDED_HARD_TRIGGER_MIN_TOKENS = 350_000;
export const IDLE_COMPACT_MIN_RETIRE_TOKENS = 40_000;
export const IDLE_COMPACT_COOLDOWN_MS = 60_000;
export const IDLE_SETTLE_DELAY_MS = 50;
export const MAX_SILENT_STOP_RETRIES = 2;
export const MAX_SILENT_LENGTH_RETRIES = 1;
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

export const GOOGLE_SKIP_THOUGHT_SIGNATURE = "skip_thought_signature_validator";
const GOOGLE_THOUGHT_SIGNATURE_APIS = new Set(["google-vertex", "google-generative-ai", "google-gemini-cli"]);
const DISCRETE_GOOGLE_THINKING_LEVELS = new Set(["minimal", "low", "medium", "high", "xhigh"]);
const DISCRETE_GOOGLE_API_LEVELS = new Set(["MINIMAL", "LOW", "MEDIUM", "HIGH", "XHIGH"]);

type DiscreteGoogleModelLike = {
  id?: unknown;
  reasoning?: unknown;
  thinkingLevelMap?: Record<string, unknown> | null;
};

type DiscreteGoogleStreamOptionsLike = SimpleStreamOptions &
  ProviderStreamOptions & {
    thinking?: {
      enabled?: unknown;
      level?: unknown;
    } | null;
  };

// Pi 1.10.0 checks `/gemini-(\d+)/` before enabling discrete Google thinkingLevel.
// Unnumbered Gemini 4+ models such as `gemini-helium` reject `thinkingBudget` with HTTP 400
// and require discrete `thinkingConfig.thinkingLevel` (`MINIMAL`..`XHIGH`).
export function needsDiscreteGoogleThinkingLevel(model?: DiscreteGoogleModelLike | null): boolean {
  if (!model || model.reasoning !== true || typeof model.id !== "string") {
    return false;
  }
  if (/gemini-\d+/i.test(model.id)) {
    return false;
  }
  if (/^gemini-helium(?:$|-)/i.test(model.id)) {
    return true;
  }
  const levelMap = model.thinkingLevelMap;
  if (!levelMap || typeof levelMap !== "object") {
    return false;
  }
  return Object.values(levelMap).some(
    (mapped) => typeof mapped === "string" && DISCRETE_GOOGLE_THINKING_LEVELS.has(mapped.toLowerCase()),
  );
}

export function resolveDiscreteGoogleThinkingLevel(
  model: DiscreteGoogleModelLike,
  options?: DiscreteGoogleStreamOptionsLike,
): { level: string; includeThoughts: boolean } {
  const rawThinking = options?.thinking;
  if (rawThinking && typeof rawThinking === "object") {
    if (typeof rawThinking.level === "string" && DISCRETE_GOOGLE_API_LEVELS.has(rawThinking.level.toUpperCase())) {
      return {
        level: rawThinking.level.toUpperCase(),
        includeThoughts: rawThinking.enabled !== false,
      };
    }
    if (rawThinking.enabled === false) {
      return { level: "MINIMAL", includeThoughts: false };
    }
  }

  const reasoning = options?.reasoning as string | undefined;
  if (!reasoning || reasoning === "off") {
    return { level: "MINIMAL", includeThoughts: false };
  }

  const clamped = clampThinkingLevel(model as Model<Api>, reasoning as ThinkingLevel);
  const mapped = model.thinkingLevelMap?.[clamped] ?? clamped;
  const candidate = typeof mapped === "string" ? mapped.toUpperCase() : String(clamped).toUpperCase();
  return {
    level: DISCRETE_GOOGLE_API_LEVELS.has(candidate) ? candidate : "MINIMAL",
    includeThoughts: true,
  };
}

export function adaptGoogleThinkingBudgetPayload<T>(
  payload: T,
  model?: DiscreteGoogleModelLike | null,
  options?: DiscreteGoogleStreamOptionsLike,
): T {
  if (!needsDiscreteGoogleThinkingLevel(model) || !payload || typeof payload !== "object") {
    return payload;
  }
  const config = (payload as { config?: unknown }).config;
  if (!config || typeof config !== "object") {
    return payload;
  }
  const thinkingConfig = (config as { thinkingConfig?: unknown }).thinkingConfig;
  if (
    !thinkingConfig ||
    typeof thinkingConfig !== "object" ||
    !("thinkingBudget" in thinkingConfig) ||
    "thinkingLevel" in thinkingConfig
  ) {
    return payload;
  }

  const {
    thinkingBudget: _dropped,
    includeThoughts,
    ...restThinking
  } = thinkingConfig as Record<string, unknown>;
  const resolved = resolveDiscreteGoogleThinkingLevel(model, options);
  const keepThoughts = includeThoughts === true || (includeThoughts === undefined && resolved.includeThoughts);
  const nextThinkingConfig: Record<string, unknown> = {
    ...restThinking,
    ...(keepThoughts ? { includeThoughts: true } : {}),
    thinkingLevel: resolved.level,
  };

  return {
    ...(payload as Record<string, unknown>),
    config: {
      ...(config as Record<string, unknown>),
      thinkingConfig: nextThinkingConfig,
    },
  } as T;
}

export function adaptDiscreteGoogleThinkingOptions<T extends DiscreteGoogleStreamOptionsLike>(
  model?: DiscreteGoogleModelLike | null,
  options?: T,
): T | undefined {
  if (!needsDiscreteGoogleThinkingLevel(model)) {
    return options;
  }
  const callerOnPayload = options?.onPayload;
  return {
    ...(options ?? {}),
    onPayload: async (payload: unknown, payloadModel: Model<Api>) => {
      const adapted = adaptGoogleThinkingBudgetPayload(payload, model, options);
      if (callerOnPayload) {
        const next = await callerOnPayload(adapted, payloadModel);
        return next === undefined ? adapted : next;
      }
      return adapted;
    },
  } as T;
}

export function wrapDiscreteGoogleThinkingProvider(base: Provider): Provider {
  return {
    ...base,
    stream: (model, context, options) =>
      base.stream(model, context, adaptDiscreteGoogleThinkingOptions(model, options)),
    streamSimple: (model, context, options) =>
      base.streamSimple(model, context, adaptDiscreteGoogleThinkingOptions(model, options)),
  };
}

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

// Adapt same-turn functionCall thoughtSignature values here until @earendil-works/pi-ai
// handles Gemini model switches without dropping the signature on the wire.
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

function isGoogleGeminiMessage(msg: AssistantMessageLike | undefined): boolean {
  if (!msg || msg.role !== "assistant") return false;
  const api = typeof (msg as { api?: unknown }).api === "string" ? (msg as { api?: string }).api : undefined;
  return (
    msg.provider === "google-vertex" ||
    msg.provider === "google" ||
    msg.provider === "google-generative-ai" ||
    msg.provider === "google-gemini-cli" ||
    (api !== undefined && GOOGLE_THOUGHT_SIGNATURE_APIS.has(api))
  );
}

export function sanitizeGeminiAssistantMessage<T extends AssistantMessageLike>(
  msg: T,
): { message: T; changed: boolean; roleLeak: boolean } {
  if (!isGoogleGeminiMessage(msg)) {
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

type AssistantMessageLike = {
  role?: unknown;
  provider?: unknown;
  stopReason?: unknown;
  errorMessage?: unknown;
  content?: unknown;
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
  compactionSettings?: Pick<CompactionSettings, "reserveTokens"> | null,
): number | null {
  if (ctx.mode !== undefined && ctx.mode !== "tui") return null;
  const contextWindow = ctx.model?.contextWindow;
  if (typeof contextWindow !== "number" || !Number.isFinite(contextWindow) || contextWindow <= 0) {
    return null;
  }
  const reserveTokens = compactionSettings?.reserveTokens;
  if (typeof reserveTokens === "number" && Number.isFinite(reserveTokens)) {
    const hardTrigger = contextWindow - reserveTokens;
    if (hardTrigger <= 0) return null;
    // Models whose Pi hard trigger is below BASE_IDLE_COMPACT_THRESHOLD_TOKENS (e.g. 190K)
    // compact via Pi's native hard trigger first; idle compaction stays at the 200K floor.
    return hardTrigger >= EXPANDED_HARD_TRIGGER_MIN_TOKENS
      ? EXPANDED_IDLE_COMPACT_THRESHOLD_TOKENS
      : BASE_IDLE_COMPACT_THRESHOLD_TOKENS;
  }
  return BASE_IDLE_COMPACT_THRESHOLD_TOKENS;
}

export type IdleCompactionReadiness = {
  canPrepare: boolean;
  retireableTokens: number;
};

type ProjectedCompactionMessage = ProjectedSessionEntry["messages"][number];

function isCompactionCutPointMessage(message: ProjectedCompactionMessage): boolean {
  switch (message.role) {
    case "user":
    case "assistant":
    case "bashExecution":
    case "custom":
    case "branchSummary":
    case "compactionSummary":
      return true;
    default:
      return false;
  }
}

function isCompactionTurnStartMessage(message: ProjectedCompactionMessage): boolean {
  switch (message.role) {
    case "user":
    case "bashExecution":
    case "custom":
    case "branchSummary":
    case "compactionSummary":
      return true;
    default:
      return false;
  }
}

function getProjectedEntryMessagesForCompaction(entry: ProjectedSessionEntry): ProjectedCompactionMessage[] {
  if (entry.sourceEntry.type === "compaction") return [];
  return entry.messages.filter((message) => message.role !== "system");
}

function isNuncMemoryCarrierMessage(message: ProjectedCompactionMessage): boolean {
  return message.role === "custom" && (message as { customType?: unknown }).customType === "nunc-memory";
}

export function inspectIdleCompactionReadiness(
  pathEntries: readonly SessionEntry[],
  settings: CompactionSettings = DEFAULT_COMPACTION_SETTINGS,
): IdleCompactionReadiness {
  if (
    !settings.enabled ||
    pathEntries.length === 0 ||
    pathEntries[pathEntries.length - 1]?.type === "compaction"
  ) {
    return { canPrepare: false, retireableTokens: 0 };
  }

  const projection = buildSessionProjection(pathEntries as SessionEntry[]);
  const projectedEntries = projection.entries;
  const prevCompactionIndex = projectedEntries.findIndex(
    (entry) => entry.sourceEntry.type === "compaction" && entry.messages.length > 0,
  );
  const boundaryStart = prevCompactionIndex >= 0 ? prevCompactionIndex + 1 : 0;
  const boundaryEnd = projectedEntries.length;

  const cutPoints: number[] = [];
  for (let i = boundaryStart; i < boundaryEnd; i += 1) {
    const entry = projectedEntries[i];
    if (entry.sourceEntry.type !== "compaction" && entry.messages.some(isCompactionCutPointMessage)) {
      cutPoints.push(i);
    }
  }

  let cutIndex = cutPoints.length > 0 ? cutPoints[0] : boundaryStart;
  if (cutPoints.length > 0) {
    let accumulatedTokens = 0;
    let exceededBudget = false;
    for (let i = boundaryEnd - 1; i >= boundaryStart; i -= 1) {
      const messageTokens = projectedEntries[i].messages.reduce((sum, message) => sum + estimateTokens(message), 0);
      if (messageTokens === 0) continue;
      accumulatedTokens += messageTokens;
      if (accumulatedTokens >= settings.keepRecentTokens) {
        exceededBudget = true;
        cutIndex = cutPoints.find((candidate) => candidate >= i) ?? cutPoints[cutPoints.length - 1];
        break;
      }
    }

    const suffix = projectedEntries.slice(cutIndex + 1, boundaryEnd);
    const isIntrinsicallyVisible = (entry: ProjectedSessionEntry) =>
      entry.sourceEntry.type !== "context_edit" && sessionEntryToContextMessages(entry.sourceEntry).length > 0;
    const isOmitted = (entry: ProjectedSessionEntry) =>
      isIntrinsicallyVisible(entry) && entry.messages.length === 0;
    const omittedSuffixIds = new Set(suffix.filter(isOmitted).map((entry) => entry.sourceEntry.id));
    const hasExternalReplacement = suffix.some(
      (entry) =>
        entry.sourceEntry.type === "context_edit" &&
        entry.sourceEntry.replacement !== null &&
        !omittedSuffixIds.has(entry.sourceEntry.targetId),
    );
    const isRecoveryOmissionSuffix =
      exceededBudget &&
      !hasExternalReplacement &&
      suffix.some(
        (entry) =>
          entry.sourceEntry.type === "message" &&
          entry.sourceEntry.message.role === "assistant" &&
          isOmitted(entry),
      ) &&
      suffix.every(
        (entry) =>
          entry.sourceEntry.type !== "compaction" && (!isIntrinsicallyVisible(entry) || isOmitted(entry)),
      );
    if (isRecoveryOmissionSuffix) {
      cutIndex += 1;
    }

    while (cutIndex > boundaryStart) {
      const previous = projectedEntries[cutIndex - 1];
      if (previous.sourceEntry.type === "compaction" || previous.messages.length > 0) break;
      cutIndex -= 1;
    }
  }

  const firstKeptEntry = projectedEntries[cutIndex]?.sourceEntry;
  if (!firstKeptEntry?.id) {
    return { canPrepare: false, retireableTokens: 0 };
  }

  const startsTurn =
    projectedEntries[cutIndex].sourceEntry.type !== "compaction" &&
    projectedEntries[cutIndex].messages.some(isCompactionTurnStartMessage);
  let turnStartIndex = -1;
  if (!startsTurn) {
    for (let i = cutIndex; i >= boundaryStart; i -= 1) {
      if (
        projectedEntries[i].sourceEntry.type !== "compaction" &&
        projectedEntries[i].messages.some(isCompactionTurnStartMessage)
      ) {
        turnStartIndex = i;
        break;
      }
    }
  }

  const isSplitTurn = !startsTurn && turnStartIndex !== -1;
  const historyEnd = isSplitTurn ? turnStartIndex : cutIndex;
  const messagesToSummarize = projectedEntries
    .slice(boundaryStart, historyEnd)
    .flatMap(getProjectedEntryMessagesForCompaction);
  const turnPrefixMessages = isSplitTurn
    ? projectedEntries.slice(turnStartIndex, cutIndex).flatMap(getProjectedEntryMessagesForCompaction)
    : [];
  if (messagesToSummarize.length === 0 && turnPrefixMessages.length === 0) {
    return { canPrepare: false, retireableTokens: 0 };
  }

  const nonCarrierToRetire = [...messagesToSummarize, ...turnPrefixMessages].filter(
    (message) => !isNuncMemoryCarrierMessage(message),
  );
  const nonCarrierKept = projectedEntries
    .slice(cutIndex, boundaryEnd)
    .flatMap(getProjectedEntryMessagesForCompaction)
    .filter((message) => !isNuncMemoryCarrierMessage(message));
  if (nonCarrierToRetire.length === 0 || nonCarrierKept.length === 0) {
    return { canPrepare: true, retireableTokens: 0 };
  }

  const retireableTokens = nonCarrierToRetire.reduce((sum, message) => sum + estimateTokens(message), 0);
  return { canPrepare: true, retireableTokens };
}

function resolveHostCompactionSettings(
  ctx: Pick<ExtensionContext, "cwd" | "model"> & { isProjectTrusted?: () => boolean },
): CompactionSettings | null {
  if (typeof ctx.cwd !== "string" || ctx.cwd.length === 0) {
    return DEFAULT_COMPACTION_SETTINGS;
  }
  try {
    const projectTrusted = typeof ctx.isProjectTrusted === "function" ? ctx.isProjectTrusted() : false;
    const manager = SettingsManager.create(ctx.cwd, getAgentDir(), { projectTrusted });
    return manager.getCompactionSettings(ctx.model);
  } catch {
    return null;
  }
}

type DeferredSettle = { ctx: ExtensionContext; sessionId: string; contextLeafId: string };

type LarvaRuntimeState = {
  readiness: "initializing" | "ready" | "reloading" | "stopped";
  isLaunchedChild: boolean;
  subagentDepth: number;
  subagents: { inFlightTotal: number };
};

function larvaFleetIdle(state: LarvaRuntimeState): boolean {
  return state.readiness === "ready" && state.subagents.inFlightTotal === 0;
}

export type ProviderResilienceOptions = {
  idleCompactCooldownMs?: number;
  idleCompactMinRetireTokens?: number;
  idleSettleDelayMs?: number;
  getCompactionSettings?: (ctx: ExtensionContext) => CompactionSettings | null;
  now?: () => number;
};

export default function providerResilienceExtension(
  pi: ExtensionAPI,
  env: NodeJS.ProcessEnv = process.env,
  options: ProviderResilienceOptions = {},
) {
  const idleCompactCooldownMs = options.idleCompactCooldownMs ?? IDLE_COMPACT_COOLDOWN_MS;
  const idleCompactMinRetireTokens = options.idleCompactMinRetireTokens ?? IDLE_COMPACT_MIN_RETIRE_TOKENS;
  const idleSettleDelayMs = options.idleSettleDelayMs ?? IDLE_SETTLE_DELAY_MS;
  const getCompactionSettings = options.getCompactionSettings ?? resolveHostCompactionSettings;
  const getNow = options.now ?? Date.now;

  let silentStopRetries = 0;
  let vertexMalformedRetries = 0;
  let geminiRoleLeakRetries = 0;
  let compactionInFlight = false;
  let lastCompactLeafId: string | undefined;
  let lastCompactAttemptAt = 0;
  let pendingSettleTimer: ReturnType<typeof setTimeout> | undefined;
  let deferredSettleAfterCompact: DeferredSettle | undefined;
  let deferredSettleForLarva: DeferredSettle | undefined;
  let sawLarvaRuntimeState = false;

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

  const clearSettles = () => {
    clearPendingSettleTimer();
    deferredSettleAfterCompact = undefined;
    deferredSettleForLarva = undefined;
  };

  const resetSessionState = () => {
    clearSettles();
    resetRetryCounters();
    compactionInFlight = false;
    lastCompactLeafId = undefined;
    lastCompactAttemptAt = 0;
  };

  if (typeof pi.registerProvider === "function") {
    for (const baseProvider of builtinProviders()) {
      if (baseProvider.id === "google-vertex" || baseProvider.id === "google") {
        pi.registerProvider(wrapDiscreteGoogleThinkingProvider(baseProvider));
      }
    }
  }

  pi.on("session_start", async () => {
    resetSessionState();
  });

  pi.on("session_tree", async () => {
    clearSettles();
    resetRetryCounters();
  });

  pi.on("session_shutdown", async () => {
    unsubscribeLarva?.();
    clearSettles();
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
    const msg = event.message;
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
        if (isContextOverflow(msg, ctx.model?.contextWindow)) {
          return;
        }
        if (isRetryableAssistantError(msg)) {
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

    if (isGoogleGeminiMessage(msg)) {
      const { message: effectiveMsg, changed: effectiveChanged, roleLeak } = sanitizeGeminiAssistantMessage(msg);

      if (roleLeak && (msg.stopReason === "stop" || msg.stopReason === "toolUse")) {
        geminiRoleLeakRetries += 1;
        if (geminiRoleLeakRetries <= MAX_VERTEX_MALFORMED_RETRIES) {
          const candidate = {
            ...effectiveMsg,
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

        const isLength = effectiveMsg.stopReason === "length";
        const maxRetries = isLength ? MAX_SILENT_LENGTH_RETRIES : MAX_SILENT_STOP_RETRIES;
        silentStopRetries += 1;
        if (silentStopRetries <= maxRetries) {
          return {
            message: {
              ...effectiveMsg,
              stopReason: "error",
              errorMessage: `Google Vertex server_error: silent empty ${effectiveMsg.stopReason} response (attempt ${silentStopRetries}/${maxRetries})`,
            } as unknown as typeof event.message,
          };
        }

        const retryLabel = maxRetries === 1 ? "1 retry" : `${maxRetries} retries`;
        const lengthHint = isLength
          ? " (output token ceiling reached before completing text or tool calls; split large writes into modular files or targeted edits)"
          : "";
        return {
          message: {
            ...effectiveMsg,
            stopReason: "error",
            errorMessage: `Google Vertex empty response: model returned stopReason=${effectiveMsg.stopReason} with no text or tool calls${lengthHint} after ${retryLabel}`,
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

          if (isContextOverflow(msg, ctx.model?.contextWindow)) {
            return;
          }
          if (isRetryableAssistantError(msg)) {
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

  const resumeSettle = (deferred: DeferredSettle | undefined) => {
    if (
      deferred &&
      deferred.ctx.sessionManager.getSessionId() === deferred.sessionId &&
      resolveEffectiveContextLeafId(deferred.ctx.sessionManager) === deferred.contextLeafId &&
      deferred.contextLeafId !== lastCompactLeafId
    ) {
      scheduleIdleCompact(deferred.ctx, deferred.sessionId, deferred.contextLeafId, idleSettleDelayMs);
    }
  };

  const finishCompactionAttempt = () => {
    compactionInFlight = false;
    resumeSettle(deferredSettleAfterCompact);
    deferredSettleAfterCompact = undefined;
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
      let state: LarvaRuntimeState | undefined;
      pi.events?.emit?.("larva:get-runtime-state:v1", {
        reply(snapshot: LarvaRuntimeState) {
          sawLarvaRuntimeState = true;
          state = snapshot;
        },
      });
      if (state && (state.isLaunchedChild || state.subagentDepth > 0)) return;
      // An observed responder can disappear during reload. Silence is not an idle fleet.
      if (state ? !larvaFleetIdle(state) : sawLarvaRuntimeState) {
        deferredSettleForLarva = { ctx, sessionId, contextLeafId: currentContextLeafId };
        return;
      }
      if (!state && isLarvaSubagentProcess(env)) return;
      if (!ctx.isIdle() || ctx.hasPendingMessages()) return;
      const baseThresholdTokens = resolveIdleCompactThresholdTokens(ctx);
      if (baseThresholdTokens === null) return;

      const tokens = ctx.getContextUsage()?.tokens ?? 0;
      if (tokens <= baseThresholdTokens) return;
      if (currentContextLeafId === lastCompactLeafId) return;
      if (typeof ctx.sessionManager.getBranch !== "function") return;

      const compactionSettings = getCompactionSettings(ctx);
      if (!compactionSettings || !compactionSettings.enabled) return;
      const thresholdTokens = resolveIdleCompactThresholdTokens(ctx, compactionSettings);
      if (thresholdTokens === null || tokens <= thresholdTokens) return;
      const readiness = inspectIdleCompactionReadiness(
        ctx.sessionManager.getBranch(),
        compactionSettings,
      );
      if (!readiness.canPrepare || readiness.retireableTokens < idleCompactMinRetireTokens) {
        return;
      }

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

  const unsubscribeLarva = pi.events?.on?.("larva:runtime-state-changed:v1", (snapshot) => {
    sawLarvaRuntimeState = true;
    const state = snapshot as LarvaRuntimeState;
    if (!state.isLaunchedChild && state.subagentDepth === 0 && larvaFleetIdle(state)) {
      const deferred = deferredSettleForLarva;
      deferredSettleForLarva = undefined;
      resumeSettle(deferred);
    }
  });

  pi.on("session_before_compact", async () => {
    compactionInFlight = true;
  });

  pi.on("session_compact", async (_event, ctx) => {
    clearSettles();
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
    deferredSettleForLarva = undefined;
    resetRetryCounters();
    if (event.aborted) return;

    const sessionId = ctx.sessionManager.getSessionId();
    const contextLeafId = resolveEffectiveContextLeafId(ctx.sessionManager);
    scheduleIdleCompact(ctx, sessionId, contextLeafId, idleSettleDelayMs);
  });
}
