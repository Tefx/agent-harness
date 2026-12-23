import { getMarkdownTheme, type ExtensionAPI, type ExtensionContext, type Theme } from "@earendil-works/pi-coding-agent";
import type { Component, OverlayHandle } from "@earendil-works/pi-tui";
import { Markdown, matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

type AssistantLike = {
  role?: string;
  content?: unknown;
  timestamp?: number;
};

type SessionEntryLike = {
  type?: string;
  message?: AssistantLike;
};

type TuiLike = {
  requestRender(): void;
  terminal?: { rows?: number; columns?: number };
};

type MouseMode = "on" | "off";

// Rows kept visible below the overlay for the editor/footer. The panel itself adds
// chrome rows (top border, title, help, bottom border, bottom shadow), so subtract
// both values when deriving content height.
const PANEL_CHROME_ROWS = 5;
const DEFAULT_AUTO_RESERVED_ROWS = clampInt(Number(process.env.PI_STICKY_READER_RESERVED_ROWS ?? 14), 8, 40, 14);
const MAX_CONTENT_HEIGHT = clampInt(Number(process.env.PI_STICKY_READER_MAX_HEIGHT ?? 80), 10, 200, 80);
const MIN_CONTENT_HEIGHT = 4;
const ANSI_RESET = "\x1b[0m";
const ANSI_FG_RESET = "\x1b[39m";
const ANSI_RESET_RE = /\x1b\[(?:0)?m/g;
const STICKY_SURFACE_BG = "\x1b[48;5;235m";
const STICKY_BORDER_FG = "\x1b[38;5;116m";
const STICKY_SHADOW_FG = "\x1b[38;5;232m";
const FIXED_CONTENT_HEIGHT = process.env.PI_STICKY_READER_HEIGHT
  ? clampInt(Number(process.env.PI_STICKY_READER_HEIGHT), MIN_CONTENT_HEIGHT, MAX_CONTENT_HEIGHT, 10)
  : undefined;

function clampInt(value: number, min: number, max: number, fallback: number) {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(value)));
}

function contentToText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";

  return content
    .map((block) => {
      if (!block || typeof block !== "object") return "";
      const typed = block as { type?: unknown; text?: unknown };
      if (typed.type === "text" && typeof typed.text === "string") return typed.text;
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

function lastAssistantText(ctx: ExtensionContext) {
  const branch = ctx.sessionManager.getBranch() as SessionEntryLike[];
  for (let i = branch.length - 1; i >= 0; i--) {
    const entry = branch[i];
    if (entry?.type !== "message" || entry.message?.role !== "assistant") continue;
    const text = contentToText(entry.message.content).trimEnd();
    if (text) return text;
  }
  return "";
}

function currentTimeLabel() {
  return new Date().toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

function writeTerminalControl(sequence: string) {
  try {
    process.stdout.write(sequence);
  } catch {
    // Ignore stdout write failures during shutdown/reload.
  }
}

function parseSgrMouseEvents(data: string) {
  const events: Array<{ button: number; x: number; y: number; final: "M" | "m" }> = [];
  const pattern = /\x1b\[<(\d+);(\d+);(\d+)([mM])/g;
  let offset = 0;

  for (;;) {
    const match = pattern.exec(data);
    if (!match) break;
    if (match.index !== offset) return undefined;

    const button = Number(match[1]);
    const x = Number(match[2]);
    const y = Number(match[3]);
    const final = match[4] as "M" | "m";
    if (![button, x, y].every(Number.isFinite)) return undefined;

    events.push({ button, x, y, final });
    offset = pattern.lastIndex;
  }

  if (events.length === 0 || offset !== data.length) return undefined;
  return events;
}

function mouseWheelDirection(button: number) {
  // SGR mouse: wheel events have bit 64 set; base button 0 = up, 1 = down.
  if ((button & 64) === 0) return 0;
  const base = button & 3;
  if (base === 0) return 1;
  if (base === 1) return -1;
  return 0;
}

function hasMouseModifier(button: number) {
  // xterm modifier bits: shift=4, alt/meta=8, ctrl=16.
  return (button & (4 | 8 | 16)) !== 0;
}

function stripTerminalControls(text: string) {
  return text
    .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
}

function stickyBorder(text: string) {
  return `${STICKY_BORDER_FG}${text}${ANSI_FG_RESET}`;
}

function stickySurfaceLine(line: string) {
  return `${STICKY_SURFACE_BG}${line.replace(ANSI_RESET_RE, `${ANSI_RESET}${STICKY_SURFACE_BG}`)}${ANSI_RESET}`;
}

function stickyShadow(text: string) {
  return `${STICKY_SHADOW_FG}${text}${ANSI_RESET}`;
}

function stickyShadowLine(width: number) {
  return stickyShadow(`${" ".repeat(width > 0 ? 1 : 0)}${"▀".repeat(Math.max(0, width))}`);
}

function renderedCodeFenceLang(line: string) {
  const match = /^```([^`]*)$/.exec(stripTerminalControls(line).trimEnd());
  if (!match) return undefined;
  return match[1]?.trim() ?? "";
}

function decorateRenderedCodeBlocks(lines: string[], width: number, theme?: Theme) {
  const result: string[] = [];
  let inCodeBlock = false;

  const styleBorder = (text: string) => (theme ? theme.fg("border", text) : text);
  const styleLabel = (text: string) => (theme ? theme.fg("muted", text) : text);

  const horizontal = (left: string, label = "") => {
    if (!label) return styleBorder(left + "─".repeat(Math.max(1, width - visibleWidth(left))));

    const prefix = `${left}─ `;
    const gap = " ";
    const fill = "─".repeat(Math.max(1, width - visibleWidth(prefix) - visibleWidth(label) - visibleWidth(gap)));
    return styleBorder(prefix) + label + styleBorder(gap + fill);
  };

  for (const line of lines) {
    const lang = renderedCodeFenceLang(line);
    if (lang !== undefined) {
      if (!inCodeBlock) {
        const label = lang ? `code: ${lang}` : "code";
        result.push(horizontal("╭", styleLabel(label)));
        inCodeBlock = true;
      } else {
        result.push(horizontal("╰"));
        inCodeBlock = false;
      }
      continue;
    }

    if (inCodeBlock) {
      const gutter = styleBorder("│ ");
      const innerWidth = Math.max(1, width - 2);
      const wrapped = visibleWidth(line) > innerWidth ? wrapTextWithAnsi(line, innerWidth) : [line];
      for (const part of wrapped) {
        result.push(gutter + part);
      }
    } else {
      result.push(line);
    }
  }

  if (inCodeBlock) result.push(horizontal("╰"));
  return result;
}

class StickyReaderPanel implements Component {
  private tui?: TuiLike;
  private theme?: Theme;
  private text = "";
  private title = "No assistant response captured yet";
  private fixedContentHeight = FIXED_CONTENT_HEIGHT;
  private effectiveContentHeight = FIXED_CONTENT_HEIGHT ?? 10;
  private following = true;
  private pausedScrollTop = 0;
  private lastWrappedLines: string[] = [];

  bind(tui: TuiLike, theme: Theme) {
    this.tui = tui;
    this.theme = theme;
  }

  setContent(text: string, title = "Last assistant response") {
    this.text = text.trimEnd();
    this.title = title;
    this.clampScroll();
    this.requestRender();
  }

  setFixedHeight(height: number) {
    this.fixedContentHeight = clampInt(height, MIN_CONTENT_HEIGHT, MAX_CONTENT_HEIGHT, 10);
    this.clampScroll();
    this.requestRender();
  }

  setAutoHeight() {
    this.fixedContentHeight = undefined;
    this.clampScroll();
    this.requestRender();
  }

  heightMode() {
    return this.fixedContentHeight === undefined ? "auto" : "fixed";
  }

  heightLabel() {
    return this.fixedContentHeight === undefined
      ? `auto:${this.effectiveContentHeight}`
      : `fixed:${this.fixedContentHeight}`;
  }

  getPageSize() {
    return Math.max(1, this.effectiveContentHeight - 1);
  }

  scrollLines(lines: number) {
    const maxScroll = this.maxScroll();
    const currentTop = this.following ? maxScroll : this.pausedScrollTop;
    // Positive `lines` scrolls up (toward older content); negative scrolls down toward bottom.
    const nextTop = Math.max(0, Math.min(maxScroll, currentTop - lines));
    if (nextTop >= maxScroll) {
      this.following = true;
      this.pausedScrollTop = maxScroll;
    } else {
      this.following = false;
      this.pausedScrollTop = nextTop;
    }
    this.requestRender();
  }

  scrollPages(pages: number) {
    this.scrollLines(pages * this.getPageSize());
  }

  jumpTop() {
    if (this.maxScroll() === 0) {
      this.following = true;
      this.pausedScrollTop = 0;
    } else {
      this.following = false;
      this.pausedScrollTop = 0;
    }
    this.requestRender();
  }

  jumpBottom() {
    this.following = true;
    this.pausedScrollTop = this.maxScroll();
    this.requestRender();
  }

  isAtBottom() {
    return this.following || this.pausedScrollTop >= this.maxScroll();
  }

  render(width: number): string[] {
    this.effectiveContentHeight = this.resolveContentHeight();
    const theme = this.theme;
    const renderWidth = Math.max(1, width);
    if (renderWidth < 4) return [truncateToWidth("Sticky Reader", renderWidth, "")];

    const withShadow = renderWidth >= 8;
    const boxWidth = withShadow ? renderWidth - 1 : renderWidth;
    const contentWidth = Math.max(1, boxWidth - 4);
    const muted = (s: string) => (theme ? theme.fg("muted", s) : s);
    const accent = (s: string) => (theme ? theme.fg("accent", s) : s);
    const warning = (s: string) => (theme ? theme.fg("warning", s) : s);

    const renderedContent = this.renderContent(contentWidth);
    this.lastWrappedLines = renderedContent;
    this.clampScroll();

    const maxScroll = this.maxScroll();
    const start = this.following ? maxScroll : Math.max(0, Math.min(maxScroll, this.pausedScrollTop));
    const end = Math.min(renderedContent.length, start + this.effectiveContentHeight);
    const visible = renderedContent.slice(start, end);

    while (visible.length < this.effectiveContentHeight) visible.push("");

    const pad = (input: string, targetWidth: number) => {
      const clipped = truncateToWidth(input, targetWidth, "");
      return clipped + " ".repeat(Math.max(0, targetWidth - visibleWidth(clipped)));
    };
    const surfaceRow = (line: string) => {
      const row = `${stickyBorder("│")} ${pad(line, contentWidth)} ${stickyBorder("│")}`;
      return `${stickySurfaceLine(row)}${withShadow ? stickyShadow("█") : ""}`;
    };
    const borderRow = (left: string, middle: string, right: string) => {
      const row = stickyBorder(`${left}${middle}${right}`);
      return `${stickySurfaceLine(row)}${withShadow ? stickyShadow("█") : ""}`;
    };

    const lineRange = renderedContent.length === 0 ? "0/0" : `${start + 1}-${end}/${renderedContent.length}`;
    const follow = this.isAtBottom() ? accent("follow") : warning("paused");
    const mode = muted(this.heightLabel());
    const chromeTitle = accent("Sticky Reader");
    const status = `${muted(`[${lineRange} ${follow} ${mode}]`)} ${muted(this.title)}`;
    const help = muted("⌃⌥J/K line • ⌃⌥B/F page • ⌃⌥C copy toggle • mouse wheel • Esc close");

    const topTitle = truncateToWidth(`─ ${chromeTitle} `, Math.max(0, boxWidth - 2), "");
    const topMiddle = `${topTitle}${"─".repeat(Math.max(0, boxWidth - 2 - visibleWidth(topTitle)))}`;

    const rows = [
      borderRow("╭", topMiddle, "╮"),
      surfaceRow(status),
      ...visible.map((line) => surfaceRow(line || muted("·"))),
      surfaceRow(help),
      borderRow("╰", "─".repeat(Math.max(0, boxWidth - 2)), "╯"),
    ];

    return withShadow ? [...rows, stickyShadowLine(boxWidth)] : rows;
  }

  invalidate(): void {
    this.lastWrappedLines = [];
  }

  dispose(): void {}

  private requestRender() {
    this.tui?.requestRender();
  }

  private resolveContentHeight() {
    const rows = this.tui?.terminal?.rows;
    const terminalMax = typeof rows === "number"
      ? Math.max(MIN_CONTENT_HEIGHT, rows - DEFAULT_AUTO_RESERVED_ROWS - PANEL_CHROME_ROWS)
      : MAX_CONTENT_HEIGHT;
    const maxHeight = Math.min(MAX_CONTENT_HEIGHT, terminalMax);

    if (this.fixedContentHeight !== undefined) {
      return clampInt(this.fixedContentHeight, MIN_CONTENT_HEIGHT, maxHeight, Math.min(10, maxHeight));
    }

    const auto = typeof rows === "number" ? rows - DEFAULT_AUTO_RESERVED_ROWS - PANEL_CHROME_ROWS : 18;
    return clampInt(auto, MIN_CONTENT_HEIGHT, maxHeight, Math.min(18, maxHeight));
  }

  private renderContent(width: number) {
    if (!this.text.trim()) return ["No assistant response yet. The panel will follow the next/current assistant message."];

    const markdownWidth = this.text.includes("```") ? Math.max(1, width - 2) : width;
    const markdown = new Markdown(this.text, 0, 0, getMarkdownTheme());
    return decorateRenderedCodeBlocks(markdown.render(markdownWidth), width, this.theme);
  }

  private maxScroll() {
    const total = this.lastWrappedLines.length;
    return Math.max(0, total - this.effectiveContentHeight);
  }

  private clampScroll() {
    const maxScroll = this.maxScroll();
    if (maxScroll === 0) {
      this.following = true;
      this.pausedScrollTop = 0;
    } else if (this.following) {
      this.pausedScrollTop = maxScroll;
    } else {
      this.pausedScrollTop = Math.max(0, Math.min(maxScroll, this.pausedScrollTop));
    }
  }
}

export default function stickyReader(pi: ExtensionAPI) {
  const panel = new StickyReaderPanel();
  let enabled = process.env.PI_STICKY_READER === "1";
  let hasActiveStream = false;
  let attached = false;
  let overlayGen = 0;
  let overlayHandle: OverlayHandle | undefined;
  let overlayDone: ((result: undefined) => void) | undefined;
  let mouseMode: MouseMode = process.env.PI_STICKY_READER_MOUSE === "0" ? "off" : "on";
  let copyModeActive = false;
  let mouseModeBeforeCopy: MouseMode = mouseMode;
  let mouseTrackingActive = false;
  let unsubscribeTerminalInput: (() => void) | undefined;

  const onProcessExit = () => {
    if (mouseTrackingActive) {
      writeTerminalControl("\x1b[?1000l\x1b[?1006l");
      mouseTrackingActive = false;
    }
  };

  function enableMouseTracking() {
    if (mouseTrackingActive || mouseMode === "off") return;
    // Enable normal mouse tracking + SGR coordinates. Wheel events are then delivered to onTerminalInput.
    writeTerminalControl("\x1b[?1006h\x1b[?1000h");
    mouseTrackingActive = true;
    process.once("exit", onProcessExit);
  }

  function disableMouseTracking() {
    if (!mouseTrackingActive) return;
    writeTerminalControl("\x1b[?1000l\x1b[?1006l");
    mouseTrackingActive = false;
    process.off("exit", onProcessExit);
  }

  function syncMouseTracking() {
    if (enabled && attached && mouseMode === "on") enableMouseTracking();
    else disableMouseTracking();
  }

  function enterCopyMode(ctx: ExtensionContext) {
    if (copyModeActive) {
      copyModeActive = false;
      mouseMode = mouseModeBeforeCopy;
      syncMouseTracking();
      ctx.ui.notify(`Sticky reader copy mode off; mouse ${mouseMode}.`, "info");
      return;
    }

    copyModeActive = true;
    mouseModeBeforeCopy = mouseMode;
    mouseMode = "off";
    disableMouseTracking();
    ctx.ui.notify("Sticky reader copy mode: mouse tracking off; drag-select in the terminal, then press ⌃⌥C again or run /sticky-reader mouse on to restore wheel scrolling.", "info");
  }

  function installTerminalInput(ctx: ExtensionContext) {
    if (ctx.mode !== "tui" || unsubscribeTerminalInput) return;
    unsubscribeTerminalInput = ctx.ui.onTerminalInput((data) => {
      if ((data === "\x1b" || matchesKey(data, "escape")) && enabled) {
        // Escape can arrive as raw ESC or an extended-key sequence depending on terminal/tmux.
        // The reader is visually frontmost, so Esc should dismiss it first and not leak to
        // the background editor/agent. If the user wants to abort a running agent, press Esc
        // again after the overlay closes.
        setEnabled(ctx, false, false);
        return { consume: true };
      }

      if (!enabled || mouseMode === "off") return undefined;
      const mouseEvents = parseSgrMouseEvents(data);
      if (!mouseEvents) return undefined;

      for (const mouse of mouseEvents) {
        const direction = mouseWheelDirection(mouse.button);
        if (direction !== 0) {
          const amount = hasMouseModifier(mouse.button) ? panel.getPageSize() : 3;
          panel.scrollLines(direction * amount);
        }
      }

      // Consume all SGR mouse events while mouse mode is active. Otherwise escape bytes leak into the editor.
      return { consume: true };
    });
  }

  function uninstallTerminalInput() {
    unsubscribeTerminalInput?.();
    unsubscribeTerminalInput = undefined;
  }

  function attach(ctx: ExtensionContext) {
    if (ctx.mode !== "tui") return;
    if (attached) {
      overlayHandle?.setHidden(false);
      syncMouseTracking();
      return;
    }

    attached = true;
    const gen = ++overlayGen;
    void ctx.ui.custom<undefined>(
      (tui, theme, _keybindings, done) => {
        if (gen !== overlayGen) {
          done(undefined);
          return panel;
        }
        panel.bind(tui, theme);
        overlayDone = done;
        return panel;
      },
      {
        overlay: true,
        overlayOptions: {
          width: "90%",
          maxHeight: "90%",
          anchor: "top-center",
          row: 0,
          margin: { top: 0, right: 1, bottom: 0, left: 1 },
          nonCapturing: true,
        },
        onHandle: (handle) => {
          if (gen !== overlayGen) return;
          overlayHandle = handle;
          syncMouseTracking();
        },
      },
    ).catch((error) => {
      if (gen !== overlayGen) return;
      const message = error instanceof Error ? error.message : String(error);
      ctx.ui.notify(`Sticky reader overlay error: ${message}`, "error");
    }).finally(() => {
      if (gen !== overlayGen) return;
      overlayHandle = undefined;
      overlayDone = undefined;
      attached = false;
      disableMouseTracking();
    });
  }

  function closeOverlay(ctx: ExtensionContext) {
    if (ctx.mode !== "tui") return;
    if (!attached) return;
    overlayGen += 1;
    disableMouseTracking();
    attached = false;
    const done = overlayDone;
    overlayDone = undefined;
    overlayHandle = undefined;
    done?.(undefined);
  }

  function syncFromBranch(ctx: ExtensionContext) {
    const existing = lastAssistantText(ctx);
    if (existing) panel.setContent(existing, "Last assistant response");
    else panel.setContent("", "No assistant response captured yet");
    panel.jumpBottom();
  }

  function setEnabled(ctx: ExtensionContext, next: boolean, notify = true) {
    enabled = next;
    if (enabled) {
      if (!hasActiveStream) syncFromBranch(ctx);
      installTerminalInput(ctx);
      attach(ctx);
    } else {
      closeOverlay(ctx);
    }
    if (notify) ctx.ui.notify(`Sticky reader ${enabled ? "enabled" : "disabled"}.`, "info");
  }

  pi.on("session_start", async (_event, ctx) => {
    hasActiveStream = false;
    syncFromBranch(ctx);
    installTerminalInput(ctx);
    if (enabled) attach(ctx);
  });

  pi.on("session_tree", async (_event, ctx) => {
    hasActiveStream = false;
    syncFromBranch(ctx);
  });

  pi.on("session_shutdown", async (_event, ctx) => {
    hasActiveStream = false;
    disableMouseTracking();
    uninstallTerminalInput();
    closeOverlay(ctx);
  });

  pi.on("message_update", async (event, _ctx) => {
    const message = (event as { message?: AssistantLike }).message;
    if (message?.role !== "assistant") return;
    const text = contentToText(message.content);
    if (!text) return;
    hasActiveStream = true;
    panel.setContent(text, `Streaming response ${currentTimeLabel()}`);
  });

  pi.on("message_end", async (event, _ctx) => {
    const message = (event as { message?: AssistantLike }).message;
    if (message?.role !== "assistant") return;
    hasActiveStream = false;
    const text = contentToText(message.content);
    if (!text) return;
    panel.setContent(text, `Last assistant response ${currentTimeLabel()}`);
  });

  pi.registerCommand("sticky-reader", {
    description: "Toggle a fixed scrollable reader panel above the editor",
    handler: async (args, ctx) => {
      const trimmed = args.trim();
      const [command, value] = trimmed.split(/\s+/, 2);

      if (!command || command === "toggle") {
        setEnabled(ctx, !enabled);
        return;
      }

      if (command === "on") {
        setEnabled(ctx, true);
        return;
      }

      if (command === "off") {
        setEnabled(ctx, false);
        return;
      }

      if (command === "height") {
        if (!value || value === "auto") {
          panel.setAutoHeight();
          if (enabled) attach(ctx);
          ctx.ui.notify(`Sticky reader height: ${panel.heightLabel()}.`, "info");
          return;
        }
        const nextHeight = clampInt(Number(value), MIN_CONTENT_HEIGHT, MAX_CONTENT_HEIGHT, 10);
        panel.setFixedHeight(nextHeight);
        if (enabled) attach(ctx);
        ctx.ui.notify(`Sticky reader height: ${panel.heightLabel()} content lines.`, "info");
        return;
      }

      if (command === "copy") {
        enterCopyMode(ctx);
        return;
      }

      if (command === "mouse") {
        if (!value || value === "status") {
          ctx.ui.notify(`Sticky reader mouse: ${mouseMode}${mouseTrackingActive ? " (tracking active)" : ""}.`, "info");
          return;
        }
        if (value !== "on" && value !== "off") {
          ctx.ui.notify("Usage: /sticky-reader mouse [on|off|status]", "warning");
          return;
        }
        mouseMode = value;
        copyModeActive = false;
        mouseModeBeforeCopy = value;
        syncMouseTracking();
        ctx.ui.notify(`Sticky reader mouse: ${mouseMode}.`, "info");
        return;
      }

      if (command === "top") {
        panel.jumpTop();
        if (enabled) attach(ctx);
        return;
      }

      if (command === "bottom") {
        panel.jumpBottom();
        if (enabled) attach(ctx);
        return;
      }

      if (command === "status") {
        ctx.ui.notify(
          `Sticky reader: ${enabled ? "on" : "off"}, height ${panel.heightLabel()}, mouse ${mouseMode}${copyModeActive ? " (copy mode)" : ""}.`,
          "info",
        );
        return;
      }

      ctx.ui.notify("Usage: /sticky-reader [on|off|toggle|copy|height N|height auto|mouse on|mouse off|top|bottom|status]", "warning");
    },
  });

  const toggle = async (ctx: ExtensionContext) => setEnabled(ctx, !enabled);
  const lineUp = async (ctx: ExtensionContext) => {
    if (enabled) attach(ctx);
    panel.scrollLines(1);
  };
  const lineDown = async (ctx: ExtensionContext) => {
    if (enabled) attach(ctx);
    panel.scrollLines(-1);
  };
  const pageUp = async (ctx: ExtensionContext) => {
    if (enabled) attach(ctx);
    panel.scrollPages(1);
  };
  const pageDown = async (ctx: ExtensionContext) => {
    if (enabled) attach(ctx);
    panel.scrollPages(-1);
  };
  const top = async (ctx: ExtensionContext) => {
    if (enabled) attach(ctx);
    panel.jumpTop();
  };
  const bottom = async (ctx: ExtensionContext) => {
    if (enabled) attach(ctx);
    panel.jumpBottom();
  };
  const copyMode = async (ctx: ExtensionContext) => enterCopyMode(ctx);

  // Larva-aligned primary bindings: macOS Option is represented as Alt in Pi shortcut strings.
  pi.registerShortcut("ctrl+alt+r", { description: "Sticky reader: toggle", handler: toggle });
  pi.registerShortcut("ctrl+alt+k", { description: "Sticky reader: scroll up one line", handler: lineUp });
  pi.registerShortcut("ctrl+alt+j", { description: "Sticky reader: scroll down one line", handler: lineDown });
  pi.registerShortcut("ctrl+alt+b", { description: "Sticky reader: page up", handler: pageUp });
  pi.registerShortcut("ctrl+alt+f", { description: "Sticky reader: page down", handler: pageDown });
  pi.registerShortcut("ctrl+alt+t", { description: "Sticky reader: jump to top", handler: top });
  pi.registerShortcut("ctrl+alt+g", { description: "Sticky reader: jump to bottom/follow", handler: bottom });
  pi.registerShortcut("ctrl+alt+c", { description: "Sticky reader: toggle copy mode", handler: copyMode });
}
