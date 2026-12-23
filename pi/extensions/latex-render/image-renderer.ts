import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  getCapabilities,
  getCellDimensions,
  renderImage,
} from "@earendil-works/pi-tui";

const MAX_CACHE_ENTRIES = 256;
const MAX_CACHE_BYTES = 24 * 1024 * 1024;
const MAX_FAILED_KEYS = 512;
const MAX_RASTER_DIMENSION_PX = 4096;
const DPI_SCALE = 2;
const KITTY_CHUNK_SIZE = 4096;
const KITTY_PLACEHOLDER = String.fromCodePoint(0x10eeee);

// First 256 row/column combining diacritics from Kitty's Unicode placeholder specification.
const DIACRITIC_CODE_POINTS = [
  0x0305, 0x030d, 0x030e, 0x0310, 0x0312, 0x033d, 0x033e, 0x033f, 0x0346, 0x034a, 0x034b, 0x034c,
  0x0350, 0x0351, 0x0352, 0x0357, 0x035b, 0x0363, 0x0364, 0x0365, 0x0366, 0x0367, 0x0368, 0x0369,
  0x036a, 0x036b, 0x036c, 0x036d, 0x036e, 0x036f, 0x0483, 0x0484, 0x0485, 0x0486, 0x0487, 0x0592,
  0x0593, 0x0594, 0x0595, 0x0597, 0x0598, 0x0599, 0x059c, 0x059d, 0x059e, 0x059f, 0x05a0, 0x05a1,
  0x05a8, 0x05a9, 0x05ab, 0x05ac, 0x05af, 0x05c4, 0x0610, 0x0611, 0x0612, 0x0613, 0x0614, 0x0615,
  0x0616, 0x0617, 0x0657, 0x0658, 0x0659, 0x065a, 0x065b, 0x065d, 0x065e, 0x06d6, 0x06d7, 0x06d8,
  0x06d9, 0x06da, 0x06db, 0x06dc, 0x06df, 0x06e0, 0x06e1, 0x06e2, 0x06e4, 0x06e7, 0x06e8, 0x06eb,
  0x06ec, 0x0730, 0x0732, 0x0733, 0x0735, 0x0736, 0x073a, 0x073d, 0x073f, 0x0740, 0x0741, 0x0743,
  0x0745, 0x0747, 0x0749, 0x074a, 0x07eb, 0x07ec, 0x07ed, 0x07ee, 0x07ef, 0x07f0, 0x07f1, 0x07f3,
  0x0816, 0x0817, 0x0818, 0x0819, 0x081b, 0x081c, 0x081d, 0x081e, 0x081f, 0x0820, 0x0821, 0x0822,
  0x0823, 0x0825, 0x0826, 0x0827, 0x0829, 0x082a, 0x082b, 0x082c, 0x082d, 0x0951, 0x0953, 0x0954,
  0x0f82, 0x0f83, 0x0f86, 0x0f87, 0x135d, 0x135e, 0x135f, 0x17dd, 0x193a, 0x1a17, 0x1a75, 0x1a76,
  0x1a77, 0x1a78, 0x1a79, 0x1a7a, 0x1a7b, 0x1a7c, 0x1b6b, 0x1b6d, 0x1b6e, 0x1b6f, 0x1b70, 0x1b71,
  0x1b72, 0x1b73, 0x1cd0, 0x1cd1, 0x1cd2, 0x1cda, 0x1cdb, 0x1ce0, 0x1dc0, 0x1dc1, 0x1dc3, 0x1dc4,
  0x1dc5, 0x1dc6, 0x1dc7, 0x1dc8, 0x1dc9, 0x1dcb, 0x1dcc, 0x1dd1, 0x1dd2, 0x1dd3, 0x1dd4, 0x1dd5,
  0x1dd6, 0x1dd7, 0x1dd8, 0x1dd9, 0x1dda, 0x1ddb, 0x1ddc, 0x1ddd, 0x1dde, 0x1ddf, 0x1de0, 0x1de1,
  0x1de2, 0x1de3, 0x1de4, 0x1de5, 0x1de6, 0x1dfe, 0x20d0, 0x20d1, 0x20d4, 0x20d5, 0x20d6, 0x20d7,
  0x20db, 0x20dc, 0x20e1, 0x20e7, 0x20e9, 0x20f0, 0x2cef, 0x2cf0, 0x2cf1, 0x2de0, 0x2de1, 0x2de2,
  0x2de3, 0x2de4, 0x2de5, 0x2de6, 0x2de7, 0x2de8, 0x2de9, 0x2dea, 0x2deb, 0x2dec, 0x2ded, 0x2dee,
  0x2def, 0x2df0, 0x2df1, 0x2df2, 0x2df3, 0x2df4, 0x2df5, 0x2df6, 0x2df7, 0x2df8, 0x2df9, 0x2dfa,
  0x2dfb, 0x2dfc, 0x2dfd, 0x2dfe, 0x2dff, 0xa66f, 0xa67c, 0xa67d, 0xa6f0, 0xa6f1, 0xa8e0, 0xa8e1,
  0xa8e2, 0xa8e3, 0xa8e4, 0xa8e5, 0xa8e6, 0xa8e7, 0xa8e8, 0xa8e9,
] as const;

const DIACRITICS = DIACRITIC_CODE_POINTS.map((cp) => String.fromCodePoint(cp));

const CANDIDATE_TEXT_FONTS = [
  "/System/Library/Fonts/Supplemental/Times New Roman.ttf",
  "/System/Library/Fonts/Hiragino Sans GB.ttc",
  "/System/Library/Fonts/STHeiti Medium.ttc",
  "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
  "/usr/share/fonts/google-noto-sans-cjk-fonts/NotoSansCJK-Regular.ttc",
  "/usr/share/fonts/google-noto-serif-cjk-fonts/NotoSerifCJK-Regular.ttc",
  "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
  "/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc",
  "/usr/share/fonts/dejavu-sans-fonts/DejaVuSans.ttf",
  "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
  "C:\\Windows\\Fonts\\msyh.ttc",
  "C:\\Windows\\Fonts\\arial.ttf",
];

let resolvedFontFiles: string[] | undefined;

function getSystemFontFiles(): string[] {
  if (!resolvedFontFiles) {
    resolvedFontFiles = CANDIDATE_TEXT_FONTS.filter((p) => {
      try {
        return existsSync(p);
      } catch {
        return false;
      }
    });
  }
  return resolvedFontFiles;
}

export interface FormulaRasterEntry {
  key: string;
  imageId: number;
  base64Data: string;
  byteLength: number;
  widthPx: number;
  heightPx: number;
  columns: number;
  rows: number;
  display: boolean;
  protocol: "kitty" | "iterm2";
  /** Cached native renderImage() sequence for block placements. */
  blockSequence?: string;
  /** Cached virtual placement sequence + placeholder row for inline Kitty/Ghostty placements. */
  inlineSequence?: string;
  inlinePlaceholder?: string;
}

interface MathJaxEngine {
  texToSvg: (latex: string, display: boolean) => string;
  Resvg: new (svg: string, options?: Record<string, unknown>) => {
    render(): { width: number; height: number; asPng(): Uint8Array };
  };
}

let cachedEngine: MathJaxEngine | null | undefined;
let engineError: string | undefined;

function sanitizeEngineError(err: unknown): string {
  const code =
    err && typeof err === "object" && "code" in err
      ? String((err as { code?: unknown }).code ?? "")
      : "";
  if (code === "MODULE_NOT_FOUND" || code === "ERR_MODULE_NOT_FOUND") {
    return "missing optional dependencies (mathjax-full / @resvg/resvg-js)";
  }
  const firstLine = (err instanceof Error ? err.message : String(err)).split("\n")[0] ?? "unavailable";
  return firstLine
    .replace(/(?:\/[^\s'":)]+){2,}/g, "<path>")
    .replace(/[A-Za-z]:\\[^\s'":)]+/g, "<path>");
}

function candidatePackageRoots(): string[] {
  const roots: string[] = [];
  if (process.env.PI_LATEX_RENDER_DEPS_DIR) {
    const rawDeps = process.env.PI_LATEX_RENDER_DEPS_DIR;
    const expandedDeps = rawDeps === "~" ? homedir() : rawDeps.startsWith("~/") ? join(homedir(), rawDeps.slice(2)) : rawDeps;
    roots.push(join(expandedDeps, "package.json"));
  }
  const rawAgent = process.env.PI_CODING_AGENT_DIR;
  const agentDir = rawAgent
    ? rawAgent === "~"
      ? homedir()
      : rawAgent.startsWith("~/")
        ? join(homedir(), rawAgent.slice(2))
        : rawAgent
    : join(homedir(), ".pi", "agent");
  roots.push(join(agentDir, "cache", "latex-render-deps", "package.json"));
  roots.push(join(agentDir, "npm", "package.json"));
  return roots;
}

function loadEngine(): MathJaxEngine | null {
  if (cachedEngine !== undefined) return cachedEngine;

  const resolvers: NodeJS.Require[] = [];
  for (const pkgJson of candidatePackageRoots()) {
    try {
      if (existsSync(pkgJson)) {
        resolvers.push(createRequire(pkgJson));
      }
    } catch {
      // ignore
    }
  }
  try {
    resolvers.push(createRequire(import.meta.url));
  } catch {
    // ignore
  }

  for (const req of resolvers) {
    try {
      const { mathjax } = req("mathjax-full/js/mathjax.js");
      const { TeX } = req("mathjax-full/js/input/tex.js");
      const { SVG } = req("mathjax-full/js/output/svg.js");
      const { liteAdaptor } = req("mathjax-full/js/adaptors/liteAdaptor.js");
      const { RegisterHTMLHandler } = req("mathjax-full/js/handlers/html.js");
      const { AllPackages } = req("mathjax-full/js/input/tex/AllPackages.js");
      const { Resvg } = req("@resvg/resvg-js");

      const adaptor = liteAdaptor();
      RegisterHTMLHandler(adaptor);
      const packages = (AllPackages as string[]).filter(
        (p) => p !== "bussproofs" && p !== "noundefined",
      );
      const svg = new SVG({ fontCache: "none" });

      cachedEngine = {
        texToSvg(latex: string, display: boolean): string {
          const tex = new TeX({
            packages,
            formatError: (_jax: unknown, err: { message?: string }) => {
              throw new Error(err?.message || "TeX error");
            },
          });
          const doc = mathjax.document("", { InputJax: tex, OutputJax: svg });
          const node = doc.convert(latex, { display });
          const rawSvg = adaptor.innerHTML(node) as string;
          if (!rawSvg || rawSvg.includes("data-mjx-error")) {
            throw new Error("MathJax reported a syntax error");
          }
          return rawSvg;
        },
        Resvg,
      };
      engineError = undefined;
      return cachedEngine;
    } catch (err) {
      engineError = sanitizeEngineError(err);
    }
  }

  cachedEngine = null;
  return null;
}

export function isImageEngineAvailable(): boolean {
  return loadEngine() !== null;
}

export function getImageEngineError(): string | undefined {
  loadEngine();
  return engineError;
}

export function supportsInlineVirtualPlacements(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (getCapabilities().images !== "kitty") return false;
  if (env.TMUX || env.STY) return false;
  const termProgram = env.TERM_PROGRAM?.toLowerCase() ?? "";
  const term = env.TERM?.toLowerCase() ?? "";
  return Boolean(
    env.KITTY_WINDOW_ID ||
      env.GHOSTTY_RESOURCES_DIR ||
      termProgram === "ghostty" ||
      termProgram === "kitty" ||
      termProgram === "rex" ||
      term.includes("ghostty") ||
      term.includes("kitty"),
  );
}

function stableImageIdFromKey(key: string): number {
  const digest = createHash("sha256").update(key).digest();
  return (digest.readUIntBE(0, 3) & 0xffffff) || 1;
}

function encodeVirtualInlineKitty(
  base64Data: string,
  imageId: number,
  columns: number,
): { sequence: string; placeholder: string } | undefined {
  if (columns < 1 || columns > DIACRITICS.length) return undefined;
  const r = (imageId >> 16) & 0xff;
  const g = (imageId >> 8) & 0xff;
  const b = imageId & 0xff;
  const fg = `\x1b[38;2;${r};${g};${b}m`;
  const ul = `\x1b[58;2;${r};${g};${b}m`;
  let cells = `${fg}${ul}`;
  const rowDiacritic = DIACRITICS[0]!;
  for (let col = 0; col < columns; col++) {
    cells += `${KITTY_PLACEHOLDER}${rowDiacritic}${DIACRITICS[col]!}`;
  }
  cells += "\x1b[39;59m";

  const params = `a=T,f=100,q=2,U=1,i=${imageId},p=${imageId},c=${columns},r=1`;
  let sequence = "";
  if (base64Data.length <= KITTY_CHUNK_SIZE) {
    sequence = `\x1b_G${params};${base64Data}\x1b\\`;
  } else {
    for (let offset = 0; offset < base64Data.length; offset += KITTY_CHUNK_SIZE) {
      const chunk = base64Data.slice(offset, offset + KITTY_CHUNK_SIZE);
      const isFirst = offset === 0;
      const isLast = offset + KITTY_CHUNK_SIZE >= base64Data.length;
      if (isFirst) {
        sequence += `\x1b_G${params},m=1;${chunk}\x1b\\`;
      } else {
        sequence += `\x1b_Gm=${isLast ? 0 : 1},q=2;${chunk}\x1b\\`;
      }
    }
  }
  return { sequence, placeholder: cells };
}

export class LatexImageCache {
  private entries = new Map<string, FormulaRasterEntry>();
  private failedKeys = new Set<string>();
  private totalBytes = 0;

  get size(): number {
    return this.entries.size;
  }

  get bytes(): number {
    return this.totalBytes;
  }

  clear(): void {
    this.entries.clear();
    this.failedKeys.clear();
    this.totalBytes = 0;
    if (cachedEngine === null) {
      cachedEngine = undefined;
      engineError = undefined;
    }
  }

  renderFormula(
    latex: string,
    options: {
      display: boolean;
      maxWidthCells: number;
      colorHex: string;
    },
  ): FormulaRasterEntry | undefined {
    const protocol = getCapabilities().images;
    if (!protocol) return undefined;
    const engine = loadEngine();
    if (!engine) return undefined;

    const cells = getCellDimensions();
    const cellW = Math.max(4, cells.widthPx || 9);
    const cellH = Math.max(8, cells.heightPx || 18);
    const maxCols = Math.max(4, Math.floor(options.maxWidthCells));
    const key = createHash("sha256")
      .update(
        JSON.stringify([
          latex,
          options.display,
          options.colorHex,
          maxCols,
          cellW,
          cellH,
          protocol,
        ]),
      )
      .digest("hex");

    if (this.failedKeys.has(key)) return undefined;

    const existing = this.entries.get(key);
    if (existing) {
      this.entries.delete(key);
      this.entries.set(key, existing);
      return existing;
    }

    try {
      const rawSvg = engine.texToSvg(latex, options.display);
      const widthEx = Number.parseFloat(/width="([\d.]+)ex"/.exec(rawSvg)?.[1] ?? "0");
      const heightEx = Number.parseFloat(/height="([\d.]+)ex"/.exec(rawSvg)?.[1] ?? "0");
      const vbMatch = /viewBox="([-\d.]+)\s+([-\d.]+)\s+([\d.]+)\s+([\d.]+)"/.exec(rawSvg);
      if (!vbMatch || !(widthEx > 0) || !(heightEx > 0)) {
        this.markFailed(key);
        return undefined;
      }

      const [minX, minY, vbW, vbH] = vbMatch.slice(1).map(Number) as [
        number,
        number,
        number,
        number,
      ];
      if (!(vbW > 0) || !(vbH > 0)) {
        this.markFailed(key);
        return undefined;
      }

      // 1ex in MathJax is ~0.52 of a terminal cell height for display, ~0.48 for inline
      const exPx = cellH * (options.display ? 0.52 : 0.46);
      const padPx = options.display ? 4 : 2;
      const naturalW = widthEx * exPx + padPx * 2;
      const naturalH = heightEx * exPx + padPx * 2;

      const maxWidthPx = maxCols * cellW;
      const maxHeightPx = options.display ? MAX_RASTER_DIMENSION_PX / DPI_SCALE : cellH;
      const scaleW = naturalW > maxWidthPx ? maxWidthPx / naturalW : 1;
      const scaleH = naturalH > maxHeightPx ? maxHeightPx / naturalH : 1;
      const scale = Math.min(scaleW, scaleH);

      // Avoid tiny unreadable formulas
      if (scale < 0.35) {
        this.markFailed(key);
        return undefined;
      }

      const scaledW = naturalW * scale;
      const scaledH = naturalH * scale;
      const columns = Math.max(1, Math.min(maxCols, Math.ceil(scaledW / cellW)));
      const rows = options.display ? Math.max(1, Math.ceil(scaledH / cellH)) : 1;

      const canvasW = columns * cellW;
      const canvasH = rows * cellH;
      const rasterW = Math.min(MAX_RASTER_DIMENSION_PX, Math.round(canvasW * DPI_SCALE));
      const rasterH = Math.min(MAX_RASTER_DIMENSION_PX, Math.round(canvasH * DPI_SCALE));

      // Expand SVG viewBox to match the exact (columns * cellW) : (rows * cellH) cell grid
      // so Kitty/iTerm2 never distort the aspect ratio and row cropping lands on exact pixels.
      const unitsPerPx = Math.max(
        vbW / Math.max(1, (naturalW - padPx * 2) * scale),
        vbH / Math.max(1, (naturalH - padPx * 2) * scale),
      );
      const targetVbW = canvasW * unitsPerPx;
      const targetVbH = canvasH * unitsPerPx;
      const newMinX = minX - (targetVbW - vbW) / 2;
      const newMinY = minY - (targetVbH - vbH) / 2;

      const preparedSvg = rawSvg
        .replace(
          /viewBox="[^"]*"/,
          `viewBox="${newMinX.toFixed(2)} ${newMinY.toFixed(2)} ${targetVbW.toFixed(2)} ${targetVbH.toFixed(2)}"`,
        )
        .replace(/width="[^"]*"/, `width="${rasterW}px"`)
        .replace(/height="[^"]*"/, `height="${rasterH}px"`)
        .replace(/style="[^"]*"/, `style="color: ${options.colorHex};"`);

      const needsTextFont = rawSvg.includes("<text");
      const fontFiles = needsTextFont ? getSystemFontFiles() : [];
      const resvg = new engine.Resvg(preparedSvg, {
        font: {
          loadSystemFonts: needsTextFont && fontFiles.length === 0,
          ...(fontFiles.length > 0
            ? { fontFiles, defaultFontFamily: "Times New Roman" }
            : {}),
        },
      });
      const pngBuffer = Buffer.from(resvg.render().asPng());
      const base64Data = pngBuffer.toString("base64");
      const imageId = stableImageIdFromKey(key);

      let blockSequence: string | undefined;
      let inlineSequence: string | undefined;
      let inlinePlaceholder: string | undefined;

      if (options.display) {
        const nativeRendered = renderImage(
          base64Data,
          { widthPx: rasterW, heightPx: rasterH },
          {
            maxWidthCells: columns,
            maxHeightCells: rows,
            imageId,
            moveCursor: false,
          },
        );
        if (!nativeRendered) {
          this.markFailed(key);
          return undefined;
        }
        blockSequence = nativeRendered.sequence;
      } else {
        const virtual = encodeVirtualInlineKitty(base64Data, imageId, columns);
        if (!virtual) {
          this.markFailed(key);
          return undefined;
        }
        inlineSequence = virtual.sequence;
        inlinePlaceholder = virtual.placeholder;
      }

      const entry: FormulaRasterEntry = {
        key,
        imageId,
        base64Data,
        byteLength: pngBuffer.byteLength,
        widthPx: rasterW,
        heightPx: rasterH,
        columns,
        rows,
        display: options.display,
        protocol,
        blockSequence,
        inlineSequence,
        inlinePlaceholder,
      };

      this.insert(key, entry);
      return entry;
    } catch {
      this.markFailed(key);
      return undefined;
    }
  }

  private markFailed(key: string): void {
    this.failedKeys.add(key);
    while (this.failedKeys.size > MAX_FAILED_KEYS) {
      const oldest = this.failedKeys.values().next().value;
      if (oldest === undefined) break;
      this.failedKeys.delete(oldest);
    }
  }

  private insert(key: string, entry: FormulaRasterEntry): void {
    this.entries.set(key, entry);
    this.totalBytes += entry.byteLength;
    while (
      this.entries.size > MAX_CACHE_ENTRIES ||
      (this.totalBytes > MAX_CACHE_BYTES && this.entries.size > 1)
    ) {
      const oldestKey = this.entries.keys().next().value;
      if (!oldestKey) break;
      const oldest = this.entries.get(oldestKey);
      this.entries.delete(oldestKey);
      if (oldest) this.totalBytes = Math.max(0, this.totalBytes - oldest.byteLength);
    }
  }
}
