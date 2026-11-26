import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const sdk = process.env.PI_PACKAGE_ROOT;
if (!sdk) throw new Error("Set PI_PACKAGE_ROOT to the installed Pi package directory.");
const require = createRequire(resolve(sdk, "package.json"));
const { createJiti } = require("jiti");
const { default: router } = await createJiti(import.meta.url).import(
  fileURLToPath(new URL("../../pi/extensions/required-skill-router/index.ts", import.meta.url)),
);

const skill = "contract-and-simplicity";
const path = `skills/${skill}/SKILL.md`;
const docRead = "mcp__invar__invar_doc_read";
const mutators = ["replace", "insert", "delete"].map((op) => `mcp__invar__invar_doc_${op}`);

test("Invar cannot discharge the skill gate, but native read unlocks the mutators", async () => {
  const handlers = new Map();
  router({ on: (name, handler) => handlers.set(name, handler), registerCommand() {} });
  const context = { sessionManager: { getBranch: () => [
    { type: "message", message: { role: "assistant", content: [
      { type: "toolCall", name: docRead, arguments: { file: path } },
    ] } },
    { type: "message", message: { role: "toolResult", toolName: docRead,
      content: [{ type: "text", text: `name: ${skill}\nBody` }] } },
  ] } };
  const turn = { prompt: `[REQUIRES_SKILL: ${skill}]`, systemPrompt: "fixture" };
  await handlers.get("before_agent_start")(turn, context);
  const attempt = (toolName, input = {}) => handlers.get("tool_call")({ toolName, input });
  await handlers.get("tool_result")({ toolName: docRead, input: { file: path }, isError: false });
  for (const operation of mutators) {
    assert.equal((await attempt(operation)).block, true);
    assert.equal((await attempt("codemode", { code: `return tools.${operation}({})` })).block, true);
  }
  await handlers.get("tool_result")({ toolName: "read", input: { path }, isError: false });
  for (const operation of mutators) {
    assert.equal(await attempt(operation), undefined);
    assert.equal(await attempt("codemode", { code: `return tools.${operation}({})` }), undefined);
  }
});
