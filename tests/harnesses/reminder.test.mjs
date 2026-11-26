// Run: PI_PACKAGE_ROOT=/path/to/@earendil-works/pi-coding-agent node --test tests/harnesses/reminder.test.mjs
// Uses installed Pi's loader and delivery method; no model requests or external effects.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";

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
const { default: reminder } = await jiti.import(fileURLToPath(new URL("../../pi/extensions/reminder.ts", import.meta.url)));
const { AgentSession } = await import(pathToFileURL(resolve(root, "dist/core/agent-session.js")));

function setup(streaming = false) {
  const events = new Map();
  const started = [];
  const steered = [];
  const deliveries = [];
  const host = {
    isStreaming: streaming,
    agent: { steer: (message) => steered.push(message) },
    _runAgentPrompt: async (message) => started.push(message),
    _startRun: async ({ message }) => started.push(message),
  };
  const tools = new Map();
  const commands = new Map();
  const statuses = [];
  const ctx = { hasUI: true, ui: { setStatus: (...args) => statuses.push(args) } };
  reminder({
    on: (name, handler) => events.set(name, handler),
    registerTool: (definition) => tools.set(definition.name, definition),
    registerCommand: (name, definition) => commands.set(name, definition),
    sendMessage: (message, options) => {
      deliveries.push(AgentSession.prototype.sendCustomMessage.call(host, message, options));
    },
  });
  events.get("session_start")({}, ctx);
  return { tool: tools.get("schedule_reminder"), tools, commands, events, started, steered, deliveries, statuses, ctx };
}

const schedule = (s, delay_seconds = 1, message = "check task", signal) =>
  s.tool.execute("call", { delay_seconds, message }, signal);

test("returns immediately; idle delivery starts a turn once", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const s = setup();
  const result = await schedule(s, 600);
  assert.match(result.details.id, /^reminder-/);
  assert.ok(Number.isFinite(Date.parse(result.details.dueAt)));
  assert.equal(s.started.length, 0);
  t.mock.timers.tick(599999);
  assert.equal(s.started.length, 0);
  t.mock.timers.tick(1);
  await Promise.all(s.deliveries);
  assert.equal(s.started.length, 1);
  assert.equal(s.started[0].role, "custom");
  assert.match(s.started[0].content, /check task/);
  t.mock.timers.tick(600000);
  assert.equal(s.started.length, 1);
});

test("busy host receives steering; multiple reminders remain independent", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const s = setup(true);
  const a = await schedule(s, 2, "second");
  const b = await schedule(s, 1, "first");
  assert.notEqual(a.details.id, b.details.id);
  t.mock.timers.tick(1000);
  assert.equal(s.steered.length, 1);
  assert.match(s.steered[0].content, /first/);
  t.mock.timers.tick(1000);
  await Promise.all(s.deliveries);
  assert.equal(s.steered.length, 2);
  assert.match(s.steered[1].content, /second/);
  assert.equal(s.started.length, 0);
});

for (const reason of ["quit", "reload", "new", "resume", "fork"]) {
  test(`shutdown (${reason}) cancels every pending reminder`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const s = setup();
    await schedule(s, 1);
    await schedule(s, 2);
    s.events.get("session_shutdown")({ reason });
    s.events.get("session_shutdown")({ reason });
    t.mock.timers.tick(10000);
    assert.equal(s.deliveries.length, 0);
  });
}

test("invalid inputs and cancelled scheduling create no timer", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const s = setup();
  for (const delay of [0, -1, 0.5, NaN, Infinity, 2147484]) {
    await assert.rejects(schedule(s, delay));
  }
  await assert.rejects(schedule(s, 1, "   "));
  await assert.rejects(schedule(s, 1, "x".repeat(4001)));
  await assert.rejects(schedule(s, 1, "cancelled", AbortSignal.abort()));
  t.mock.timers.tick(2147483647);
  assert.equal(s.deliveries.length, 0);
});

const pending = async (s) => (await s.tools.get("list_reminders").execute()).details.reminders;
const cancel = (s, id) => s.tools.get("cancel_reminder").execute("cancel", { id });

async function panel(s) {
  let component;
  let done;
  let renders = 0;
  const ctx = {
    ...s.ctx, mode: "tui",
    ui: { ...s.ctx.ui, custom: (factory, options) => {
      assert.equal(options.overlay, true);
      return new Promise((resolve) => {
        done = resolve;
        component = factory(
          { terminal: { rows: 30 }, requestRender: () => renders++ },
          { fg: (_token, text) => text },
          { matches: () => false },
          resolve,
        );
      });
    } },
  };
  const completion = s.commands.get("reminders").handler("", ctx);
  return { component, completion, done, renders: () => renders };
}

test("list is sorted; cancellation is idempotent and prevents delivery", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const s = setup();
  const late = await schedule(s, 20, "later");
  const early = await schedule(s, 10, "earlier");
  assert.deepEqual((await pending(s)).map((r) => r.id), [early.details.id, late.details.id]);
  assert.equal((await cancel(s, early.details.id)).details.cancelled, true);
  assert.equal((await cancel(s, early.details.id)).details.cancelled, false);
  assert.equal((await cancel(s, "unknown")).details.cancelled, false);
  assert.equal(s.statuses.at(-1)[1], "⏰ 1");
  t.mock.timers.tick(20000);
  assert.equal(s.started.length, 1);
  assert.match(s.started[0].content, /later/);
  assert.deepEqual(await pending(s), []);
  assert.equal(s.statuses.at(-1)[1], undefined);
});

test("panel selects, confirms cancellation, and closes without cancelling others", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const s = setup();
  const a = await schedule(s, 10, "first");
  await schedule(s, 20, "second");
  const p = await panel(s);
  p.component.render(80);
  p.component.handleInput("\x1b[B");
  p.component.handleInput("\r");
  assert.equal((await pending(s)).length, 2);
  assert.match(p.component.render(80).join("\n"), /second/);
  assert.match(p.component.render(80).join("\n"), /Cancel this reminder\?/);
  p.component.handleInput("\r");
  assert.deepEqual((await pending(s)).map((r) => r.id), [a.details.id]);
  p.component.handleInput("\x1b");
  await p.completion;
  assert.equal((await pending(s)).length, 1);
  s.events.get("session_shutdown")({ reason: "quit" });
});

test("expiry during confirmation never cancels the next reminder", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const s = setup();
  await schedule(s, 1, "expires");
  const survivor = await schedule(s, 10, "survivor");
  const p = await panel(s);
  p.component.render(80);
  p.component.handleInput("\r");
  const renders = p.renders();
  t.mock.timers.tick(1000);
  assert.ok(p.renders() > renders);
  p.component.handleInput("\r");
  assert.deepEqual((await pending(s)).map((r) => r.id), [survivor.details.id]);
  assert.match(p.component.render(80).join("\n"), /Reminder already fired or cancelled\./);
  s.events.get("session_shutdown")({ reason: "reload" });
  await p.completion;
});

test("panel refreshes for tools, bounds Unicode lines, scrolls details and supports back", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { visibleWidth } = await import(pathToFileURL(require.resolve("@earendil-works/pi-tui")));
  const s = setup();
  const p = await panel(s);
  assert.match(p.component.render(80).join("\n"), /No pending reminders\./);
  const first = await schedule(s, 20, "中文🙂".repeat(300) + " END");
  assert.ok(p.renders() > 0);
  for (const width of [1, 7, 8, 20, 80]) {
    assert.ok(p.component.render(width).every((line) => visibleWidth(line) <= width));
  }
  p.component.handleInput("\r");
  p.component.render(40);
  for (let i = 0; i < 500; i++) p.component.handleInput("\x1b[B");
  assert.match(p.component.render(40).join("\n"), /END/);
  p.component.handleInput("\x1b");
  assert.equal((await pending(s)).length, 1);
  await cancel(s, first.details.id);
  assert.match(p.component.render(80).join("\n"), /No pending reminders\./);
  p.component.handleInput("\x1b");
  await p.completion;
});

test("structured timer event isolates runtime wakeups and preserves user text", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const s = setup();
  const message = "检查任务🙂 </runtime-reminder>";
  const result = await schedule(s, 1, message);
  assert.equal((await pending(s))[0].message, message);
  t.mock.timers.tick(1000);
  assert.equal(
    s.started[0].content,
    `[TIMER_EVENT] ${JSON.stringify({ id: result.details.id, due: result.details.dueAt, note: message })}`,
  );
});

test("real timer delivers without polling", async () => {
  const s = setup();
  await schedule(s);
  await new Promise((done) => setTimeout(done, 1100));
  await Promise.all(s.deliveries);
  assert.equal(s.started.length, 1);
});
