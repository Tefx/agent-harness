// Run: uv run pytest tests/test_extensions_harnesses.py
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
    "@earendil-works/pi-coding-agent": resolve(root, "dist/index.js"),
    "@earendil-works/pi-tui": require.resolve("@earendil-works/pi-tui"),
  },
});

const piCodingAgent = await jiti.import("@earendil-works/pi-coding-agent");
const piTui = await jiti.import("@earendil-works/pi-tui");
piCodingAgent.initTheme("dark");
const { stripTerminalSequences } = piTui;
const stickyReader = (await jiti.import(fileURLToPath(new URL("../../pi/extensions/sticky-reader/index.ts", import.meta.url)))).default;

test("sticky-reader refreshes content on session_tree, closes overlay on off, pins paused scroll, and preserves active stream", async () => {
  const handlers = new Map();
  const commands = new Map();
  let panelComponent;
  let closeCount = 0;
  let branch = [
    { type: "message", message: { role: "assistant", content: [{ type: "text", text: "Branch A reply" }] } },
  ];

  const ctx = {
    mode: "tui",
    sessionManager: { getBranch: () => branch },
    ui: {
      notify() {},
      onTerminalInput: () => () => {},
      custom(factory, opts) {
        const tui = { requestRender() {}, terminal: { rows: 40, columns: 60 } };
        const theme = { fg: (_name, text) => text };
        return new Promise((resolve) => {
          panelComponent = factory(tui, theme, {}, (val) => {
            closeCount++;
            resolve(val);
          });
          opts?.onHandle?.({ setHidden() {} });
        });
      },
    },
  };

  stickyReader({
    on: (name, fn) => handlers.set(name, fn),
    registerCommand: (name, spec) => commands.set(name, spec),
    registerShortcut() {},
  });

  await handlers.get("session_start")({}, ctx);
  await commands.get("sticky-reader").handler("on", ctx);
  assert.ok(panelComponent);

  const renderPlain = (w = 40) => panelComponent.render(w).map((l) => stripTerminalSequences(l)).join("\n");
  assert.match(renderPlain(), /Branch A reply/);

  // Turning off closes/unmounts the overlay cleanly instead of leaving a hidden overlay active.
  await commands.get("sticky-reader").handler("off", ctx);
  assert.equal(closeCount, 1);

  // Mid-stream enable preserves live streamed text instead of rewinding to older branch reply.
  await handlers.get("message_update")({ message: { role: "assistant", content: [{ type: "text", text: "Live stream token" }] } }, ctx);
  await commands.get("sticky-reader").handler("on", ctx);
  assert.match(renderPlain(), /Live stream token/);
  await handlers.get("message_end")({ message: { role: "assistant", content: [{ type: "text", text: "Live stream token" }] } }, ctx);

  // Paused viewport stays anchored at top lines as new lines stream in.
  panelComponent.setFixedHeight(4);
  const initialLines = Array.from({ length: 12 }, (_, i) => `L${i + 1}`).join("\n\n");
  panelComponent.setContent(initialLines, "Stream");
  renderPlain(40);
  panelComponent.jumpTop();
  const beforeAppend = renderPlain(40);
  assert.match(beforeAppend, /L1/);
  assert.match(beforeAppend, /paused/);
  const grownLines = Array.from({ length: 18 }, (_, i) => `L${i + 1}`).join("\n\n");
  panelComponent.setContent(grownLines, "Stream");
  const afterAppend = renderPlain(40);
  assert.match(afterAppend, /L1/);
  assert.match(afterAppend, /paused/);
  panelComponent.jumpBottom();
  panelComponent.setAutoHeight();

  // Switching branches via session_tree updates the panel (and clears when new branch is empty).
  const longCodeToken = "0123456789abcdef0123456789abcdefTAIL99";
  branch = [
    { type: "message", message: { role: "assistant", content: [{ type: "text", text: `\`\`\`txt\n${longCodeToken}\n\`\`\`` }] } },
  ];
  await handlers.get("session_tree")({}, ctx);
  const renderedCode = renderPlain(40);
  assert.doesNotMatch(renderedCode, /Branch A reply/);
  const joinedCode = renderedCode
    .split("\n")
    .filter((line) => line.includes("│ │ "))
    .map((line) => line.replace(/^.*│ │ /, "").replace(/\s*│█?$/, ""))
    .join("");
  assert.ok(joinedCode.includes(longCodeToken), `Full-width code line lost characters: ${joinedCode}`);

  // Four-backtick fenced code block containing literal indented triple-backticks preserves all code lines.
  branch = [
    { type: "message", message: { role: "assistant", content: [{ type: "text", text: "````md\nbefore\n  ```ts\n  const x = 1;\n  ```\nafter\n````" }] } },
  ];
  await handlers.get("session_tree")({}, ctx);
  const nestedFenceRendered = renderPlain(50);
  assert.match(nestedFenceRendered, /```ts/);
  assert.match(nestedFenceRendered, /const x = 1;/);
  assert.match(nestedFenceRendered, /after/);

  // Rapid off -> on toggle before microtask teardown must not clobber the newly attached overlay.
  await commands.get("sticky-reader").handler("off", ctx);
  await commands.get("sticky-reader").handler("on", ctx);
  await new Promise((r) => setTimeout(r, 0));
  const closeBeforeFinalOff = closeCount;
  await commands.get("sticky-reader").handler("off", ctx);
  assert.equal(closeCount, closeBeforeFinalOff + 1);

  branch = [];
  await handlers.get("session_tree")({}, ctx);
  assert.doesNotMatch(renderPlain(), /TAIL99/);
  assert.match(renderPlain(), /No assistant response yet/);

  await handlers.get("session_shutdown")({}, ctx);
});
