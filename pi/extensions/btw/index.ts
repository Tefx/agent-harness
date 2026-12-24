import { randomBytes } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, realpathSync, unlinkSync } from "node:fs";
import { createConnection, createServer, type Server, type Socket } from "node:net";
import { fileURLToPath } from "node:url";
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Box, Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import {
  assertUtf8Cap,
  BTW_BLOCK_LABEL,
  BTW_DEFAULT_PERSONA,
  BTW_HANDOFF_CUSTOM_TYPE,
  BTW_SPLIT_RATIO,
  buildParentContextSnapshot,
  buildSocketDir,
  buildSocketPath,
  createNdjsonFramer,
  ENV_ATTACHMENT_ID,
  ENV_PARENT_SOCK,
  ENV_SIDE_ID,
  extractFirstUserTopic,
  extractLastAssistantText,
  formatParentContextSection,
  formatTurnsForDisplay,
  getBtwArgumentCompletions,
  getPushArgumentCompletions,
  HANDSHAKE_TIMEOUT_MS,
  hasLarvaExtension,
  MAX_COMPACTION_QUEUE,
  MAX_DEDUP_RING,
  MAX_PROMPT_BYTES,
  MAX_PUSH_BYTES,
  MAX_READ_BYTES,
  MAX_SIDES,
  MAX_TITLE_BYTES,
  parseBtwCommandArgs,
  parsePushCommandArgs,
  projectBranchTurns,
  RECONNECT_DEADLINE_MS,
  RESERVATION_TTL_MS,
  resolveSideExtensionArgs,
  RPC_TIMEOUT_MS,
  truncateUtf8,
  validatePersona,
  type MainToSideMessage,
  type ParentContextSnapshot,
  type PushAckStatus,
  type SideStatus,
  type SideSummary,
  type SideToMainMessage,
  type TranscriptTurn,
} from "./protocol.ts";

const RELOAD_STASH_SYMBOL = Symbol.for("pi.btw.reload-stash");
const SIDE_RELOAD_STASH_SYMBOL = Symbol.for("pi.btw.side-reload-stash");
const SELF_ENTRY_PATH = realpathSync(fileURLToPath(import.meta.url));

interface ReloadStashEntry {
  attachmentId: string;
  wasListening: boolean;
}

function getReloadStash(): Map<string, ReloadStashEntry> {
  const host = globalThis as typeof globalThis & { [RELOAD_STASH_SYMBOL]?: Map<string, ReloadStashEntry> };
  host[RELOAD_STASH_SYMBOL] ??= new Map();
  return host[RELOAD_STASH_SYMBOL];
}

function getSideReloadStash(): Map<string, ParentContextSnapshot> {
  const host = globalThis as typeof globalThis & { [SIDE_RELOAD_STASH_SYMBOL]?: Map<string, ParentContextSnapshot> };
  host[SIDE_RELOAD_STASH_SYMBOL] ??= new Map();
  return host[SIDE_RELOAD_STASH_SYMBOL];
}

function generateHexId(bytes = 8): string {
  return randomBytes(bytes).toString("hex");
}

function writeNdjson(socket: Socket, payload: MainToSideMessage | SideToMainMessage): boolean {
  if (socket.destroyed || !socket.writable) return false;
  try {
    socket.write(`${JSON.stringify(payload)}\n`);
    return true;
  } catch {
    return false;
  }
}

function unlinkQuiet(path: string | undefined): void {
  if (!path) return;
  try {
    unlinkSync(path);
  } catch {
    // Best-effort cleanup; ignore ENOENT or race.
  }
}

// ── Main Session Hub Runtime ──

function registerMainRole(pi: ExtensionAPI, reservationTtlMs: number): void {
  interface LiveSide {
    sideId: string;
    socket: Socket;
    persona: string;
    topic: string;
    status: SideStatus;
    turnCount: number;
    rexBlock?: string;
    connectedAt: string;
  }

  interface LaunchReservation {
    sideId: string;
    persona: string;
    context: ParentContextSnapshot;
    initialPrompt?: string;
    timer: ReturnType<typeof setTimeout>;
  }

  interface PendingInspect {
    sideId: string;
    resolve: (result: { status?: SideStatus; turns: TranscriptTurn[]; truncated: boolean }) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }

  interface QueuedPush {
    sideId: string;
    title?: string;
    content: string;
    wake: boolean;
    attachmentId: string;
    dedupKey?: string;
  }

  let sessionActive = false;
  let sessionId = "";
  let attachmentId = generateHexId(8);
  let currentCtx: ExtensionContext | undefined;

  let server: Server | undefined;
  let socketPath: string | undefined;
  let listenPromise: Promise<string> | undefined;
  let exitCleanupRegistered = false;

  const liveSides = new Map<string, LiveSide>();
  const pendingReservations = new Map<string, LaunchReservation>();
  const pendingInspects = new Map<string, PendingInspect>();
  const sockets = new Set<Socket>();

  let isCompacting = false;
  const compactionQueue: QueuedPush[] = [];
  let manualFlushTimer: ReturnType<typeof setTimeout> | undefined;
  const dedupRing = new Set<string>();

  const onProcessExit = () => {
    unlinkQuiet(socketPath);
  };

  const ensureExitHook = () => {
    if (exitCleanupRegistered) return;
    exitCleanupRegistered = true;
    process.once("exit", onProcessExit);
  };

  const clearExitHook = () => {
    if (!exitCleanupRegistered) return;
    exitCleanupRegistered = false;
    process.removeListener("exit", onProcessExit);
  };

  const clearManualFlushTimer = () => {
    if (manualFlushTimer !== undefined) {
      clearTimeout(manualFlushTimer);
      manualFlushTimer = undefined;
    }
  };

  const rememberDedup = (key: string): boolean => {
    if (dedupRing.has(key)) return false;
    dedupRing.add(key);
    if (dedupRing.size > MAX_DEDUP_RING) {
      const oldest = dedupRing.values().next().value;
      if (oldest !== undefined) dedupRing.delete(oldest);
    }
    return true;
  };

  const notifyBestEffort = (message: string, level: "info" | "warning" | "error"): void => {
    try {
      currentCtx?.ui?.notify?.(message, level);
    } catch {
      // UI notification errors must never invert already-committed handoff/timer state.
    }
  };

  const deliverHandoffNow = (item: QueuedPush): boolean => {
    if (!sessionActive || item.attachmentId !== attachmentId) return false;
    const title = item.title?.trim() || `Side ${item.sideId.slice(0, 8)}`;
    const content = `[BTW · ${title}]\n\n${item.content}`;
    const details = { sideId: item.sideId, title, wake: item.wake };
    if (item.wake) {
      pi.sendMessage(
        { customType: BTW_HANDOFF_CUSTOM_TYPE, content, display: true, details },
        { triggerTurn: true, deliverAs: "followUp" },
      );
    } else {
      pi.sendMessage(
        { customType: BTW_HANDOFF_CUSTOM_TYPE, content, display: true, details },
        { triggerTurn: false },
      );
    }
    notifyBestEffort(
      item.wake ? `Received side-chat handoff (wake): ${title}` : `Received side-chat handoff: ${title}`,
      "info",
    );
    return true;
  };

  const flushCompactionQueue = (): void => {
    if (!sessionActive || isCompacting || compactionQueue.length === 0) return;
    const batch = compactionQueue.splice(0, compactionQueue.length);
    for (const item of batch) {
      try {
        if (!deliverHandoffNow(item)) {
          if (item.dedupKey) dedupRing.delete(item.dedupKey);
          notifyBestEffort(`Dropped queued side-chat handoff from ${item.sideId} (session changed).`, "warning");
        }
      } catch (err) {
        if (item.dedupKey) dedupRing.delete(item.dedupKey);
        notifyBestEffort(
          `Failed to deliver queued side-chat handoff from ${item.sideId}: ${err instanceof Error ? err.message : String(err)}`,
          "warning",
        );
      }
    }
  };

  const scheduleCompactionFlush = (reason: string | undefined): void => {
    clearManualFlushTimer();
    if (reason === "manual") {
      manualFlushTimer = setTimeout(() => {
        manualFlushTimer = undefined;
        flushCompactionQueue();
      }, 0);
      return;
    }
    flushCompactionQueue();
  };

  const rejectInspectsForSide = (sideId: string, reason: string): void => {
    for (const [reqId, pending] of pendingInspects) {
      if (pending.sideId !== sideId) continue;
      clearTimeout(pending.timer);
      pendingInspects.delete(reqId);
      pending.reject(new Error(reason));
    }
  };

  const rejectAllInspects = (reason: string): void => {
    for (const [reqId, pending] of pendingInspects) {
      clearTimeout(pending.timer);
      pendingInspects.delete(reqId);
      pending.reject(new Error(reason));
    }
  };

  const clearReservations = (): void => {
    for (const reservation of pendingReservations.values()) {
      clearTimeout(reservation.timer);
    }
    pendingReservations.clear();
  };

  const handleSideMessage = (socket: Socket, raw: Record<string, unknown>, boundSideRef: { id?: string }): void => {
    const op = raw.op;
    if (op === "hello") {
      const sideId = typeof raw.sideId === "string" ? raw.sideId.trim() : "";
      const peerAttachmentId = typeof raw.attachmentId === "string" ? raw.attachmentId : "";
      if (!sideId || peerAttachmentId !== attachmentId) {
        writeNdjson(socket, { op: "welcome", ok: false, error: "ATTACHMENT_MISMATCH" });
        socket.end();
        return;
      }

      const reservation = pendingReservations.get(sideId);
      const isReconnect = liveSides.has(sideId);
      if (!isReconnect && !reservation && liveSides.size + pendingReservations.size >= MAX_SIDES) {
        writeNdjson(socket, { op: "welcome", ok: false, error: "MAX_SIDES_REACHED" });
        socket.end();
        return;
      }

      if (reservation) {
        clearTimeout(reservation.timer);
        pendingReservations.delete(sideId);
      }

      const prev = liveSides.get(sideId);
      if (prev && prev.socket !== socket) {
        prev.socket.destroy();
      }

      const persona = typeof raw.persona === "string" && raw.persona ? raw.persona : reservation?.persona ?? BTW_DEFAULT_PERSONA;
      const topic = typeof raw.topic === "string" && raw.topic ? truncateUtf8(raw.topic, 96) : "(new side chat)";
      const status: SideStatus = raw.status === "working" ? "working" : "idle";
      const turnCount = typeof raw.turnCount === "number" && Number.isFinite(raw.turnCount) && raw.turnCount >= 0
        ? Math.floor(raw.turnCount)
        : 0;
      const rexBlock = typeof raw.rexBlock === "string" && raw.rexBlock ? raw.rexBlock : undefined;

      boundSideRef.id = sideId;
      liveSides.set(sideId, {
        sideId,
        socket,
        persona,
        topic,
        status,
        turnCount,
        ...(rexBlock ? { rexBlock } : {}),
        connectedAt: prev?.connectedAt ?? new Date().toISOString(),
      });

      writeNdjson(socket, {
        op: "welcome",
        ok: true,
        ...(reservation?.context ? { context: reservation.context } : {}),
        ...(reservation?.initialPrompt ? { initialPrompt: reservation.initialPrompt } : {}),
      });
      return;
    }

    const sideId = boundSideRef.id;
    if (!sideId) {
      socket.destroy();
      return;
    }

    if (op === "status") {
      const record = liveSides.get(sideId);
      if (!record || record.socket !== socket) return;
      if (raw.status === "idle" || raw.status === "working") record.status = raw.status;
      if (typeof raw.persona === "string" && raw.persona.trim()) {
        try {
          record.persona = validatePersona(raw.persona.trim());
        } catch {
          // Ignore malformed persona updates from side.
        }
      }
      if (typeof raw.topic === "string" && raw.topic.trim()) record.topic = truncateUtf8(raw.topic.trim(), 96);
      if (typeof raw.turnCount === "number" && Number.isFinite(raw.turnCount) && raw.turnCount >= 0) {
        record.turnCount = Math.floor(raw.turnCount);
      }
      return;
    }

    if (op === "inspect_result") {
      const reqId = typeof raw.reqId === "string" ? raw.reqId : "";
      const pending = pendingInspects.get(reqId);
      if (!pending || pending.sideId !== sideId) return;
      clearTimeout(pending.timer);
      pendingInspects.delete(reqId);
      if (raw.ok === true && Array.isArray(raw.turns)) {
        const turns: TranscriptTurn[] = raw.turns.flatMap((t) => {
          if (!t || typeof t !== "object") return [];
          const rec = t as Record<string, unknown>;
          if ((rec.role !== "user" && rec.role !== "assistant") || typeof rec.text !== "string") return [];
          const tools = Array.isArray(rec.tools)
            ? rec.tools.filter((n): n is string => typeof n === "string")
            : undefined;
          return [{ role: rec.role, text: rec.text, ...(tools && tools.length > 0 ? { tools } : {}) }];
        });
        pending.resolve({
          status: raw.status === "working" ? "working" : raw.status === "idle" ? "idle" : undefined,
          turns,
          truncated: raw.truncated === true,
        });
      } else {
        pending.reject(new Error(typeof raw.error === "string" ? raw.error : "Side inspect failed."));
      }
      return;
    }

    if (op === "push") {
      const reqId = typeof raw.reqId === "string" ? raw.reqId.trim() : "";
      const content = typeof raw.content === "string" ? raw.content.trim() : "";
      const title = typeof raw.title === "string" && raw.title.trim()
        ? truncateUtf8(raw.title.trim(), MAX_TITLE_BYTES)
        : liveSides.get(sideId)?.topic;
      const wake = raw.wake === true;

      if (!reqId || !content) {
        writeNdjson(socket, { op: "push_ack", reqId: reqId || "invalid", ok: false, status: "rejected", error: "Missing reqId or content." });
        return;
      }
      if (Buffer.byteLength(content, "utf8") > MAX_PUSH_BYTES) {
        writeNdjson(socket, { op: "push_ack", reqId, ok: false, status: "rejected", error: `Push content exceeds ${MAX_PUSH_BYTES} bytes.` });
        return;
      }
      if (!sessionActive) {
        writeNdjson(socket, { op: "push_ack", reqId, ok: false, status: "rejected", error: "Main session is not active." });
        return;
      }

      const dedupKey = `${sideId}:${reqId}`;
      if (!rememberDedup(dedupKey)) {
        writeNdjson(socket, { op: "push_ack", reqId, ok: true, status: "duplicate" });
        return;
      }

      const item: QueuedPush = { sideId, title, content, wake, attachmentId, dedupKey };
      if (isCompacting) {
        if (compactionQueue.length >= MAX_COMPACTION_QUEUE) {
          dedupRing.delete(dedupKey);
          writeNdjson(socket, { op: "push_ack", reqId, ok: false, status: "rejected", error: "BACKPRESSURE: main compaction queue full." });
          return;
        }
        compactionQueue.push(item);
        writeNdjson(socket, { op: "push_ack", reqId, ok: true, status: "queued" });
        return;
      }

      try {
        if (!deliverHandoffNow(item)) {
          dedupRing.delete(dedupKey);
          writeNdjson(socket, {
            op: "push_ack",
            reqId,
            ok: false,
            status: "rejected",
            error: "Main session is not active for this attachment.",
          });
          return;
        }
        writeNdjson(socket, { op: "push_ack", reqId, ok: true, status: "accepted" });
      } catch (err) {
        dedupRing.delete(dedupKey);
        writeNdjson(socket, {
          op: "push_ack",
          reqId,
          ok: false,
          status: "rejected",
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  };

  const ensureServer = async (): Promise<string> => {
    if (server && socketPath) return socketPath;
    if (listenPromise) return listenPromise;

    const dir = buildSocketDir();
    const targetPath = buildSocketPath(attachmentId, dir);

    listenPromise = (async () => {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const dirStat = lstatSync(dir);
      if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
        throw new Error(`Refusing to use non-directory BTW socket path: ${dir}`);
      }
      if (typeof process.getuid === "function" && dirStat.uid !== process.getuid()) {
        throw new Error(`BTW socket directory is not owned by current user: ${dir}`);
      }
      chmodSync(dir, 0o700);
      unlinkQuiet(targetPath);

      const instance = createServer((socket) => {
        sockets.add(socket);
        const boundSideRef: { id?: string } = {};
        const feed = createNdjsonFramer(
          (msg) => handleSideMessage(socket, msg, boundSideRef),
          () => socket.destroy(),
        );
        socket.on("data", feed);
        socket.on("error", () => socket.destroy());
        socket.on("close", () => {
          sockets.delete(socket);
          const id = boundSideRef.id;
          if (!id) return;
          const current = liveSides.get(id);
          if (current && current.socket === socket) {
            liveSides.delete(id);
            rejectInspectsForSide(id, `Side chat ${id} disconnected.`);
          }
        });
      });

      await new Promise<void>((resolveListen, rejectListen) => {
        instance.once("error", rejectListen);
        instance.listen(targetPath, () => {
          instance.removeListener("error", rejectListen);
          resolveListen();
        });
      });

      try {
        chmodSync(targetPath, 0o600);
      } catch (err) {
        await new Promise<void>((resolveClose) => instance.close(() => resolveClose()));
        unlinkQuiet(targetPath);
        throw err;
      }
      instance.on("error", () => {
        for (const s of sockets) s.destroy();
      });

      server = instance;
      socketPath = targetPath;
      ensureExitHook();
      return targetPath;
    })().catch((err) => {
      listenPromise = undefined;
      throw err;
    });

    return listenPromise;
  };

  const stopServer = async (): Promise<void> => {
    const activeServer = server;
    const activePath = socketPath;
    server = undefined;
    socketPath = undefined;
    listenPromise = undefined;

    rejectAllInspects("Main session hub stopped.");
    for (const socket of sockets) {
      socket.destroy();
    }
    sockets.clear();
    liveSides.clear();

    if (activeServer) {
      await new Promise<void>((resolveClose) => {
        activeServer.close(() => resolveClose());
      });
    }
    unlinkQuiet(activePath);
    clearExitHook();
  };

  const listSideSummaries = (): SideSummary[] =>
    [...liveSides.values()].map(({ sideId, persona, topic, status, turnCount, rexBlock, connectedAt }) => ({
      sideId,
      persona,
      topic,
      status,
      turnCount,
      ...(rexBlock ? { rexBlock } : {}),
      connectedAt,
    }));

  const inspectSide = async (
    sideId: string,
    lastTurns?: number,
  ): Promise<{ status?: SideStatus; turns: TranscriptTurn[]; truncated: boolean }> => {
    const record = liveSides.get(sideId);
    if (!record) {
      throw new Error(`Side chat "${sideId}" is not connected.`);
    }
    const reqId = generateHexId(8);
    return new Promise((resolveInspect, rejectInspect) => {
      const timer = setTimeout(() => {
        pendingInspects.delete(reqId);
        rejectInspect(new Error(`Timed out waiting for side chat "${sideId}" (${RPC_TIMEOUT_MS}ms).`));
      }, RPC_TIMEOUT_MS);

      pendingInspects.set(reqId, {
        sideId,
        resolve: resolveInspect,
        reject: rejectInspect,
        timer,
      });

      const ok = writeNdjson(record.socket, {
        op: "inspect",
        reqId,
        ...(typeof lastTurns === "number" && lastTurns > 0 ? { lastTurns: Math.floor(lastTurns) } : {}),
      });
      if (!ok) {
        clearTimeout(timer);
        pendingInspects.delete(reqId);
        rejectInspect(new Error(`Failed to write inspect request to side chat "${sideId}".`));
      }
    });
  };

  const openSideChat = async (
    ctx: ExtensionContext,
    opts: { prompt?: string; context?: string; persona?: string; focus: boolean },
  ): Promise<{
    ok: boolean;
    sideId?: string;
    status: "opened" | "launching" | "launch_unconfirmed" | "rejected";
    message: string;
  }> => {
    if (ctx.mode !== "tui") {
      return { ok: false, status: "rejected", message: "/btw requires interactive TUI mode." };
    }
    const rexBlock = process.env.REX_BLOCK?.trim();
    if (!rexBlock) {
      return { ok: false, status: "rejected", message: "REX_BLOCK is not set; /btw requires a Rex terminal pane." };
    }

    let persona: string;
    try {
      persona = validatePersona(opts.persona);
      if (opts.prompt) assertUtf8Cap(opts.prompt, MAX_PROMPT_BYTES, "prompt");
      if (opts.context) assertUtf8Cap(opts.context, MAX_PROMPT_BYTES, "context");
    } catch (err) {
      return { ok: false, status: "rejected", message: err instanceof Error ? err.message : String(err) };
    }

    const agentDir = getAgentDir();
    const larvaAvailable = hasLarvaExtension(agentDir);
    if (!larvaAvailable && opts.persona && persona !== BTW_DEFAULT_PERSONA) {
      return {
        ok: false,
        status: "rejected",
        message: `pi-larva is not installed; cannot launch side chat with --persona ${persona}.`,
      };
    }

    if (!sessionActive) {
      return { ok: false, status: "rejected", message: "Main session is not active." };
    }
    if (liveSides.size + pendingReservations.size >= MAX_SIDES) {
      return { ok: false, status: "rejected", message: `Maximum concurrent side chats (${MAX_SIDES}) reached.` };
    }

    const launchAttachmentId = attachmentId;
    let parentSock: string;
    try {
      parentSock = await ensureServer();
    } catch (err) {
      return {
        ok: false,
        status: "rejected",
        message: `Failed to start BTW socket server: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    if (!sessionActive || attachmentId !== launchAttachmentId) {
      return { ok: false, status: "rejected", message: "Main session changed while preparing side chat." };
    }
    if (liveSides.size + pendingReservations.size >= MAX_SIDES) {
      return { ok: false, status: "rejected", message: `Maximum concurrent side chats (${MAX_SIDES}) reached.` };
    }

    const sideId = generateHexId(6);
    const isBlindTester = persona === "blind-tester";
    const branchEntries = isBlindTester ? [] : ctx.sessionManager.getBranch();
    const snapshot = buildParentContextSnapshot({
      cwd: ctx.cwd,
      mainSessionFile: isBlindTester ? undefined : ctx.sessionManager.getSessionFile(),
      branchEntries,
      extraContext: opts.context,
    });

    const reservationTimer = setTimeout(() => {
      if (pendingReservations.delete(sideId) && sessionActive && attachmentId === launchAttachmentId) {
        notifyBestEffort(
          `Side chat ${sideId} (${persona}) did not connect before timeout; check the Rex pane.`,
          "warning",
        );
      }
    }, reservationTtlMs);

    pendingReservations.set(sideId, {
      sideId,
      persona,
      context: snapshot,
      ...(opts.prompt ? { initialPrompt: opts.prompt } : {}),
      timer: reservationTimer,
    });

    const extArgs = resolveSideExtensionArgs(agentDir, SELF_ENTRY_PATH);
    const rexArgs = [
      "split",
      "-b",
      rexBlock,
      "--split=right",
      "--ratio",
      String(BTW_SPLIT_RATIO),
      "--label",
      BTW_BLOCK_LABEL,
      ...(opts.focus ? [] : ["--focus=false"]),
      "-c",
      ctx.cwd,
      "--env",
      `${ENV_PARENT_SOCK}=${parentSock}`,
      "--env",
      `${ENV_ATTACHMENT_ID}=${attachmentId}`,
      "--env",
      `${ENV_SIDE_ID}=${sideId}`,
      "--",
      "pi",
      "--no-session",
      ...extArgs,
      ...(larvaAvailable ? ["--larva-persona", persona] : []),
    ];

    try {
      const result = await pi.exec("rex", rexArgs, { timeout: 10_000 });
      if (result.killed) {
        // Rex timed out; keep reservation until TTL in case pane still came up.
        return {
          ok: false,
          status: "launch_unconfirmed",
          sideId,
          message: `Rex split timed out for side ${sideId}; check whether the pane opened before retrying.`,
        };
      }
      if (result.code !== 0) {
        clearTimeout(reservationTimer);
        pendingReservations.delete(sideId);
        const detail = (result.stderr || result.stdout || `exit code ${result.code}`).trim();
        return { ok: false, status: "rejected", message: `rex split failed: ${detail}` };
      }
      if (liveSides.has(sideId)) {
        return {
          ok: true,
          status: "opened",
          sideId,
          message: `Opened side chat ${sideId} (${persona}).`,
        };
      }
      if (pendingReservations.has(sideId)) {
        return {
          ok: true,
          status: "launching",
          sideId,
          message: `Launched Rex side pane ${sideId} (${persona}); waiting for side handshake.`,
        };
      }
      return {
        ok: false,
        status: "launch_unconfirmed",
        sideId,
        message: `Rex side pane ${sideId} (${persona}) exited or disconnected before launch finished.`,
      };
    } catch (err) {
      clearTimeout(reservationTimer);
      pendingReservations.delete(sideId);
      return {
        ok: false,
        status: "rejected",
        message: `Failed to invoke rex split: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  };

  // ── Lifecycle Hooks (Main) ──

  pi.on("session_start", async (event, ctx) => {
    currentCtx = ctx;
    sessionActive = true;
    isCompacting = false;
    sessionId = ctx.sessionManager.getSessionId() ?? "";
    const stash = getReloadStash();
    const stashed = sessionId ? stash.get(sessionId) : undefined;
    if (sessionId) stash.delete(sessionId);

    if (event.reason === "reload" && stashed) {
      attachmentId = stashed.attachmentId;
      if (stashed.wasListening && ctx.mode === "tui") {
        try {
          await ensureServer();
        } catch {
          // Best-effort rebind on reload; next /btw will retry cleanly.
        }
      }
    } else {
      attachmentId = generateHexId(8);
    }
  });

  pi.on("session_shutdown", async (event, ctx) => {
    sessionActive = false;
    isCompacting = false;
    clearManualFlushTimer();
    compactionQueue.length = 0;
    dedupRing.clear();
    clearReservations();

    const sid = ctx.sessionManager.getSessionId() ?? sessionId;
    const wasListening = Boolean(server || listenPromise);
    const prevAttachmentId = attachmentId;

    await stopServer();

    const stash = getReloadStash();
    if (event.reason === "reload" && sid && wasListening) {
      stash.set(sid, { attachmentId: prevAttachmentId, wasListening: true });
    } else if (sid) {
      stash.delete(sid);
    }
  });

  pi.on("session_before_compact", () => {
    isCompacting = true;
  });

  pi.on("session_compact", (event) => {
    isCompacting = false;
    scheduleCompactionFlush(event.reason);
  });

  pi.on("session_compact_failed", (event) => {
    isCompacting = false;
    scheduleCompactionFlush(event.reason);
  });

  // ── Renderer & Commands (Main) ──

  pi.registerMessageRenderer(BTW_HANDOFF_CUSTOM_TYPE, (message, { expanded }, theme) => {
    const details = (message.details ?? {}) as { title?: string; sideId?: string; wake?: boolean };
    const title = details.title || (details.sideId ? `Side ${details.sideId}` : "Side Chat");
    const raw = typeof message.content === "string" ? message.content : "";
    const box = new Box(1, 0, (text) => theme.bg("customMessageBg", text));
    const header = `${theme.fg("accent", theme.bold(`↳ BTW Handoff · ${title}`))}${details.wake ? theme.fg("dim", " (wake)") : ""}`;
    box.addChild(new Text(header, 0, 0));
    const preview = expanded ? raw : truncateUtf8(raw, 600, "\n… (expand to view full handoff)");
    box.addChild(new Text(preview, 0, 0));
    return box;
  });

  pi.registerCommand("btw", {
    description: "Open an interactive Rex side chat (`/btw [--persona id] [question]`) or pull from one (`/btw pull`)",
    getArgumentCompletions: (prefix) => getBtwArgumentCompletions(prefix),
    handler: async (args, ctx) => {
      if (ctx.mode !== "tui") {
        ctx.ui.notify("/btw requires interactive TUI mode.", "error");
        return;
      }

      let parsed;
      try {
        parsed = parseBtwCommandArgs(args);
      } catch (err) {
        ctx.ui.notify(err instanceof Error ? err.message : String(err), "error");
        return;
      }

      if (parsed.kind === "pull") {
        const pullAttachmentId = attachmentId;
        const sides = listSideSummaries();
        if (sides.length === 0) {
          ctx.ui.notify("No connected side chats to pull from.", "info");
          return;
        }
        const choices = sides.map(
          (s) => `${s.sideId} · [${s.status}] ${s.persona} (${s.turnCount} turns) — ${s.topic}`,
        );
        const picked = sides.length === 1
          ? choices[0]
          : await ctx.ui.select("Pull side chat into main session:", choices);
        if (!picked) return;
        const idx = choices.indexOf(picked);
        const target = sides[idx];
        if (!target) return;

        try {
          const result = await inspectSide(target.sideId);
          if (!sessionActive || attachmentId !== pullAttachmentId) {
            notifyBestEffort("Main session changed before /btw pull completed.", "warning");
            return;
          }
          const formatted = formatTurnsForDisplay(result.turns, {
            sideId: target.sideId,
            status: result.status,
            truncated: result.truncated,
          });
          const item: QueuedPush = {
            sideId: target.sideId,
            title: `Pulled · ${target.topic}`,
            content: formatted,
            wake: false,
            attachmentId: pullAttachmentId,
          };
          if (isCompacting) {
            if (compactionQueue.length >= MAX_COMPACTION_QUEUE) {
              notifyBestEffort("Compaction queue full; retry /btw pull after compaction finishes.", "warning");
              return;
            }
            compactionQueue.push(item);
            notifyBestEffort(`Queued side chat ${target.sideId} handoff until compaction finishes.`, "info");
          } else if (!deliverHandoffNow(item)) {
            notifyBestEffort("Main session is no longer active for /btw pull.", "warning");
          }
        } catch (err) {
          notifyBestEffort(err instanceof Error ? err.message : String(err), "error");
        }
        return;
      }

      const outcome = await openSideChat(ctx, {
        persona: parsed.persona,
        prompt: parsed.prompt,
        focus: true,
      });
      if (!outcome.ok) {
        ctx.ui.notify(outcome.message, outcome.status === "launch_unconfirmed" ? "warning" : "error");
      }
    },
  });

  // ── Deferred Main Tools (namespace: btw) ──

  const btwNamespace = {
    name: "btw",
    description: "Inspect or open interactive Rex side-chat panes attached to this session.",
  };

  pi.registerTool({
    name: "btw_list",
    label: "List Side Chats",
    description: "List live interactive Rex side-chat panes currently attached to this main session.",
    exposure: "deferred",
    namespace: btwNamespace,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    parameters: Type.Object({}),
    async execute() {
      const sides = listSideSummaries();
      const text = sides.length === 0
        ? "No connected side chats."
        : sides
            .map((s) => `- ${s.sideId} [${s.status}] persona=${s.persona} turns=${s.turnCount} topic="${s.topic}"`)
            .join("\n");
      return {
        content: [{ type: "text", text }],
        details: { sides },
      };
    },
  });

  pi.registerTool({
    name: "btw_read",
    label: "Read Side Chat",
    description: "Read the live in-memory conversation turns of an attached Rex side chat.",
    exposure: "deferred",
    namespace: btwNamespace,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    parameters: Type.Object({
      side_id: Type.String({ description: "Side chat ID from btw_list.", minLength: 1 }),
      last_turns: Type.Optional(Type.Integer({ description: "Optional cap on number of most recent turns to return.", minimum: 1, maximum: 200 })),
    }),
    async execute(_toolCallId, params) {
      try {
        const result = await inspectSide(params.side_id, params.last_turns);
        const text = formatTurnsForDisplay(result.turns, {
          sideId: params.side_id,
          status: result.status,
          truncated: result.truncated,
        });
        return {
          content: [{ type: "text", text }],
          details: { sideId: params.side_id, ...result },
        };
      } catch (err) {
        return {
          content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
          details: { sideId: params.side_id, error: err instanceof Error ? err.message : String(err) },
          isError: true,
        };
      }
    },
  });

  pi.registerTool({
    name: "btw_open",
    label: "Open Side Chat",
    description:
      "Open a new interactive Rex side-chat split pane for the human user alongside this main session. " +
      "ONLY use when the user asks for an interactive side conversation; NEVER use as a replacement for larva_subagent for autonomous background work.",
    exposure: "deferred",
    namespace: btwNamespace,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    parameters: Type.Object({
      prompt: Type.Optional(Type.String({ description: "Optional initial literal question to submit in the side chat." })),
      context: Type.Optional(Type.String({ description: "Optional concise curated background note to hand off to the side chat." })),
      persona: Type.Optional(Type.String({ description: "Optional lowercase kebab-case Larva persona ID (default: general)." })),
      focus: Type.Optional(Type.Boolean({ description: "Whether to focus the new pane immediately (default: false)." })),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const outcome = await openSideChat(ctx, {
        prompt: params.prompt,
        context: params.context,
        persona: params.persona,
        focus: params.focus === true,
      });
      return {
        content: [{ type: "text", text: outcome.message }],
        details: outcome,
        isError: !outcome.ok,
      };
    },
  });
}

// ── Side Session Client Runtime ──

const SIDE_DETACHED_SYMBOL = Symbol.for("pi.btw.side-detached");
const LARVA_GET_RUNTIME_STATE_EVENT = "larva:get-runtime-state:v1";

function getSideDetachedSet(): Set<string> {
  const host = globalThis as typeof globalThis & { [SIDE_DETACHED_SYMBOL]?: Set<string> };
  host[SIDE_DETACHED_SYMBOL] ??= new Set();
  return host[SIDE_DETACHED_SYMBOL];
}

function resolveEffectiveSidePersona(pi: ExtensionAPI): string {
  let activePersona: string | undefined;
  try {
    const events = (pi as { events?: { emit?: (channel: string, payload: unknown) => void } }).events;
    if (typeof events?.emit === "function") {
      const reply: { state?: { readiness?: unknown; activePersona?: { id?: unknown } | string | null } } = {};
      events.emit(LARVA_GET_RUNTIME_STATE_EVENT, {
        reply: (state: unknown) => {
          if (state && typeof state === "object") {
            reply.state = state as { readiness?: unknown; activePersona?: { id?: unknown } | string | null };
          }
        },
      });
      const readiness = reply.state?.readiness;
      if (readiness === undefined || readiness === "ready" || readiness === "reloading") {
        const rawActive = reply.state?.activePersona;
        const candidate =
          rawActive && typeof rawActive === "object" && "id" in rawActive
            ? rawActive.id
            : typeof rawActive === "string"
              ? rawActive
              : undefined;
        if (typeof candidate === "string" && candidate.trim()) {
          activePersona = candidate.trim();
        }
      }
    }
  } catch {
    // Fall back to extension flag / default below.
  }
  return activePersona || String(pi.getFlag("larva-persona") || BTW_DEFAULT_PERSONA);
}

function registerSideRole(pi: ExtensionAPI): void {
  const parentSock = process.env[ENV_PARENT_SOCK]!;
  const attachmentId = process.env[ENV_ATTACHMENT_ID]!;
  const sideId = process.env[ENV_SIDE_ID]!;

  interface PendingPush {
    resolve: (ack: { ok: boolean; status: PushAckStatus; error?: string }) => void;
    timer: ReturnType<typeof setTimeout>;
  }

  let sessionActive = false;
  let shuttingDown = false;
  let detached = false;
  let currentCtx: ExtensionContext | undefined;
  let socket: Socket | undefined;
  let socketWelcomed = false;
  let parentContext: ParentContextSnapshot | undefined;
  let status: SideStatus = "idle";
  let awaitingInitialWelcome = false;

  const pendingPushes = new Map<string, PendingPush>();
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let initialPromptTimer: ReturnType<typeof setTimeout> | undefined;
  let reconnectDeadlineMs = 0;
  let reconnectAttempt = 0;

  const clearReconnectTimer = () => {
    if (reconnectTimer !== undefined) {
      clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
    }
  };

  const clearInitialPromptTimer = () => {
    if (initialPromptTimer !== undefined) {
      clearTimeout(initialPromptTimer);
      initialPromptTimer = undefined;
    }
  };

  const maybeDeliverInitialPrompt = (welcome: Extract<MainToSideMessage, { op: "welcome" }>) => {
    if (!awaitingInitialWelcome) return;
    awaitingInitialWelcome = false;
    const initialPrompt = welcome.initialPrompt;
    if (!initialPrompt) return;
    clearInitialPromptTimer();
    initialPromptTimer = setTimeout(() => {
      initialPromptTimer = undefined;
      if (shuttingDown || detached || !sessionActive) return;
      if (currentMetrics().turnCount > 0) return;
      if (status === "working") {
        pi.sendUserMessage(initialPrompt, { expandPromptTemplates: false, deliverAs: "followUp" });
      } else {
        pi.sendUserMessage(initialPrompt, { expandPromptTemplates: false });
      }
    }, 0);
  };

  const rejectAllPushes = (reason: string, ackStatus: PushAckStatus = "unknown") => {
    for (const [reqId, pending] of pendingPushes) {
      clearTimeout(pending.timer);
      pendingPushes.delete(reqId);
      pending.resolve({ ok: false, status: ackStatus, error: reason });
    }
  };

  const closeSocket = () => {
    const s = socket;
    socket = undefined;
    socketWelcomed = false;
    if (s && !s.destroyed) s.destroy();
  };

  const permanentlyDetach = (notifyMessage?: string) => {
    if (detached) return;
    detached = true;
    getSideDetachedSet().add(sideId);
    clearReconnectTimer();
    clearInitialPromptTimer();
    rejectAllPushes("Detached from main session.");
    closeSocket();
    if (notifyMessage) {
      currentCtx?.ui?.notify?.(notifyMessage, "warning");
    }
  };

  const currentMetrics = () => {
    const entries = currentCtx?.sessionManager?.getBranch?.() ?? [];
    const projected = projectBranchTurns(entries, { maxBytes: MAX_READ_BYTES });
    return {
      topic: extractFirstUserTopic(entries),
      turnCount: projected.totalTurns,
    };
  };

  const sendStatusUpdate = () => {
    if (!socket || !socketWelcomed || detached || shuttingDown) return;
    const { topic, turnCount } = currentMetrics();
    writeNdjson(socket, {
      op: "status",
      sideId,
      status,
      persona: resolveEffectiveSidePersona(pi),
      topic,
      turnCount,
    });
  };

  const handleMainMessage = (
    raw: Record<string, unknown>,
    connState: { welcomed: boolean; resolveWelcome: (msg: Extract<MainToSideMessage, { op: "welcome" }>) => void },
  ) => {
    const op = raw.op;
    if (op === "welcome") {
      const msg: Extract<MainToSideMessage, { op: "welcome" }> = {
        op: "welcome",
        ok: raw.ok === true,
        ...(raw.context && typeof raw.context === "object" ? { context: raw.context as ParentContextSnapshot } : {}),
        ...(typeof raw.initialPrompt === "string" ? { initialPrompt: raw.initialPrompt } : {}),
        ...(typeof raw.error === "string" ? { error: raw.error } : {}),
      };
      if (msg.ok) {
        connState.welcomed = true;
      } else if (msg.error === "ATTACHMENT_MISMATCH") {
        permanentlyDetach("Main session changed; side chat is now standalone.");
      }
      connState.resolveWelcome(msg);
      return;
    }

    if (!connState.welcomed) {
      return;
    }

    if (op === "inspect") {
      const reqId = typeof raw.reqId === "string" ? raw.reqId : "";
      if (!reqId || !socket) return;
      const lastTurns = typeof raw.lastTurns === "number" && Number.isFinite(raw.lastTurns) && raw.lastTurns > 0
        ? Math.floor(raw.lastTurns)
        : undefined;
      const entries = currentCtx?.sessionManager?.getBranch?.() ?? [];
      const projected = projectBranchTurns(entries, { lastTurns, maxBytes: MAX_READ_BYTES });
      writeNdjson(socket, {
        op: "inspect_result",
        reqId,
        ok: true,
        status,
        turns: projected.turns,
        truncated: projected.truncated,
      });
      return;
    }

    if (op === "push_ack") {
      const reqId = typeof raw.reqId === "string" ? raw.reqId : "";
      const pending = pendingPushes.get(reqId);
      if (!pending) return;
      clearTimeout(pending.timer);
      pendingPushes.delete(reqId);
      const ackStatus: PushAckStatus =
        raw.status === "accepted" || raw.status === "queued" || raw.status === "duplicate" || raw.status === "rejected"
          ? raw.status
          : raw.ok === true
            ? "accepted"
            : "rejected";
      pending.resolve({
        ok: raw.ok === true,
        status: ackStatus,
        ...(typeof raw.error === "string" ? { error: raw.error } : {}),
      });
    }
  };

  const scheduleReconnect = () => {
    if (detached || shuttingDown || !sessionActive) return;
    clearReconnectTimer();
    const now = Date.now();
    if (reconnectDeadlineMs === 0) {
      reconnectDeadlineMs = now + RECONNECT_DEADLINE_MS;
      reconnectAttempt = 0;
    }
    const remaining = reconnectDeadlineMs - now;
    if (remaining <= 0) {
      permanentlyDetach("Disconnected from main session; side chat is now standalone.");
      return;
    }
    const delay = Math.min(remaining, [150, 300, 600, 1000, 1500][Math.min(reconnectAttempt, 4)]);
    reconnectAttempt += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined;
      void connectAndHandshake().then((res) => {
        if (res.ok && res.welcome) {
          maybeDeliverInitialPrompt(res.welcome);
        } else if (!detached && !shuttingDown && sessionActive) {
          scheduleReconnect();
        }
      });
    }, delay);
  };

  const connectAndHandshake = async (): Promise<{
    ok: boolean;
    welcome?: Extract<MainToSideMessage, { op: "welcome" }>;
    error?: string;
  }> => {
    if (detached || shuttingDown) return { ok: false, error: "detached" };
    closeSocket();

    return new Promise((resolveConnect) => {
      let settled = false;
      const conn = createConnection(parentSock);
      socket = conn;

      const finish = (result: { ok: boolean; welcome?: Extract<MainToSideMessage, { op: "welcome" }>; error?: string }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        resolveConnect(result);
      };

      const timeout = setTimeout(() => {
        if (socket === conn) closeSocket();
        finish({ ok: false, error: `Handshake timed out (${HANDSHAKE_TIMEOUT_MS}ms).` });
      }, HANDSHAKE_TIMEOUT_MS);

      const connState = {
        welcomed: false,
        resolveWelcome: (welcome: Extract<MainToSideMessage, { op: "welcome" }>) => {
          if (welcome.ok) {
            if (socket === conn) socketWelcomed = true;
            reconnectDeadlineMs = 0;
            reconnectAttempt = 0;
            if (welcome.context) parentContext = welcome.context;
            finish({ ok: true, welcome });
          } else {
            finish({ ok: false, welcome, error: welcome.error ?? "Handshake rejected." });
          }
        },
      };

      const feed = createNdjsonFramer(
        (msg) => handleMainMessage(msg, connState),
        () => conn.destroy(),
      );

      conn.on("data", feed);
      conn.once("connect", () => {
        const { topic, turnCount } = currentMetrics();
        const persona = resolveEffectiveSidePersona(pi);
        writeNdjson(conn, {
          op: "hello",
          sideId,
          attachmentId,
          ...(process.env.REX_BLOCK ? { rexBlock: process.env.REX_BLOCK } : {}),
          persona,
          topic,
          status,
          turnCount,
        });
      });
      conn.on("error", (err) => {
        finish({ ok: false, error: err.message });
      });
      conn.on("close", () => {
        const wasCurrent = socket === conn;
        if (wasCurrent) {
          socket = undefined;
          socketWelcomed = false;
        }
        if (!settled) {
          finish({ ok: false, error: "Connection closed before welcome." });
        } else if (connState.welcomed && wasCurrent && !detached && !shuttingDown && sessionActive) {
          rejectAllPushes("Connection to main session closed before push acknowledgment (outcome unknown).");
          scheduleReconnect();
        }
      });
    });
  };

  const pushToMain = async (input: {
    content: string;
    title?: string;
    wake: boolean;
  }): Promise<{ ok: boolean; status: PushAckStatus; error?: string }> => {
    if (detached) {
      return { ok: false, status: "rejected", error: "Side chat is detached from main session." };
    }
    const content = input.content.trim();
    if (!content) {
      return { ok: false, status: "rejected", error: "Nothing to push (empty content)." };
    }
    if (Buffer.byteLength(content, "utf8") > MAX_PUSH_BYTES) {
      return { ok: false, status: "rejected", error: `Push content exceeds ${MAX_PUSH_BYTES} bytes.` };
    }
    if (!socket || !socketWelcomed || socket.destroyed || !socket.writable) {
      return { ok: false, status: "rejected", error: "Main session is currently disconnected." };
    }

    const reqId = generateHexId(8);
    return new Promise((resolvePush) => {
      const timer = setTimeout(() => {
        pendingPushes.delete(reqId);
        resolvePush({
          ok: false,
          status: "unknown",
          error: `Timed out waiting for main push acknowledgment (${RPC_TIMEOUT_MS}ms; outcome unknown).`,
        });
      }, RPC_TIMEOUT_MS);

      pendingPushes.set(reqId, {
        resolve: resolvePush,
        timer,
      });

      const ok = writeNdjson(socket!, {
        op: "push",
        reqId,
        sideId,
        ...(input.title?.trim() ? { title: truncateUtf8(input.title.trim(), MAX_TITLE_BYTES) } : {}),
        content,
        wake: input.wake,
      });
      if (!ok) {
        clearTimeout(timer);
        pendingPushes.delete(reqId);
        resolvePush({ ok: false, status: "rejected", error: "Failed to write push frame to main socket." });
      }
    });
  };

  // ── Lifecycle Hooks (Side) ──

  pi.on("session_start", async (event, ctx) => {
    currentCtx = ctx;
    sessionActive = true;
    shuttingDown = false;

    if (ctx.mode !== "tui") {
      permanentlyDetach();
      return;
    }

    // Only attach for initial ephemeral startup or in-process reload without a persisted session file.
    const isPersisted = Boolean(ctx.sessionManager.getSessionFile());
    const allowedReason = event.reason === "startup" || event.reason === "reload";
    const sideStash = getSideReloadStash();
    const stashedContext = sideStash.get(sideId);
    sideStash.delete(sideId);
    if (event.reason === "startup") {
      getSideDetachedSet().delete(sideId);
    }
    if (!allowedReason || isPersisted || getSideDetachedSet().has(sideId)) {
      permanentlyDetach();
      return;
    }
    if (event.reason === "reload" && stashedContext) {
      parentContext = stashedContext;
    }

    awaitingInitialWelcome = event.reason === "startup";
    const result = await connectAndHandshake();
    if (result.ok && result.welcome) {
      maybeDeliverInitialPrompt(result.welcome);
    } else if (!detached) {
      ctx.ui.notify("Could not reach main session for initial context; retrying briefly.", "warning");
      scheduleReconnect();
    }
  });

  pi.on("before_agent_start", (event) => {
    if (!parentContext || detached) return;
    if (resolveEffectiveSidePersona(pi) === "blind-tester") {
      event.systemPromptOptions.sections ??= {};
      event.systemPromptOptions.sections["btw_parent_context"] = formatParentContextSection({
        cwd: parentContext.cwd,
        nuncStatus: "empty",
        nuncSlots: [],
        recentTurns: [],
        ...(parentContext.extraContext ? { extraContext: parentContext.extraContext } : {}),
      });
      return;
    }
    event.systemPromptOptions.sections ??= {};
    event.systemPromptOptions.sections["btw_parent_context"] = formatParentContextSection(parentContext);
  });

  pi.on("agent_start", () => {
    status = "working";
    sendStatusUpdate();
  });

  pi.on("message_end", () => {
    sendStatusUpdate();
  });

  pi.on("session_tree", () => {
    sendStatusUpdate();
  });

  pi.on("agent_settled", () => {
    status = "idle";
    sendStatusUpdate();
  });

  pi.on("session_shutdown", (event) => {
    sessionActive = false;
    shuttingDown = true;
    awaitingInitialWelcome = false;
    clearReconnectTimer();
    clearInitialPromptTimer();
    rejectAllPushes("Side chat shutting down.");
    closeSocket();
    const sideStash = getSideReloadStash();
    if (event.reason === "reload" && parentContext && !detached) {
      sideStash.set(sideId, parentContext);
    } else {
      sideStash.delete(sideId);
    }
  });

  // ── Side Commands & Direct Push Tool ──

  pi.registerCommand("btw", {
    description: "Side-chat guard (run /btw from the main session)",
    handler: async (_args, ctx) => {
      ctx.ui.notify("Already in a side chat; run /btw from the main session.", "info");
    },
  });

  pi.registerCommand("push", {
    description: "Push the last assistant reply from this side chat back to the main session (`/push [--wake] [note]`)",
    getArgumentCompletions: (prefix) => getPushArgumentCompletions(prefix),
    handler: async (args, ctx) => {
      const { wake, note } = parsePushCommandArgs(args);
      const lastReply = extractLastAssistantText(ctx.sessionManager.getBranch());
      if (!lastReply) {
        ctx.ui.notify("No completed assistant reply to push yet.", "warning");
        return;
      }
      const content = note ? `${note}\n\n${lastReply}` : lastReply;
      const ack = await pushToMain({
        content,
        title: extractFirstUserTopic(ctx.sessionManager.getBranch(), "Side Chat"),
        wake,
      });
      if (ack.ok) {
        ctx.ui.notify(
          ack.status === "queued"
            ? "Queued handoff to main session (main is compacting)."
            : ack.status === "duplicate"
              ? "Handoff already accepted by main session."
              : wake
                ? "Pushed conclusion to main session (wake requested)."
                : "Pushed conclusion to main session.",
          "info",
        );
      } else if (ack.status === "unknown") {
        ctx.ui.notify(
          `Push outcome unknown (connection interrupted before acknowledgment): ${ack.error ?? "check main session before retrying"}`,
          "warning",
        );
      } else {
        ctx.ui.notify(`Push failed: ${ack.error ?? ack.status}`, "error");
      }
    },
  });

  pi.registerTool({
    name: "btw_push",
    label: "Push to Main Session",
    description:
      "Push a concise conclusion or finding from this side chat back to the parent main Pi session. " +
      "Set wake=false (default) to attach quietly for the next main turn without interrupting, or wake=true to request immediate/follow-up processing.",
    promptSnippet: "Push a synthesized conclusion from this side chat back to the parent main session",
    promptGuidelines: [
      "Use btw_push only when the user asks to send findings back to the main session.",
    ],
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    parameters: Type.Object({
      content: Type.String({ description: "Concise conclusion or summary to send to the main session.", minLength: 1 }),
      title: Type.Optional(Type.String({ description: "Optional short title for the handoff card." })),
      wake: Type.Optional(Type.Boolean({ description: "Request main session to process immediately/as follow-up (default: false)." })),
    }),
    async execute(_toolCallId, params) {
      const ack = await pushToMain({
        content: params.content,
        title: params.title,
        wake: params.wake === true,
      });
      const text = ack.ok
        ? `Main session ${ack.status} the handoff${params.wake ? " (wake requested)" : ""}.`
        : `Failed to push to main session (${ack.status}): ${ack.error ?? "unknown error"}`;
      return {
        content: [{ type: "text", text }],
        details: ack,
        isError: !ack.ok,
      };
    },
  });
}

// ── Entrypoint ──

export default function btwExtension(pi: ExtensionAPI, options?: { reservationTtlMs?: number }): void {
  // Never activate inside Larva subagent children.
  if (process.env.LARVA_PI_LAUNCHED === "1") return;

  const isSideRole = Boolean(
    process.env[ENV_PARENT_SOCK] && process.env[ENV_ATTACHMENT_ID] && process.env[ENV_SIDE_ID],
  );

  if (isSideRole) {
    registerSideRole(pi);
  } else {
    const ttl =
      typeof options?.reservationTtlMs === "number" && Number.isFinite(options.reservationTtlMs) && options.reservationTtlMs > 0
        ? options.reservationTtlMs
        : RESERVATION_TTL_MS;
    registerMainRole(pi, ttl);
  }
}
