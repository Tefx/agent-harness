import { truncateHead, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { Type } from "typebox";

// Session-local, one-shot reminders. Reloading or leaving the session cancels them.
export default function (pi: ExtensionAPI) {
  type Reminder = { id: string; dueAt: string; message: string; timer: ReturnType<typeof setTimeout> };
  const reminders = new Map<string, Reminder>();
  let nextId = 0;
  let context: ExtensionContext | undefined;
  let refreshPanel: (() => void) | undefined;
  let closePanel: (() => void) | undefined;
  const list = () => [...reminders.values()]
    .sort((a, b) => a.dueAt.localeCompare(b.dueAt))
    .map(({ id, dueAt, message }) => ({ id, dueAt, message }));
  const time = (dueAt: string) => new Date(dueAt).toLocaleString("en-GB", { hour12: false });
  const changed = () => {
    const pending = list();
    if (context?.hasUI) context.ui.setStatus("reminders", pending.length
      ? `⏰ ${pending.length}` : undefined);
    refreshPanel?.();
  };
  const cancel = (id: string) => {
    const reminder = reminders.get(id);
    if (!reminder) return false;
    clearTimeout(reminder.timer);
    reminders.delete(id);
    changed();
    return true;
  };

  pi.on("session_start", (_event, ctx) => { context = ctx; changed(); });
  pi.on("session_shutdown", () => {
    for (const reminder of reminders.values()) clearTimeout(reminder.timer);
    reminders.clear();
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
      const result = truncateHead(pending.length ? JSON.stringify(pending) : "No pending reminders.");
      return {
        content: [{ type: "text", text: result.content + (result.truncated
          ? "\n[Reminder list truncated; use /reminders to browse all pending reminders.]" : "") }],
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
            // Match conversation-md-export and sticky-reader chrome.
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
      "Exit, reload, session switching, and fork cancel pending reminders. " +
      "Sleep or a busy event loop may delay delivery. Maximum delay is 2147483 seconds.",
    parameters: Type.Object({
      delay_seconds: Type.Integer({ minimum: 1, maximum: 2147483 }),
      message: Type.String({ minLength: 1, maxLength: 4000 }),
    }),
    async execute(_toolCallId, { delay_seconds, message }, signal) {
      if (signal?.aborted) throw new Error("Reminder scheduling cancelled.");
      if (!Number.isInteger(delay_seconds) || delay_seconds < 1 || delay_seconds > 2147483) {
        throw new Error("delay_seconds must be an integer between 1 and 2147483.");
      }
      if (!message.trim() || message.length > 4000) {
        throw new Error("message must contain text and be at most 4000 characters.");
      }

      const id = `reminder-${++nextId}`;
      const dueAt = new Date(Date.now() + delay_seconds * 1000).toISOString();
      const timer = setTimeout(() => {
        if (!reminders.delete(id)) return;
        changed();
        pi.sendMessage(
          {
            customType: "reminder",
            content: `[TIMER_EVENT] ${JSON.stringify({ id, due: dueAt, note: message })}`,
            display: true,
          },
          { triggerTurn: true, deliverAs: "steer" },
        );
      }, delay_seconds * 1000);
      reminders.set(id, { id, dueAt, message, timer });
      changed();

      return {
        content: [{ type: "text", text: `Scheduled ${id} for ${dueAt}. You may finish or continue working; no waiting tool is needed.` }],
        details: { id, dueAt },
      };
    },
  });
}
