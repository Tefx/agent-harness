// Run: PI_PACKAGE_ROOT=/path/to/@earendil-works/pi-coding-agent node --test tests/harnesses/latex_render.test.mjs
// Tests pi/extensions/latex-render across text normalization, GFM table protection,
// aligned environments, MathJax+Resvg Kitty/iTerm2 block & inline images, and lifecycle cleanup.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = process.env.PI_PACKAGE_ROOT;
if (!root) throw new Error("Set PI_PACKAGE_ROOT to the installed Pi package directory.");
const require = createRequire(resolve(root, "package.json"));
const { createJiti } = require("jiti");
const jiti = createJiti(import.meta.url, {
  alias: {
    typebox: require.resolve("typebox"),
    "@earendil-works/pi-coding-agent": resolve(root, "dist/index.js"),
    "@earendil-works/pi-tui": require.resolve("@earendil-works/pi-tui"),
  },
});

const piCodingAgent = await jiti.import("@earendil-works/pi-coding-agent");
const piTui = await jiti.import("@earendil-works/pi-tui");
const {
  AssistantMessageComponent,
  UserMessageComponent,
  getMarkdownTheme,
  initTheme,
} = piCodingAgent;
const {
  Markdown,
  setCapabilities,
  stripTerminalSequences,
  visibleWidth,
} = piTui;

initTheme("dark");

const {
  default: latexRenderExtension,
  LatexRenderController,
} = await jiti.import(fileURLToPath(new URL("../../pi/extensions/latex-render/index.ts", import.meta.url)));
const { isImageEngineAvailable } = await jiti.import(
  fileURLToPath(new URL("../../pi/extensions/latex-render/image-renderer.ts", import.meta.url)),
);

function setupExtension() {
  const events = new Map();
  const commands = new Map();
  const transformers = [];
  const notifications = [];
  const ctx = {
    mode: "tui",
    hasUI: true,
    ui: {
      theme: {
        appearance: "dark",
        colors: { text: { type: "rgb", r: 230, g: 237, b: 243 } },
      },
      notify: (msg, level) => notifications.push({ msg, level }),
    },
  };

  latexRenderExtension({
    on: (name, handler) => events.set(name, handler),
    registerCommand: (name, def) => commands.set(name, def),
    registerMarkdownTransformer: (fn) => transformers.push(fn),
  });
  events.get("session_start")?.({}, ctx);
  return { events, commands, transformers, notifications, ctx };
}

test("normalizes unsupported LaTeX commands, alphabets, macros, and aligned blocks in text mode", async () => {
  setCapabilities({ images: null, trueColor: true, hyperlinks: true });
  const ext = setupExtension();
  try {
    await ext.commands.get("latex").handler("text", ext.ctx);

    const message = {
      role: "assistant",
      stopReason: "stop",
      content: [
        {
          type: "text",
          text: [
            "\\newcommand{\\R}{\\mathbb{R}}",
            "Inline calligraphic $\\mathcal{L}(\\theta)$ over $x \\in \\R^d$ with arrow $A \\xrightarrow[g]{f} B$.",
            "",
            "Styled inline: $\\textcolor{red}{x^2} + \\cancel{y^2} = z^2 \\tag{1}$ and transpose $A^\\top x_\\beta$.",
            "",
            "\\begin{aligned}",
            "\\mathcal{L}(\\theta) &= x^2 + 2x + 1 \\\\",
            "&= (x + 1)^2",
            "\\end{aligned}",
          ].join("\n"),
        },
      ],
    };

    const comp = new AssistantMessageComponent(
      message,
      false,
      getMarkdownTheme(),
      "Thinking...",
      1,
      ext.transformers,
    );
    const plain = comp
      .render(80)
      .map((l) => stripTerminalSequences(l))
      .join("\n");

    // 1. \mathcal{L} -> ℒ, \R -> \mathbb{R} -> ℝ, \xrightarrow -> overset/underset arrow
    assert.match(plain, /ℒ\(θ\)/);
    assert.match(plain, /x ∈ ℝᵈ/);
    assert.match(plain, /A\s+→/);
    // 2. \textcolor, \cancel, \tag, \top, \beta all render without falling back to raw LaTeX
    assert.doesNotMatch(plain, /\\textcolor|\\cancel|\\tag|\\mathcal/);
    assert.match(plain, /\(1\)/);
    assert.match(plain, /Aᵀ/);
    assert.match(plain, /xᵦ/);
    // 3. Standalone \begin{aligned} was promoted and '=' signs aligned
    const lines = plain.split("\n");
    const row1 = lines.find((l) => l.includes("ℒ(θ) = x² + 2x + 1"));
    const row2 = lines.find((l) => l.includes("= (x + 1)²"));
    assert.ok(row1 && row2, `Missing aligned rows in:\n${plain}`);
    assert.equal(row1.indexOf("="), row2.indexOf("="), "Aligned '=' columns must match");
  } finally {
    ext.events.get("session_shutdown")?.({ reason: "test" });
  }
});

test("protects GFM table cells containing |x| and ||x|| norms and leaves code blocks untouched", async () => {
  setCapabilities({ images: null, trueColor: true, hyperlinks: true });
  const ext = setupExtension();
  try {
    const mdSource = [
      "| Metric | Formula |",
      "| --- | --- |",
      "| L1 | $|x - y| \\le \\varepsilon$ |",
      "| L2 | $\\|A\\theta - b\\|_2^2$ |",
      "",
      "Inline code `$\\mathcal{L}(x)$` and fenced code:",
      "```tex",
      "$$\\frac{1}{2} + |x|$$",
      "```",
    ].join("\n");

    const message = {
      role: "assistant",
      stopReason: "stop",
      content: [{ type: "text", text: mdSource }],
    };
    const comp = new AssistantMessageComponent(
      message,
      false,
      getMarkdownTheme(),
      "Thinking...",
      1,
      ext.transformers,
    );
    const plain = comp
      .render(80)
      .map((l) => stripTerminalSequences(l))
      .join("\n");

    // Table rows must stay 2-column rows with rendered |x - y| ≤ ε and ‖Aθ - b‖₂²
    assert.match(plain, /│ L1\s+│ \|x - y\| ≤ ε\s+│/);
    assert.match(plain, /│ L2\s+│ ‖Aθ - b‖₂²\s+│/);
    // Code spans and fenced blocks must keep literal LaTeX
    assert.match(plain, /\$\\mathcal\{L\}\(x\)\$/);
    assert.match(plain, /\$\$\\frac\{1\}\{2\} \+ \|x\|\$\$/);
  } finally {
    ext.events.get("session_shutdown")?.({ reason: "test" });
  }
});

test("renders <br> and <br/> tags inside Markdown table cells as multi-line breaks while preserving `<br>` code spans", async () => {
  setCapabilities({ images: null, trueColor: true, hyperlinks: true });
  const ext = setupExtension();
  try {
    const mdSource = [
      "| Column | Content |",
      "| --- | --- |",
      "| Literal `<br>` | First line<br>**Second line**<br/>Third line |",
    ].join("\n");

    const message = {
      role: "assistant",
      stopReason: "stop",
      content: [{ type: "text", text: mdSource }],
    };
    const comp = new AssistantMessageComponent(
      message,
      false,
      getMarkdownTheme(),
      "Thinking...",
      1,
      ext.transformers,
    );
    const plain = comp
      .render(80)
      .map((l) => stripTerminalSequences(l))
      .join("\n");

    assert.match(plain, /Literal <br>/);
    assert.doesNotMatch(plain, /First line<br>/);
    assert.match(plain, /│ Literal <br>\s+│ First line\s+│/);
    assert.match(plain, /│\s+│ Second line\s+│/);
    assert.match(plain, /│\s+│ Third line\s+│/);
  } finally {
    ext.events.get("session_shutdown")?.({ reason: "test" });
  }
});

test("renders display math as Kitty images in hybrid mode and inline virtual images in image mode", async (t) => {
  if (!isImageEngineAvailable()) {
    t.skip("MathJax + Resvg runtime dependencies not present");
    return;
  }

  const prevTerm = process.env.TERM_PROGRAM;
  process.env.TERM_PROGRAM = "ghostty";
  setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true });
  const ext = setupExtension();

  try {
    await ext.commands.get("latex").handler("hybrid", ext.ctx);

    const message = {
      role: "assistant",
      stopReason: "stop",
      content: [
        {
          type: "text",
          text: [
            "Inline $\\alpha^2 + \\beta^2 = \\gamma^2$ stays selectable Unicode in hybrid mode.",
            "",
            "$$",
            "\\int_{-\\infty}^{\\infty} e^{-x^2}\\,dx = \\sqrt{\\pi}, \\quad \\text{损失函数}",
            "$$",
          ].join("\n"),
        },
      ],
    };

    const comp = new AssistantMessageComponent(
      message,
      false,
      getMarkdownTheme(),
      "Thinking...",
      1,
      ext.transformers,
    );
    const lines = comp.render(80);
    const joined = lines.join("\n");

    // 1. Inline math is selectable Unicode in hybrid mode
    assert.match(stripTerminalSequences(joined), /α² \+ β² = γ²/);
    // 2. Display math emitted a native Kitty graphics sequence (\x1b_G...a=T,f=100...)
    const imageLineIdx = lines.findIndex((l) => l.includes("\x1b_G"));
    assert.ok(imageLineIdx >= 0, "Expected Kitty image sequence for display formula");
    // Continuation rows after multi-row Kitty image must be empty strings "" for ScrollView cropping
    assert.equal(lines[imageLineIdx + 1], "");

    // 3. Switch to full image mode: inline math becomes 1-row Kitty virtual placement (U=1 + U+10EEEE)
    await ext.commands.get("latex").handler("image", ext.ctx);
    const compInlineImg = new AssistantMessageComponent(
      message,
      false,
      getMarkdownTheme(),
      "Thinking...",
      1,
      ext.transformers,
    );
    const imgLines = compInlineImg.render(80);
    const inlineImgLine = imgLines.find((l) => l.includes(String.fromCodePoint(0x10eeee)));
    assert.ok(inlineImgLine, "Expected U+10EEEE Kitty virtual placeholder for inline math in image mode");
    assert.ok(inlineImgLine.includes("U=1"), "Expected virtual placement flag U=1");

    // 4. Plain Markdown without options.transform (like StickyReaderPanel) and UserMessageComponent
    // must receive text-only normalized output without raw markers or Kitty sequences.
    const stickyMd = new Markdown("$$\\mathcal{L}(\\theta) = \\frac{1}{2}$$", 0, 0, getMarkdownTheme());
    const stickyRendered = stickyMd.render(60).join("\n");
    assert.doesNotMatch(stickyRendered, /\x1b_G|@@PI_LATEX_BLOCK/);
    assert.match(stripTerminalSequences(stickyRendered), /ℒ\(θ\)/);

    const userComp = new UserMessageComponent(
      "$$\\mathcal{F}(x) = x^2$$",
      getMarkdownTheme(),
      1,
      ext.transformers,
    );
    const userRendered = userComp.render(60).join("\n");
    assert.doesNotMatch(userRendered, /\x1b_G|@@PI_LATEX_BLOCK/);
    assert.match(stripTerminalSequences(userRendered), /ℱ\(x\) = x²/);
  } finally {
    process.env.TERM_PROGRAM = prevTerm;
    ext.events.get("session_shutdown")?.({ reason: "test" });
  }
});
