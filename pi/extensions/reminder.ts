import { truncateHead, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { Type } from "typebox";

// Session-local, one-shot reminders. Pending reminders survive /reload; leaving the session cancels them.
type PendingReminder = { id: string; dueAt: string; message: string };
type ReloadSnapshot = { nextId: number; pending: PendingReminder[]; createdAtMs?: number };
type ReloadStash = {
  bySessionId: Map<string, ReloadSnapshot>;
  byUi: WeakMap<object, ReloadSnapshot>;
};

const RELOAD_STASH_SYMBOL = Symbol.for("pi.reminder.reload-stash");
const TIMER_EVENT_PREFIX = "[TIMER_EVENT] ";
const REMINDER_STATE_ENTRY_TYPE = "reminder_state";
const SINGLE_SHOT_SECTION_ID = "pi_runtime_mode";
const SINGLE_SHOT_MARKER = "<!-- pi-runtime-mode:single-shot -->";
const MAX_TIMEOUT_MS = 2_147_483_647;
const LEGACY_RELOAD_GRACE_MS = 5_000;
const RELOAD_SNAPSHOT_TTL_MS = 15_000;

function isSingleShotMode(ctx: ExtensionContext | undefined): boolean {
  return ctx?.mode === "print" || ctx?.mode === "json";
}

function getReloadStash(): ReloadStash {
  const host = globalThis as typeof globalThis & { [RELOAD_STASH_SYMBOL]?: ReloadStash };
  host[RELOAD_STASH_SYMBOL] ??= { bySessionId: new Map(), byUi: new WeakMap() };
  return host[RELOAD_STASH_SYMBOL];
}

function parseReminderSeq(id: unknown): number {
  const match = typeof id === "string" ? /^reminder-(\d+)$/.exec(id) : null;
  const seq = match ? Number(match[1]) : 0;
  return Number.isSafeInteger(seq) && seq > 0 ? seq : 0;
}

function putReloadSnapshot(ctx: ExtensionContext | undefined, snapshot: ReloadSnapshot): void {
  const stash = getReloadStash();
  const now = Date.now();
  for (const [key, value] of stash.bySessionId) {
    if (typeof value.createdAtMs === "number" && now - value.createdAtMs > RELOAD_SNAPSHOT_TTL_MS) {
      stash.bySessionId.delete(key);
    }
  }
  const stamped: ReloadSnapshot = { ...snapshot, createdAtMs: now };
  const sessionId = ctx?.sessionManager?.getSessionId?.();
  if (typeof sessionId === "string" && sessionId.length > 0) {
    stash.bySessionId.set(sessionId, stamped);
    return;
  }
  if (ctx?.ui && typeof ctx.ui === "object") {
    stash.byUi.set(ctx.ui, stamped);
  }
}

function takeReloadSnapshot(ctx: ExtensionContext | undefined): ReloadSnapshot | undefined {
  const stash = getReloadStash();
  const now = Date.now();
  const fresh = (snapshot: ReloadSnapshot | undefined): ReloadSnapshot | undefined => {
    if (!snapshot) return undefined;
    if (typeof snapshot.createdAtMs === "number" && now - snapshot.createdAtMs > RELOAD_SNAPSHOT_TTL_MS) {
      return undefined;
    }
    return snapshot;
  };
  const sessionId = ctx?.sessionManager?.getSessionId?.();
  if (typeof sessionId === "string" && sessionId.length > 0) {
    const snapshot = stash.bySessionId.get(sessionId);
    stash.bySessionId.delete(sessionId);
    return fresh(snapshot);
  }
  if (ctx?.ui && typeof ctx.ui === "object") {
    const snapshot = stash.byUi.get(ctx.ui);
    stash.byUi.delete(ctx.ui);
    return fresh(snapshot);
  }
  return undefined;
}

function extractCustomReminderId(content: unknown): string | undefined {
  const text = typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content
          .filter((item): item is { type: string; text: string } =>
            Boolean(item && typeof item === "object" && (item as { type?: unknown }).type === "text" && typeof (item as { text?: unknown }).text === "string"))
          .map((item) => item.text)
          .join("\n")
      : "";
  if (!text.startsWith(TIMER_EVENT_PREFIX)) return undefined;
  try {
    const parsed = JSON.parse(text.slice(TIMER_EVENT_PREFIX.length)) as { id?: unknown };
    return typeof parsed?.id === "string" ? parsed.id : undefined;
  } catch {
    return undefined;
  }
}

function replayBranchReminders(ctx: ExtensionContext | undefined, nowMs: number): ReloadSnapshot {
  const entries = ctx?.sessionManager?.getBranch?.();
  if (!Array.isArray(entries)) return { nextId: 0, pending: [] };
  const callMessages = new Map<string, string>();
  const active = new Map<string, PendingReminder>();
  const explicitIds = new Set<string>();
  let maxId = 0;

  for (const raw of entries) {
    if (!raw || typeof raw !== "object") continue;
    const entry = raw as Record<string, unknown>;
    if (entry.type === "custom" && entry.customType === REMINDER_STATE_ENTRY_TYPE) {
      const data = (entry.data && typeof entry.data === "object" ? entry.data : {}) as Record<string, unknown>;
      const id = typeof data.id === "string" ? data.id : undefined;
      if (id) maxId = Math.max(maxId, parseReminderSeq(id));
      if (
        data.op === "schedule" &&
        id &&
        typeof data.dueAt === "string" &&
        Number.isFinite(Date.parse(data.dueAt)) &&
        typeof data.message === "string" &&
        data.message.trim()
      ) {
        active.set(id, { id, dueAt: data.dueAt, message: data.message });
        explicitIds.add(id);
      } else if (data.op === "cancel" && id) {
        active.delete(id);
        explicitIds.delete(id);
      }
      continue;
    }
    if (entry.type === "custom_message" && entry.customType === "reminder") {
      const firedId = extractCustomReminderId(entry.content);
      if (firedId) {
        maxId = Math.max(maxId, parseReminderSeq(firedId));
        active.delete(firedId);
      }
      continue;
    }
    if (entry.type !== "message" || !entry.message || typeof entry.message !== "object") continue;
    const msg = entry.message as Record<string, unknown>;
    if (msg.role === "custom" && msg.customType === "reminder") {
      const firedId = extractCustomReminderId(msg.content);
      if (firedId) {
        maxId = Math.max(maxId, parseReminderSeq(firedId));
        active.delete(firedId);
      }
      continue;
    }
    if (msg.role === "assistant" && Array.isArray(msg.content)) {
      for (const part of msg.content) {
        if (!part || typeof part !== "object") continue;
        const block = part as Record<string, unknown>;
        if (block.type !== "toolCall" || block.name !== "schedule_reminder" || typeof block.id !== "string") continue;
        const args = block.arguments as { message?: unknown } | undefined;
        if (typeof args?.message === "string") callMessages.set(block.id, args.message);
      }
      continue;
    }
    if (msg.role !== "toolResult") continue;
    const recordResult = (toolName: unknown, toolCallId: unknown, rawDetails: unknown, isError: unknown) => {
      const details = (rawDetails && typeof rawDetails === "object" ? rawDetails : {}) as Record<string, unknown>;
      if (toolName === "schedule_reminder" && isError !== true) {
        const id = typeof details.id === "string" ? details.id : undefined;
        const dueAt = typeof details.dueAt === "string" ? details.dueAt : undefined;
        const fromCall = typeof toolCallId === "string" ? callMessages.get(toolCallId) : undefined;
        const message = fromCall ?? (typeof details.message === "string" ? details.message : undefined);
        if (id) maxId = Math.max(maxId, parseReminderSeq(id));
        if (id && dueAt && Number.isFinite(Date.parse(dueAt)) && typeof message === "string" && message.trim()) {
          active.set(id, { id, dueAt, message });
        }
      } else if (toolName === "cancel_reminder") {
        const id = typeof details.id === "string" ? details.id : undefined;
        if (id) maxId = Math.max(maxId, parseReminderSeq(id));
        if (details.cancelled === true && id) active.delete(id);
      }
    };
    recordResult(msg.toolName, msg.toolCallId, msg.details, msg.isError);
    if (Array.isArray(msg.nestedCalls)) {
      for (const nested of msg.nestedCalls) {
        if (!nested || typeof nested !== "object") continue;
        const n = nested as Record<string, unknown>;
        const args = (n.arguments && typeof n.arguments === "object" ? n.arguments : {}) as Record<string, unknown>;
        const nestedDetails = (n.details && typeof n.details === "object" ? n.details : {}) as Record<string, unknown>;
        const mergedDetails =
          typeof nestedDetails.message === "string" || typeof args.message !== "string"
            ? nestedDetails
            : { ...nestedDetails, message: args.message };
        recordResult(n.toolName ?? n.name, n.toolCallId ?? n.id, mergedDetails, n.isError);
      }
    }
  }

  const pending = [...active.values()]
    .filter((item) => explicitIds.has(item.id) || Date.parse(item.dueAt) >= nowMs - LEGACY_RELOAD_GRACE_MS)
    .sort((a, b) => a.dueAt.localeCompare(b.dueAt));
  return { nextId: maxId, pending };
}

export default function (pi: ExtensionAPI) {
  type Reminder = PendingReminder & { timer: ReturnType<typeof setTimeout> };
  const reminders = new Map<string, Reminder>();
  const deferredDuringCompaction = new Map<string, PendingReminder>();
  let nextId = 0;
  let sessionActive = false;
  let compacting = false;
  let postManualCompactFlushTimer: ReturnType<typeof setTimeout> | undefined;
  let context: ExtensionContext | undefined;
  let refreshPanel: (() => void) | undefined;
  let closePanel: (() => void) | undefined;
  const clearPostManualCompactFlushTimer = () => {
    if (postManualCompactFlushTimer !== undefined) {
      clearTimeout(postManualCompactFlushTimer);
      postManualCompactFlushTimer = undefined;
    }
  };
  const list = (): PendingReminder[] => [...reminders.values(), ...deferredDuringCompaction.values()]
    .sort((a, b) => a.dueAt.localeCompare(b.dueAt))
    .map(({ id, dueAt, message }) => ({ id, dueAt, message }));
  const time = (dueAt: string) => new Date(dueAt).toLocaleString("en-GB", { hour12: false });
  const changed = () => {
    const pending = list();
    if (context?.hasUI) context.ui.setStatus("reminders", pending.length
      ? `⏰ ${pending.length}` : undefined);
    refreshPanel?.();
  };
  const deliver = ({ id, dueAt, message }: PendingReminder) => {
    pi.sendMessage(
      {
        customType: "reminder",
        content: `${TIMER_EVENT_PREFIX}${JSON.stringify({ id, due: dueAt, note: message })}`,
        display: true,
      },
      { triggerTurn: true, deliverAs: "steer" },
    );
  };
  const flushDeferredAfterCompaction = () => {
    if (compacting || !sessionActive || deferredDuringCompaction.size === 0) return;
    const ready = [...deferredDuringCompaction.values()].sort((a, b) => a.dueAt.localeCompare(b.dueAt));
    deferredDuringCompaction.clear();
    changed();
    for (const item of ready) deliver(item);
  };
  const arm = ({ id, dueAt, message }: PendingReminder, explicitDelayMs?: number) => {
    const existing = reminders.get(id);
    if (existing) clearTimeout(existing.timer);
    deferredDuringCompaction.delete(id);
    const delayMs = explicitDelayMs ?? Math.min(MAX_TIMEOUT_MS, Math.max(0, Date.parse(dueAt) - Date.now()));
    const timer = setTimeout(() => {
      if (!reminders.delete(id)) return;
      if (!sessionActive) return;
      if (compacting) {
        deferredDuringCompaction.set(id, { id, dueAt, message });
        changed();
        return;
      }
      changed();
      deliver({ id, dueAt, message });
    }, delayMs);
    reminders.set(id, { id, dueAt, message, timer });
  };
  const cancel = (id: string) => {
    let removed = false;
    const reminder = reminders.get(id);
    if (reminder) {
      clearTimeout(reminder.timer);
      reminders.delete(id);
      removed = true;
    } else if (deferredDuringCompaction.delete(id)) {
      removed = true;
    }
    if (!removed) return false;
    if (typeof (pi as { appendEntry?: unknown }).appendEntry === "function") {
      (pi as { appendEntry: (type: string, data: unknown) => void }).appendEntry(REMINDER_STATE_ENTRY_TYPE, {
        op: "cancel",
        id,
      });
    }
    changed();
    return true;
  };

  pi.on("session_before_compact", () => {
    clearPostManualCompactFlushTimer();
    compacting = true;
  });
  pi.on("session_compact", (event) => {
    compacting = false;
    clearPostManualCompactFlushTimer();
    if ((event as { reason?: unknown } | undefined)?.reason === "manual") {
      if (!sessionActive || deferredDuringCompaction.size === 0) return;
      postManualCompactFlushTimer = setTimeout(() => {
        postManualCompactFlushTimer = undefined;
        flushDeferredAfterCompaction();
      }, 0);
      postManualCompactFlushTimer.unref?.();
      return;
    }
    flushDeferredAfterCompaction();
  });
  pi.on("session_compact_failed", () => {
    clearPostManualCompactFlushTimer();
    compacting = false;
    flushDeferredAfterCompaction();
  });

  pi.on("before_agent_start", (event, ctx) => {
    const promptOptions = (
      event as { systemPromptOptions?: { sections?: Record<string, string> } } | undefined
    )?.systemPromptOptions;
    if (!isSingleShotMode(ctx)) {
      if (promptOptions?.sections) delete promptOptions.sections[SINGLE_SHOT_SECTION_ID];
      return;
    }
    const guidance =
      `${SINGLE_SHOT_MARKER}\n` +
      "Runtime mode is single-shot (`print`/`json`): Pi exits immediately when this turn finishes, with no post-exit callback or reminder delivery. " +
      "If this turn spawns subagents whose results it depends on, obtain them via a bounded `larva_subagent_wait` before finishing; do not schedule a reminder and yield.";
    if (promptOptions) {
      promptOptions.sections ??= {};
      promptOptions.sections[SINGLE_SHOT_SECTION_ID] = guidance;
      return;
    }
    const prompt = (event as { systemPrompt?: unknown } | undefined)?.systemPrompt;
    if (typeof prompt !== "string" || prompt.includes(SINGLE_SHOT_MARKER)) return;
    return {
      systemPrompt: `${prompt}\n\n${guidance}\n`,
    };
  });

  pi.on("session_start", (event, ctx) => {
    context = ctx;
    sessionActive = true;
    compacting = false;
    clearPostManualCompactFlushTimer();
    for (const reminder of reminders.values()) clearTimeout(reminder.timer);
    reminders.clear();
    deferredDuringCompaction.clear();
    const stashed = takeReloadSnapshot(ctx);
    const branch = replayBranchReminders(ctx, Date.now());
    const restored = event?.reason === "reload" ? (stashed ? stashed.pending : branch.pending) : [];
    nextId = Math.max(
      stashed?.nextId ?? 0,
      branch.nextId,
      ...restored.map((item) => parseReminderSeq(item.id)),
    );
    for (const item of restored) arm(item);
    changed();
  });
  pi.on("session_shutdown", (event, ctx) => {
    const targetCtx = ctx ?? context;
    const pending = list();
    clearPostManualCompactFlushTimer();
    for (const reminder of reminders.values()) clearTimeout(reminder.timer);
    reminders.clear();
    deferredDuringCompaction.clear();
    compacting = false;
    if (event?.reason === "reload") {
      if (sessionActive) putReloadSnapshot(targetCtx, { nextId, pending });
    } else {
      takeReloadSnapshot(targetCtx);
    }
    sessionActive = false;
    closePanel?.();
    refreshPanel = undefined;
    closePanel = undefined;
    changed();
    context = undefined;
  });

  pi.registerTool({
    name: "list_reminders",
    label: "List Reminders",
    description: "List pending reminders in this session, ordered by due time (text capped at 50KB / 2000 lines). Query on demand; do not poll to wait.",
    parameters: Type.Object({}),
    async execute() {
      const pending = list();
      const formatted = pending.length ? JSON.stringify(pending, null, 2) : "No pending reminders.";
      const result = truncateHead(formatted);
      return {
        content: [{ type: "text", text: result.content + (result.truncated
          ? "\n[Reminder list truncated; cancel or inspect earlier IDs above, or use /reminders in TUI mode.]" : "") }],
        details: { reminders: pending },
      };
    },
  });

  pi.registerTool({
    name: "cancel_reminder",
    label: "Cancel Reminder",
    description: "Cancel a pending reminder by ID. Already delivered messages cannot be recalled. Returns cancelled=false if no longer pending.",
    parameters: Type.Object({ id: Type.String({ minLength: 1 }) }),
    async execute(_callId, { id }, signal) {
      if (signal?.aborted) throw new Error("Reminder cancellation aborted.");
      const cancelled = cancel(id);
      return {
        content: [{ type: "text", text: cancelled ? `Cancelled ${id}.` : `${id} is not pending (already fired, cancelled, or unknown).` }],
        details: { id, cancelled },
      };
    },
  });

  pi.registerCommand("reminders", {
    description: "View and cancel pending reminders",
    async handler(_args, ctx) {
      if (ctx.mode !== "tui") {
        if (ctx.hasUI) ctx.ui.notify("Use list_reminders and cancel_reminder outside TUI mode.", "info");
        return;
      }
      if (closePanel) return;
      await ctx.ui.custom<void>((tui, theme, keys, done) => {
        let selectedId = list()[0]?.id;
        let confirming: ReturnType<typeof list>[number] | undefined;
        let notice = "";
        let scroll = 0;
        let detailMaxScroll = 0;
        const plain = (text: string) => text.replace(/[\x00-\x1f\x7f-\x9f]/g, " ");
        const key = (data: string, action: Parameters<typeof keys.matches>[1], fallback: Parameters<typeof matchesKey>[1]) =>
          keys.matches(data, action) || matchesKey(data, fallback);
        const close = () => {
          refreshPanel = undefined;
          closePanel = undefined;
          done();
        };
        closePanel = close;
        refreshPanel = () => tui.requestRender();
        return {
          invalidate() {},
          dispose() { refreshPanel = undefined; closePanel = undefined; },
          handleInput(data: string) {
            if (key(data, "tui.select.cancel", "escape")) {
              if (confirming) { confirming = undefined; scroll = 0; }
              else { close(); return; }
            } else if (key(data, "tui.select.confirm", "enter")) {
              if (confirming) {
                notice = cancel(confirming.id) ? `Cancelled ${confirming.id}` : "Reminder already fired or cancelled.";
                confirming = undefined;
                scroll = 0;
              } else {
                confirming = list().find((item) => item.id === selectedId);
                if (!confirming) notice = "Reminder already fired or cancelled.";
              }
            } else {
              const direction = key(data, "tui.select.down", "down") ? 1
                : key(data, "tui.select.up", "up") ? -1 : 0;
              if (confirming) scroll = Math.max(0, Math.min(detailMaxScroll, scroll + direction));
              else if (direction) {
                const pending = list();
                const index = Math.max(0, pending.findIndex((item) => item.id === selectedId));
                selectedId = pending[Math.max(0, Math.min(pending.length - 1, index + direction))]?.id;
              }
            }
            tui.requestRender();
          },
          render(width: number) {
            const pending = list();
            if (!pending.some((item) => item.id === selectedId)) selectedId = pending[0]?.id;
            if (width < 8) return [truncateToWidth("Reminders", Math.max(0, width), "")];
            const boxWidth = width - 1;
            const inner = boxWidth - 4;
            const height = Math.max(1, Math.min(12, Math.floor(tui.terminal.rows * 0.9) - 7));
            let lines: string[];
            if (confirming) {
              const detail = [
                `${confirming.id} · ${time(confirming.dueAt)}`,
                ...wrapTextWithAnsi(plain(confirming.message), inner),
              ];
              detailMaxScroll = Math.max(0, detail.length - height);
              scroll = Math.min(scroll, detailMaxScroll);
              lines = detail.slice(scroll, scroll + height);
            } else {
              const index = Math.max(0, pending.findIndex((item) => item.id === selectedId));
              const start = Math.max(0, index - height + 1);
              lines = pending.slice(start, start + height).map((item) => {
                const text = `${item.id === selectedId ? "›" : " "} ${item.id} · ${time(item.dueAt)} · ${plain(item.message)}`;
                return theme.fg(item.id === selectedId ? "accent" : "text", text);
              });
              if (!lines.length) lines = [theme.fg("muted", "No pending reminders.")];
            }
            const bg = "\x1b[48;5;235m";
            const surface = (s: string) => bg + s.replace(/\x1b\[(?:0)?m/g, `\x1b[0m${bg}`) + "\x1b[0m";
            const border = (s: string) => `\x1b[38;5;116m${s}\x1b[39m`;
            const shadow = (s: string) => `\x1b[38;5;232m${s}\x1b[0m`;
            const row = (s: string) => {
              const clipped = truncateToWidth(s, inner, "");
              return surface(border("│") + " " + clipped + " ".repeat(inner - visibleWidth(clipped)) + " " + border("│")) + shadow("█");
            };
            const title = truncateToWidth(`─ Reminders · ${pending.length} `, boxWidth - 2, "");
            const help = confirming ? "↑↓ scroll · Enter confirm cancellation · Esc back" : "↑↓ select · Enter view / cancel · Esc close";
            return [
              surface(border("╭") + theme.fg("accent", title) + border("─".repeat(boxWidth - 2 - visibleWidth(title)) + "╮")) + shadow("█"),
              ...lines.map(row),
              row(theme.fg("muted", confirming ? "Cancel this reminder?" : notice || "Pending reminders only")),
              row(theme.fg("muted", help)),
              surface(border("╰" + "─".repeat(boxWidth - 2) + "╯")) + shadow("█"),
              shadow(" " + "▀".repeat(boxWidth)),
            ];
          },
        };
      }, { overlay: true, overlayOptions: { width: "90%", maxHeight: "90%", anchor: "center", margin: 1 } });
    },
  });

  pi.registerTool({
    name: "schedule_reminder",
    label: "Schedule Reminder",
    description:
      "Schedule a one-shot reminder in the current live Pi session and return immediately. " +
      "When due, wake an idle agent or insert the reminder after the current turn's tools finish. " +
      "You may finish your response or keep working; do not poll or sleep to wait. " +
      "Pending reminders survive /reload; exit, session switching, and fork cancel them. " +
      "Sleep or a busy event loop may delay delivery. Maximum delay is 2147483 seconds.",
    parameters: Type.Object({
      delay_seconds: Type.Integer({ minimum: 1, maximum: 2147483 }),
      message: Type.String({ minLength: 1, maxLength: 4000 }),
    }),
    async execute(_toolCallId, { delay_seconds, message }, signal, _onUpdate, ctx) {
      if (signal?.aborted) throw new Error("Reminder scheduling cancelled.");
      if (isSingleShotMode(ctx ?? context)) {
        throw new Error(
          "Reminders cannot fire in single-shot print/json mode because Pi exits as soon as this turn yields. " +
          "Do not yield on a reminder; collect any dependent subagent results with a bounded larva_subagent_wait before finishing.",
        );
      }
      if (!sessionActive) throw new Error("Reminder session is inactive.");
      if (!Number.isInteger(delay_seconds) || delay_seconds < 1 || delay_seconds > 2147483) {
        throw new Error("delay_seconds must be an integer between 1 and 2147483.");
      }
      if (!message.trim() || message.length > 4000) {
        throw new Error("message must contain text and be at most 4000 characters.");
      }

      const id = `reminder-${++nextId}`;
      const dueAt = new Date(Date.now() + delay_seconds * 1000).toISOString();
      arm({ id, dueAt, message }, delay_seconds * 1000);
      if (typeof (pi as { appendEntry?: unknown }).appendEntry === "function") {
        (pi as { appendEntry: (type: string, data: unknown) => void }).appendEntry(REMINDER_STATE_ENTRY_TYPE, {
          op: "schedule",
          id,
          dueAt,
          message,
        });
      }
      changed();

      return {
        content: [{ type: "text", text: `Scheduled ${id} for ${dueAt}. You may finish or continue working; no waiting tool is needed.` }],
        details: { id, dueAt, message },
      };
    },
  });
}
