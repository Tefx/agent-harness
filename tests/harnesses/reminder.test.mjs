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

function createRuntime({ streaming = false, ctx, onSendAfterShutdown = null } = {}) {
  const events = new Map();
  const started = [];
  const steered = [];
  const deliveries = [];
  let invalidated = false;
  const host = {
    isStreaming: streaming,
    agent: { steer: (message) => steered.push(message) },
    _runAgentPrompt: async (message) => started.push(message),
    _startRun: async ({ message }) => started.push(message),
  };
  const tools = new Map();
  const commands = new Map();
  const statuses = [];
  const effectiveCtx = ctx ?? { hasUI: true, ui: { setStatus: (...args) => statuses.push(args) } };
  reminder({
    on: (name, handler) => events.set(name, handler),
    registerTool: (definition) => tools.set(definition.name, definition),
    registerCommand: (name, definition) => commands.set(name, definition),
    sendMessage: (message, options) => {
      if (invalidated) {
        if (onSendAfterShutdown) onSendAfterShutdown(message);
        throw new Error("Stale invalidated runtime sendMessage called after shutdown");
      }
      deliveries.push(AgentSession.prototype.sendCustomMessage.call(host, message, options));
    },
  });
  return {
    tool: tools.get("schedule_reminder"),
    tools,
    commands,
    events,
    started,
    steered,
    deliveries,
    statuses,
    ctx: effectiveCtx,
    invalidate: () => { invalidated = true; },
  };
}

function setup(streaming = false) {
  const runtime = createRuntime({ streaming });
  runtime.events.get("session_start")({ reason: "startup" }, runtime.ctx);
  return runtime;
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
  test(`shutdown (${reason}) clears outgoing runtime timers cleanly`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const s = setup();
    await schedule(s, 1);
    await schedule(s, 2);
    s.events.get("session_shutdown")({ reason });
    s.events.get("session_shutdown")({ reason });
    s.invalidate();
    t.mock.timers.tick(10000);
    assert.equal(s.deliveries.length, 0);
  });
}

test("reload preserves pending reminders, UI cancellations, and monotonic IDs on replacement runtime", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  t.mock.timers.setTime(1_700_000_000_000);
  const statuses = [];
  let branch = [];
  const sharedCtx = {
    hasUI: true,
    ui: { setStatus: (...args) => statuses.push(args) },
    sessionManager: {
      getSessionId: () => "session-reload-1",
      getBranch: () => branch,
    },
  };

  const r1 = createRuntime({ ctx: sharedCtx });
  r1.events.get("session_start")({ reason: "startup" }, sharedCtx);
  const first = await schedule(r1, 5, "ui-cancelled");
  const second = await schedule(r1, 15, "survives-reload");
  assert.equal(first.details.id, "reminder-1");
  assert.equal(second.details.id, "reminder-2");

  // Simulate historical branch containing both scheduled reminders while reminder-1 is cancelled via /reminders UI
  branch = [
    { type: "message", message: { role: "assistant", content: [
      { type: "toolCall", id: "c1", name: "schedule_reminder", arguments: { delay_seconds: 5, message: "ui-cancelled" } },
      { type: "toolCall", id: "c2", name: "schedule_reminder", arguments: { delay_seconds: 15, message: "survives-reload" } },
    ] } },
    { type: "message", message: { role: "toolResult", toolCallId: "c1", toolName: "schedule_reminder", details: first.details, isError: false } },
    { type: "message", message: { role: "toolResult", toolCallId: "c2", toolName: "schedule_reminder", details: second.details, isError: false } },
  ];
  const p = await panel(r1);
  p.component.render(80);
  p.component.handleInput("\r"); // select reminder-1
  p.component.handleInput("\r"); // confirm cancel reminder-1 in UI
  p.component.handleInput("\x1b");
  await p.completion;

  t.mock.timers.tick(6000); // t = +6s (9s remaining on reminder-2)
  // Double shutdown exercises idempotence before replacement runtime starts
  r1.events.get("session_shutdown")({ reason: "reload" }, sharedCtx);
  r1.events.get("session_shutdown")({ reason: "reload" }, sharedCtx);
  r1.invalidate();

  const r2 = createRuntime({ ctx: sharedCtx });
  r2.events.get("session_start")({ reason: "reload" }, sharedCtx);
  assert.equal(statuses.at(-1)[1], "⏰ 1");
  const listAfter = (await r2.tools.get("list_reminders").execute()).details.reminders;
  assert.deepEqual(listAfter.map((x) => x.id), ["reminder-2"]);

  // Next scheduled reminder continues monotonically at reminder-3 instead of colliding with reminder-1
  const third = await schedule(r2, 20, "after-reload");
  assert.equal(third.details.id, "reminder-3");

  t.mock.timers.tick(9000); // t = +15s -> reminder-2 delivers on r2, not invalidated r1
  await Promise.all(r2.deliveries);
  assert.equal(r1.started.length, 0);
  assert.equal(r2.started.length, 1);
  assert.match(r2.started[0].content, /survives-reload/);

  // Non-reload session switch ('new') discards remaining pending reminders and does not carry stash into blank session
  r2.events.get("session_shutdown")({ reason: "new" }, sharedCtx);
  r2.invalidate();
  const blankCtx = {
    hasUI: true,
    ui: { setStatus: (...args) => statuses.push(args) },
    sessionManager: { getSessionId: () => "session-blank-2", getBranch: () => [] },
  };
  const r3 = createRuntime({ ctx: blankCtx });
  r3.events.get("session_start")({ reason: "new" }, blankCtx);
  assert.deepEqual((await r3.tools.get("list_reminders").execute()).details.reminders, []);
});

test("legacy upgrade reload reconstructs live branch reminders without resurrecting fired, cancelled, or expired ones", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const now = 1_700_000_100_000;
  t.mock.timers.setTime(now);
  const statuses = [];
  const dueAncient = new Date(now - 60_000).toISOString();
  const dueFired = new Date(now + 30_000).toISOString();
  const dueCancelled = new Date(now + 40_000).toISOString();
  const dueLive = new Date(now + 120_000).toISOString();
  const ctx = {
    hasUI: true,
    ui: { setStatus: (...args) => statuses.push(args) },
    sessionManager: {
      getSessionId: () => "session-legacy-upgrade",
      getBranch: () => [
        // Historical duplicate reminder-1 cancelled earlier, then later reminder-1 re-created after an old reload:
        { type: "message", message: { role: "assistant", content: [
          { type: "toolCall", id: "old1", name: "schedule_reminder", arguments: { delay_seconds: 10, message: "old-cancelled" } },
        ] } },
        { type: "message", message: { role: "toolResult", toolCallId: "old1", toolName: "schedule_reminder", details: { id: "reminder-1", dueAt: dueAncient }, isError: false } },
        { type: "message", message: { role: "toolResult", toolCallId: "old1c", toolName: "cancel_reminder", details: { id: "reminder-1", cancelled: true }, isError: false } },
        // Expired unrecorded reminder (e.g. old reload/UI cancel long ago) -> ignored by grace window:
        { type: "message", message: { role: "assistant", content: [
          { type: "toolCall", id: "exp", name: "schedule_reminder", arguments: { delay_seconds: 10, message: "ancient-expired" } },
          { type: "toolCall", id: "fir", name: "schedule_reminder", arguments: { delay_seconds: 30, message: "already-fired" } },
          { type: "toolCall", id: "can", name: "schedule_reminder", arguments: { delay_seconds: 40, message: "tool-cancelled" } },
          { type: "toolCall", id: "liv", name: "schedule_reminder", arguments: { delay_seconds: 120, message: "live-horizon-guard" } },
        ] } },
        { type: "message", message: { role: "toolResult", toolCallId: "exp", toolName: "schedule_reminder", details: { id: "reminder-12", dueAt: dueAncient }, isError: false } },
        { type: "message", message: { role: "toolResult", toolCallId: "fir", toolName: "schedule_reminder", details: { id: "reminder-75", dueAt: dueFired }, isError: false } },
        { type: "custom_message", customType: "reminder", content: `[TIMER_EVENT] ${JSON.stringify({ id: "reminder-75", due: dueFired, note: "already-fired" })}` },
        { type: "message", message: { role: "toolResult", toolCallId: "can", toolName: "schedule_reminder", details: { id: "reminder-76", dueAt: dueCancelled }, isError: false } },
        { type: "message", message: { role: "toolResult", toolCallId: "canc", toolName: "cancel_reminder", details: { id: "reminder-76", cancelled: true }, isError: false } },
        { type: "message", message: { role: "toolResult", toolCallId: "liv", toolName: "schedule_reminder", details: { id: "reminder-77", dueAt: dueLive }, isError: false } },
      ],
    },
  };

  // No prior putReloadSnapshot (simulates first /reload upgrading from old reminder.ts -> new reminder.ts)
  const r = createRuntime({ ctx });
  r.events.get("session_start")({ reason: "reload" }, ctx);
  assert.equal(statuses.at(-1)[1], "⏰ 1");
  const restored = (await r.tools.get("list_reminders").execute()).details.reminders;
  assert.deepEqual(restored, [{ id: "reminder-77", dueAt: dueLive, message: "live-horizon-guard" }]);

  const next = await schedule(r, 60, "monotonic-78");
  assert.equal(next.details.id, "reminder-78");

  t.mock.timers.tick(120_000);
  await Promise.all(r.deliveries);
  assert.equal(r.started.length, 2);
  assert.match(r.started[1].content, /live-horizon-guard/);
  r.events.get("session_shutdown")({ reason: "quit" }, ctx);
});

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

test("defers delivery during compaction, blocks post-shutdown scheduling, and replays codemode/details messages", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const now = 1_700_000_500_000;
  t.mock.timers.setTime(now);
  const s = setup();

  // 1. Timer firing mid-compaction waits until session_compact completes before calling sendMessage
  s.events.get("session_before_compact")({ reason: "threshold" }, s.ctx);
  const mid = await schedule(s, 5, "fire-during-compact");
  assert.equal(mid.details.message, "fire-during-compact");
  t.mock.timers.tick(5000);
  assert.equal(s.started.length, 0);
  assert.deepEqual((await pending(s)).map((r) => r.id), [mid.details.id]);

  s.events.get("session_compact")({ reason: "threshold" }, s.ctx);
  await Promise.all(s.deliveries);
  assert.equal(s.started.length, 1);
  assert.match(s.started[0].content, /fire-during-compact/);
  assert.deepEqual(await pending(s), []);

  // 1b. Manual compaction (`reason: "manual"`) flushes on next macrotask after host clears manual compaction state,
  //     and reload before that macrotask still preserves deferred reminders via ReloadSnapshot.
  s.events.get("session_before_compact")({ reason: "manual" }, s.ctx);
  const manualMid = await schedule(s, 5, "fire-during-manual-compact");
  t.mock.timers.tick(5000);
  assert.equal(s.started.length, 1);
  s.events.get("session_compact")({ reason: "manual" }, s.ctx);
  assert.equal(s.started.length, 1); // still queued for next macrotask so _clearManualCompactionState() runs first
  t.mock.timers.tick(0);
  await Promise.all(s.deliveries);
  assert.equal(s.started.length, 2);
  assert.match(s.started[1].content, /fire-during-manual-compact/);
  assert.deepEqual(await pending(s), []);

  // 2. Scheduling after session_shutdown rejects without arming orphan timers
  s.events.get("session_shutdown")({ reason: "quit" }, s.ctx);
  await assert.rejects(schedule(s, 5, "after-shutdown"), /inactive/);

  // 3. Branch fallback replay recovers reminders from details.message and codemode nestedCalls
  const dueCode = new Date(now + 90_000).toISOString();
  const dueDet = new Date(now + 120_000).toISOString();
  const branchCtx = {
    hasUI: true,
    ui: { setStatus: () => {} },
    sessionManager: {
      getSessionId: () => "session-codemode-replay",
      getBranch: () => [
        {
          type: "message",
          message: {
            role: "toolResult",
            toolCallId: "cm-1",
            toolName: "codemode",
            isError: false,
            nestedCalls: [
              {
                toolName: "schedule_reminder",
                toolCallId: "cm-1/1",
                arguments: { delay_seconds: 90, message: "from-codemode" },
                details: { id: "reminder-3", dueAt: dueCode },
                isError: false,
              },
            ],
          },
        },
        {
          type: "message",
          message: {
            role: "toolResult",
            toolCallId: "compacted-away-call",
            toolName: "schedule_reminder",
            details: { id: "reminder-4", dueAt: dueDet, message: "from-details" },
            isError: false,
          },
        },
      ],
    },
  };
  const r = createRuntime({ ctx: branchCtx });
  r.events.get("session_start")({ reason: "reload" }, branchCtx);
  const restored = await pending(r);
  assert.deepEqual(restored, [
    { id: "reminder-3", dueAt: dueCode, message: "from-codemode" },
    { id: "reminder-4", dueAt: dueDet, message: "from-details" },
  ]);
  r.events.get("session_shutdown")({ reason: "quit" }, branchCtx);
});

test("list_reminders formats multi-line JSON and retains leading IDs when truncated above 50KB", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const s = setup();
  for (let i = 1; i <= 15; i += 1) {
    await schedule(s, i * 10, `note-${i}-` + "x".repeat(3900));
  }
  const res = await s.tools.get("list_reminders").execute();
  const text = res.content[0].text;
  assert.match(text, /"id": "reminder-1"/);
  assert.match(text, /"id": "reminder-10"/);
  assert.match(text, /\[Reminder list truncated;/);
  assert.equal(res.details.reminders.length, 15);
  s.events.get("session_shutdown")({ reason: "quit" });
});

test("replays extension-owned reminder_state receipts and expires abandoned reload snapshots", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const dueSoon = new Date(Date.now() + 60_000).toISOString();
  const dueOverdue = new Date(Date.now() - 30_000).toISOString();
  const receiptCtx = {
    mode: "print",
    hasUI: false,
    sessionManager: {
      getSessionId: () => "sess-receipts",
      getBranch: () => [
        { type: "custom", customType: "reminder_state", data: { op: "schedule", id: "reminder-7", dueAt: dueSoon, message: "from-receipt" } },
        { type: "custom", customType: "reminder_state", data: { op: "schedule", id: "reminder-8", dueAt: dueSoon, message: "cancelled-receipt" } },
        { type: "custom", customType: "reminder_state", data: { op: "cancel", id: "reminder-8" } },
        { type: "custom", customType: "reminder_state", data: { op: "schedule", id: "reminder-9", dueAt: dueOverdue, message: "overdue-explicit" } },
      ],
    },
  };
  const r1 = createRuntime({ ctx: receiptCtx });
  r1.events.get("session_start")({ reason: "reload" }, receiptCtx);
  assert.deepEqual(await pending(r1), [
    { id: "reminder-9", dueAt: dueOverdue, message: "overdue-explicit" },
    { id: "reminder-7", dueAt: dueSoon, message: "from-receipt" },
  ]);

  // TUI /reminders cancellation writes the same durable reminder_state cancel receipt.
  const uiEntries = [];
  const uiTools = new Map();
  const uiCommands = new Map();
  const uiEvents = new Map();
  const uiCtx = {
    mode: "tui",
    hasUI: true,
    ui: { setStatus() {}, notify() {}, custom: (factory) => new Promise((resolve) => {
      const comp = factory({ terminal: { rows: 24 }, requestRender() {} }, { fg: (_t, s) => s }, { matches: () => false }, resolve);
      comp.handleInput("\r");
      comp.handleInput("\r");
      comp.handleInput("\x1b");
    }) },
    sessionManager: { getSessionId: () => "sess-tui-cancel", getBranch: () => uiEntries },
  };
  reminder({
    on: (name, fn) => uiEvents.set(name, fn),
    registerTool: (def) => uiTools.set(def.name, def),
    registerCommand: (name, def) => uiCommands.set(name, def),
    sendMessage() {},
    appendEntry: (customType, data) => uiEntries.push({ type: "custom", customType, data }),
  });
  uiEvents.get("session_start")({ reason: "startup" }, uiCtx);
  await uiTools.get("schedule_reminder").execute("call-1", { delay_seconds: 60, message: "tui-cancel-me" });
  await uiCommands.get("reminders").handler("", uiCtx);
  assert.equal(uiEntries.some((e) => e.customType === "reminder_state" && e.data?.op === "cancel" && e.data?.id === "reminder-1"), true);
  uiEvents.get("session_shutdown")({ reason: "quit" }, uiCtx);

  // Stash on reload, then advance clock past 15s TTL without replacement -> abandoned snapshot expires.
  r1.events.get("session_shutdown")({ reason: "reload" }, receiptCtx);
  t.mock.timers.tick(20_000);
  const emptyCtx = {
    mode: "print",
    hasUI: false,
    sessionManager: { getSessionId: () => "sess-receipts", getBranch: () => [] },
  };
  const r2 = createRuntime({ ctx: emptyCtx });
  r2.events.get("session_start")({ reason: "reload" }, emptyCtx);
  assert.deepEqual(await pending(r2), []);
  r2.events.get("session_shutdown")({ reason: "quit" }, emptyCtx);
});

test("single-shot print/json mode fails closed on schedule_reminder and emits idempotent runtime notice while tui stays untouched", async () => {
  for (const mode of ["print", "json"]) {
    const singleCtx = { mode, hasUI: false, ui: { setStatus() {} } };
    const rt = createRuntime({ ctx: singleCtx });
    rt.events.get("session_start")({ reason: "startup" }, singleCtx);
    await assert.rejects(
      () => rt.tool.execute("call-ss", { delay_seconds: 60, message: "never-fires" }, undefined, undefined, singleCtx),
      /single-shot print\/json mode/,
    );
    assert.deepEqual(await pending(rt), []);

    const beforeStart = rt.events.get("before_agent_start");
    // Structured Pi 1.11+ path: writes systemPromptOptions.sections.pi_runtime_mode and returns undefined (never sets forceSystemPrompt / never strips larva_persona).
    const structuredEvent = { systemPrompt: "BASE_PROMPT", systemPromptOptions: { sections: {} } };
    assert.equal(beforeStart(structuredEvent, singleCtx), undefined);
    assert.match(structuredEvent.systemPromptOptions.sections.pi_runtime_mode, /pi-runtime-mode:single-shot/);
    assert.match(structuredEvent.systemPromptOptions.sections.pi_runtime_mode, /larva_subagent_wait/);

    // Legacy fallback path without systemPromptOptions remains idempotent.
    const first = beforeStart({ systemPrompt: "BASE_PROMPT" }, singleCtx);
    assert.ok(first && typeof first.systemPrompt === "string");
    assert.match(first.systemPrompt, /pi-runtime-mode:single-shot/);
    assert.match(first.systemPrompt, /larva_subagent_wait/);
    assert.equal(beforeStart({ systemPrompt: first.systemPrompt }, singleCtx), undefined);
    rt.events.get("session_shutdown")({ reason: "quit" }, singleCtx);
  }

  // Interactive TUI and long-lived RPC modes leave systemPrompt untouched (cache-prefix stability), clear any stale section, and schedule normally.
  for (const liveMode of ["tui", "rpc"]) {
    const liveCtx = { mode: liveMode, hasUI: liveMode === "tui", ui: { setStatus() {} } };
    const liveRt = createRuntime({ ctx: liveCtx });
    liveRt.events.get("session_start")({ reason: "startup" }, liveCtx);
    const liveEvent = { systemPrompt: "BASE_PROMPT", systemPromptOptions: { sections: { pi_runtime_mode: "stale" } } };
    assert.equal(liveRt.events.get("before_agent_start")(liveEvent, liveCtx), undefined);
    assert.equal("pi_runtime_mode" in liveEvent.systemPromptOptions.sections, false);
    const res = await liveRt.tool.execute("call-live", { delay_seconds: 60, message: `ok-in-${liveMode}` }, undefined, undefined, liveCtx);
    assert.equal(res.details.id, "reminder-1");
    liveRt.events.get("session_shutdown")({ reason: "quit" }, liveCtx);
  }
});
