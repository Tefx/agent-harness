import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

type SkillTag = {
  name: string;
  source: "requires-skill-tag" | "required-skills-field";
};

const TAG_RE = /\[REQUIRES_SKILL:\s*([a-z0-9][a-z0-9-]{0,63})\s*\]/gi;
const FIELD_RE = /(?:^|\n)\s*required_skills\s*:\s*(?:\[([^\]]+)\]|\n((?:\s*-\s*[a-z0-9][a-z0-9-]{0,63}\s*\n?)+))/gi;
const ITEM_RE = /[a-z0-9][a-z0-9-]{0,63}/g;
const SAFE_REDIRECT_RE = /(?:^|\s)(?:\d*|&)?>>?\s*(?:\/dev\/null\b|&\d+)/g;
const MUTATING_BASH_RE = /(^|[;&|]\s*)(rm\s|mv\s|cp\s|touch\s|mkdir\s|rmdir\s|chmod\s|chown\s|install\s|tee\s|python3?\s+-c\s|node\s+-e\s|npm\s+(install|i)\b|pnpm\s+(install|add)\b|yarn\s+add\b)|\s(>|>>|2>|&>)\s*\S/;
const MUTATING_CODEMODE_RE = /\btools\.(?:edit|write|mcp__invar__invar_doc_(?:replace|insert|delete))\s*\(/;
const INVAR_WRITE_TOOLS = new Set([
  "mcp__invar__invar_doc_replace",
  "mcp__invar__invar_doc_insert",
  "mcp__invar__invar_doc_delete",
  "invar_doc_replace",
  "invar_doc_insert",
  "invar_doc_delete",
]);
const SKILL_EQUIVALENCE_GROUPS: ReadonlyArray<ReadonlySet<string>> = [
  new Set([
    "contract-and-simplicity",
    "complete-scope-review",
    "code-hygiene",
    "ponytail-refactor",
    "test-coverage-review",
  ]),
  new Set(["harness-rsi", "vectl-meta-evolution"]),
];

function expandEquivalentSkills(name: string): string[] {
  const low = String(name || "").toLowerCase();
  for (const group of SKILL_EQUIVALENCE_GROUPS) {
    if (group.has(low)) return [...group];
  }
  return [low];
}

function probeLogPath() {
  if (process.env.REQUIRED_SKILL_ROUTER_PROBE_LOG) return process.env.REQUIRED_SKILL_ROUTER_PROBE_LOG;

  const piAgentDir = process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), ".pi", "agent");
  const flagPath = path.join(piAgentDir, ".required-skill-router-probe-enabled");
  if (fs.existsSync(flagPath)) return path.join(piAgentDir, "required-skill-router-probe.jsonl");

  return "";
}

function appendProbe(event: string, data: Record<string, unknown> = {}) {
  const logPath = probeLogPath();
  if (!logPath) return;
  fs.appendFileSync(logPath, JSON.stringify({ event, pid: process.pid, ...data }) + "\n", "utf8");
}

export function extractRequiredSkills(text: string): SkillTag[] {
  const seen = new Map<string, SkillTag>();
  const input = String(text || "");

  for (const match of input.matchAll(TAG_RE)) {
    const name = match[1]?.toLowerCase();
    if (name && !seen.has(name)) seen.set(name, { name, source: "requires-skill-tag" });
  }

  for (const match of input.matchAll(FIELD_RE)) {
    const raw = match[1] || match[2] || "";
    for (const item of raw.matchAll(ITEM_RE)) {
      const name = item[0]?.toLowerCase();
      if (name && !seen.has(name)) seen.set(name, { name, source: "required-skills-field" });
    }
  }

  return [...seen.values()];
}

function requiredSkillProtocol(skills: SkillTag[], loadedSkills: ReadonlySet<string> = new Set()) {
  const names = skills.map((skill) => `\`${skill.name}\``).join(", ");
  const unloaded = skills.filter((skill) => !loadedSkills.has(skill.name)).map((skill) => `\`${skill.name}\``);
  const loadInstruction =
    unloaded.length === 0
      ? "Required skill(s) are already loaded in this session; apply their instructions directly without re-reading SKILL.md unless context was lost."
      : "Before editing files, writing files, or running mutating shell commands, load each required skill's SKILL.md using the available skill mechanism (for example `/skill:name`) or the read tool (if already present in current session context, do not re-read it).";
  return [
    "<required_skill_protocol>",
    `This task explicitly requires skill(s): ${names}.`,
    loadInstruction,
    "The runtime enforces this: edit/write and clearly mutating shell commands may be blocked until required skills are loaded.",
    "After loading, follow the skill instructions unless they conflict with safety, public contracts, data migration, security, or verification requirements.",
    "Do not infer additional required skills; only this explicit tag/field is mandatory.",
    "</required_skill_protocol>",
  ].join("\n");
}

export function skillLoadedFromReadPath(readPath: string, requiredSkillNames: string[]) {
  const normalized = String(readPath || "").replace(/\\/g, "/").trim().replace(/['"`)+,;]+$/g, "");
  return requiredSkillNames.find((reqName) =>
    expandEquivalentSkills(reqName).some(
      (name) =>
        normalized === `skills/${name}/SKILL.md` ||
        normalized === `skills/${name}` ||
        normalized.endsWith(`/skills/${name}/SKILL.md`) ||
        normalized.endsWith(`/skills/${name}`) ||
        normalized.includes(`/skills/${name}/SKILL.md`) ||
        normalized.includes(`skills/${name}/SKILL.md`),
    ),
  );
}

export function extractSkillsLoadedFromText(text: string, requiredSkillNames: string[]): string[] {
  const normalized = String(text || "").replace(/\\/g, "/");
  return requiredSkillNames.filter((reqName) =>
    expandEquivalentSkills(reqName).some(
      (name) =>
        normalized.includes(`/skills/${name}/SKILL.md`) ||
        normalized.includes(`skills/${name}/SKILL.md`) ||
        normalized.includes(`<name>${name}</name>`),
    ),
  );
}

export function extractSkillsLoadedFromToolCall(
  toolName: string,
  input: unknown,
  requiredSkillNames: string[],
): string[] {
  if (requiredSkillNames.length === 0) return [];
  const record = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;

  if (toolName === "read") {
    const matched = skillLoadedFromReadPath(String(record.path || ""), requiredSkillNames);
    return matched ? [matched] : [];
  }

  if (toolName === "codemode") {
    const code = String(record.code || "");
    if (!/\btools\.read\b/.test(code)) {
      return [];
    }
    return extractSkillsLoadedFromText(code, requiredSkillNames);
  }

  if (toolName === "bash") {
    const cmd = String(record.command || "");
    return extractSkillsLoadedFromText(cmd, requiredSkillNames);
  }

  return [];
}

function missingRequiredSkills(required: Set<string>, loaded: Set<string>) {
  return [...required].filter((name) => !loaded.has(name));
}

export function isMutatingBashCommand(command: string): boolean {
  const stripped = String(command || "").replace(SAFE_REDIRECT_RE, " ");
  return MUTATING_BASH_RE.test(stripped);
}

function isBlockedTool(toolName: string, input: unknown, missingSkills: string[]) {
  if (toolName === "edit" || toolName === "write" || INVAR_WRITE_TOOLS.has(toolName)) return true;
  if (toolName === "bash") {
    const command = String((input as { command?: unknown })?.command || "");
    return isMutatingBashCommand(command);
  }
  if (toolName === "codemode") {
    const code = String((input as { code?: unknown })?.code || "");
    if (!MUTATING_CODEMODE_RE.test(code)) return false;
    const loadedInSameScript = new Set(extractSkillsLoadedFromToolCall("codemode", input, missingSkills));
    return missingSkills.some((skill) => !loadedInSameScript.has(skill));
  }
  return false;
}

export function shouldBlockUntilRequiredSkillsLoaded(
  toolName: string,
  input: unknown,
  requiredSkillNames: string[],
  loadedSkillNames: string[],
) {
  const required = new Set(requiredSkillNames);
  const loaded = new Set(loadedSkillNames);
  const missing = missingRequiredSkills(required, loaded);
  return {
    block: missing.length > 0 && isBlockedTool(toolName, input, missing),
    missing,
  };
}

function recoverLoadedSkillsFromSession(ctx: unknown, candidateNames: string[], targetSet: Set<string>) {
  if (!ctx || typeof ctx !== "object" || candidateNames.length === 0) return;
  const sm = (ctx as { sessionManager?: { getBranch?: () => unknown[]; getEntries?: () => unknown[] } }).sessionManager;
  if (!sm) return;
  const entries =
    typeof sm.getBranch === "function"
      ? sm.getBranch()
      : typeof sm.getEntries === "function"
        ? sm.getEntries()
        : [];
  if (!Array.isArray(entries) || entries.length === 0) return;

  for (const rawEntry of entries) {
    if (!rawEntry || typeof rawEntry !== "object") continue;
    const entry = rawEntry as Record<string, unknown>;
    if (entry.type === "compaction" && typeof entry.summary === "string") {
      for (const skill of extractSkillsLoadedFromText(entry.summary, candidateNames)) {
        targetSet.add(skill);
      }
      continue;
    }
    const msg = (entry.message && typeof entry.message === "object" ? entry.message : entry) as Record<string, unknown>;
    if (msg.role === "assistant" && Array.isArray(msg.content)) {
      for (const item of msg.content) {
        if (item && typeof item === "object" && (item as { type?: unknown }).type === "toolCall") {
          const call = item as { name?: unknown; arguments?: unknown };
          for (const skill of extractSkillsLoadedFromToolCall(String(call.name || ""), call.arguments, candidateNames)) {
            targetSet.add(skill);
          }
        }
      }
    } else if (msg.role === "toolResult" && !msg.isError && msg.toolName === "read") {
      const contentText = JSON.stringify(msg.content ?? "");
      for (const name of candidateNames) {
        if (contentText.includes(`name: ${name}\\n`) || contentText.includes(`name: ${name}\n`)) {
          targetSet.add(name);
        }
      }
    }
  }
}

export default function requiredSkillRouter(pi: ExtensionAPI) {
  const activeRequiredSkills = new Set<string>();
  const loadedRequiredSkills = new Set<string>();

  appendProbe("extension_loaded");

  pi.registerCommand("required-skill-router-status", {
    description: "Report Required Skill Router discovery status",
    handler: async (_args, ctx) => {
      const commands = pi.getCommands();
      const skillCommands = commands
        .filter((command) => command.source === "skill")
        .map((command) => command.name)
        .sort();
      const optionSkills = (ctx.getSystemPromptOptions().skills ?? []) as Array<{ name?: string }>;
      const optionSkillNames = optionSkills.map((skill) => skill?.name).filter(Boolean).sort();
      const payload = { skillCommands, optionSkillNames };
      appendProbe("status_command", payload);
      ctx.ui.notify(`Required Skill Router: ${skillCommands.length} skill commands discovered.`, "info");
    },
  });

  pi.on("session_start", async (event) => {
    if (event.reason === "new") {
      activeRequiredSkills.clear();
      loadedRequiredSkills.clear();
    }
    appendProbe("session_start", { reason: event.reason });
  });

  pi.on("before_agent_start", async (event, ctx) => {
    const promptText =
      "prompt" in event && typeof event.prompt === "string"
        ? event.prompt
        : "message" in event && event.message && typeof event.message.content === "string"
          ? event.message.content
          : "";
    const requiredSkills = extractRequiredSkills(promptText);
    const unsettledBeforeTurn = missingRequiredSkills(activeRequiredSkills, loadedRequiredSkills);

    activeRequiredSkills.clear();
    for (const name of unsettledBeforeTurn) activeRequiredSkills.add(name);
    for (const skill of requiredSkills) activeRequiredSkills.add(skill.name);

    const missingBeforeRecovery = missingRequiredSkills(activeRequiredSkills, loadedRequiredSkills);
    if (missingBeforeRecovery.length > 0) {
      recoverLoadedSkillsFromSession(ctx, missingBeforeRecovery, loadedRequiredSkills);
    }

    const effectiveSkills: SkillTag[] = [...activeRequiredSkills].map((name) => {
      const explicit = requiredSkills.find((s) => s.name === name);
      return explicit ?? { name, source: "requires-skill-tag" };
    });

    appendProbe("before_agent_start", {
      requiredSkills: effectiveSkills.map((skill) => skill.name),
      loadedSkills: [...loadedRequiredSkills],
      skillOptionCount: event.systemPromptOptions?.skills?.length ?? 0,
    });

    if (effectiveSkills.length === 0) return;

    return {
      systemPrompt: `${event.systemPrompt}\n\n${requiredSkillProtocol(effectiveSkills, loadedRequiredSkills)}`,
    };
  });

  pi.on("tool_call", async (event) => {
    if (activeRequiredSkills.size === 0) return;

    if (event.toolName === "read") {
      appendProbe("read_attempt", { path: String((event.input as { path?: unknown })?.path || "") });
      return;
    }

    const verdict = shouldBlockUntilRequiredSkillsLoaded(
      event.toolName,
      event.input,
      [...activeRequiredSkills],
      [...loadedRequiredSkills],
    );
    const missing = verdict.missing;
    if (!verdict.block) return;

    appendProbe("blocked_tool", { toolName: event.toolName, missing });
    return {
      block: true,
      reason: `Required skill(s) not loaded: ${missing.join(", ")}. Read each required skill's SKILL.md before mutating files.`,
    };
  });

  pi.on("tool_result", async (event) => {
    if (activeRequiredSkills.size === 0 || event.isError) return;

    const matchedSkills = extractSkillsLoadedFromToolCall(
      event.toolName,
      event.input,
      [...activeRequiredSkills],
    );
    for (const loaded of matchedSkills) {
      loadedRequiredSkills.add(loaded);
      appendProbe("skill_loaded", { skill: loaded, toolName: event.toolName });
    }
  });
}
