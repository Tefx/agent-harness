import { renderLatex, visibleWidth } from "@earendil-works/pi-tui";

export type MacroDefinition = {
  numArgs: number;
  body: string;
};

export type MacroMap = Record<string, MacroDefinition>;

const PROTECTED_SPACE = "\u{f0002}";

const SCRIPT_MAP: Record<string, string> = {
  A: "𝒜", B: "ℬ", C: "𝒞", D: "𝒟", E: "ℰ", F: "ℱ", G: "𝒢", H: "ℋ", I: "ℐ",
  J: "𝒥", K: "𝒦", L: "ℒ", M: "ℳ", N: "𝒩", O: "𝒪", P: "𝒫", Q: "𝒬", R: "ℛ",
  S: "𝒮", T: "𝒯", U: "𝒰", V: "𝒱", W: "𝒲", X: "𝒳", Y: "𝒴", Z: "𝒵",
  a: "𝒶", b: "𝒷", c: "𝒸", d: "𝒹", e: "ℯ", f: "𝒻", g: "ℊ", h: "𝒽", i: "𝒾",
  j: "𝒿", k: "𝓀", l: "𝓁", m: "𝓂", n: "𝓃", o: "ℴ", p: "𝓅", q: "𝓆", r: "𝓇",
  s: "𝓈", t: "𝓉", u: "𝓊", v: "𝓋", w: "𝓌", x: "𝓍", y: "𝓎", z: "𝓏",
};

const BLACKBOARD_MAP: Record<string, string> = {
  A: "𝔸", B: "𝔹", C: "ℂ", D: "𝔻", E: "𝔼", F: "𝔽", G: "𝔾", H: "ℍ", I: "𝕀",
  J: "𝕁", K: "𝕂", L: "𝕃", M: "𝕄", N: "ℕ", O: "𝕆", P: "ℙ", Q: "ℚ", R: "ℝ",
  S: "𝕊", T: "𝕋", U: "𝕌", V: "𝕍", W: "𝕎", X: "𝕏", Y: "𝕐", Z: "ℤ",
  a: "𝕒", b: "𝕓", c: "𝕔", d: "𝕕", e: "𝕖", f: "𝕗", g: "𝕘", h: "𝕙", i: "𝕚",
  j: "𝕛", k: "𝕜", l: "𝕝", m: "𝕞", n: "𝕟", o: "𝕠", p: "𝕡", q: "𝕢", r: "𝕣",
  s: "𝕤", t: "𝕥", u: "𝕦", v: "𝕧", w: "𝕨", x: "𝕩", y: "𝕪", z: "𝕫",
  "0": "𝟘", "1": "𝟙", "2": "𝟚", "3": "𝟛", "4": "𝟜",
  "5": "𝟝", "6": "𝟞", "7": "𝟟", "8": "𝟠", "9": "𝟡",
};

const FRAKTUR_MAP: Record<string, string> = {
  A: "𝔄", B: "𝔅", C: "ℭ", D: "𝔇", E: "𝔈", F: "𝔉", G: "𝔊", H: "ℌ", I: "ℑ",
  J: "𝔍", K: "𝔎", L: "𝔏", M: "𝔐", N: "𝔑", O: "𝔒", P: "𝔓", Q: "𝔔", R: "ℜ",
  S: "𝔖", T: "𝔗", U: "𝔘", V: "𝔙", W: "𝔚", X: "𝔛", Y: "𝔜", Z: "ℨ",
  a: "𝔞", b: "𝔟", c: "𝔠", d: "𝔡", e: "𝔢", f: "𝔣", g: "𝔤", h: "𝔥", i: "𝔦",
  j: "𝔧", k: "𝔨", l: "𝔩", m: "𝔪", n: "𝔫", o: "𝔬", p: "𝔭", q: "𝔮", r: "𝔯",
  s: "𝔰", t: "𝔱", u: "𝔲", v: "𝔳", w: "𝔴", x: "𝔵", y: "𝔶", z: "𝔷",
};

const EXTRA_SYMBOLS: Record<string, string> = {
  digamma: "ϝ",
  hslash: "ℏ",
  eth: "ð",
  mho: "℧",
  Box: "□",
  Diamond: "◇",
  blacksquare: "■",
  blacktriangle: "▲",
  blacktriangledown: "▼",
  blacklozenge: "⧫",
  triangledown: "▽",
  bigstar: "★",
  sphericalangle: "∢",
  measuredangle: "∡",
  nmid: "∤",
  nparallel: "∦",
  nsubseteq: "⊈",
  nsupseteq: "⊉",
  subsetneq: "⊊",
  supsetneq: "⊋",
  varsubsetneq: "⊊",
  varsupsetneq: "⊋",
  leqq: "≦",
  geqq: "≧",
  lessgtr: "≶",
  gtrless: "≷",
  lesssim: "≲",
  gtrsim: "≳",
  lessapprox: "⪅",
  gtrapprox: "⪆",
  approxeq: "≊",
  thicksim: "∼",
  thickapprox: "≈",
  triangleq: "≜",
  circeq: "≗",
  bumpeq: "≏",
  Bumpeq: "≎",
  doteqdot: "≑",
  risingdotseq: "≓",
  fallingdotseq: "≒",
  eqcirc: "≖",
  dotsb: "⋯",
  dotsc: "…",
  dotsi: "⋯",
  dotsm: "⋯",
  dotso: "…",
  iddots: "⋰",
  ulcorner: "⌜",
  urcorner: "⌝",
  llcorner: "⌞",
  lrcorner: "⌟",
  impliedby: "⇐",
  restriction: "↾",
  upharpoonright: "↾",
  upharpoonleft: "↿",
  downharpoonright: "⇂",
  downharpoonleft: "⇃",
  leftrightsquigarrow: "↭",
  multimap: "⊸",
  nleftarrow: "↚",
  nrightarrow: "↛",
  nLeftarrow: "⇍",
  nRightarrow: "⇏",
  nleftrightarrow: "↮",
  nLeftrightarrow: "⇔\u0338",
  degree: "°",
  celsius: "℃",
  angstrom: "Å",
  permil: "‰",
  ohm: "Ω",
  S: "§",
  P: "¶",
  coloneqq: "≔",
  coloneq: "≔",
  defeq: "≔",
  eqqcolon: "≕",
  eqcolon: "≕",
};

const EXTENSIBLE_ARROWS: Record<string, string> = {
  xrightarrow: "\\longrightarrow",
  xleftarrow: "\\longleftarrow",
  xleftrightarrow: "\\longleftrightarrow",
  xRightarrow: "\\Longrightarrow",
  xLeftarrow: "\\Longleftarrow",
  xLeftrightarrow: "\\Longleftrightarrow",
  xmapsto: "\\longmapsto",
  xhookrightarrow: "\\hookrightarrow",
  xhookleftarrow: "\\hookleftarrow",
};

const IGNORED_ZERO_ARG_COMMANDS = new Set([
  "tiny",
  "scriptsize",
  "footnotesize",
  "small",
  "normalsize",
  "large",
  "Large",
  "LARGE",
  "huge",
  "Huge",
  "nonumber",
  "notag",
  "allowbreak",
  "strut",
  "mathstrut",
  "relax",
]);

const UNWRAP_ONE_ARG_COMMANDS = new Set([
  "mathrel",
  "mathbin",
  "mathop",
  "mathord",
  "mathopen",
  "mathclose",
  "mathpunct",
  "mathinner",
  "underline",
]);

const STANDALONE_DISPLAY_ENVS = new Set([
  "equation",
  "equation*",
  "align",
  "align*",
  "aligned",
  "alignat",
  "alignat*",
  "alignedat",
  "gather",
  "gather*",
  "gathered",
  "multline",
  "multline*",
  "split",
  "pmatrix",
  "bmatrix",
  "Bmatrix",
  "vmatrix",
  "Vmatrix",
  "cases",
  "cases*",
]);

export function isEscaped(source: string, index: number): boolean {
  let backslashes = 0;
  for (let pos = index - 1; pos >= 0 && source[pos] === "\\"; pos--) {
    backslashes++;
  }
  return backslashes % 2 === 1;
}

export function readBracedArg(
  source: string,
  startIndex: number,
): { content: string; endIndex: number } | undefined {
  let i = startIndex;
  while (i < source.length && /[ \t\r\n]/.test(source[i]!)) i++;
  if (source[i] !== "{") return undefined;
  const openPos = ++i;
  let depth = 1;
  while (i < source.length) {
    const ch = source[i]!;
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        return { content: source.slice(openPos, i), endIndex: i + 1 };
      }
    }
    i++;
  }
  return undefined;
}

export function readBracketArg(
  source: string,
  startIndex: number,
): { content: string; endIndex: number } | undefined {
  let i = startIndex;
  while (i < source.length && /[ \t]/.test(source[i]!)) i++;
  if (source[i] !== "[") return undefined;
  const openPos = ++i;
  let depth = 1;
  while (i < source.length) {
    const ch = source[i]!;
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "[") depth++;
    else if (ch === "]") {
      depth--;
      if (depth === 0) {
        return { content: source.slice(openPos, i), endIndex: i + 1 };
      }
    }
    i++;
  }
  return undefined;
}

const CODE_OR_SHELL_SPAN_RE =
  /\$\{|\$\(|===|!==|=>|&&|\|\||;\s|<\/|(?:^|[\s(])\/[^\s/]+\/[gimsuy]*(?:$|[\s),;])|\b(?:echo|const|let|var|function|import|export|return|assert\.|grep|sed|awk|rg|curl|git|npm|uv|python3?|node)\b/;
const EXPLICIT_LATEX_CMD_RE = /\\[A-Za-z]+/;
const EXPLICIT_MATH_SYNTAX_RE =
  /\\[A-Za-z]+|\^|[=<>≤≥≠≈∈∉⊂⊆∪∩→⇒⇔±×·∂∇∀∃∑∫∏√]|_\{/;

function containsEmbeddedLatexCommandSpan(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "$" && text[i + 1] !== "$" && !isEscaped(text, i)) {
      const closeIdx = findSingleDollarClose(text, i + 1);
      if (closeIdx > i + 1) {
        const inner = text.slice(i + 1, closeIdx);
        if (looksLikeInlineMath(inner) && EXPLICIT_LATEX_CMD_RE.test(inner)) {
          return true;
        }
        i = closeIdx;
      }
    }
  }
  return false;
}

function shouldUnwrapBacktickLatex(inner: string): boolean {
  const trimmed = inner.trim();
  if (!trimmed || trimmed.includes("\n") || CODE_OR_SHELL_SPAN_RE.test(trimmed)) {
    return false;
  }
  // 1. Pure single inline math span wrapped in accidental single backticks: `$...$` or `\(...\)`
  if (
    trimmed.startsWith("$") &&
    !trimmed.startsWith("$$") &&
    trimmed.endsWith("$") &&
    !trimmed.endsWith("\\$") &&
    trimmed.length > 2
  ) {
    const closeIdx = findSingleDollarClose(trimmed, 1);
    if (closeIdx === trimmed.length - 1) {
      const body = trimmed.slice(1, -1);
      if (looksLikeInlineMath(body) && EXPLICIT_MATH_SYNTAX_RE.test(body)) {
        return true;
      }
    }
  }
  if (trimmed.startsWith("\\(") && trimmed.endsWith("\\)") && trimmed.length > 4) {
    const body = trimmed.slice(2, -2);
    if (looksLikeInlineMath(body) && EXPLICIT_MATH_SYNTAX_RE.test(body)) {
      return true;
    }
  }
  // 2. Quoted prose/spec span wrapped in single backticks containing explicit `$...\cmd...$` math
  return containsEmbeddedLatexCommandSpan(trimmed);
}

/**
 * Mask fenced code blocks and inline code spans so math transformations
 * never alter code examples. Single-backtick spans wrapping unmistakable LaTeX
 * math (e.g. `$\forall x \in \mathcal{X}$`) are unwrapped so they render cleanly,
 * while fenced blocks, double-backtick spans (`` `$\mathcal{L}$` ``), and real
 * code/shell spans remain verbatim.
 */
export function protectCodeRegions(markdown: string): {
  masked: string;
  restore: (text: string) => string;
} {
  const stash: string[] = [];
  const put = (raw: string): string => `\u{f0100}${stash.push(raw) - 1}\u{f0101}`;

  // 1. Fenced code blocks (``` or ~~~, up to 3 leading spaces or inside blockquote/list)
  //    and top-level 4-space / tab indented code blocks after start-of-doc or a blank line.
  const lines = markdown.split(/(?<=\n)/);
  let inFence: { char: string; len: number } | undefined;
  let fenceBuf = "";
  let inIndented = false;
  let indentedBuf = "";
  let prevBlankOrStart = true;
  let afterFences = "";

  const flushIndented = () => {
    if (!inIndented) return;
    afterFences += put(indentedBuf);
    inIndented = false;
    indentedBuf = "";
  };

  for (const line of lines) {
    if (!inFence) {
      const isBlank = /^[ \t]*\r?\n?$/.test(line);
      if (inIndented) {
        if (/^(?: {4}|\t)/.test(line) || isBlank) {
          indentedBuf += line;
          prevBlankOrStart = isBlank;
          continue;
        }
        flushIndented();
      }
      if (prevBlankOrStart && /^(?: {4}|\t)\S/.test(line)) {
        inIndented = true;
        indentedBuf = line;
        prevBlankOrStart = false;
        continue;
      }
      const m = /^(?: {0,3}(?:>[ \t]?)*[ \t]*(?:[-+*]|\d+[.)])?[ \t]*)(`{3,}|~{3,})/.exec(line);
      if (m?.[1]) {
        inFence = { char: m[1][0]!, len: m[1].length };
        fenceBuf = line;
        prevBlankOrStart = false;
        continue;
      }
      afterFences += line;
      prevBlankOrStart = isBlank;
    } else {
      fenceBuf += line;
      const closeRe = new RegExp(
        `^(?: {0,3}(?:>[ \\t]?)*[ \\t]*)${inFence.char}{${inFence.len},}[ \\t]*\\r?\\n?$`,
      );
      if (closeRe.test(line)) {
        afterFences += put(fenceBuf);
        inFence = undefined;
        fenceBuf = "";
        prevBlankOrStart = false;
      }
    }
  }
  flushIndented();
  if (inFence) {
    afterFences += put(fenceBuf);
  }

  // 2. Inline code spans (`...`)
  let masked = "";
  for (let i = 0; i < afterFences.length; ) {
    if (afterFences[i] !== "`") {
      masked += afterFences[i];
      i++;
      continue;
    }
    let run = 1;
    while (afterFences[i + run] === "`") run++;
    const ticks = "`".repeat(run);
    const closeIdx = afterFences.indexOf(ticks, i + run);
    if (closeIdx < 0) {
      masked += ticks;
      i += run;
      continue;
    }
    const inner = afterFences.slice(i + run, closeIdx);
    if (run === 1 && shouldUnwrapBacktickLatex(inner)) {
      masked += inner.trim();
    } else {
      masked += put(afterFences.slice(i, closeIdx + run));
    }
    i = closeIdx + run;
  }

  return {
    masked,
    restore(text: string): string {
      return text.replace(/\u{f0100}(\d+)\u{f0101}/gu, (m, idx) => stash[Number(idx)] ?? m);
    },
  };
}

/**
 * Extract \newcommand, \renewcommand, \providecommand, and \DeclareMathOperator
 * definitions from a LaTeX source string and return the cleaned source + macro table.
 */
export function extractLatexMacros(
  source: string,
  targetMacros: MacroMap,
): string {
  let out = "";
  let i = 0;
  while (i < source.length) {
    const rest = source.slice(i);
    const cmdMatch = /^\\(newcommand|renewcommand|providecommand|DeclareMathOperator)\*?(?![A-Za-z])/.exec(rest);
    if (!cmdMatch) {
      out += source[i];
      i++;
      continue;
    }
    const kind = cmdMatch[1]!;
    let cursor = i + cmdMatch[0].length;
    while (cursor < source.length && /[ \t]/.test(source[cursor]!)) cursor++;

    let macroName: string | undefined;
    if (source[cursor] === "{") {
      const nameArg = readBracedArg(source, cursor);
      if (nameArg) {
        const trimmed = nameArg.content.trim();
        if (/^\\[A-Za-z]+$/.test(trimmed)) {
          macroName = trimmed.slice(1);
          cursor = nameArg.endIndex;
        }
      }
    } else if (source[cursor] === "\\") {
      const m = /^\\([A-Za-z]+)/.exec(source.slice(cursor));
      if (m?.[1]) {
        macroName = m[1];
        cursor += m[0].length;
      }
    }

    if (!macroName) {
      out += source[i];
      i++;
      continue;
    }

    let numArgs = 0;
    const optArgs = readBracketArg(source, cursor);
    if (optArgs && /^\d$/.test(optArgs.content.trim())) {
      numArgs = Number(optArgs.content.trim());
      cursor = optArgs.endIndex;
      // Skip optional default arg [default]
      const optDefault = readBracketArg(source, cursor);
      if (optDefault) cursor = optDefault.endIndex;
    }

    const bodyArg = readBracedArg(source, cursor);
    if (!bodyArg) {
      out += source[i];
      i++;
      continue;
    }

    const body =
      kind === "DeclareMathOperator"
        ? `\\operatorname{${bodyArg.content}}`
        : bodyArg.content;
    if (kind !== "providecommand" || !Object.hasOwn(targetMacros, macroName)) {
      targetMacros[macroName] = { numArgs, body };
    }
    i = bodyArg.endIndex;
    while (i < source.length && /[ \t]/.test(source[i]!)) i++;
    if (source[i] === "\n") i++;
  }
  return out;
}

const MAX_MACRO_EXPANSION_CHARS = 65_536;

function substituteMacroParams(body: string, args: string[], remainingBudget: number): string | undefined {
  let out = "";
  let i = 0;
  while (i < body.length) {
    if (body[i] === "#" && !isEscaped(body, i) && i + 1 < body.length && body[i + 1]! >= "1" && body[i + 1]! <= "9") {
      const idx = Number(body[i + 1]!) - 1;
      if (idx < args.length) {
        const arg = args[idx]!;
        const needsSpace =
          /\\[A-Za-z]+$/.test(out) && arg.length > 0 && /^[A-Za-z]/.test(arg);
        const addLen = arg.length + (needsSpace ? 1 : 0);
        if (out.length + addLen > remainingBudget) return undefined;
        out += needsSpace ? ` ${arg}` : arg;
        i += 2;
        continue;
      }
    }
    if (out.length + 1 > remainingBudget) return undefined;
    out += body[i]!;
    i++;
  }
  return out;
}

export function expandLatexMacros(source: string, macros: MacroMap): string {
  if (Object.keys(macros).length === 0) return source;
  const maxChars = Math.max(MAX_MACRO_EXPANSION_CHARS, source.length * 4);
  let current = source;
  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    let overflowed = false;
    let next = "";
    let i = 0;
    while (i < current.length) {
      if (current[i] !== "\\") {
        next += current[i];
        i++;
        continue;
      }
      const m = /^\\([A-Za-z]+)(?![A-Za-z])/.exec(current.slice(i));
      if (!m?.[1]) {
        next += current[i];
        i++;
        continue;
      }
      const name = m[1];
      const def = Object.hasOwn(macros, name) ? macros[name] : undefined;
      if (!def) {
        next += m[0];
        i += m[0].length;
        continue;
      }
      let cursor = i + m[0].length;
      const args: string[] = [];
      let ok = true;
      for (let a = 0; a < def.numArgs; a++) {
        const arg = readBracedArg(current, cursor);
        if (!arg) {
          ok = false;
          break;
        }
        args.push(arg.content);
        cursor = arg.endIndex;
      }
      if (!ok) {
        next += m[0];
        i += m[0].length;
        continue;
      }
      const expanded = substituteMacroParams(def.body, args, maxChars - next.length);
      if (expanded === undefined) {
        overflowed = true;
        break;
      }
      next += expanded;
      i = cursor;
      changed = true;
    }
    if (overflowed) break;
    current = next;
    if (!changed) break;
  }
  return current;
}

/**
 * Inside GFM table rows (`| ... |`), rewrite unescaped `\|` and `|` inside
 * inline `$...$` and `\(...\)` to `\Vert{}` and `\vert{}` so Marked does not
 * split table cells on absolute values or norms.
 */
export function protectTableMathPipes(markdown: string): string {
  return markdown
    .split("\n")
    .map((line) => {
      if (!line.includes("|") || (!line.includes("$") && !line.includes("\\("))) {
        return line;
      }
      return rewriteInlineMathInLine(line, (tex, open, close) => {
        let safe = "";
        for (let i = 0; i < tex.length; i++) {
          if (tex[i] === "\\" && tex[i + 1] === "|") {
            safe += "\\Vert{}";
            i++;
          } else if (tex[i] === "|" && !isEscaped(tex, i)) {
            safe += "\\vert{}";
          } else {
            safe += tex[i];
          }
        }
        return `${open}${safe}${close}`;
      });
    })
    .join("\n");
}

function rewriteInlineMathInLine(
  line: string,
  replacer: (tex: string, open: string, close: string) => string,
): string {
  let out = "";
  let i = 0;
  while (i < line.length) {
    if (line.startsWith("\\(", i) && !isEscaped(line, i)) {
      const close = findUnescaped(line, "\\)", i + 2);
      if (close > i + 2) {
        out += replacer(line.slice(i + 2, close), "\\(", "\\)");
        i = close + 2;
        continue;
      }
    }
    if (
      line[i] === "$" &&
      line[i + 1] !== "$" &&
      !isEscaped(line, i)
    ) {
      const close = findSingleDollarClose(line, i + 1);
      if (close > i + 1) {
        const inner = line.slice(i + 1, close);
        if (looksLikeInlineMath(inner)) {
          out += replacer(inner, "$", "$");
          i = close + 1;
          continue;
        }
      }
    }
    out += line[i];
    i++;
  }
  return out;
}

function findUnescaped(source: string, needle: string, start: number): number {
  let idx = source.indexOf(needle, start);
  while (idx >= 0 && isEscaped(source, idx)) {
    idx = source.indexOf(needle, idx + needle.length);
  }
  return idx;
}

function findSingleDollarClose(line: string, start: number): number {
  for (let i = start; i < line.length; i++) {
    if (line[i] === "$" && line[i + 1] !== "$" && !isEscaped(line, i)) {
      return i;
    }
  }
  return -1;
}

export function looksLikeInlineMath(content: string): boolean {
  const trimmed = content.trim();
  if (!trimmed || trimmed.includes("\n")) return false;
  // Reject currency ranges like "$100 and $200"
  if (/^\d+(?:[.,]\d+)?\s+[a-zA-Z]{2,}/.test(trimmed)) return false;
  if (/\\[A-Za-z]+|[_^=+*/<>|±≤≥≠≈∈∉⊂⊆∪∩→⇒⇔∞∫∑∏√∂∇]/.test(trimmed)) {
    return true;
  }
  // Single math variable or short algebraic expression like $x$, $n$, $f(x)$
  if (/^[A-Za-z](?:\([A-Za-z0-9_,\s+-]+\))?$/.test(trimmed)) {
    return true;
  }
  return false;
}

/**
 * Promote bare \begin{align|equation|gather|matrix|cases...}...\end{...}
 * blocks (outside $$...$$ and \[...\]) into $$...$$ display blocks.
 */
export function promoteStandaloneEnvironments(markdown: string): string {
  const envPattern =
    /(^|\n)([ \t]*)\\begin\{([A-Za-z]+\*?)\}([\s\S]*?)\\end\{\3\}[ \t]*(?=\n|$)/g;
  return markdown.replace(
    envPattern,
    (full, leadingNewline: string, indent: string, envName: string, body: string, offset: number, whole: string) => {
      if (!STANDALONE_DISPLAY_ENVS.has(envName)) return full;
      // Check if already inside $$...$$ or \[...\]
      const before = whole.slice(0, offset);
      const openDollars = (before.match(/(?<!\\)\$\$/g) ?? []).length;
      if (openDollars % 2 === 1) return full;
      const lastOpenBracket = before.lastIndexOf("\\[");
      const lastCloseBracket = before.lastIndexOf("\\]");
      if (lastOpenBracket > lastCloseBracket) return full;
      return `${leadingNewline}${indent}$$\n${indent}\\begin{${envName}}${body}\\end{${envName}}\n${indent}$$`;
    },
  );
}

function mapAlphabet(text: string, table: Record<string, string>): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    if (text[i] === "\\") {
      const m = /^\\(?:[A-Za-z]+|.)/.exec(text.slice(i));
      if (m) {
        out += m[0];
        i += m[0].length;
        continue;
      }
    }
    const ch = text[i]!;
    out += Object.hasOwn(table, ch) ? table[ch]! : ch;
    i++;
  }
  return out;
}

/**
 * Normalize a LaTeX expression so Pi's built-in `renderLatex()` succeeds on
 * extended commands, alphabets, arrows, annotations, and aligned environments.
 */
export function normalizeLatexForPi(
  rawLatex: string,
  options: { display: boolean; macros?: MacroMap } = { display: false },
): string {
  const macros: MacroMap = { ...(options.macros ?? {}) };
  let tex = extractLatexMacros(rawLatex, macros);
  tex = expandLatexMacros(tex, macros);

  // Extract trailing \tag{...} or \tag*{...}
  let tagSuffix = "";
  tex = tex.replace(/\\tag\*?\{([^{}]*)\}/g, (_m, tagContent: string) => {
    tagSuffix = `   (${tagContent.trim()})`;
    return "";
  });

  // Replace \mathcal, \mathscr, \mathbb, \mathfrak
  tex = replaceCommandWithOneArg(tex, ["mathcal", "mathscr"], (inner) =>
    mapAlphabet(inner, SCRIPT_MAP),
  );
  tex = replaceCommandWithOneArg(tex, ["mathbb", "mathbbm"], (inner) =>
    mapAlphabet(inner, BLACKBOARD_MAP),
  );
  tex = replaceCommandWithOneArg(tex, ["mathfrak", "textfrak"], (inner) =>
    mapAlphabet(inner, FRAKTUR_MAP),
  );

  // Replace \textcolor{color}{content} -> content
  tex = replaceTextcolor(tex);

  // Drop \color{...}, \pagecolor{...}, \label{...}, \vspace{...}
  tex = replaceCommandWithOneArg(tex, ["color", "pagecolor", "label", "vspace", "hspace"], (inner, cmd) =>
    cmd === "hspace" ? " " : "",
  );

  // \eqref{x} -> (x), \ref{x} -> (x)
  tex = replaceCommandWithOneArg(tex, ["eqref", "ref"], (inner) => `(${inner.trim()})`);

  // \cancel, \bcancel, \xcancel, \sout -> combining stroke overlay
  tex = replaceCommandWithOneArg(tex, ["cancel", "bcancel", "xcancel", "sout"], (inner) => {
    const rendered = renderLatex(inner.trim()) ?? inner.trim();
    return Array.from(rendered, (ch) => (ch === " " ? ch : `${ch}\u0336`)).join("");
  });

  // \phantom, \hphantom, \vphantom
  tex = replaceCommandWithOneArg(tex, ["phantom", "hphantom", "vphantom"], (inner, cmd) => {
    if (cmd === "vphantom") return "";
    const rendered = renderLatex(inner.trim()) ?? inner.trim();
    return PROTECTED_SPACE.repeat(Math.max(1, visibleWidth(rendered)));
  });

  // Unwrap \mathrel, \mathbin, \mathop, \mathord, \mathopen, \mathclose, \mathpunct, \mathinner
  tex = replaceCommandWithOneArg(tex, Array.from(UNWRAP_ONE_ARG_COMMANDS), (inner) => `{${inner}}`);

  // Extensible arrows: \xrightarrow[sub]{sup}
  tex = replaceExtensibleArrows(tex);

  // \overbrace{x}^{y} and \underbrace{x}_{y}
  tex = replaceOverUnderBraces(tex);

  // \substack{a \\ b} -> a, b (prevents raw newline inside operator limits)
  tex = replaceCommandWithOneArg(tex, ["substack"], (inner) =>
    inner
      .split(/\\\\/)
      .map((part) => part.trim())
      .filter(Boolean)
      .join(", "),
  );

  // Greek and special subscripts/superscripts that Pi's table misses
  tex = tex
    .replace(/_\{\\beta\}|_\\beta(?![A-Za-z])/g, "ᵦ")
    .replace(/_\{\\gamma\}|_\\gamma(?![A-Za-z])/g, "ᵧ")
    .replace(/_\{\\rho\}|_\\rho(?![A-Za-z])/g, "ᵨ")
    .replace(/_\{\\phi\}|_\\phi(?![A-Za-z])|_\{\\varphi\}|_\\varphi(?![A-Za-z])/g, "ᵩ")
    .replace(/_\{\\chi\}|_\\chi(?![A-Za-z])/g, "ᵪ")
    .replace(/\^\{\\top\}|\^\\top(?![A-Za-z])|\^\{T\}|\^T(?![A-Za-z])/g, "ᵀ")
    .replace(/\^\{H\}|\^H(?![A-Za-z])/g, "ᴴ")
    .replace(/\^\{\\prime\}|\^\\prime(?![A-Za-z])/g, "′")
    .replace(/\^\{\\dagger\}|\^\\dagger(?![A-Za-z])/g, "†")
    .replace(/\^\{\\ast\}|\^\\ast(?![A-Za-z])|\^\{\*\}|\^\*/g, "∗");

  // Extra symbols not in Pi's built-in SYMBOLS
  tex = tex.replace(/\\([A-Za-z]+)(?![A-Za-z])/g, (full, cmd: string) => {
    if (IGNORED_ZERO_ARG_COMMANDS.has(cmd)) return "";
    if (cmd === "iid") return "\\overset{\\mathrm{i.i.d.}}{\\sim}";
    return Object.hasOwn(EXTRA_SYMBOLS, cmd) ? EXTRA_SYMBOLS[cmd]! : full;
  });

  // Clean up \kern, \mkern, \mskip, \hskip dimension arguments
  tex = tex.replace(/\\(?:kern|mkern|mskip|hskip)\s*[-+]?\d*(?:\.\d+)?\s*(?:em|ex|pt|mu|mm|cm|bp|dd|pc|sp)/g, " ");

  // Align & columns in \begin{align|align*|aligned} for 2D text mode
  if (options.display) {
    tex = alignDisplayEnvironmentColumns(tex);
  }

  return `${tex.trim()}${tagSuffix}`;
}

function replaceCommandWithOneArg(
  source: string,
  commands: string[],
  transform: (inner: string, command: string) => string,
): string {
  const cmdSet = new Set(commands);
  let current = source;
  for (let pass = 0; pass < 3; pass++) {
    let changed = false;
    let out = "";
    let i = 0;
    while (i < current.length) {
      if (current[i] !== "\\") {
        out += current[i];
        i++;
        continue;
      }
      const m = /^\\([A-Za-z]+)\*?(?![A-Za-z])/.exec(current.slice(i));
      if (!m?.[1] || !cmdSet.has(m[1])) {
        out += current[i];
        i++;
        continue;
      }
      const arg = readBracedArg(current, i + m[0].length);
      if (!arg) {
        out += m[0];
        i += m[0].length;
        continue;
      }
      out += transform(arg.content, m[1]);
      i = arg.endIndex;
      changed = true;
    }
    current = out;
    if (!changed) break;
  }
  return current;
}

function replaceTextcolor(source: string): string {
  let out = "";
  let i = 0;
  while (i < source.length) {
    const m = /^\\textcolor(?![A-Za-z])/.exec(source.slice(i));
    if (!m) {
      out += source[i];
      i++;
      continue;
    }
    const colorArg = readBracedArg(source, i + m[0].length);
    if (!colorArg) {
      out += m[0];
      i += m[0].length;
      continue;
    }
    const textArg = readBracedArg(source, colorArg.endIndex);
    if (!textArg) {
      out += m[0];
      i += m[0].length;
      continue;
    }
    out += textArg.content;
    i = textArg.endIndex;
  }
  return out;
}

function replaceExtensibleArrows(source: string): string {
  let out = "";
  let i = 0;
  while (i < source.length) {
    if (source[i] !== "\\") {
      out += source[i];
      i++;
      continue;
    }
    const m = /^\\([A-Za-z]+)(?![A-Za-z])/.exec(source.slice(i));
    const baseArrow = m?.[1] && Object.hasOwn(EXTENSIBLE_ARROWS, m[1]) ? EXTENSIBLE_ARROWS[m[1]] : undefined;
    if (!m || !baseArrow) {
      out += source[i];
      i++;
      continue;
    }
    let cursor = i + m[0].length;
    const subOpt = readBracketArg(source, cursor);
    if (subOpt) cursor = subOpt.endIndex;
    const supArg = readBracedArg(source, cursor);
    if (!supArg) {
      out += baseArrow;
      i = cursor;
      continue;
    }
    cursor = supArg.endIndex;
    let replacement = baseArrow;
    if (subOpt?.content.trim()) {
      replacement = `\\underset{${subOpt.content.trim()}}{${replacement}}`;
    }
    if (supArg.content.trim()) {
      replacement = `\\overset{${supArg.content.trim()}}{${replacement}}`;
    }
    out += ` ${replacement} `;
    i = cursor;
  }
  return out;
}

function replaceOverUnderBraces(source: string): string {
  let out = "";
  let i = 0;
  while (i < source.length) {
    const m = /^\\(overbrace|underbrace)(?![A-Za-z])/.exec(source.slice(i));
    if (!m?.[1]) {
      out += source[i];
      i++;
      continue;
    }
    const kind = m[1];
    const bodyArg = readBracedArg(source, i + m[0].length);
    if (!bodyArg) {
      out += m[0];
      i += m[0].length;
      continue;
    }
    let cursor = bodyArg.endIndex;
    while (cursor < source.length && /[ \t]/.test(source[cursor]!)) cursor++;
    const scriptChar = kind === "overbrace" ? "^" : "_";
    if (source[cursor] === scriptChar) {
      const labelArg = readBracedArg(source, cursor + 1);
      if (labelArg) {
        const wrapper = kind === "overbrace" ? "\\overset" : "\\underset";
        out += `${wrapper}{${labelArg.content}}{(${bodyArg.content})}`;
        i = labelArg.endIndex;
        continue;
      }
    }
    out += `(${bodyArg.content})`;
    i = cursor;
  }
  return out;
}

function alignDisplayEnvironmentColumns(source: string): string {
  const envRe = /^\\begin\{(align\*?|aligned)\}([\s\S]*?)\\end\{\1\}$/;
  const m = envRe.exec(source.trim());
  if (!m?.[1] || m[2] === undefined) return source;
  const envName = m[1];
  const body = m[2];
  const rawRows = body
    .split(/\\\\(?:\[[^\]\n]*\])?/)
    .map((r) => r.trim())
    .filter(Boolean);
  if (rawRows.length <= 1 || !rawRows.some((r) => r.includes("&"))) {
    return source;
  }

  const parsedRows = rawRows.map((row) => {
    const idx = row.indexOf("&");
    if (idx < 0) return { lhs: row.trim(), rhs: undefined, width: 0 };
    const lhs = row.slice(0, idx).trim();
    const rhs = row.slice(idx + 1).trim();
    const renderedLhs = renderLatex(lhs, { display: false }) ?? lhs;
    return { lhs, rhs, width: visibleWidth(renderedLhs) };
  });

  const maxLhsWidth = Math.max(0, ...parsedRows.map((r) => (r.rhs !== undefined ? r.width : 0)));
  if (maxLhsWidth === 0) return source;

  const alignedRows = parsedRows.map((r) => {
    if (r.rhs === undefined) return r.lhs;
    const pad = Math.max(0, maxLhsWidth - r.width);
    return `${PROTECTED_SPACE.repeat(pad)}${r.lhs} & ${r.rhs}`;
  });

  return `\\begin{${envName}}\n${alignedRows.join(" \\\\\n")}\n\\end{${envName}}`;
}
