import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, posix, resolve as resolvePath } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

type SkillTag = {
  name: string;
  source: "requires-skill-tag" | "required-skills-field";
};

const TAG_RE = /\[REQUIRES_SKILL:\s*([a-z0-9][a-z0-9-]{0,63})\s*\]/gi;
const FIELD_RE = /(?:^|\n)\s*required_skills\s*:\s*(?:\[([^\]]+)\]|\n((?:\s*-\s*[a-z0-9][a-z0-9-]{0,63}\s*\n?)+))/gi;
const ITEM_RE = /[a-z0-9][a-z0-9-]{0,63}/gi;
const SAFE_REDIRECT_RE = /(?:^|\s)(?:\d*|&)?>>?\s*(?:\/dev\/null\b|&\d+)/g;
const MUTATING_BASH_RE = /(^|[;&|]\s*)(rm\s|mv\s|cp\s|touch\s|mkdir\s|rmdir\s|chmod\s|chown\s|install\s|tee\s|python3?\s+-c\s|node\s+-e\s|npm\s+(install|i)\b|pnpm\s+(install|add)\b|yarn\s+add\b|git\s+(?:add|commit|push|reset|checkout|switch|rebase|merge|cherry-pick|stash(?!(?:\s+(?:list|show))(?=\s|$|[;&|)]))|clean|rm|mv)(?=\s|$|[;&|)]))|\s(>|>>|2>|&>)\s*\S/;
const MUTATING_CODEMODE_RE = /\btools\.(?:edit|write)\s*\(/;
const CODEMODE_BASH_CALL_RE = /\btools\.bash\s*\(/g;
const CODEMODE_BASH_LITERAL_CMD_RE = /\btools\.bash\s*\(\s*\{[^}]*\bcommand\s*:\s*(?:"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)'|`([^`\\]*(?:\\.[^`\\]*)*)`)/g;
const BLIND_TESTER_SPEC_RE = /<!--\s*larva-spec:\s*blind-tester@/i;
const LARVA_RESOLVE_SYSTEM_PROMPT_EVENT = "larva:resolve-system-prompt:v1";
const LARVA_GET_RUNTIME_STATE_EVENT = "larva:get-runtime-state:v1";
const REQUIRED_SKILLS_SECTION_ID = "required_skills_protocol";
const BLIND_ALLOWED_DOC_EXT_RE = /\.(?:md|mdx|rst|txt|json|yaml|yml|toml|proto|graphql|sql|d\.ts|pyi|h|hpp)$/i;
const SKILL_EXPANSION_PREFIX_RE = /^<skill\s+name="([^"]+)"\s+location="([^"]+)">\r?\n[\s\S]*?\r?\n<\/skill>(?:\r?\n\r?\n([\s\S]*))?$/;
const CODEGRAPH_EXPLORE_TOOL_RE = /^(?:mcp__[a-z0-9_-]+__)?codegraph_explore$/i;
const CODEMODE_CODEGRAPH_CALL_RE = /\btools\.(?:mcp__[a-z0-9_-]+__)?codegraph_explore\s*\(/g;
const CODEMODE_CODEGRAPH_ABS_PROJECT_RE = /\btools\.(?:mcp__[a-z0-9_-]+__)?codegraph_explore\s*\(\s*\{[^}]*\bprojectPath\s*:\s*(?:"(\/[^"\\]*(?:\\.[^"\\]*)*)"|'(\/[^'\\]*(?:\\.[^'\\]*)*)'|`(\/[^`$\\]*(?:\\.[^`$\\]*)*)`)/g;
const PATCH_STAMPED_NEW_TEST_FILE_RE =
  /(?:^|[_.-])(?:(?:wave|phase|step|hotfix|bugfix|gate|pr|issue)[_-]?\d*[_.-]+(?:closure|audit|hardening|remediation|regression|fixes)|r\d+[_.-]+(?:closure|audit|hardening|remediation|regression|fixes)|(?:closure|remediation|hardening)[_.-]+(?:test|tests|spec))\b/i;

export function resolveEffectiveSystemPrompt(
  pi: { events?: { emit?: (channel: string, data: unknown) => void } } | undefined,
  baseSystemPrompt: string,
): string {
  const fallback = String(baseSystemPrompt || "");
  const emit = pi?.events?.emit;
  if (typeof emit !== "function") return fallback;
  let resolved: string | undefined;
  try {
    emit(LARVA_RESOLVE_SYSTEM_PROMPT_EVENT, {
      scope: "main",
      systemPrompt: fallback,
      reply(result: { status?: string; systemPrompt?: string }) {
        if (result && result.status === "ok" && typeof result.systemPrompt === "string") {
          resolved = result.systemPrompt;
        }
      },
    });
  } catch {
    return fallback;
  }
  return resolved ?? fallback;
}

type LarvaRuntimeStateV1 = {
  readiness?: string;
  activePersona?: { id?: string } | null;
};

export function resolveLarvaActivePersonaId(
  pi: { events?: { emit?: (channel: string, data: unknown) => void } } | undefined,
): string | null | undefined {
  const emit = pi?.events?.emit;
  if (typeof emit !== "function") return undefined;
  let snapshot: LarvaRuntimeStateV1 | undefined;
  try {
    emit(LARVA_GET_RUNTIME_STATE_EVENT, {
      reply(state: LarvaRuntimeStateV1) {
        snapshot = state;
      },
    });
  } catch {
    return undefined;
  }
  if (!snapshot || snapshot.readiness === "initializing") return undefined;
  if (snapshot.readiness === "stopped") return null;
  if (snapshot.readiness === "ready" || snapshot.readiness === "reloading") {
    return snapshot.activePersona?.id ?? null;
  }
  return undefined;
}

export function isBlindTesterSystemPrompt(systemPrompt: string): boolean {
  return BLIND_TESTER_SPEC_RE.test(String(systemPrompt || ""));
}

function canonicalPosixTempPath(p: string): string {
  const slash = p.replace(/\\/g, "/");
  if (slash === "/private/tmp") return "/tmp";
  if (slash.startsWith("/private/tmp/")) return `/tmp/${slash.slice("/private/tmp/".length)}`;
  return slash;
}

function getProtectedRepoRoots(cwd: string): string[] {
  const resolved = canonicalPosixTempPath(resolvePath(cwd));
  const roots = [resolved];
  const vectlMarker = "/.vectl/worktrees/";
  const idx = resolved.indexOf(vectlMarker);
  if (idx > 0) {
    roots.push(resolved.slice(0, idx));
  }
  return roots;
}

function isExternalTempScratchPath(normPath: string, cwd?: string): boolean {
  const canon = canonicalPosixTempPath(normPath);
  if (canon.startsWith("/tmp/larva-agent-artifacts/")) {
    return true;
  }
  if (!cwd) return false;
  const abs = canonicalPosixTempPath(isAbsolute(normPath) ? resolvePath(normPath) : resolvePath(cwd, normPath));
  const sysTmp = canonicalPosixTempPath(resolvePath(tmpdir()));
  const tempRoots = ["/tmp", "/var/folders", ...(sysTmp !== "/tmp" ? [sysTmp] : [])];
  const inTemp = tempRoots.some((t) => abs.startsWith(`${t}/`));
  if (!inTemp) return false;
  for (const root of getProtectedRepoRoots(cwd)) {
    if (abs === root || abs.startsWith(`${root}/`) || root.startsWith(`${abs}/`)) {
      return false;
    }
  }
  return true;
}

function expandTopLevelBraceGlob(rawGlob: string): string[] | null {
  const trimmed = rawGlob.trim();
  if (!trimmed) return null;
  if (!trimmed.includes("{") && !trimmed.includes("}")) return [trimmed];
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return null;
  const inner = trimmed.slice(1, -1);
  if (inner.includes("{") || inner.includes("}")) return null;
  const parts = inner.split(",").map((s) => s.trim());
  if (parts.length === 0 || parts.some((p) => !p)) return null;
  return parts;
}

function isAllowedBlindTesterGlob(basePath: string, rawGlob: string, cwd?: string): boolean {
  const branches = expandTopLevelBraceGlob(rawGlob);
  if (!branches) return false;
  const cleanBase = String(basePath || ".").trim().replace(/\\/g, "/");
  for (const branch of branches) {
    const normBranch = branch.replace(/\\/g, "/").replace(/^\.\//, "");
    if (!normBranch || normBranch.startsWith("/")) return false;
    const segs = normBranch.split("/").filter(Boolean);
    if (segs.length === 0 || segs.includes("..")) return false;
    const wildcardIdx = segs.findIndex((seg) => /[*?[\]{}]/.test(seg));
    if (wildcardIdx === 0) {
      return false;
    }
    const anchorRel = wildcardIdx === -1 ? segs.join("/") : segs.slice(0, wildcardIdx).join("/");
    const joined =
      cleanBase && cleanBase !== "." ? posix.join(cleanBase, anchorRel) : anchorRel;
    if (!isAllowedBlindTesterPath(joined, "search", cwd)) {
      return false;
    }
  }
  return true;
}

export function isAllowedBlindTesterPath(
  rawPath: string,
  mode: "read" | "search" | "write" = "read",
  cwd?: string,
): boolean {
  const cleaned = String(rawPath || "").trim().replace(/\\/g, "/");
  if (!cleaned) return false;
  const norm = posix.normalize(cleaned).replace(/^\.\//, "");
  if (!norm || norm === "." || norm === ".." || norm.startsWith("../")) return false;
  if (isExternalTempScratchPath(norm, cwd)) {
    return true;
  }
  const low = norm.toLowerCase();
  if (low === "src" || low.startsWith("src/") || low.includes("/src/") || low.endsWith("/src")) {
    return false;
  }
  if (
    norm.startsWith("/tmp/") ||
    norm.startsWith("/private/tmp/") ||
    norm.startsWith("/var/folders/") ||
    norm.includes("/.pi/") ||
    norm.includes("/.larva/") ||
    norm.startsWith("skills/") ||
    norm.includes("/skills/")
  ) {
    if (cwd && (norm.startsWith("/tmp/") || norm.startsWith("/private/tmp/") || norm.startsWith("/var/folders/"))) {
      const abs = canonicalPosixTempPath(resolvePath(norm));
      for (const root of getProtectedRepoRoots(cwd)) {
        if (root.startsWith(`${abs}/`) || abs === root) {
          return false;
        }
      }
    }
    return mode !== "write" || norm.startsWith("/tmp/") || norm.startsWith("/private/tmp/") || norm.startsWith("/var/folders/");
  }
  const base = low.split("/").pop() || "";
  const inTestTree =
    low === "tests" || low === "test" || low === "e2e" || low === "spec" || low === "specs" ||
    low.startsWith("tests/") || low.startsWith("test/") || low.startsWith("e2e/") || low.startsWith("spec/") || low.startsWith("specs/") ||
    low.includes("/tests/") || low.includes("/test/") || low.includes("/e2e/") || low.includes("/spec/") || low.includes("/specs/") ||
    low.endsWith("/tests") || low.endsWith("/test") || low.endsWith("/e2e") || low.endsWith("/spec") || low.endsWith("/specs") ||
    base === "conftest.py" || base.startsWith("test_") || base.includes(".test.") || base.includes("_test.") || base.includes(".spec.");
  if (inTestTree) return true;
  if (mode === "write") return false;
  if (
    low === "docs" || low === "doc" || low === "schemas" || low === "schema" || low === "include" ||
    low.startsWith("docs/") || low.startsWith("doc/") || low.startsWith("schemas/") || low.startsWith("schema/") || low.startsWith("include/") ||
    low.includes("/docs/") || low.includes("/doc/") || low.includes("/schemas/") || low.includes("/schema/") || low.includes("/include/") ||
    low.endsWith("/docs") || low.endsWith("/doc") || low.endsWith("/schemas") || low.endsWith("/schema") || low.endsWith("/include")
  ) {
    return true;
  }
  if (BLIND_ALLOWED_DOC_EXT_RE.test(base) || /^(?:readme|license|makefile|dockerfile|justfile)/i.test(base)) {
    return !low.startsWith("src/") && !low.includes("/src/");
  }
  return false;
}

export function shouldBlockBlindTesterToolCall(
  toolName: string,
  input: unknown,
  cwd?: string,
): { block: boolean; reason?: string } {
  const record = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  if (CODEGRAPH_EXPLORE_TOOL_RE.test(toolName)) {
    return {
      block: true,
      reason: "Blocked by blind-tester (Gamma_5) information barrier: codegraph_explore exposes internal implementation bodies. Use public docs, schemas, --help, or tests/**.",
    };
  }
  if (toolName === "read" || toolName === "grep" || toolName === "find" || toolName === "ls") {
    const rawPath = String(record.path ?? "");
    const mode = toolName === "read" ? "read" : "search";
    const directAllowed = isAllowedBlindTesterPath(rawPath, mode, cwd);
    const globAllowed =
      !directAllowed &&
      ((toolName === "grep" &&
        typeof record.glob === "string" &&
        isAllowedBlindTesterGlob(rawPath || ".", record.glob, cwd)) ||
        (toolName === "find" &&
          typeof record.pattern === "string" &&
          isAllowedBlindTesterGlob(rawPath || ".", record.pattern, cwd)));
    if (!directAllowed && !globAllowed) {
      return {
        block: true,
        reason: `Blocked by blind-tester (Gamma_5) information barrier: ${toolName} on ${rawPath || "."} may expose internal implementation source. Scope reads/searches to docs/**, README/SPEC/DESIGN, schemas/**, public type stubs (.d.ts/.pyi/.h), tests/**, or external /tmp/** scratch.`,
      };
    }
    return { block: false };
  }
  if (toolName === "edit" || toolName === "write") {
    const rawPath = String(record.path ?? "");
    if (!isAllowedBlindTesterPath(rawPath, "write", cwd)) {
      return {
        block: true,
        reason: `Blocked by blind-tester (Gamma_5) information barrier: writable Clean-Room TDD may only modify tests/** or /tmp/** (got ${rawPath || "(empty)"}).`,
      };
    }
    return { block: false };
  }
  if (toolName === "codemode") {
    const code = String(record.code ?? "");
    if (/\btools\.(?:mcp__[a-z0-9_-]+__)?codegraph_explore\s*\(/.test(code)) {
      return {
        block: true,
        reason: "Blocked by blind-tester (Gamma_5) information barrier: codegraph_explore is forbidden in codemode.",
      };
    }
    const fsCalls = [...code.matchAll(/\btools\.(read|grep|find|ls|edit|write)\s*\(/g)];
    const literalFsCalls = [
      ...code.matchAll(
        /\btools\.(read|grep|find|ls|edit|write)\s*\(\s*\{[^}]*\bpath\s*:\s*(?:"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)'|`([^`$\\]*(?:\\.[^`$\\]*)*)`)/g,
      ),
    ];
    if (literalFsCalls.length < fsCalls.length) {
      return {
        block: true,
        reason:
          "Blocked by blind-tester (Gamma_5) information barrier: every codemode filesystem call must declare an explicit literal allowed path.",
      };
    }
    for (const match of literalFsCalls) {
      const subTool = match[1];
      const subPath = match[2] ?? match[3] ?? match[4] ?? "";
      const mode = subTool === "edit" || subTool === "write" ? "write" : subTool === "read" ? "read" : "search";
      if (!isAllowedBlindTesterPath(subPath, mode, cwd)) {
        return {
          block: true,
          reason: `Blocked by blind-tester (Gamma_5) information barrier: codemode ${subTool} on ${subPath} is forbidden.`,
        };
      }
    }
  }
  return { block: false };
}

function isNewPatchStampedTestWrite(rawPath: string, cwd?: string): boolean {
  const norm = String(rawPath || "").trim().replace(/\\/g, "/");
  if (!norm) return false;
  if (norm.startsWith("/tmp/") || norm.startsWith("/private/tmp/") || norm.startsWith("/var/folders/")) {
    return false;
  }
  const resolved = isAbsolute(norm) ? norm : resolvePath(cwd || process.cwd(), norm);
  if (existsSync(resolved)) {
    return false;
  }
  const low = norm.toLowerCase();
  const base = low.split("/").pop() || "";
  const inTestTree =
    low.startsWith("tests/") ||
    low.startsWith("test/") ||
    low.startsWith("e2e/") ||
    low.includes("/tests/") ||
    low.includes("/test/") ||
    low.includes("/e2e/") ||
    base.startsWith("test_") ||
    base.includes(".test.") ||
    base.includes("_test.") ||
    base.includes(".spec.");
  if (!inTestTree) return false;
  return PATCH_STAMPED_NEW_TEST_FILE_RE.test(base);
}

export function shouldBlockUniversalToolAdmission(
  toolName: string,
  input: unknown,
  cwd?: string,
): { block: boolean; reason?: string } {
  const record = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  if (CODEGRAPH_EXPLORE_TOOL_RE.test(toolName)) {
    const projectPath = typeof record.projectPath === "string" ? record.projectPath.trim() : "";
    if (!projectPath || !isAbsolute(projectPath)) {
      return {
        block: true,
        reason:
          "codegraph_explore requires an explicit absolute projectPath (e.g. the repository or worktree root) so multi-project gateways resolve the intended index.",
      };
    }
    return { block: false };
  }
  if (toolName === "write") {
    const rawPath = String(record.path ?? "");
    if (isNewPatchStampedTestWrite(rawPath, cwd)) {
      return {
        block: true,
        reason: `Refusing to create patch-stamped grab-bag test file ${rawPath}; extend or parameterize the module's authoritative domain test file instead.`,
      };
    }
    return { block: false };
  }
  if (toolName === "codemode") {
    const code = String(record.code ?? "");
    const cgCalls = [...code.matchAll(CODEMODE_CODEGRAPH_CALL_RE)].length;
    if (cgCalls > 0 && [...code.matchAll(CODEMODE_CODEGRAPH_ABS_PROJECT_RE)].length < cgCalls) {
      return {
        block: true,
        reason: "codegraph_explore inside codemode requires an explicit absolute projectPath.",
      };
    }
    for (const match of code.matchAll(/\btools\.write\s*\(\s*\{[^}]*\bpath\s*:\s*["'`]([^"'`]+)["'`]/g)) {
      const subPath = match[1] ?? "";
      if (isNewPatchStampedTestWrite(subPath, cwd)) {
        return {
          block: true,
          reason: `Refusing to create patch-stamped grab-bag test file ${subPath} inside codemode; extend the module's authoritative domain test file instead.`,
        };
      }
    }
  }
  return { block: false };
}
const SKILL_EQUIVALENCE_GROUPS: ReadonlyArray<ReadonlySet<string>> = [
  new Set([
    "contract-and-simplicity",
    "complete-scope-review",
    "code-hygiene",
    "ponytail-refactor",
    "test-coverage-review",
  ]),
];

function expandEquivalentSkills(name: string): string[] {
  const low = String(name || "").toLowerCase();
  for (const group of SKILL_EQUIVALENCE_GROUPS) {
    if (group.has(low)) return [...group];
  }
  return [low];
}

function markSkillAndEquivalentsLoaded(skillName: string, targetSet: Set<string>) {
  for (const eq of expandEquivalentSkills(skillName)) {
    targetSet.add(eq);
  }
}

export function unwrapInlineSkillExpansion(promptText: string): {
  expandedSkillNames: string[];
  userText: string;
} {
  let remaining = String(promptText || "");
  const expandedSkillNames: string[] = [];
  while (true) {
    const match = SKILL_EXPANSION_PREFIX_RE.exec(remaining);
    if (!match) break;
    const name = match[1]?.trim().toLowerCase();
    if (name) expandedSkillNames.push(name);
    remaining = match[3] ?? "";
  }
  return { expandedSkillNames, userText: remaining };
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
  const normalized = String(readPath || "").replace(/\\/g, "/");
  return requiredSkillNames.find((reqName) =>
    expandEquivalentSkills(reqName).some((name) =>
      normalized === `skills/${name}/SKILL.md` || normalized.endsWith(`/skills/${name}/SKILL.md`),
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

  return [];
}

function missingRequiredSkills(required: Set<string>, loaded: Set<string>) {
  return [...required].filter((name) => !loaded.has(name));
}

export function isMutatingBashCommand(command: string): boolean {
  const stripped = String(command || "").replace(SAFE_REDIRECT_RE, " ");
  return MUTATING_BASH_RE.test(stripped);
}

export function isMutatingCodemodeCode(code: string): boolean {
  const src = String(code || "");
  if (MUTATING_CODEMODE_RE.test(src)) return true;
  const totalBashCalls = [...src.matchAll(CODEMODE_BASH_CALL_RE)].length;
  if (totalBashCalls === 0) return false;
  const literalMatches = [...src.matchAll(CODEMODE_BASH_LITERAL_CMD_RE)];
  if (literalMatches.length < totalBashCalls) {
    // Non-literal or dynamically constructed bash command cannot be proven read-only.
    return true;
  }
  return literalMatches.some((m) => {
    if (m[3] !== undefined && m[3].includes("${")) return true;
    return isMutatingBashCommand(m[1] ?? m[2] ?? m[3] ?? "");
  });
}

function isBlockedTool(toolName: string, input: unknown, missingSkills: string[]) {
  if (toolName === "edit" || toolName === "write") return true;
  if (toolName === "bash") {
    const command = String((input as { command?: unknown })?.command || "");
    return isMutatingBashCommand(command);
  }
  if (toolName === "codemode") {
    const code = String((input as { code?: unknown })?.code || "");
    if (!isMutatingCodemodeCode(code)) return false;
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

  const pendingSkillReads = new Map<string, string[]>();

  for (const rawEntry of entries) {
    if (!rawEntry || typeof rawEntry !== "object") continue;
    const entry = rawEntry as Record<string, unknown>;
    const msg = (entry.message && typeof entry.message === "object" ? entry.message : entry) as Record<string, unknown>;
    if (msg.role === "assistant" && Array.isArray(msg.content)) {
      pendingSkillReads.clear();
      for (const item of msg.content) {
        if (item && typeof item === "object" && (item as { type?: unknown }).type === "toolCall") {
          const call = item as { id?: unknown; name?: unknown; arguments?: unknown };
          const callId = typeof call.id === "string" ? call.id : "";
          // A shell command or generated summary cannot attest a native skill file read.
          if (!callId || (call.name !== "read" && call.name !== "codemode")) continue;
          const matched = extractSkillsLoadedFromToolCall(call.name, call.arguments, candidateNames);
          if (matched.length > 0) {
            pendingSkillReads.set(callId, matched);
          }
        }
      }
    } else if (msg.role === "toolResult") {
      const toolCallId = typeof msg.toolCallId === "string" ? msg.toolCallId : "";
      if (!toolCallId) continue;
      const matched = pendingSkillReads.get(toolCallId);
      if (!matched) continue;
      pendingSkillReads.delete(toolCallId);
      if ((msg.toolName === "read" || msg.toolName === "codemode") && msg.isError !== true) {
        for (const skill of matched) {
          targetSet.add(skill);
        }
      }
    }
  }
}

export default function requiredSkillRouter(pi: ExtensionAPI) {
  const activeRequiredSkills = new Set<string>();
  const loadedRequiredSkills = new Set<string>();
  let blindTesterActive = false;

  const statusCommand: Parameters<ExtensionAPI["registerCommand"]>[1] = {
    description: "Report Required Skill Router discovery status",
    handler: async (_args, ctx) => {
      const count = pi.getCommands().filter((command) => command.source === "skill").length;
      ctx.ui.notify(`Required Skill Router: ${count} skill commands discovered.`, "info");
    },
  };
  pi.registerCommand("skill-router-status", statusCommand);
  pi.registerCommand("required-skill-router-status", statusCommand);

  pi.on("session_start", async (event) => {
    if (event.reason === "new" || event.reason === "resume" || event.reason === "fork") {
      activeRequiredSkills.clear();
      loadedRequiredSkills.clear();
      blindTesterActive = false;
    }
  });

  pi.on("session_tree", async () => {
    loadedRequiredSkills.clear();
  });

  pi.on("before_agent_start", async (event, ctx) => {
    const runtimePersonaId = resolveLarvaActivePersonaId(pi);
    blindTesterActive =
      runtimePersonaId !== undefined
        ? runtimePersonaId === "blind-tester"
        : isBlindTesterSystemPrompt(resolveEffectiveSystemPrompt(pi, event.systemPrompt));
    const isUserTurn =
      ("messageType" in event ? event.messageType === "user" : "prompt" in event) &&
      "prompt" in event &&
      typeof event.prompt === "string";
    const { expandedSkillNames, userText } = isUserTurn
      ? unwrapInlineSkillExpansion(event.prompt)
      : { expandedSkillNames: [], userText: "" };
    for (const expanded of expandedSkillNames) {
      markSkillAndEquivalentsLoaded(expanded, loadedRequiredSkills);
    }
    const requiredSkills = isUserTurn ? extractRequiredSkills(userText) : [];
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

    const promptOptions = (
      event as { systemPromptOptions?: { sections?: Record<string, string> } }
    ).systemPromptOptions;

    if (effectiveSkills.length === 0) {
      if (promptOptions?.sections) delete promptOptions.sections[REQUIRED_SKILLS_SECTION_ID];
      return;
    }

    const protocol = requiredSkillProtocol(effectiveSkills, loadedRequiredSkills);
    if (promptOptions) {
      promptOptions.sections ??= {};
      promptOptions.sections[REQUIRED_SKILLS_SECTION_ID] = protocol;
      return;
    }

    return {
      systemPrompt: `${event.systemPrompt}\n\n${protocol}`,
    };
  });

  pi.on("tool_call", async (event, ctx) => {
    const runtimePersonaId = resolveLarvaActivePersonaId(pi);
    const effectiveBlindTester =
      runtimePersonaId !== undefined
        ? runtimePersonaId === "blind-tester"
        : blindTesterActive ||
          isBlindTesterSystemPrompt(resolveEffectiveSystemPrompt(pi, ctx?.getSystemPrompt?.() ?? ""));
    const callerCwd = (ctx as { cwd?: string } | undefined)?.cwd;
    if (effectiveBlindTester) {
      const blindVerdict = shouldBlockBlindTesterToolCall(event.toolName, event.input, callerCwd);
      if (blindVerdict.block) {
        return { block: true, reason: blindVerdict.reason ?? "Blocked by blind-tester information barrier." };
      }
    }
    const universalVerdict = shouldBlockUniversalToolAdmission(
      event.toolName,
      event.input,
      callerCwd,
    );
    if (universalVerdict.block) {
      return { block: true, reason: universalVerdict.reason ?? "Blocked by tool admission policy." };
    }
    if (activeRequiredSkills.size === 0) return;

    if (event.toolName === "read") {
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
    }
  });
}
