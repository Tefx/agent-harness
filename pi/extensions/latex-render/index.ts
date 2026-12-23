import { randomBytes } from "node:crypto";
import type {
  ExtensionAPI,
  ExtensionContext,
  MarkdownTransformContext,
} from "@earendil-works/pi-coding-agent";
import {
  colorToHex,
  getCapabilities,
  Markdown,
  renderLatex,
  visibleWidth,
} from "@earendil-works/pi-tui";
import {
  type FormulaRasterEntry,
  getImageEngineError,
  isImageEngineAvailable,
  LatexImageCache,
  supportsInlineVirtualPlacements,
} from "./image-renderer.ts";
import {
  expandLatexMacros,
  extractLatexMacros,
  isEscaped,
  looksLikeInlineMath,
  type MacroMap,
  normalizeLatexForPi,
  promoteStandaloneEnvironments,
  protectCodeRegions,
  protectTableMathPipes,
} from "./normalizer.ts";

export type LatexRenderMode = "hybrid" | "image" | "text" | "off";

const PATCH_SYMBOL = Symbol.for("pi.latex-render.markdown-patch");
const RENDER_GEN_SYMBOL = Symbol.for("pi.latex-render.generation");
const HTML_BR_TAG_RE = /^<br\s*\/?>$/i;
const INLINE_PUA_START = 0xe100;
const INLINE_PUA_PAD = "\u{e0ff}";

function normalizeInlineBrTokens<T>(tokens: T): T {
  if (!Array.isArray(tokens)) return tokens;
  let changed = false;
  const mapped = tokens.map((token) => {
    if (!token || typeof token !== "object") return token;
    const typed = token as { type?: unknown; raw?: unknown; tokens?: unknown };
    if (
      typed.type === "html" &&
      typeof typed.raw === "string" &&
      HTML_BR_TAG_RE.test(typed.raw.trim())
    ) {
      changed = true;
      return { ...typed, type: "br", raw: "\n" };
    }
    if (Array.isArray(typed.tokens)) {
      const nested = normalizeInlineBrTokens(typed.tokens);
      if (nested !== typed.tokens) {
        changed = true;
        return { ...typed, tokens: nested };
      }
    }
    return token;
  });
  return (changed ? mapped : tokens) as unknown as T;
}

interface BlockPlacementRecord {
  id: number;
  raster: FormulaRasterEntry;
}

interface InlinePlacementRecord {
  marker: string;
  raster: FormulaRasterEntry;
}

interface RenderPassPlacements {
  blockPrefix: string;
  blockRe: RegExp;
  blocks: Map<number, BlockPlacementRecord>;
  inlines: InlinePlacementRecord[];
}

interface PatchedMarkdownInstance {
  text: string;
  paddingX?: number;
  defaultTextStyle?: {
    italic?: boolean;
    bgColor?: (text: string) => string;
  };
  options?: {
    transform?: (markdown: string, availableWidth: number) => string;
  };
  cachedLines?: string[];
  cachedText?: string;
  cachedWidth?: number;
  [RENDER_GEN_SYMBOL]?: number;
  invalidate(): void;
}

function parseModeEnv(value: string | undefined): LatexRenderMode {
  const norm = value?.trim().toLowerCase();
  if (norm === "hybrid" || norm === "image" || norm === "text" || norm === "off") {
    return norm;
  }
  return "hybrid";
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function escapeMarkdownInline(text: string): string {
  // Never escape `[` or `]` into `\[` / `\]`, because Pi's Markdown tokenizer
  // parses `\[...\]` as display LaTeX delimiters and strips the brackets.
  // Insert a zero-width word joiner before `(` / `[` after `]` to prevent link parsing.
  return text
    .replace(/([\\`*_~|])/g, "\\$1")
    .replace(/\]\(/g, "]\u2060(")
    .replace(/\]\[/g, "]\u2060[");
}

const HYBRID_INLINE_IMAGE_CONSTRUCT_RE =
  /\\(?:frac|dfrac|tfrac|binom|dbinom|tbinom|sum|prod|int|iint|iiint|oint|sqrt|overset|underset|overbrace|underbrace|substack|begin)\b/;

function shouldUseInlineImageInHybrid(renderedUnicode: string, rawLatex: string): boolean {
  // Upgrade to a crisp 1-row MathJax image whenever Unicode fallback leaves raw
  // `_` / `^` script markers (e.g. `𝒳_valid`, `x_c`, `Π_↓`, `δ s|_∂`) or flattens
  // 2D constructs like fractions/integrals/sums.
  if (/[_^]/.test(renderedUnicode)) {
    return true;
  }
  return HYBRID_INLINE_IMAGE_CONSTRUCT_RE.test(rawLatex);
}

function extractActiveForegroundSgr(prefix: string): string {
  let active = "";
  const re = /\x1b\[([0-9;]*)m/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(prefix)) !== null) {
    const rawParams = m[1] ?? "";
    if (!rawParams) {
      active = "";
      continue;
    }
    const codes = rawParams.split(";").map(Number);
    for (let i = 0; i < codes.length; i++) {
      const code = codes[i]!;
      if (code === 0 || code === 39) {
        active = "";
      } else if ((code >= 30 && code <= 37) || (code >= 90 && code <= 97)) {
        active = `\x1b[${code}m`;
      } else if (code === 38) {
        if (codes[i + 1] === 5 && codes[i + 2] !== undefined) {
          active = `\x1b[38;5;${codes[i + 2]}m`;
          i += 2;
        } else if (codes[i + 1] === 2 && codes[i + 4] !== undefined) {
          active = `\x1b[38;2;${codes[i + 2]};${codes[i + 3]};${codes[i + 4]}m`;
          i += 4;
        }
      }
    }
  }
  return active;
}

function piAcceptsDollarInline(content: string, followingChar: string): boolean {
  if (!content || content.includes("\n") || /^\s|\s$/.test(content)) {
    return false;
  }
  if (content.includes("`")) return false;
  if (/^\d/.test(followingChar)) return false;
  return true;
}

function makeInlinePuaMarker(index: number, columns: number): string {
  const tagChar = String.fromCodePoint(INLINE_PUA_START + (index % 512));
  if (columns <= 1) return tagChar;
  return tagChar + INLINE_PUA_PAD.repeat(columns - 1);
}

function findUnescapedDelimiter(source: string, delimiter: string, start: number): number {
  let idx = source.indexOf(delimiter, start);
  while (idx >= 0 && isEscaped(source, idx)) {
    idx = source.indexOf(delimiter, idx + delimiter.length);
  }
  return idx;
}

function canUseBlockImageAt(source: string, matchStart: number): boolean {
  const lineStart = source.lastIndexOf("\n", matchStart - 1) + 1;
  const linePrefix = source.slice(lineStart, matchStart);
  // Keep block images on top-level lines (not inside blockquotes or list bullets)
  return /^[ \t]*$/.test(linePrefix);
}

export class LatexRenderController {
  private _mode: LatexRenderMode = parseModeEnv(process.env.PI_LATEX_RENDER_MODE);
  public renderGeneration = 1;
  public readonly imageCache = new LatexImageCache();
  private themeColorResolver: () => string = () => "#e6edf3";
  private nextBlockId = 1;
  private activePass: RenderPassPlacements | undefined;

  get mode(): LatexRenderMode {
    return this._mode;
  }

  set mode(next: LatexRenderMode) {
    if (this._mode !== next) {
      this._mode = next;
      this.renderGeneration++;
    }
  }

  setThemeColorResolver(resolver: () => string): void {
    this.themeColorResolver = resolver;
  }

  getThemeColor(): string {
    try {
      return this.themeColorResolver() || "#e6edf3";
    } catch {
      return "#e6edf3";
    }
  }

  clearCaches(): void {
    this.imageCache.clear();
    this.renderGeneration++;
  }

  transformMarkdown(
    markdown: string,
    context: MarkdownTransformContext & { allowImages?: boolean },
  ): string {
    if (this.mode === "off" || !markdown || !markdown.trim()) {
      return markdown;
    }

    const isAssistantReply = context.messageType === "assistant";
    const protocol = getCapabilities().images;
    const allowBlockImages =
      context.allowImages !== false &&
      isAssistantReply &&
      (this.mode === "hybrid" || this.mode === "image") &&
      Boolean(protocol) &&
      isImageEngineAvailable();
    const allowInlineImages =
      allowBlockImages && supportsInlineVirtualPlacements();

    const { masked, restore } = protectCodeRegions(markdown);
    const linkTargets: string[] = [];
    const linkToken = (idx: number) => `\u{e0fe}LINK_${idx}\u{e0fe}`;
    const linkMasked = masked.replace(
      /(\]\()([^)\s\n]+(?:\([^)\s\n]*\)[^)\s\n]*)*)((?:\s+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)))?\))/g,
      (full, open: string, dest: string, close: string) => {
        if (!dest.includes("$") && !dest.includes("\\(") && !dest.includes("\\[")) return full;
        const idx = linkTargets.length;
        linkTargets.push(dest);
        return `${open}${linkToken(idx)}${close}`;
      },
    );
    const macros: MacroMap = {};
    let working = extractLatexMacros(linkMasked, macros);
    working = protectTableMathPipes(working);
    working = promoteStandaloneEnvironments(working);

    const colorHex = this.getThemeColor();
    const availableWidth = Math.max(12, context.availableWidth || 80);

    // 1. Transform display math blocks: $$...$$ and \[...\]
    working = this.transformDisplayBlocks(working, {
      isStreaming: context.isStreaming,
      allowBlockImages,
      availableWidth,
      colorHex,
      macros,
    });

    // 2. Transform inline math: $...$ and \(...\)
    working = this.transformInlineSpans(working, {
      allowInlineImages,
      forceInlineImages: this.mode === "image" && allowInlineImages,
      availableWidth,
      colorHex,
      macros,
    });

    if (linkTargets.length > 0) {
      working = working.replace(/\u{e0fe}LINK_(\d+)\u{e0fe}/gu, (_m, idx: string) => linkTargets[Number(idx)] ?? "");
    }
    return restore(working);
  }

  private transformDisplayBlocks(
    source: string,
    opts: {
      isStreaming: boolean;
      allowBlockImages: boolean;
      availableWidth: number;
      colorHex: string;
      macros: MacroMap;
    },
  ): string {
    let out = "";
    let i = 0;
    while (i < source.length) {
      const isDollarBlock = source.startsWith("$$", i) && !isEscaped(source, i);
      const isBracketBlock = !isDollarBlock && source.startsWith("\\[", i) && !isEscaped(source, i);
      if (!isDollarBlock && !isBracketBlock) {
        out += source[i];
        i++;
        continue;
      }

      const openDelim = isDollarBlock ? "$$" : "\\[";
      const closeDelim = isDollarBlock ? "$$" : "\\]";
      const closeIdx = findUnescapedDelimiter(source, closeDelim, i + openDelim.length);

      if (closeIdx < 0) {
        // Unclosed streaming display block: leave rest of string for Pi's pending handler
        out += source.slice(i);
        break;
      }

      const rawBody = source.slice(i + openDelim.length, closeIdx).trim();
      const nextPos = closeIdx + closeDelim.length;

      if (!rawBody) {
        out += source.slice(i, nextPos);
        i = nextPos;
        continue;
      }

      const expandedBody = expandLatexMacros(rawBody, opts.macros);

      if (
        opts.allowBlockImages &&
        canUseBlockImageAt(source, i) &&
        this.activePass
      ) {
        const raster = this.imageCache.renderFormula(expandedBody, {
          display: true,
          maxWidthCells: opts.availableWidth,
          colorHex: opts.colorHex,
        });
        if (raster?.blockSequence) {
          const markerId = this.nextBlockId++;
          this.activePass.blocks.set(markerId, { id: markerId, raster });
          const leadingBreak = i > 0 && source[i - 1] !== "\n" ? "\n\n" : "\n";
          const trailingBreak = nextPos < source.length && source[nextPos] !== "\n" ? "\n\n" : "\n";
          out += `${leadingBreak}${this.activePass.blockPrefix}${markerId}@@${trailingBreak}`;
          i = nextPos;
          continue;
        }
      }

      const normalized = normalizeLatexForPi(expandedBody, {
        display: true,
        macros: opts.macros,
      });
      if (isDollarBlock && !rawBody.includes("\n") && !canUseBlockImageAt(source, i)) {
        // Inline $$...$$ on a line with other text
        const rendered = renderLatex(normalized, { display: false });
        if (rendered) {
          out += escapeMarkdownInline(rendered);
          i = nextPos;
          continue;
        }
      }

      out += `${openDelim}\n${normalized}\n${closeDelim}`;
      i = nextPos;
    }
    return out;
  }

  private transformInlineSpans(
    source: string,
    opts: {
      allowInlineImages: boolean;
      forceInlineImages: boolean;
      availableWidth: number;
      colorHex: string;
      macros: MacroMap;
    },
  ): string {
    let out = "";
    let i = 0;
    while (i < source.length) {
      // Skip $$...$$ or \[...\] blocks already handled
      if (
        (source.startsWith("$$", i) || source.startsWith("\\[", i)) &&
        !isEscaped(source, i)
      ) {
        const closeDelim = source.startsWith("$$", i) ? "$$" : "\\]";
        const closeIdx = findUnescapedDelimiter(source, closeDelim, i + 2);
        if (closeIdx >= 0) {
          out += source.slice(i, closeIdx + 2);
          i = closeIdx + 2;
          continue;
        }
      }

      const isParenInline = source.startsWith("\\(", i) && !isEscaped(source, i);
      const isDollarInline =
        !isParenInline &&
        source[i] === "$" &&
        source[i + 1] !== "$" &&
        !isEscaped(source, i);

      if (!isParenInline && !isDollarInline) {
        out += source[i];
        i++;
        continue;
      }

      const openDelim = isParenInline ? "\\(" : "$";
      const closeDelim = isParenInline ? "\\)" : "$";
      const searchStart = i + openDelim.length;

      let closeIdx = -1;
      if (isParenInline) {
        closeIdx = findUnescapedDelimiter(source, "\\)", searchStart);
      } else {
        for (let pos = searchStart; pos < source.length; pos++) {
          if (source[pos] === "\n") break;
          if (source[pos] === "$" && source[pos + 1] !== "$" && !isEscaped(source, pos)) {
            closeIdx = pos;
            break;
          }
        }
      }

      if (closeIdx < 0) {
        out += source[i];
        i++;
        continue;
      }

      const rawInner = source.slice(searchStart, closeIdx);
      const nextPos = closeIdx + closeDelim.length;

      if (isDollarInline && !looksLikeInlineMath(rawInner)) {
        out += source.slice(i, nextPos);
        i = nextPos;
        continue;
      }

      const trimmedInner = rawInner.trim();
      const expandedInner = expandLatexMacros(trimmedInner, opts.macros);
      const normalized = normalizeLatexForPi(expandedInner, {
        display: false,
        macros: opts.macros,
      });

      const lineStart = source.lastIndexOf("\n", i - 1) + 1;
      const lineEnd = source.indexOf("\n", nextPos);
      const fullLine = source.slice(lineStart, lineEnd < 0 ? source.length : lineEnd);
      const isHeadingLine = /^ {0,3}#{1,6}\s/.test(fullLine);

      if (opts.forceInlineImages && !isHeadingLine && this.activePass) {
        const inlineMarker = this.tryInlineImage(expandedInner, opts);
        if (inlineMarker) {
          out += inlineMarker;
          i = nextPos;
          continue;
        }
      }

      const renderedUnicode = renderLatex(normalized, { display: false });
      const preferHybridImage =
        opts.allowInlineImages &&
        !isHeadingLine &&
        Boolean(this.activePass) &&
        (renderedUnicode === undefined ||
          shouldUseInlineImageInHybrid(renderedUnicode, expandedInner));

      if (preferHybridImage) {
        const inlineMarker = this.tryInlineImage(expandedInner, opts);
        if (inlineMarker) {
          out += inlineMarker;
          i = nextPos;
          continue;
        }
      }

      if (renderedUnicode !== undefined) {
        const followingChar = source[nextPos] ?? "";
        if (
          isDollarInline &&
          piAcceptsDollarInline(normalized, followingChar) &&
          normalized === rawInner
        ) {
          out += `$${normalized}$`;
        } else if (isParenInline && !normalized.includes("\n")) {
          out += `\\(${normalized}\\)`;
        } else {
          out += escapeMarkdownInline(renderedUnicode);
        }
        i = nextPos;
        continue;
      }

      out += source.slice(i, nextPos);
      i = nextPos;
    }
    return out;
  }

  private tryInlineImage(
    latex: string,
    opts: { availableWidth: number; colorHex: string },
  ): string | undefined {
    if (!this.activePass) return undefined;
    const raster = this.imageCache.renderFormula(latex, {
      display: false,
      maxWidthCells: Math.min(72, opts.availableWidth),
      colorHex: opts.colorHex,
    });
    if (!raster?.inlineSequence || !raster.inlinePlaceholder) return undefined;
    const marker = makeInlinePuaMarker(this.activePass.inlines.length, raster.columns);
    this.activePass.inlines.push({ marker, raster });
    return marker;
  }

  runWithPass<T>(fn: (pass: RenderPassPlacements) => T): {
    result: T;
    pass: RenderPassPlacements;
  } {
    const previous = this.activePass;
    const nonce = randomBytes(6).toString("hex");
    const blockPrefix = `@@PI_LATEX_BLOCK_${nonce}_`;
    const pass: RenderPassPlacements = {
      blockPrefix,
      blockRe: new RegExp(`@@PI_LATEX_BLOCK_${nonce}_(\\d+)@@`),
      blocks: new Map(),
      inlines: [],
    };
    this.activePass = pass;
    try {
      const result = fn(pass);
      return { result, pass };
    } finally {
      this.activePass = previous;
    }
  }
}

function applyPlacementsToLines(
  lines: string[],
  pass: RenderPassPlacements,
  renderWidth: number,
  paddingX: number,
): string[] {
  if (pass.blocks.size === 0 && pass.inlines.length === 0) {
    return lines;
  }

  const contentWidth = Math.max(1, renderWidth - paddingX * 2);
  const output: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    let line = lines[i]!;

    // 1. Check for block formula marker
    if (pass.blocks.size > 0 && line.includes(pass.blockPrefix)) {
      const m = pass.blockRe.exec(line);
      const id = m?.[1] ? Number(m[1]) : undefined;
      const record = id !== undefined ? pass.blocks.get(id) : undefined;
      if (record?.raster.blockSequence) {
        const { raster } = record;
        const centerOffset = Math.max(0, Math.floor((contentWidth - raster.columns) / 2));
        const leftPad = " ".repeat(paddingX + centerOffset);
        if (raster.protocol === "kitty") {
          output.push(`${leftPad}${raster.blockSequence}`);
          for (let r = 1; r < raster.rows; r++) {
            output.push("");
          }
        } else {
          for (let r = 1; r < raster.rows; r++) {
            output.push("");
          }
          const moveUp = raster.rows > 1 ? `\x1b[${raster.rows - 1}A` : "";
          output.push(`${leftPad}${moveUp}${raster.blockSequence}`);
        }
        continue;
      }
    }

    // 2. Check for inline formula PUA markers
    if (pass.inlines.length > 0) {
      for (const inline of pass.inlines) {
        const markerIdx = line.indexOf(inline.marker);
        if (markerIdx < 0) continue;
        const { inlineSequence, inlinePlaceholder } = inline.raster;
        if (inlineSequence && inlinePlaceholder) {
          const restoreFg = extractActiveForegroundSgr(line.slice(0, markerIdx));
          line =
            line.slice(0, markerIdx) +
            inlineSequence +
            inlinePlaceholder +
            restoreFg +
            line.slice(markerIdx + inline.marker.length);
        }
      }
    }

    output.push(line);
  }

  return output;
}

export function installMarkdownPrototypePatch(controller: LatexRenderController): () => void {
  const proto = Markdown.prototype as unknown as {
    render: ((width: number) => string[]) & { [PATCH_SYMBOL]?: () => void };
    renderInlineTokens?: (tokens: unknown[], styleContext?: unknown) => string;
  };
  if (proto.render[PATCH_SYMBOL]) {
    return proto.render[PATCH_SYMBOL]!;
  }

  const baseRender = proto.render;
  const baseRenderInlineTokens = proto.renderInlineTokens;
  const patchedRenderInlineTokens =
    typeof baseRenderInlineTokens === "function"
      ? function (this: unknown, tokens: unknown[], styleContext?: unknown): string {
          return baseRenderInlineTokens.call(
            this,
            normalizeInlineBrTokens(tokens),
            styleContext,
          );
        }
      : undefined;
  const patchedRender = function (this: PatchedMarkdownInstance, width: number): string[] {
    if (this[RENDER_GEN_SYMBOL] !== controller.renderGeneration) {
      this.invalidate();
      this[RENDER_GEN_SYMBOL] = controller.renderGeneration;
    }

    if (controller.mode === "off") {
      return baseRender.call(this, width);
    }

    if (this.cachedLines && this.cachedText === this.text && this.cachedWidth === width) {
      return this.cachedLines;
    }

    const hadTransform = Boolean(this.options?.transform);
    const isBubbleOrItalic =
      this.defaultTextStyle?.italic === true || Boolean(this.defaultTextStyle?.bgColor);
    const previousOptions = this.options;

    if (!hadTransform) {
      // Standalone Markdown components without options.transform get text-only
      // LaTeX normalization so bordered overlays stay clean.
      this.options = {
        ...previousOptions,
        transform: (md: string, availWidth: number) =>
          controller.transformMarkdown(md, {
            messageType: "assistant",
            isStreaming: false,
            availableWidth: availWidth,
            allowImages: false,
          }),
      };
    }

    try {
      const { result: rawLines, pass } = controller.runWithPass(() =>
        baseRender.call(this, width),
      );
      if (isBubbleOrItalic || (pass.blocks.size === 0 && pass.inlines.length === 0)) {
        return rawLines;
      }
      const processed = applyPlacementsToLines(
        rawLines,
        pass,
        width,
        typeof this.paddingX === "number" ? this.paddingX : 0,
      );
      this.cachedLines = processed;
      return processed;
    } finally {
      if (!hadTransform) {
        this.options = previousOptions;
      }
    }
  };

  const uninstall = () => {
    if (proto.render === patchedRender) {
      proto.render = baseRender;
    }
    if (patchedRenderInlineTokens && proto.renderInlineTokens === patchedRenderInlineTokens) {
      proto.renderInlineTokens = baseRenderInlineTokens;
    }
  };
  patchedRender[PATCH_SYMBOL] = uninstall;
  proto.render = patchedRender;
  if (patchedRenderInlineTokens) {
    proto.renderInlineTokens = patchedRenderInlineTokens;
  }
  return uninstall;
}

export default function latexRenderExtension(pi: ExtensionAPI): void {
  const controller = new LatexRenderController();
  const uninstallPatch = installMarkdownPrototypePatch(controller);

  pi.registerMarkdownTransformer((markdown, context) =>
    controller.transformMarkdown(markdown, context),
  );

  pi.on("session_start", (_event, ctx: ExtensionContext) => {
    controller.setThemeColorResolver(() => {
      const textColor = ctx.ui.theme?.colors?.text;
      if (textColor) {
        const hex = colorToHex(textColor);
        if (hex) return hex;
      }
      return ctx.ui.theme?.appearance === "light" ? "#1f2328" : "#e6edf3";
    });
  });

  pi.on("session_shutdown", () => {
    controller.clearCaches();
    uninstallPatch();
  });

  const subcommands = ["status", "hybrid", "image", "text", "off", "clear"] as const;

  pi.registerCommand("latex", {
    description: "Control LaTeX formula rendering (status|hybrid|image|text|off|clear)",
    getArgumentCompletions(prefix: string) {
      const norm = prefix.trim().toLowerCase();
      return subcommands
        .filter((cmd) => cmd.startsWith(norm))
        .map((cmd) => ({ value: cmd, label: cmd }));
    },
    handler: async (args: string, ctx) => {
      const action = (args.trim().split(/\s+/)[0] || "status").toLowerCase();

      if (action === "clear") {
        controller.clearCaches();
        ctx.ui.notify("LaTeX render cache cleared.", "info");
        return;
      }

      if (action === "hybrid" || action === "image" || action === "text" || action === "off") {
        controller.mode = action;
        if ((action === "hybrid" || action === "image") && !isImageEngineAvailable()) {
          const reason = getImageEngineError() ?? "optional mathjax-full / @resvg/resvg-js not installed";
          ctx.ui.notify(
            `LaTeX rendering mode set to: ${action} (image engine unavailable: ${reason}; falling back to text rendering)`,
            "warning",
          );
          return;
        }
        ctx.ui.notify(`LaTeX rendering mode set to: ${action}`, "info");
        return;
      }

      if (action !== "status") {
        ctx.ui.notify("Usage: /latex [status|hybrid|image|text|off|clear]", "warning");
        return;
      }

      const caps = getCapabilities();
      const engineReady = isImageEngineAvailable();
      const engineErr = engineReady ? undefined : getImageEngineError();
      const inlineVirtual = supportsInlineVirtualPlacements();
      const summary = [
        `mode=${controller.mode}`,
        `protocol=${caps.images ?? "none"}`,
        `inlineVirtual=${inlineVirtual ? "yes" : "no"}`,
        `mathjax=${engineReady ? "ready" : `unavailable (${engineErr ?? "not installed"})`}`,
        `cache=${controller.imageCache.size} (${formatBytes(controller.imageCache.bytes)})`,
        `color=${controller.getThemeColor()}`,
      ].join(" • ");
      ctx.ui.notify(`LaTeX Renderer: ${summary}`, "info");
    },
  });
}
