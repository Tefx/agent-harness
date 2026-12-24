// Run: PI_PACKAGE_ROOT=/path/to/@earendil-works/pi-coding-agent node --test tests/harnesses/extension_system_prompt.test.mjs
// Architecture guard: in Pi 1.11+, returning { systemPrompt } from before_agent_start activates
// _installAgentForcedPromptProjection(), which drops structured sections (including larva_persona).
// Every extension under pi/extensions/ must write event.systemPromptOptions.sections instead.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const sdk = process.env.PI_PACKAGE_ROOT;
if (!sdk) throw new Error("Set PI_PACKAGE_ROOT to the installed Pi package directory.");
const require = createRequire(resolve(sdk, "package.json"));
const { createJiti } = require("jiti");
const jiti = createJiti(import.meta.url, {
  alias: {
    typebox: require.resolve("typebox"),
    "@earendil-works/pi-coding-agent": resolve(sdk, "dist/index.js"),
    "@earendil-works/pi-tui": require.resolve("@earendil-works/pi-tui"),
    "@earendil-works/pi-ai": resolve(sdk, "dist/core/extensions/pi-ai-extension-view.js"),
    "@earendil-works/pi-ai/providers/all": resolve(sdk, "../pi-ai/dist/providers/all.js"),
  },
});

const extensionsDir = fileURLToPath(new URL("../../pi/extensions", import.meta.url));

function discoverExtensionEntrypoints() {
  const entries = [];
  for (const d of readdirSync(extensionsDir, { withFileTypes: true })) {
    if (d.isFile() && d.name.endsWith(".ts")) {
      entries.push({ name: d.name, path: resolve(extensionsDir, d.name) });
    } else if (d.isDirectory()) {
      const idx = resolve(extensionsDir, d.name, "index.ts");
      entries.push({ name: `${d.name}/index.ts`, path: idx });
    }
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name));
}

test("no extension under pi/extensions/ returns { systemPrompt } when event.systemPromptOptions.sections is available", async () => {
  const entrypoints = discoverExtensionEntrypoints();
  assert.ok(entrypoints.length >= 4, `expected >= 4 extensions, found ${entrypoints.length}`);

  const checkedBeforeStart = [];
  for (const { name, path } of entrypoints) {
    const mod = await jiti.import(path);
    const register = mod.default;
    if (typeof register !== "function") continue;

    const handlers = new Map();
    const api = {
      on(eventName, handler) {
        const list = handlers.get(eventName) ?? [];
        list.push(handler);
        handlers.set(eventName, list);
      },
      registerTool() {},
      registerCommand() {},
      registerShortcut() {},
      registerFlag() {},
      registerMessageRenderer() {},
      registerMarkdownTransformer() {},
      registerProvider() {},
      sendMessage() {},
      appendEntry() {},
      getCommands: () => [],
      getActiveTools: () => [],
      events: {
        emit() {},
        on() {},
      },
    };
    await register(api);

    const beforeStartHandlers = handlers.get("before_agent_start") ?? [];
    if (beforeStartHandlers.length === 0) continue;
    checkedBeforeStart.push(name);

    const scenarios = [
      {
        label: "single-shot + required-skill",
        event: {
          messageType: "user",
          prompt: "[REQUIRES_SKILL: dse-closure] Audit src/app.ts",
          systemPrompt: "BASE_SYSTEM_PROMPT",
          systemPromptOptions: { sections: { larva_persona: "<!-- larva-spec: test@sha256:0 -->" } },
        },
        ctx: {
          mode: "json",
          hasUI: false,
          cwd: process.cwd(),
          getSystemPrompt: () => "BASE_SYSTEM_PROMPT",
          sessionManager: { getBranch: () => [], getSessionId: () => "guard-test-1" },
          ui: { setStatus() {}, notify() {} },
        },
      },
      {
        label: "tui + plain prompt",
        event: {
          messageType: "user",
          prompt: "Explain this function",
          systemPrompt: "BASE_SYSTEM_PROMPT",
          systemPromptOptions: { sections: { larva_persona: "<!-- larva-spec: test@sha256:0 -->" } },
        },
        ctx: {
          mode: "tui",
          hasUI: true,
          cwd: process.cwd(),
          getSystemPrompt: () => "BASE_SYSTEM_PROMPT",
          sessionManager: { getBranch: () => [], getSessionId: () => "guard-test-2" },
          ui: { setStatus() {}, notify() {} },
        },
      },
    ];

    for (const sc of scenarios) {
      for (const fn of beforeStartHandlers) {
        const res = await fn(sc.event, sc.ctx);
        assert.equal(
          Boolean(res && typeof res === "object" && "systemPrompt" in res && res.systemPrompt !== undefined),
          false,
          `${name} returned { systemPrompt } during before_agent_start (${sc.label}), which strips sections.larva_persona in Pi 1.11+`,
        );
        assert.equal(
          sc.event.systemPromptOptions.sections.larva_persona,
          "<!-- larva-spec: test@sha256:0 -->",
          `${name} mutated or removed sections.larva_persona during before_agent_start (${sc.label})`,
        );
      }
    }
  }

  // Confirm we actually exercised the known system-prompt-modifying extensions.
  assert.ok(checkedBeforeStart.includes("reminder.ts"), "expected reminder.ts to hook before_agent_start");
  assert.ok(
    checkedBeforeStart.includes("required-skill-router/index.ts"),
    "expected required-skill-router/index.ts to hook before_agent_start",
  );
});
