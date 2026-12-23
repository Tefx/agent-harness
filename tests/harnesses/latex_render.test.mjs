// Run: uv run pytest tests/test_latex_render_extension.py.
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
      "Double-backtick literal `` `$\\mathcal{L}(x)$` ``, shell `echo \"$HOME\" \"$PATH\"`, regex `/\\$\\\\mathcal\\{L\\}/`, and fenced code:",
      "```tex",
      "$$\\frac{1}{2} + |x|$$",
      "```",
      "",
      "Accidental single-backtick math `$\\forall x \\in \\mathcal{X}_{\\text{valid}}$`, brackets `$[\\mathcal{F}_0]_{\\text{code}}$`, and quoted prose `1-ULP / $C^1$ neighborhood $x = x_c(1 \\pm \\epsilon)$`.",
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
      .render(140)
      .map((l) => stripTerminalSequences(l))
      .join("\n");

    // Table rows must stay 2-column rows with rendered |x - y| ≤ ε and ‖Aθ - b‖₂²
    assert.match(plain, /│ L1\s+│ \|x - y\| ≤ ε\s+│/);
    assert.match(plain, /│ L2\s+│ ‖Aθ - b‖₂²\s+│/);
    // Double-backtick inline spans, shell/regex code, and fenced blocks must keep literal source
    assert.match(plain, /\$\\mathcal\{L\}\(x\)\$/);
    assert.match(plain, /echo "\$HOME" "\$PATH"/);
    assert.match(plain, /\/\\\$\\\\mathcal\\\{L\\\}\//);
    assert.match(plain, /\$\$\\frac\{1\}\{2\} \+ \|x\|\$\$/);
    // Single-backtick math & bracketed Unicode math must render cleanly without losing `[` / `]`
    assert.match(plain, /∀ x ∈ 𝒳_valid/);
    assert.match(plain, /\[ℱ₀\]_code/);
    assert.match(plain, /C¹ neighborhood x = x_c\(1 ± ϵ\)/);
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

test("reports fallback warning and renders Unicode text when optional image dependencies are absent", async (t) => {
  if (process.env.PI_LATEX_RENDER_EXPECT_NO_IMAGE_ENGINE !== "1") {
    t.skip("Missing-dependency lane runs under PI_LATEX_RENDER_EXPECT_NO_IMAGE_ENGINE=1");
    return;
  }
  assert.equal(isImageEngineAvailable(), false, "Expected image engine to be unavailable in isolated missing-deps lane");

  const prevTerm = process.env.TERM_PROGRAM;
  process.env.TERM_PROGRAM = "rex";
  setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true });
  const ext = setupExtension();

  try {
    await ext.commands.get("latex").handler("image", ext.ctx);
    const notice = ext.notifications.at(-1);
    assert.ok(notice, "Expected notification from /latex image");
    assert.equal(notice.level, "warning");
    assert.match(notice.msg, /falling back to text rendering/i);

    const message = {
      role: "assistant",
      stopReason: "stop",
      content: [{ type: "text", text: "Inline $\\alpha + \\beta$ and display:\n\n$$\\mathcal{L}(\\theta) = x^2$$" }],
    };
    const comp = new AssistantMessageComponent(
      message,
      false,
      getMarkdownTheme(),
      "Thinking...",
      1,
      ext.transformers,
    );
    const rendered = comp.render(80).join("\n");
    assert.doesNotMatch(rendered, /\x1b_G/);
    assert.match(stripTerminalSequences(rendered), /α \+ β/);
    assert.match(stripTerminalSequences(rendered), /ℒ\(θ\)/);
  } finally {
    if (prevTerm === undefined) delete process.env.TERM_PROGRAM;
    else process.env.TERM_PROGRAM = prevTerm;
    ext.events.get("session_shutdown")?.({ reason: "test" });
  }
});

test("renders display math as Kitty images in hybrid mode and inline virtual images in image mode", async (t) => {
  if (process.env.PI_LATEX_RENDER_EXPECT_NO_IMAGE_ENGINE === "1") {
    t.skip("Image rendering test skipped in missing-dependency fallback lane");
    return;
  }
  if (!isImageEngineAvailable()) {
    if (process.env.PI_LATEX_RENDER_REQUIRE_IMAGE_ENGINE === "1") {
      assert.fail("Expected MathJax and Resvg image dependencies to be loadable when PI_LATEX_RENDER_REQUIRE_IMAGE_ENGINE=1");
    }
    t.skip("Optional mathjax-full / @resvg/resvg-js dependencies are not installed");
    return;
  }

  const prevTerm = process.env.TERM_PROGRAM;
  process.env.TERM_PROGRAM = "rex";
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
            "Degraded inline `$\\forall x \\in \\mathcal{X}_{\\text{valid}}$` and $\\frac{\\partial T}{\\partial i} = 0$ upgrade to 1-row Kitty images in Rex hybrid mode.",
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
    const lines = comp.render(100);
    const joined = lines.join("\n");

    // 1. Clean inline math stays selectable Unicode in hybrid mode
    assert.match(stripTerminalSequences(joined), /α² \+ β² = γ²/);
    // 2. Degraded inline math (raw `_` / `\frac`) auto-upgrades to 1-row Kitty virtual placement in Rex hybrid mode
    const degradedLine = lines.find((l) => l.includes("Degraded inline"));
    assert.ok(degradedLine, "Expected degraded inline line");
    assert.ok(degradedLine.includes("U=1"), "Expected virtual placement U=1 for degraded inline math in Rex hybrid mode");
    assert.ok(
      degradedLine.includes(String.fromCodePoint(0x10eeee)),
      "Expected U+10EEEE virtual placeholder for degraded inline math in Rex hybrid mode",
    );
    assert.doesNotMatch(stripTerminalSequences(degradedLine), /\\forall|\\frac|𝒳_valid/);
    // 3. Display math emitted a native Kitty graphics sequence (\x1b_G...a=T,f=100...)
    const displayImageIdx = lines.findIndex((l) => l.includes("\x1b_G") && !l.includes("U=1"));
    assert.ok(displayImageIdx >= 0, "Expected Kitty image sequence for display formula");
    // Continuation rows after multi-row Kitty image must be empty strings "" for ScrollView cropping
    assert.equal(lines[displayImageIdx + 1], "");

    // 4. Switch to full image mode: even simple inline math becomes 1-row Kitty virtual placement
    await ext.commands.get("latex").handler("image", ext.ctx);
    const compInlineImg = new AssistantMessageComponent(
      message,
      false,
      getMarkdownTheme(),
      "Thinking...",
      1,
      ext.transformers,
    );
    const imgLines = compInlineImg.render(100);
    const simpleImgLine = imgLines.find((l) => l.includes("stays selectable Unicode"));
    assert.ok(simpleImgLine?.includes(String.fromCodePoint(0x10eeee)), "Expected U+10EEEE for simple inline math in image mode");
    assert.ok(simpleImgLine?.includes("U=1"), "Expected virtual placement flag U=1");

    // 5. Plain Markdown without options.transform (like StickyReaderPanel) and UserMessageComponent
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

    // 6. Mode switch on the SAME Markdown instance invalidates both cache layers.
    await ext.commands.get("latex").handler("text", ext.ctx);
    const sameComp = new AssistantMessageComponent(
      message,
      false,
      getMarkdownTheme(),
      "Thinking...",
      1,
      ext.transformers,
    );
    const textLines = sameComp.render(100).join("\n");
    assert.doesNotMatch(textLines, /\x1b_G/);

    await ext.commands.get("latex").handler("hybrid", ext.ctx);
    const hybridLines = sameComp.render(100).join("\n");
    assert.ok(hybridLines.includes("\x1b_G"), "Switching text -> hybrid on same instance must re-render images");

    await ext.commands.get("latex").handler("off", ext.ctx);
    const offLines = sameComp.render(100).join("\n");
    assert.doesNotMatch(offLines, /\x1b_G/);

    // 7. Isolated MathJax state (\def does not leak across replies) and unknown \iid falls back to Unicode.
    await ext.commands.get("latex").handler("image", ext.ctx);
    const defComp = new AssistantMessageComponent(
      { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "$$\\def\\leaked{A}\\leaked$$" }] },
      false,
      getMarkdownTheme(),
      "Thinking...",
      1,
      ext.transformers,
    );
    assert.ok(defComp.render(80).join("\n").includes("\x1b_G"));

    const afterDefComp = new AssistantMessageComponent(
      { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "$$\\leaked$$" }] },
      false,
      getMarkdownTheme(),
      "Thinking...",
      1,
      ext.transformers,
    );
    const afterDefLines = afterDefComp.render(80).join("\n");
    assert.doesNotMatch(afterDefLines, /\x1b_G/, "MathJax \\def state must not leak into subsequent formulas");

    const iidComp = new AssistantMessageComponent(
      { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "$X_i \\iid \\mathcal{N}(0,1)$" }] },
      false,
      getMarkdownTheme(),
      "Thinking...",
      1,
      ext.transformers,
    );
    const iidLines = iidComp.render(80).join("\n");
    assert.doesNotMatch(iidLines, /\x1b_G/, "Unknown \\iid should fall back to Unicode instead of red-glyph image");
    assert.match(stripTerminalSequences(iidLines), /i\.i\.d\.|∼/);
  } finally {
    if (prevTerm === undefined) delete process.env.TERM_PROGRAM;
    else process.env.TERM_PROGRAM = prevTerm;
    ext.events.get("session_shutdown")?.({ reason: "test" });
  }
});

test("preserves literal marker text, indented code blocks, providecommand semantics, and bounds recursive macros", async () => {
  setCapabilities({ images: null, trueColor: true, hyperlinks: true });
  const ext = setupExtension();
  try {
    await ext.commands.get("latex").handler("text", ext.ctx);
    const mdSource = [
      "\\newcommand{\\X}{\\mathbb{R}}",
      "\\providecommand{\\X}{\\mathbb{Z}}",
      "\\newcommand{\\dup}{\\dup\\dup}",
      "Literal marker @@PI_LATEX_BLOCK_1@@ and macro $\\X$ with recursive $\\dup$.",
      "",
      "    indented code: $\\mathcal{L}(\\theta)$ stays verbatim",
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
    const plain = comp.render(100).map((l) => stripTerminalSequences(l)).join("\n");
    assert.match(plain, /@@PI_LATEX_BLOCK_1@@/);
    assert.match(plain, /macro ℝ/);
    assert.doesNotMatch(plain, /macro ℤ/);
    assert.match(plain, /indented code: \$\\mathcal\{L\}\(\\theta\)\$ stays verbatim/);

    // Own-key macro lookup (\constructor), single-pass token boundaries (\dd{x}, #2 inside #1),
    // escaped \#1 inside macro body, alphabet commands (\mathbb{R\setminus Q}), and titled Markdown link URL preservation.
    const edgeMd = [
      "\\newcommand{\\dd}[1]{\\partial#1}",
      "\\newcommand{\\pair}[2]{#1+#2}",
      "\\newcommand{\\lit}[1]{\\text{\\#1}+#1}",
      "Safe $\\constructor$, derivative $\\dd{x}$, pair $\\pair{\\text{\\#2}}{y}$, lit $\\lit{z}$, set $\\mathbb{R\\setminus Q}$, [doc](https://example.com/$x$/$$y$$), and [titled](https://example.com/$a$ \"desc\").",
    ].join("\n");
    const edgeComp = new AssistantMessageComponent(
      { role: "assistant", stopReason: "stop", content: [{ type: "text", text: edgeMd }] },
      false,
      getMarkdownTheme(),
      "Thinking...",
      1,
      ext.transformers,
    );
    const edgeRaw = edgeComp.render(140).join("\n");
    const edgePlain = stripTerminalSequences(edgeRaw);
    assert.match(edgePlain, /∂\s*x/);
    assert.doesNotMatch(edgePlain, /\\partialx/);
    assert.match(edgePlain, /#2\+y/);
    assert.match(edgePlain, /#1\+z/);
    assert.match(edgePlain, /ℝ.*ℚ/);
    assert.ok(edgeRaw.includes("https://example.com/$x$/$$y$$"), "Markdown link destination must remain intact");
    assert.ok(edgeRaw.includes("https://example.com/$a$"), "Titled Markdown link destination must remain intact");
  } finally {
    ext.events.get("session_shutdown")?.({ reason: "test" });
  }
});
