import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { AutocompleteItem } from "@earendil-works/pi-tui";

const btwDir = dirname(realpathSync(fileURLToPath(import.meta.url)));
const nuncBranchModule = await import(pathToFileURL(join(btwDir, "nunc-branch.mjs")).href);

export interface NuncSlot {
  id: string;
  text: string;
}

export interface NuncBranchResult {
  status: "ok" | "empty" | "unavailable";
  slots: NuncSlot[];
}

export const extractNuncMemoryFromBranch: (entries: unknown[]) => NuncBranchResult =
  nuncBranchModule.extractNuncMemoryFromBranch;
export const stripControlAndAnsi: (text: string) => string =
  nuncBranchModule.stripControlAndAnsi;

// ── Envelope & Protocol Constants ──

export const BTW_BLOCK_LABEL = "rex-pi-btw";
export const BTW_DEFAULT_PERSONA = "general";
export const BTW_SPLIT_RATIO = 42;
export const BTW_HANDOFF_CUSTOM_TYPE = "btw-handoff";

export const ENV_PARENT_SOCK = "PI_BTW_PARENT_SOCK";
export const ENV_ATTACHMENT_ID = "PI_BTW_ATTACHMENT_ID";
export const ENV_SIDE_ID = "PI_BTW_SIDE_ID";

export const MAX_FRAME_BYTES = 1024 * 1024; // 1 MiB
export const MAX_SIDES = 32;
export const RPC_TIMEOUT_MS = 5_000;
export const HANDSHAKE_TIMEOUT_MS = 2_000;
export const RECONNECT_DEADLINE_MS = 5_000;
export const RESERVATION_TTL_MS = 15_000;

export const MAX_CONTEXT_BYTES = 16 * 1024;
export const MAX_RECENT_TURNS = 6;
export const MAX_READ_BYTES = 48 * 1024;
export const MAX_PROMPT_BYTES = 32 * 1024;
export const MAX_PUSH_BYTES = 64 * 1024;
export const MAX_TITLE_BYTES = 256;
export const MAX_COMPACTION_QUEUE = 16;
export const MAX_DEDUP_RING = 128;
export const MAX_SUN_PATH_BYTES = 96;

export const PERSONA_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const MAX_PERSONA_LEN = 128;

// ── Wire Types ──

export type SideStatus = "idle" | "working";
export type PushAckStatus = "accepted" | "queued" | "duplicate" | "rejected" | "unknown";

export interface TranscriptTurn {
  role: "user" | "assistant";
  text: string;
  tools?: string[];
}

export interface ParentContextSnapshot {
  cwd: string;
  mainSessionFile?: string;
  nuncStatus: "ok" | "empty" | "unavailable";
  nuncSlots: NuncSlot[];
  recentTurns: TranscriptTurn[];
  extraContext?: string;
}

export interface SideSummary {
  sideId: string;
  persona: string;
  topic: string;
  status: SideStatus;
  turnCount: number;
  rexBlock?: string;
  connectedAt: string;
}

export type SideToMainMessage =
  | {
      op: "hello";
      sideId: string;
      attachmentId: string;
      rexBlock?: string;
      persona: string;
      topic: string;
      status: SideStatus;
      turnCount: number;
    }
  | {
      op: "status";
      sideId: string;
      status: SideStatus;
      persona?: string;
      topic?: string;
      turnCount: number;
    }
  | {
      op: "push";
      reqId: string;
      sideId: string;
      title?: string;
      content: string;
      wake: boolean;
    }
  | {
      op: "inspect_result";
      reqId: string;
      ok: boolean;
      status?: SideStatus;
      turns?: TranscriptTurn[];
      truncated?: boolean;
      error?: string;
    };

export type MainToSideMessage =
  | {
      op: "welcome";
      ok: boolean;
      context?: ParentContextSnapshot;
      initialPrompt?: string;
      error?: string;
    }
  | {
      op: "inspect";
      reqId: string;
      lastTurns?: number;
    }
  | {
      op: "push_ack";
      reqId: string;
      ok: boolean;
      status: PushAckStatus;
      error?: string;
    };

// ── Socket Path & Validation Helpers ──

export function buildSocketDir(uid?: number): string {
  const resolvedUid = uid ?? (typeof process.getuid === "function" ? process.getuid() : 0);
  return `/tmp/pi-btw-${resolvedUid}`;
}

export function buildSocketPath(attachmentId: string, baseDir?: string): string {
  const dir = baseDir ?? buildSocketDir();
  const sockPath = join(dir, `${attachmentId}.sock`);
  if (Buffer.byteLength(sockPath, "utf8") >= MAX_SUN_PATH_BYTES) {
    throw new RangeError(
      `BTW socket path exceeds Darwin sun_path budget (${Buffer.byteLength(sockPath, "utf8")} >= ${MAX_SUN_PATH_BYTES} bytes): ${sockPath}`,
    );
  }
  return sockPath;
}

export function validatePersona(raw: string | undefined): string {
  if (raw === undefined || raw.trim() === "") return BTW_DEFAULT_PERSONA;
  const normalized = raw.trim();
  if (normalized.length > MAX_PERSONA_LEN || !PERSONA_PATTERN.test(normalized)) {
    throw new Error(`Invalid persona "${normalized}". Expected lowercase kebab-case (e.g. general, software-architect).`);
  }
  return normalized;
}

export function assertUtf8Cap(value: string, maxBytes: number, fieldName: string): void {
  const bytes = Buffer.byteLength(value, "utf8");
  if (bytes > maxBytes) {
    throw new Error(`${fieldName} exceeds maximum size (${bytes} > ${maxBytes} bytes).`);
  }
}

export function truncateUtf8(text: string, maxBytes: number, suffix = "…"): string {
  if (maxBytes <= 0) return "";
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  const suffixBytes = Buffer.byteLength(suffix, "utf8");
  const budget = Math.max(0, maxBytes - suffixBytes);
  let out = "";
  let used = 0;
  for (const ch of text) {
    const chBytes = Buffer.byteLength(ch, "utf8");
    if (used + chBytes > budget) break;
    out += ch;
    used += chBytes;
  }
  return budget > 0 ? `${out}${suffix}` : out;
}

function truncateForJsonBudget(
  text: string,
  maxBytes: number,
  measure: (candidate: string) => number,
  suffix = "\n…[truncated]",
): string {
  if (measure(text) <= maxBytes) return text;
  if (measure("") > maxBytes) return "";
  const chars = Array.from(text);
  let lo = 0;
  let hi = chars.length;
  let best = measure(suffix) <= maxBytes ? suffix : "";
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const candidate = mid === chars.length ? text : `${chars.slice(0, mid).join("")}${suffix}`;
    if (measure(candidate) <= maxBytes) {
      best = candidate;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

// ── NDJSON Framing ──

export function createNdjsonFramer(
  onMessage: (parsed: Record<string, unknown>) => void,
  onError: (error: Error) => void,
  maxBytes = MAX_FRAME_BYTES,
): (chunk: Buffer) => void {
  let chunks: Buffer[] = [];
  let bufferedBytes = 0;
  let failed = false;

  return (chunk: Buffer) => {
    if (failed) return;
    let start = 0;
    while (start < chunk.length) {
      const nl = chunk.indexOf(0x0a, start);
      if (nl === -1) {
        const tail = chunk.subarray(start);
        bufferedBytes += tail.length;
        if (bufferedBytes > maxBytes) {
          failed = true;
          chunks = [];
          bufferedBytes = 0;
          onError(new Error(`NDJSON frame exceeded ${maxBytes} bytes`));
          return;
        }
        chunks.push(tail);
        return;
      }

      const part = chunk.subarray(start, nl);
      const lineBytes = bufferedBytes + part.length;
      if (lineBytes > maxBytes) {
        failed = true;
        chunks = [];
        bufferedBytes = 0;
        onError(new Error(`NDJSON frame exceeded ${maxBytes} bytes`));
        return;
      }

      const rawBuf = chunks.length > 0 ? Buffer.concat([...chunks, part], lineBytes) : part;
      chunks = [];
      bufferedBytes = 0;
      start = nl + 1;

      const line = rawBuf.toString("utf8").trim();
      if (!line) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch (err) {
        failed = true;
        onError(new Error(`Malformed NDJSON frame: ${err instanceof Error ? err.message : String(err)}`));
        return;
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        failed = true;
        onError(new Error("NDJSON frame must be a JSON object"));
        return;
      }
      onMessage(parsed as Record<string, unknown>);
    }
  };
}

// ── Branch Projection & Context Formatting ──

function objectRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const item of content) {
    const rec = objectRecord(item);
    if (rec.type === "text" && typeof rec.text === "string" && rec.text.trim()) {
      parts.push(rec.text.trim());
    }
  }
  return parts.join("\n").trim();
}

function extractToolNamesFromContent(content: unknown): string[] {
  if (!Array.isArray(content)) return [];
  const names: string[] = [];
  for (const item of content) {
    const rec = objectRecord(item);
    if (rec.type === "toolCall" && typeof rec.name === "string" && rec.name) {
      names.push(rec.name);
    }
  }
  return names;
}

export function projectBranchTurns(
  entries: unknown[],
  options: { lastTurns?: number; maxBytes?: number } = {},
): { turns: TranscriptTurn[]; truncated: boolean; totalTurns: number } {
  if (!Array.isArray(entries)) {
    return { turns: [], truncated: false, totalTurns: 0 };
  }

  const allTurns: TranscriptTurn[] = [];
  for (const raw of entries) {
    const entry = objectRecord(raw);
    if (entry.type !== "message") continue;
    const msg = objectRecord(entry.message);
    if (msg.role === "user") {
      const text = extractTextFromContent(msg.content);
      if (text) allTurns.push({ role: "user", text });
    } else if (msg.role === "assistant") {
      if (msg.stopReason === "error" || msg.stopReason === "aborted") continue;
      const text = extractTextFromContent(msg.content);
      const tools = extractToolNamesFromContent(msg.content);
      if (text || tools.length > 0) {
        allTurns.push({
          role: "assistant",
          text: text || `[called tools: ${tools.join(", ")}]`,
          ...(tools.length > 0 ? { tools } : {}),
        });
      }
    }
  }

  const totalTurns = allTurns.length;
  let sliced = allTurns;
  let truncated = false;
  if (typeof options.lastTurns === "number" && Number.isFinite(options.lastTurns) && options.lastTurns > 0) {
    const limit = Math.floor(options.lastTurns);
    if (sliced.length > limit) {
      sliced = sliced.slice(-limit);
      truncated = true;
    }
  }

  const maxBytes = options.maxBytes ?? MAX_READ_BYTES;
  if (maxBytes <= 0) {
    return { turns: [], truncated: sliced.length > 0, totalTurns };
  }

  // Keep newest turns within maxBytes budget.
  const kept: TranscriptTurn[] = [];
  let usedBytes = 2; // JSON array overhead
  for (let i = sliced.length - 1; i >= 0; i--) {
    const turn = sliced[i];
    const encodedBytes = Buffer.byteLength(JSON.stringify(turn), "utf8") + 1;
    if (usedBytes + encodedBytes <= maxBytes) {
      kept.push(turn);
      usedBytes += encodedBytes;
    } else if (kept.length === 0) {
      // Always include at least the newest turn, truncated to fit the serialized JSON budget.
      const fitted = truncateForJsonBudget(
        turn.text,
        maxBytes,
        (candidate) => Buffer.byteLength(JSON.stringify([{ ...turn, text: candidate }]), "utf8"),
        "\n…[truncated]",
      );
      if (fitted) {
        kept.push({ ...turn, text: fitted });
      }
      truncated = true;
      break;
    } else {
      truncated = true;
      break;
    }
  }

  kept.reverse();
  return { turns: kept, truncated, totalTurns };
}

export function extractFirstUserTopic(entries: unknown[], fallback = "(new side chat)"): string {
  if (!Array.isArray(entries)) return fallback;
  for (const raw of entries) {
    const entry = objectRecord(raw);
    if (entry.type !== "message") continue;
    const msg = objectRecord(entry.message);
    if (msg.role === "user") {
      const text = stripControlAndAnsi(extractTextFromContent(msg.content));
      if (text) return truncateUtf8(text, 96);
    }
  }
  return fallback;
}

export function extractLastAssistantText(entries: unknown[]): string | undefined {
  if (!Array.isArray(entries)) return undefined;
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = objectRecord(entries[i]);
    if (entry.type !== "message") continue;
    const msg = objectRecord(entry.message);
    if (msg.role !== "assistant") continue;
    if (
      msg.stopReason === "error" ||
      msg.stopReason === "aborted" ||
      msg.stopReason === "toolUse" ||
      msg.stopReason === "length"
    ) {
      continue;
    }
    const text = extractTextFromContent(msg.content);
    if (text) return text;
  }
  return undefined;
}

export function buildParentContextSnapshot(input: {
  cwd: string;
  mainSessionFile?: string;
  branchEntries: unknown[];
  extraContext?: string;
}): ParentContextSnapshot {
  const nunc = extractNuncMemoryFromBranch(input.branchEntries);
  const recent = projectBranchTurns(input.branchEntries, {
    lastTurns: MAX_RECENT_TURNS,
    maxBytes: 7 * 1024,
  });

  const snapshot: ParentContextSnapshot = {
    cwd: input.cwd,
    ...(input.mainSessionFile ? { mainSessionFile: input.mainSessionFile } : {}),
    nuncStatus: nunc.status,
    nuncSlots: [...nunc.slots],
    recentTurns: [...recent.turns],
    ...(input.extraContext?.trim() ? { extraContext: input.extraContext.trim() } : {}),
  };

  // Enforce strict MAX_CONTEXT_BYTES total serialized cap (accounting for JSON escaping).
  const byteSize = () => Buffer.byteLength(JSON.stringify(snapshot), "utf8");
  while (byteSize() > MAX_CONTEXT_BYTES && snapshot.recentTurns.length > 0) {
    snapshot.recentTurns.shift();
  }
  while (byteSize() > MAX_CONTEXT_BYTES && snapshot.nuncSlots.length > 0) {
    const last = snapshot.nuncSlots.pop()!;
    const fitted = truncateForJsonBudget(
      last.text,
      MAX_CONTEXT_BYTES,
      (candidate) =>
        Buffer.byteLength(
          JSON.stringify({ ...snapshot, nuncSlots: [...snapshot.nuncSlots, { id: last.id, text: candidate }] }),
          "utf8",
        ),
      "…",
    );
    if (fitted && fitted !== "…") {
      snapshot.nuncSlots.push({ id: last.id, text: fitted });
      break;
    }
  }
  if (byteSize() > MAX_CONTEXT_BYTES && snapshot.extraContext) {
    const fitted = truncateForJsonBudget(
      snapshot.extraContext,
      MAX_CONTEXT_BYTES,
      (candidate) => Buffer.byteLength(JSON.stringify({ ...snapshot, extraContext: candidate }), "utf8"),
      "\n…[truncated]",
    );
    if (fitted) {
      snapshot.extraContext = fitted;
    } else {
      delete snapshot.extraContext;
    }
  }

  return snapshot;
}

export function formatParentContextSection(ctx: ParentContextSnapshot): string {
  const lines: string[] = [
    "This is an ephemeral interactive side chat (`/btw`) attached to a parent main Pi session.",
    "Default to read-only research and answering the user's side questions unless the user explicitly asks to edit files.",
    "Use `btw_push` only when the user asks to push a conclusion back to the main session (or confirms doing so).",
    "",
    `- Parent working directory: ${ctx.cwd}`,
  ];
  if (ctx.mainSessionFile) {
    lines.push(`- Parent session transcript (read-only reference if deeper history is needed): ${ctx.mainSessionFile}`);
  }
  if (ctx.extraContext) {
    lines.push("", "### Handoff Note from Parent Session", ctx.extraContext);
  }
  if (ctx.nuncStatus === "ok" && ctx.nuncSlots.length > 0) {
    lines.push("", "### Parent Working Memory Snapshot (Read-Only)");
    for (const slot of ctx.nuncSlots) {
      lines.push(`- [${slot.id}] ${slot.text}`);
    }
  } else if (ctx.nuncStatus === "unavailable") {
    lines.push("", "### Parent Working Memory Snapshot", "(Unavailable from parent branch projection.)");
  }
  if (ctx.recentTurns.length > 0) {
    lines.push("", "### Recent Parent Conversation Turns (Read-Only)");
    for (const turn of ctx.recentTurns) {
      const label = turn.role === "user" ? "User" : "Assistant";
      lines.push(`**${label}**: ${turn.text}`);
    }
  }
  return lines.join("\n");
}

export function formatTurnsForDisplay(
  turns: TranscriptTurn[],
  meta: { sideId: string; status?: SideStatus; truncated?: boolean },
): string {
  const header = `[Side ${meta.sideId}${meta.status ? ` · ${meta.status}` : ""}${meta.truncated ? " · truncated" : ""}]`;
  if (turns.length === 0) {
    return `${header}\n(No completed conversation turns yet.)`;
  }
  const body = turns
    .map((turn) => {
      const role = turn.role === "user" ? "User" : "Assistant";
      const toolSuffix = turn.tools?.length ? ` (tools: ${turn.tools.join(", ")})` : "";
      return `### ${role}${toolSuffix}\n${turn.text}`;
    })
    .join("\n\n");
  return `${header}\n\n${body}`;
}

// ── Command Parsing ──

export type ParsedBtwCommand =
  | { kind: "pull" }
  | { kind: "open"; persona: string; prompt?: string };

export function parseBtwCommandArgs(rawArgs: string): ParsedBtwCommand {
  const trimmed = rawArgs.trim();
  if (trimmed === "pull") {
    return { kind: "pull" };
  }

  let rest = trimmed;
  let persona = BTW_DEFAULT_PERSONA;

  const personaMatch = /^(?:--persona|-p)(?:=|\s+)(\S+)(?:\s+([\s\S]*))?$/.exec(rest);
  if (personaMatch) {
    persona = validatePersona(personaMatch[1]);
    rest = (personaMatch[2] ?? "").trim();
  } else if (/^(?:--persona|-p)(?:=(?:\s|$)|$)/.test(rest)) {
    throw new Error("Missing persona value after --persona.");
  }

  return {
    kind: "open",
    persona,
    ...(rest ? { prompt: rest } : {}),
  };
}

export function parsePushCommandArgs(rawArgs: string): { wake: boolean; note?: string } {
  let rest = rawArgs.trim();
  let wake = false;
  if (/^--wake(?:\s|$)/.test(rest)) {
    wake = true;
    rest = rest.slice("--wake".length).trim();
  }
  return { wake, ...(rest ? { note: rest } : {}) };
}

// ── Command Argument Autocomplete ──

export interface LarvaPersonaSummary {
  id: string;
  description?: string;
}

const PERSONA_CACHE_TTL_MS = 5_000;
let cachedPersonas: { dir: string; mtimeMs: number; expiresAt: number; items: LarvaPersonaSummary[] } | undefined;

export function listLarvaPersonas(larvaHome?: string): LarvaPersonaSummary[] {
  const base = larvaHome ?? (process.env.LARVA_HOME?.trim() || join(homedir(), ".larva"));
  const personasDir = join(base, "personas");
  const now = Date.now();
  let mtimeMs: number;
  try {
    mtimeMs = statSync(personasDir).mtimeMs;
  } catch {
    return [];
  }

  if (
    cachedPersonas &&
    cachedPersonas.dir === personasDir &&
    cachedPersonas.mtimeMs === mtimeMs &&
    cachedPersonas.expiresAt > now
  ) {
    return cachedPersonas.items;
  }

  let files: string[];
  try {
    files = readdirSync(personasDir).filter((name) => name.endsWith(".json"));
  } catch {
    return [];
  }

  const items: LarvaPersonaSummary[] = [];
  for (const file of files) {
    try {
      const parsed = JSON.parse(readFileSync(join(personasDir, file), "utf8")) as {
        id?: unknown;
        description?: unknown;
      };
      const rawId = typeof parsed.id === "string" ? parsed.id.trim() : file.slice(0, -".json".length);
      if (!rawId || rawId.length > MAX_PERSONA_LEN || !PERSONA_PATTERN.test(rawId)) continue;
      const rawDesc = typeof parsed.description === "string" ? stripControlAndAnsi(parsed.description).replace(/\s+/g, " ").trim() : "";
      items.push({
        id: rawId,
        ...(rawDesc ? { description: truncateUtf8(rawDesc, 84) } : {}),
      });
    } catch {
      // Ignore unreadable or malformed persona entry.
    }
  }
  items.sort((a, b) => a.id.localeCompare(b.id));
  cachedPersonas = { dir: personasDir, mtimeMs, expiresAt: now + PERSONA_CACHE_TTL_MS, items };
  return items;
}

const BTW_TOP_LEVEL_COMPLETIONS: AutocompleteItem[] = [
  { value: "pull", label: "pull", description: "Pull a connected side chat into the main session" },
  { value: "--persona ", label: "--persona", description: "Choose a Larva persona for the new side chat" },
  { value: "-p ", label: "-p", description: "Shorthand for --persona" },
];

const PUSH_TOP_LEVEL_COMPLETIONS: AutocompleteItem[] = [
  { value: "--wake ", label: "--wake", description: "Request immediate/follow-up processing in the main session" },
];

export function getBtwArgumentCompletions(
  prefix: string,
  personas: LarvaPersonaSummary[] = listLarvaPersonas(),
): AutocompleteItem[] | null {
  const trimmedStart = prefix.trimStart();

  // Completing persona ID after `--persona ` / `-p ` / `--persona=` / `-p=`
  const personaArgMatch = /^(--persona|-p)(\s+|=)([^\s]*)$/.exec(trimmedStart);
  if (personaArgMatch) {
    const flag = personaArgMatch[1];
    const sep = personaArgMatch[2] === "=" ? "=" : " ";
    const partial = personaArgMatch[3].toLowerCase();
    const prefixMatches = personas.filter((p) => p.id.startsWith(partial));
    const substringMatches = partial
      ? personas.filter((p) => !p.id.startsWith(partial) && p.id.includes(partial))
      : [];
    const matched = [...prefixMatches, ...substringMatches];
    if (matched.length === 0) return null;
    return matched.map((p) => ({
      value: `${flag}${sep}${p.id} `,
      label: p.id,
      ...(p.description ? { description: p.description } : {}),
    }));
  }

  // Only suggest top-level subcommands/flags on the first token.
  if (/\s/.test(trimmedStart)) {
    return null;
  }

  const filtered = BTW_TOP_LEVEL_COMPLETIONS.filter((item) => item.label.startsWith(trimmedStart));
  return filtered.length > 0 ? filtered : null;
}

export function getPushArgumentCompletions(prefix: string): AutocompleteItem[] | null {
  const trimmedStart = prefix.trimStart();
  if (/\s/.test(trimmedStart)) {
    return null;
  }
  const filtered = PUSH_TOP_LEVEL_COMPLETIONS.filter((item) => item.label.startsWith(trimmedStart));
  return filtered.length > 0 ? filtered : null;
}

// ── Side Extension Allowlist Resolution ──

export function resolveLarvaExtensionPath(agentDir: string): string {
  const pkgRoot = join(agentDir, "npm", "node_modules", "pi-larva");
  const pkgJsonPath = join(pkgRoot, "package.json");
  if (existsSync(pkgJsonPath)) {
    try {
      const parsed = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as {
        pi?: { extensions?: unknown };
      };
      const entries = Array.isArray(parsed.pi?.extensions) ? parsed.pi.extensions : [];
      const first = entries.find((item): item is string => typeof item === "string" && item.trim().length > 0);
      if (first) {
        const candidate = resolve(pkgRoot, first);
        if (existsSync(candidate)) return candidate;
      }
    } catch {
      // Fall through to canonical dist entrypoint.
    }
  }
  return join(pkgRoot, "dist", "pi-extension.js");
}

export function hasLarvaExtension(agentDir: string): boolean {
  return existsSync(resolveLarvaExtensionPath(agentDir));
}

export function resolveSideExtensionArgs(agentDir: string, selfEntryPath: string): string[] {
  const extensions: string[] = [
    "builtin:mcp",
    "builtin:codemode",
    "builtin:tool-search",
  ];

  const larvaExt = resolveLarvaExtensionPath(agentDir);
  if (existsSync(larvaExt)) {
    extensions.push(larvaExt);
  }

  extensions.push(selfEntryPath);

  for (const optionalExt of ["provider-resilience", "required-skill-router"]) {
    const extPath = join(agentDir, "extensions", optionalExt);
    if (existsSync(extPath)) {
      extensions.push(extPath);
    }
  }

  const args: string[] = ["-ne"];
  for (const ext of extensions) {
    args.push("-e", ext);
  }
  return args;
}
