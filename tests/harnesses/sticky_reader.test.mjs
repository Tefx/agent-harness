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

test("sticky-reader refreshes content on session_tree and wraps full-width code lines without dropping trailing chars", async () => {
  const handlers = new Map();
  const commands = new Map();
  let panelComponent;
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
        panelComponent = factory(tui, theme, {}, () => {});
        opts?.onHandle?.({ setHidden() {} });
        return new Promise(() => {});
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

  branch = [];
  await handlers.get("session_tree")({}, ctx);
  assert.doesNotMatch(renderPlain(), /TAIL99/);
  assert.match(renderPlain(), /No assistant response yet/);

  await handlers.get("session_shutdown")({}, ctx);
});
