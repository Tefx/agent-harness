// Run: uv run pytest tests/test_extensions_harnesses.py -k btw
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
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

const btwModule = await jiti.import(fileURLToPath(new URL("../../pi/extensions/btw/index.ts", import.meta.url)));
const protocol = await jiti.import(fileURLToPath(new URL("../../pi/extensions/btw/protocol.ts", import.meta.url)));
const piTui = await jiti.import("@earendil-works/pi-tui");
const { CombinedAutocompleteProvider } = piTui;
const btwExtension = btwModule.default;

function waitMs(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitFor(predicate, timeoutMs = 3000, stepMs = 20) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await waitMs(stepMs);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
}

function createHarnessHost(options = {}) {
  const handlers = new Map();
  const commands = new Map();
  const tools = new Map();
  const renderers = new Map();
  const sentMessages = [];
  const sentUserMessages = [];
  const execCalls = [];
  const notifications = [];
  const flags = new Map(Object.entries(options.flags ?? {}));

  const api = {
    on(event, fn) {
      if (!handlers.has(event)) handlers.set(event, []);
      handlers.get(event).push(fn);
      return () => {
        const list = handlers.get(event);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      };
    },
    registerCommand(name, spec) {
      commands.set(name, spec);
    },
    registerTool(spec) {
      tools.set(spec.name, spec);
    },
    registerMessageRenderer(customType, renderer) {
      renderers.set(customType, renderer);
    },
    sendMessage(message, opts) {
      sentMessages.push({ message, options: opts });
    },
    sendUserMessage(content, opts) {
      sentUserMessages.push({ content, options: opts });
    },
    getFlag(name) {
      return flags.get(name);
    },
    async exec(cmd, args, opts) {
      execCalls.push({ cmd, args, opts });
      if (options.onExec) return options.onExec(cmd, args, opts);
      return { stdout: '{"block_ids":["block:side-1"]}', stderr: "", code: 0, killed: false, truncated: false };
    },
  };

  let branch = [...(options.branch ?? [])];
  let sessionId = options.sessionId ?? "sess-main-1";
  let sessionFile = options.sessionFile;
  const ctx = {
    mode: options.mode ?? "tui",
    hasUI: (options.mode ?? "tui") === "tui",
    cwd: options.cwd ?? "/tmp/project-btw",
    sessionManager: {
      getSessionId: () => sessionId,
      getSessionFile: () => sessionFile,
      getBranch: () => branch,
    },
    ui: {
      notify(msg, level) {
        notifications.push({ msg, level });
      },
      async select(_title, choices) {
        return options.onSelect ? options.onSelect(choices) : choices[0];
      },
    },
  };

  const emit = async (eventName, payload = {}) => {
    for (const fn of handlers.get(eventName) ?? []) {
      await fn(payload, ctx);
    }
  };

  return {
    api,
    ctx,
    commands,
    tools,
    renderers,
    sentMessages,
    sentUserMessages,
    execCalls,
    notifications,
    emit,
    setBranch(next) {
      branch = next;
    },
    setSession(nextId, nextFile) {
      sessionId = nextId;
      sessionFile = nextFile;
    },
  };
}

function withEnv(overrides, fn) {
  const prev = new Map();
  for (const [k, v] of Object.entries(overrides)) {
    prev.set(k, process.env[k]);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  const restore = () => {
    for (const [k, v] of prev) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  try {
    const out = fn();
    if (out && typeof out.then === "function") {
      return out.finally(restore);
    }
    restore();
    return out;
  } catch (err) {
    restore();
    throw err;
  }
}

function extractEnvFromRexArgs(args) {
  const out = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--env" && typeof args[i + 1] === "string") {
      const eq = args[i + 1].indexOf("=");
      if (eq > 0) {
        out[args[i + 1].slice(0, eq)] = args[i + 1].slice(eq + 1);
      }
      i++;
    }
  }
  return out;
}

test("protocol helpers enforce Darwin sun_path budget, Larva persona grammar, and literal command parsing", () => {
  const sock = protocol.buildSocketPath("0123456789abcdef");
  assert.ok(Buffer.byteLength(sock, "utf8") < protocol.MAX_SUN_PATH_BYTES);
  assert.throws(() => protocol.buildSocketPath("a".repeat(90), "/tmp/very-long-base-dir-name"), /sun_path/);

  assert.equal(protocol.validatePersona(undefined), "general");
  assert.equal(protocol.validatePersona("software-architect"), "software-architect");
  assert.throws(() => protocol.validatePersona("bad--persona"), /Invalid persona/);
  assert.throws(() => protocol.validatePersona("Upper"), /Invalid persona/);

  assert.deepEqual(protocol.parseBtwCommandArgs("pull"), { kind: "pull" });
  assert.deepEqual(protocol.parseBtwCommandArgs("@src/foo.ts explain /push"), {
    kind: "open",
    persona: "general",
    prompt: "@src/foo.ts explain /push",
  });
  assert.deepEqual(protocol.parseBtwCommandArgs("--persona software-architect why is this read-only?"), {
    kind: "open",
    persona: "software-architect",
    prompt: "why is this read-only?",
  });
  assert.deepEqual(protocol.parsePushCommandArgs("--wake summary note"), {
    wake: true,
    note: "summary note",
  });
});

test("LARVA_PI_LAUNCHED=1 subagents register zero commands or tools", () => {
  withEnv({ LARVA_PI_LAUNCHED: "1" }, () => {
    const host = createHarnessHost();
    btwExtension(host.api);
    assert.equal(host.commands.size, 0);
    assert.equal(host.tools.size, 0);
  });
});

test("end-to-end real Unix socket tracer: launch, @-prompt delivery, post-compaction Nunc M, inspect, push, compaction queue, reload reconnect, and detach", async () => {
  const mainBranch = [
    {
      type: "compaction",
      summary: "ignored",
      details: { nunc: { slots: [{ id: "m1", text: "Post-compaction slot\nline two" }] } },
    },
    { type: "message", message: { role: "user", content: [{ type: "text", text: "Main question about Rex" }] } },
    { type: "message", message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Main reply summary" }] } },
  ];

  const main = createHarnessHost({
    sessionId: "sess-tracer-1",
    sessionFile: "/tmp/main-session.jsonl",
    cwd: "/tmp/workspace-a",
    branch: mainBranch,
  });

  await withEnv(
    {
      LARVA_PI_LAUNCHED: undefined,
      REX_BLOCK: "block:main-1",
      PI_BTW_PARENT_SOCK: undefined,
      PI_BTW_ATTACHMENT_ID: undefined,
      PI_BTW_SIDE_ID: undefined,
    },
    async () => {
      btwExtension(main.api);
      assert.equal(main.tools.get("btw_list").exposure, "deferred");
      assert.equal(main.tools.get("btw_read").exposure, "deferred");
      assert.equal(main.tools.get("btw_open").exposure, "deferred");
      assert.equal(main.tools.has("btw_push"), false);

      await main.emit("session_start", { reason: "startup" });

      // 1. Launch via /btw with leading '@' and '/' text to prove literal delivery via welcome handshake, NOT CLI argv.
      await main.commands.get("btw").handler("@src/auth.ts why is /push safe?", main.ctx);
      assert.equal(main.execCalls.length, 1);
      const rexArgs = main.execCalls[0].args;
      assert.ok(rexArgs.includes("--label") && rexArgs.includes("rex-pi-btw"));
      assert.ok(rexArgs.includes("--no-session"));
      assert.ok(rexArgs.includes("-ne"));
      assert.ok(!rexArgs.some((a) => a.includes("pi-nunc")));
      assert.ok(!rexArgs.some((a) => a.includes("@src/auth.ts")), "initial prompt must not appear in CLI argv");

      const sideEnv = extractEnvFromRexArgs(rexArgs);
      assert.ok(sideEnv.PI_BTW_PARENT_SOCK && existsSync(sideEnv.PI_BTW_PARENT_SOCK));
      assert.ok(sideEnv.PI_BTW_ATTACHMENT_ID);
      assert.ok(sideEnv.PI_BTW_SIDE_ID);
      assert.equal("PI_BTW_PARENT_PID" in sideEnv, false);

      // 2. Boot real Side extension connected to Main's live Unix socket.
      const side = createHarnessHost({
        sessionId: "sess-side-mem-1",
        sessionFile: undefined, // --no-session
        cwd: "/tmp/workspace-a",
        flags: { "larva-persona": "general" },
      });

      await withEnv(
        {
          REX_BLOCK: "block:side-1",
          PI_BTW_PARENT_SOCK: sideEnv.PI_BTW_PARENT_SOCK,
          PI_BTW_ATTACHMENT_ID: sideEnv.PI_BTW_ATTACHMENT_ID,
          PI_BTW_SIDE_ID: sideEnv.PI_BTW_SIDE_ID,
        },
        async () => {
          btwExtension(side.api);
          assert.equal(side.tools.has("btw_push"), true);
          assert.equal(side.tools.has("btw_open"), false);
          assert.equal(side.tools.has("btw_list"), false);

          await side.emit("session_start", { reason: "startup" });

          // Wait for setTimeout(..., 0) initial prompt submission with expandPromptTemplates: false.
          await waitFor(() => side.sentUserMessages.length === 1);
          assert.deepEqual(side.sentUserMessages[0], {
            content: "@src/auth.ts why is /push safe?",
            options: { expandPromptTemplates: false },
          });

          // Verify before_agent_start injects post-compaction Nunc M + mainSessionFile + recent turns.
          const promptEvent = { systemPromptOptions: { sections: {} } };
          await side.emit("before_agent_start", promptEvent);
          const injected = promptEvent.systemPromptOptions.sections["btw_parent_context"];
          assert.match(injected, /Post-compaction slot/);
          assert.match(injected, /\/tmp\/main-session\.jsonl/);
          assert.match(injected, /Main question about Rex/);

          // Simulate a completed Side turn and status updates.
          await side.emit("agent_start");
          side.setBranch([
            { type: "message", message: { role: "user", content: [{ type: "text", text: "@src/auth.ts why is /push safe?" }] } },
            {
              type: "message",
              message: {
                role: "assistant",
                stopReason: "stop",
                content: [
                  { type: "toolCall", id: "t1", name: "read", arguments: { path: "src/auth.ts" } },
                  { type: "text", text: "Because /push delivers via local socket with wake=false by default." },
                ],
              },
            },
          ]);
          await side.emit("message_end");
          await side.emit("agent_settled");

          await waitFor(async () => {
            const listed = (await main.tools.get("btw_list").execute("c1", {}, undefined, undefined, main.ctx)).details.sides;
            return listed.length === 1 && listed[0].turnCount === 2 && listed[0].status === "idle";
          });

          // 3. Main btw_read inspects Side's live in-memory branch.
          const readRes = await main.tools.get("btw_read").execute(
            "c2",
            { side_id: sideEnv.PI_BTW_SIDE_ID },
            undefined,
            undefined,
            main.ctx,
          );
          assert.equal(readRes.isError, undefined);
          assert.match(readRes.content[0].text, /Because \/push delivers via local socket/);
          assert.match(readRes.content[0].text, /tools: read/);

          // 4. Side btw_push (wake=false) delivers quiet handoff to Main.
          const pushRes = await side.tools.get("btw_push").execute(
            "p1",
            { content: "Verified read-only path.", title: "Auth Check", wake: false },
            undefined,
            undefined,
            side.ctx,
          );
          assert.equal(pushRes.isError, false);
          assert.equal(pushRes.details.status, "accepted");
          assert.equal(main.sentMessages.length, 1);
          assert.equal(main.sentMessages[0].message.customType, "btw-handoff");
          assert.deepEqual(main.sentMessages[0].options, { triggerTurn: false });

          // 5. Compaction deferral (both wake=false and wake=true) + manual compaction next-tick flush.
          await main.emit("session_before_compact", { reason: "manual" });
          const queuedRes = await side.tools.get("btw_push").execute(
            "p2",
            { content: "Queued during compaction", wake: true },
            undefined,
            undefined,
            side.ctx,
          );
          assert.equal(queuedRes.details.status, "queued");
          assert.equal(main.sentMessages.length, 1);

          await main.emit("session_compact", { reason: "manual" });
          // Manual flush defers by setTimeout(..., 0) to avoid colliding with manual compaction teardown.
          assert.equal(main.sentMessages.length, 1);
          await waitFor(() => main.sentMessages.length === 2);
          assert.deepEqual(main.sentMessages[1].options, { triggerTurn: true, deliverAs: "followUp" });

          // 6. Duplicate reqId idempotency check directly over raw socket.
          const rawAck1 = await sendRawPush(sideEnv.PI_BTW_PARENT_SOCK, sideEnv.PI_BTW_ATTACHMENT_ID, "dup-side", "req-same");
          assert.equal(rawAck1.status, "accepted");
          const rawAck2 = await sendRawPush(sideEnv.PI_BTW_PARENT_SOCK, sideEnv.PI_BTW_ATTACHMENT_ID, "dup-side", "req-same");
          assert.equal(rawAck2.status, "duplicate");

          // 7. Main /reload preserves attachmentId -> Side reconnects automatically and succeeds on next push.
          await main.emit("session_shutdown", { reason: "reload" });
          const mainReloaded = createHarnessHost({
            sessionId: "sess-tracer-1",
            sessionFile: "/tmp/main-session.jsonl",
            cwd: "/tmp/workspace-a",
            branch: mainBranch,
          });
          await withEnv(
            {
              PI_BTW_PARENT_SOCK: undefined,
              PI_BTW_ATTACHMENT_ID: undefined,
              PI_BTW_SIDE_ID: undefined,
            },
            async () => {
              btwExtension(mainReloaded.api);
              await mainReloaded.emit("session_start", { reason: "reload" });
            },
          );

          await waitFor(async () => {
            const listed = (await mainReloaded.tools.get("btw_list").execute("c3", {}, undefined, undefined, mainReloaded.ctx)).details.sides;
            return listed.some((s) => s.sideId === sideEnv.PI_BTW_SIDE_ID);
          }, 3000);

          const afterReloadPush = await side.tools.get("btw_push").execute(
            "p3",
            { content: "Post-reload conclusion", wake: false },
            undefined,
            undefined,
            side.ctx,
          );
          assert.equal(afterReloadPush.details.status, "accepted");
          assert.equal(mainReloaded.sentMessages.length, 1);

          // 8. Side shutdown immediately clears it from Main's live list.
          await side.emit("session_shutdown", { reason: "quit" });
          await waitFor(async () => {
            const listed = (await mainReloaded.tools.get("btw_list").execute("c4", {}, undefined, undefined, mainReloaded.ctx)).details.sides;
            return listed.length === 0;
          });

          // 9. Main non-reload shutdown ('new') unlinks socket and clears reload stash.
          await mainReloaded.emit("session_shutdown", { reason: "new" });
          assert.equal(existsSync(sideEnv.PI_BTW_PARENT_SOCK), false);
        },
      );
    },
  );
});

test("Side permanently detaches when switched to a persisted session (/resume) and btw_open defaults to focus=false", async () => {
  const main = createHarnessHost({ sessionId: "sess-main-2", cwd: "/tmp/w2" });
  await withEnv(
    {
      LARVA_PI_LAUNCHED: undefined,
      REX_BLOCK: "block:main-2",
      PI_BTW_PARENT_SOCK: undefined,
      PI_BTW_ATTACHMENT_ID: undefined,
      PI_BTW_SIDE_ID: undefined,
    },
    async () => {
      btwExtension(main.api);
      await main.emit("session_start", { reason: "startup" });

      const openRes = await main.tools.get("btw_open").execute(
        "o1",
        { prompt: "Check logs", context: "Curated focus note" },
        undefined,
        undefined,
        main.ctx,
      );
      assert.equal(openRes.isError, false);
      assert.ok(main.execCalls[0].args.includes("--focus=false"));

      const sideEnv = extractEnvFromRexArgs(main.execCalls[0].args);
      const side = createHarnessHost({
        sessionId: "sess-persisted-resumed",
        sessionFile: "/tmp/persisted-resumed.jsonl", // persisted session => must detach
        cwd: "/tmp/w2",
      });

      await withEnv(
        {
          PI_BTW_PARENT_SOCK: sideEnv.PI_BTW_PARENT_SOCK,
          PI_BTW_ATTACHMENT_ID: sideEnv.PI_BTW_ATTACHMENT_ID,
          PI_BTW_SIDE_ID: sideEnv.PI_BTW_SIDE_ID,
        },
        async () => {
          btwExtension(side.api);
          await side.emit("session_start", { reason: "resume" });
          const pushRes = await side.tools.get("btw_push").execute(
            "p-detached",
            { content: "Should not send" },
            undefined,
            undefined,
            side.ctx,
          );
          assert.equal(pushRes.isError, true);
          assert.match(pushRes.content[0].text, /detached/i);
        },
      );

      await main.emit("session_shutdown", { reason: "quit" });
      assert.equal(existsSync(sideEnv.PI_BTW_PARENT_SOCK), false);
    },
  );
});

test("command argument completions for /btw and /push work with real CombinedAutocompleteProvider and LARVA_HOME personas", async () => {
  const fakeLarvaHome = mkdtempSync(join(tmpdir(), "pi-btw-larva-"));
  try {
    const personasDir = join(fakeLarvaHome, "personas");
    mkdirSync(personasDir, { recursive: true });
    writeFileSync(join(personasDir, "general.json"), JSON.stringify({ id: "general", description: "General assistant" }));
    writeFileSync(join(personasDir, "software-architect.json"), JSON.stringify({ id: "software-architect", description: "Architecture advisor" }));
    writeFileSync(join(personasDir, "archimedes.json"), JSON.stringify({ id: "archimedes", description: "Deep math/physics" }));
    writeFileSync(join(personasDir, "BAD_NAME.json"), JSON.stringify({ id: "BAD_NAME", description: "Invalid persona" }));
    writeFileSync(join(personasDir, "broken.json"), "{not-json");

    const loaded = protocol.listLarvaPersonas(fakeLarvaHome);
    assert.deepEqual(
      loaded.map((p) => p.id),
      ["archimedes", "general", "software-architect"],
    );

    // Pure helper checks: /btw top-level & persona argument positions.
    assert.deepEqual(
      protocol.getBtwArgumentCompletions("", loaded).map((i) => i.value),
      ["pull", "--persona ", "-p "],
    );
    assert.deepEqual(
      protocol.getBtwArgumentCompletions("pu", loaded).map((i) => i.value),
      ["pull"],
    );
    assert.deepEqual(
      protocol.getBtwArgumentCompletions("-", loaded).map((i) => i.value),
      ["--persona ", "-p "],
    );
    // Prefix match ('archimedes') ranks ahead of substring match ('software-architect').
    assert.deepEqual(
      protocol.getBtwArgumentCompletions("--persona arch", loaded).map((i) => i.value),
      ["--persona archimedes ", "--persona software-architect "],
    );
    assert.deepEqual(
      protocol.getBtwArgumentCompletions("-p=gen", loaded).map((i) => i.value),
      ["-p=general "],
    );
    assert.equal(protocol.getBtwArgumentCompletions("--persona general why?", loaded), null);
    assert.equal(protocol.getBtwArgumentCompletions("pull extra", loaded), null);
    assert.equal(protocol.getBtwArgumentCompletions("explain this file", loaded), null);

    // Pure helper checks: /push --wake
    assert.deepEqual(
      protocol.getPushArgumentCompletions("").map((i) => i.value),
      ["--wake "],
    );
    assert.deepEqual(
      protocol.getPushArgumentCompletions("--w").map((i) => i.value),
      ["--wake "],
    );
    assert.equal(protocol.getPushArgumentCompletions("--wake summary"), null);
    assert.equal(protocol.getPushArgumentCompletions("just a note"), null);

    // End-to-end verification against Pi TUI's real CombinedAutocompleteProvider.
    await withEnv(
      {
        LARVA_HOME: fakeLarvaHome,
        LARVA_PI_LAUNCHED: undefined,
        PI_BTW_PARENT_SOCK: undefined,
        PI_BTW_ATTACHMENT_ID: undefined,
        PI_BTW_SIDE_ID: undefined,
      },
      async () => {
        const main = createHarnessHost();
        btwExtension(main.api);
        const btwCmd = main.commands.get("btw");
        assert.equal(typeof btwCmd.getArgumentCompletions, "function");

        const mainProvider = new CombinedAutocompleteProvider(
          [{ name: "btw", description: btwCmd.description, getArgumentCompletions: btwCmd.getArgumentCompletions }],
          process.cwd(),
        );

        const acOpts = { signal: new AbortController().signal, force: false };
        const s1 = await mainProvider.getSuggestions(["/btw --p"], 0, "/btw --p".length, acOpts);
        assert.equal(s1.items.length, 1);
        const applied1 = mainProvider.applyCompletion(["/btw --p"], 0, "/btw --p".length, s1.items[0], s1.prefix);
        assert.equal(applied1.lines[0], "/btw --persona ");

        const s2 = await mainProvider.getSuggestions(["/btw --persona soft"], 0, "/btw --persona soft".length, acOpts);
        assert.equal(s2.items.length, 1);
        assert.equal(s2.items[0].label, "software-architect");
        const applied2 = mainProvider.applyCompletion(["/btw --persona soft"], 0, "/btw --persona soft".length, s2.items[0], s2.prefix);
        assert.equal(applied2.lines[0], "/btw --persona software-architect ");

        const s3 = await mainProvider.getSuggestions(["/btw pu"], 0, "/btw pu".length, acOpts);
        const applied3 = mainProvider.applyCompletion(["/btw pu"], 0, "/btw pu".length, s3.items[0], s3.prefix);
        assert.equal(applied3.lines[0], "/btw pull");
      },
    );

    await withEnv(
      {
        LARVA_PI_LAUNCHED: undefined,
        PI_BTW_PARENT_SOCK: "/tmp/pi-btw-test/dummy.sock",
        PI_BTW_ATTACHMENT_ID: "attach1234567890",
        PI_BTW_SIDE_ID: "side12345678",
      },
      async () => {
        const side = createHarnessHost();
        btwExtension(side.api);
        const pushCmd = side.commands.get("push");
        assert.equal(typeof pushCmd.getArgumentCompletions, "function");

        const sideProvider = new CombinedAutocompleteProvider(
          [{ name: "push", description: pushCmd.description, getArgumentCompletions: pushCmd.getArgumentCompletions }],
          process.cwd(),
        );
        const sp = await sideProvider.getSuggestions(["/push -"], 0, "/push -".length, {
          signal: new AbortController().signal,
          force: false,
        });
        assert.equal(sp.items.length, 1);
        const appliedPush = sideProvider.applyCompletion(["/push -"], 0, "/push -".length, sp.items[0], sp.prefix);
        assert.equal(appliedPush.lines[0], "/push --wake ");
      },
    );
  } finally {
    rmSync(fakeLarvaHome, { recursive: true, force: true });
  }
});

function sendRawPush(sockPath, attachmentId, sideId, reqId) {
  return new Promise((resolveAck, rejectAck) => {
    const conn = createConnection(sockPath);
    let welcomed = false;
    const feed = protocol.createNdjsonFramer(
      (msg) => {
        if (msg.op === "welcome" && !welcomed) {
          welcomed = true;
          conn.write(`${JSON.stringify({ op: "push", reqId, sideId, content: "Raw idempotent push", wake: false })}\n`);
        } else if (msg.op === "push_ack") {
          conn.destroy();
          resolveAck(msg);
        }
      },
      (err) => {
        conn.destroy();
        rejectAck(err);
      },
    );
    conn.on("data", feed);
    conn.on("error", rejectAck);
    conn.once("connect", () => {
      conn.write(
        `${JSON.stringify({
          op: "hello",
          sideId,
          attachmentId,
          persona: "general",
          topic: "raw-test",
          status: "idle",
          turnCount: 1,
        })}\n`,
      );
    });
  });
}

test("JSON byte caps hold under escape-heavy content, missing pi-larva omits --larva-persona, and mid-flight socket close reports status=unknown", async () => {
  const escapeHeavy = '"\\\n'.repeat(4000);
  const projected = protocol.projectBranchTurns(
    [{ type: "message", message: { role: "user", content: escapeHeavy } }],
    { maxBytes: 1024 },
  );
  assert.equal(projected.truncated, true);
  assert.ok(Buffer.byteLength(JSON.stringify(projected.turns), "utf8") <= 1024);

  const snapshot = protocol.buildParentContextSnapshot({
    cwd: "/tmp/w",
    branchEntries: [
      {
        type: "compaction",
        details: { nunc: { slots: [{ id: "s1", text: escapeHeavy }] } },
      },
    ],
    extraContext: escapeHeavy,
  });
  assert.ok(Buffer.byteLength(JSON.stringify(snapshot), "utf8") <= protocol.MAX_CONTEXT_BYTES);

  // Without pi-larva installed in PI_CODING_AGENT_DIR, default launch omits --larva-persona and non-default --persona rejects cleanly.
  const emptyAgentDir = mkdtempSync(join(tmpdir(), "pi-btw-no-larva-"));
  try {
    await withEnv(
      {
        PI_CODING_AGENT_DIR: emptyAgentDir,
        LARVA_PI_LAUNCHED: undefined,
        REX_BLOCK: "block:main-nolarva",
        PI_BTW_PARENT_SOCK: undefined,
        PI_BTW_ATTACHMENT_ID: undefined,
        PI_BTW_SIDE_ID: undefined,
      },
      async () => {
        const main = createHarnessHost({ sessionId: "sess-nolarva", cwd: "/tmp/w-nolarva" });
        btwExtension(main.api);
        await main.emit("session_start", { reason: "startup" });

        const okRes = await main.tools.get("btw_open").execute("o1", { prompt: "hello" }, undefined, undefined, main.ctx);
        assert.equal(okRes.isError, false);
        assert.ok(!main.execCalls[0].args.includes("--larva-persona"));

        const badRes = await main.tools.get("btw_open").execute(
          "o2",
          { persona: "software-architect", prompt: "hello" },
          undefined,
          undefined,
          main.ctx,
        );
        assert.equal(badRes.isError, true);
        assert.match(badRes.content[0].text, /pi-larva is not installed/i);

        await main.emit("session_shutdown", { reason: "quit" });
      },
    );
  } finally {
    rmSync(emptyAgentDir, { recursive: true, force: true });
  }

  // Pre-welcome inspect is ignored, and socket close during in-flight push returns status="unknown".
  const { createServer } = await import("node:net");
  const sockDir = mkdtempSync(join(tmpdir(), "pi-btw-mock-"));
  const mockSock = join(sockDir, "hub.sock");
  let preWelcomeReplies = 0;
  const mockServer = createServer((conn) => {
    const feed = protocol.createNdjsonFramer(
      (msg) => {
        if (msg.op === "inspect_result") preWelcomeReplies++;
        if (msg.op === "hello") {
          conn.write(`${JSON.stringify({ op: "inspect", reqId: "pre-welcome" })}\n`);
          setTimeout(() => {
            conn.write(`${JSON.stringify({ op: "welcome", ok: true })}\n`);
          }, 40);
        } else if (msg.op === "push") {
          // Drop connection before sending push_ack -> side must report status="unknown".
          conn.destroy();
        }
      },
      () => conn.destroy(),
    );
    conn.on("data", feed);
  });
  await new Promise((r) => mockServer.listen(mockSock, r));
  try {
    await withEnv(
      {
        LARVA_PI_LAUNCHED: undefined,
        PI_BTW_PARENT_SOCK: mockSock,
        PI_BTW_ATTACHMENT_ID: "attach-mock",
        PI_BTW_SIDE_ID: "side-mock",
      },
      async () => {
        const side = createHarnessHost({ sessionId: "sess-side-mock", sessionFile: undefined, cwd: "/tmp/w" });
        btwExtension(side.api);
        await side.emit("session_start", { reason: "startup" });
        assert.equal(preWelcomeReplies, 0, "inspect arriving before welcome must be ignored");

        const pushRes = await side.tools.get("btw_push").execute(
          "p-drop",
          { content: "In-flight conclusion", wake: false },
          undefined,
          undefined,
          side.ctx,
        );
        assert.equal(pushRes.isError, true);
        assert.equal(pushRes.details.status, "unknown");

        await side.emit("session_shutdown", { reason: "quit" });
      },
    );
  } finally {
    await new Promise((r) => mockServer.close(r));
    rmSync(sockDir, { recursive: true, force: true });
  }
});

test("btw rejects incomplete --persona= values and skips unfinished toolUse/length replies on /push", () => {
  assert.throws(() => protocol.parseBtwCommandArgs("--persona="), /Missing persona value/);
  assert.throws(() => protocol.parseBtwCommandArgs("-p= "), /Missing persona value/);

  const entries = [
    { type: "message", message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Completed answer" }] } },
    { type: "message", message: { role: "assistant", stopReason: "toolUse", content: [{ type: "text", text: "Checking logs..." }] } },
    { type: "message", message: { role: "assistant", stopReason: "length", content: [{ type: "text", text: "Truncated..." }] } },
  ];
  assert.equal(protocol.extractLastAssistantText(entries), "Completed answer");
});

test("btw preserves mainSessionFile for normal personas and omits it for blind-tester", async () => {
  const agentDir = mkdtempSync(join(tmpdir(), "btw-blind-"));
  const larvaDist = join(agentDir, "npm", "node_modules", "pi-larva", "dist");
  mkdirSync(larvaDist, { recursive: true });
  writeFileSync(join(larvaDist, "pi-extension.js"), "export default function(){}\n");
  try {
    await withEnv(
      {
        PI_CODING_AGENT_DIR: agentDir,
        LARVA_PI_LAUNCHED: undefined,
        REX_BLOCK: "block:test-blind-parent",
        PI_BTW_PARENT_SOCK: undefined,
        PI_BTW_ATTACHMENT_ID: undefined,
        PI_BTW_SIDE_ID: undefined,
      },
      async () => {
        const parent = createHarnessHost({
          sessionFile: "/tmp/secret-parent-session.jsonl",
          branch: [
            { type: "compaction", details: { nunc: { slots: [{ id: "s1", text: "INTERNAL_SRC_NUNC_SECRET" }] } } },
            { type: "message", message: { role: "user", content: "Inspect INTERNAL_SRC_TURN_SECRET" } },
          ],
        });
        btwExtension(parent.api);
        await parent.emit("session_start", { reason: "startup" });

        const btwOpen = parent.tools.get("btw_open");
        const openRes = await btwOpen.execute("call-blind", { persona: "blind-tester", prompt: "Check CLI" }, undefined, undefined, parent.ctx);
        assert.equal(openRes.details.ok, true);
        const sideEnv = extractEnvFromRexArgs(parent.execCalls[0].args);
        assert.ok(sideEnv.PI_BTW_PARENT_SOCK && sideEnv.PI_BTW_SIDE_ID && sideEnv.PI_BTW_ATTACHMENT_ID);

        const side = createHarnessHost({
          sessionId: "sess-side-blind",
          sessionFile: undefined,
          cwd: "/tmp/workspace-blind",
          flags: { "larva-persona": "general" },
        });
        let activeSidePersona = "blind-tester";
        // Real pi-larva runtime-state payload shape: activePersona is { id, specDigest }
        side.api.events = {
          emit(channel, payload) {
            if (channel === "larva:get-runtime-state:v1" && typeof payload?.reply === "function") {
              payload.reply({
                schemaVersion: 1,
                readiness: "ready",
                activePersona: { id: activeSidePersona, specDigest: "sha256:deadbeef" },
              });
            }
          },
        };
        await withEnv(
          {
            REX_BLOCK: "block:side-blind",
            PI_BTW_PARENT_SOCK: sideEnv.PI_BTW_PARENT_SOCK,
            PI_BTW_ATTACHMENT_ID: sideEnv.PI_BTW_ATTACHMENT_ID,
            PI_BTW_SIDE_ID: sideEnv.PI_BTW_SIDE_ID,
          },
          async () => {
            btwExtension(side.api);
            await side.emit("session_start", { reason: "startup" });
            await waitFor(() => side.sentUserMessages.length === 1);
            const listRes = await parent.tools.get("btw_list").execute("list-blind", {}, undefined, undefined, parent.ctx);
            assert.equal(listRes.details.sides[0].persona, "blind-tester");
            const promptEvent = { systemPromptOptions: { sections: {} } };
            await side.emit("before_agent_start", promptEvent);
            const injected = promptEvent.systemPromptOptions.sections["btw_parent_context"];
            assert.ok(injected, "side should receive parent context section");
            assert.doesNotMatch(injected, /secret-parent-session\.jsonl/);
            assert.doesNotMatch(injected, /INTERNAL_SRC_NUNC_SECRET/);
            assert.doesNotMatch(injected, /INTERNAL_SRC_TURN_SECRET/);
            await side.emit("session_shutdown", { reason: "quit" });
          },
        );

        // Normal side switched mid-session into blind-tester must also scrub inherited parent context.
        const openNormal = await btwOpen.execute("call-normal", { persona: "general", context: "Public CLI contract" }, undefined, undefined, parent.ctx);
        assert.equal(openNormal.details.ok, true);
        const normEnv = extractEnvFromRexArgs(parent.execCalls[1].args);
        activeSidePersona = "general";
        const side2 = createHarnessHost({
          sessionId: "sess-side-switch",
          sessionFile: undefined,
          cwd: "/tmp/workspace-blind",
          flags: { "larva-persona": "general" },
        });
        side2.api.events = side.api.events;
        await withEnv(
          {
            REX_BLOCK: "block:side-switch",
            PI_BTW_PARENT_SOCK: normEnv.PI_BTW_PARENT_SOCK,
            PI_BTW_ATTACHMENT_ID: normEnv.PI_BTW_ATTACHMENT_ID,
            PI_BTW_SIDE_ID: normEnv.PI_BTW_SIDE_ID,
          },
          async () => {
            btwExtension(side2.api);
            await side2.emit("session_start", { reason: "startup" });
            const e1 = { systemPromptOptions: { sections: {} } };
            await side2.emit("before_agent_start", e1);
            assert.match(e1.systemPromptOptions.sections["btw_parent_context"], /INTERNAL_SRC_NUNC_SECRET/);

            activeSidePersona = "blind-tester";
            await side2.emit("agent_settled", {});
            const e2 = { systemPromptOptions: { sections: {} } };
            await side2.emit("before_agent_start", e2);
            assert.doesNotMatch(e2.systemPromptOptions.sections["btw_parent_context"], /secret-parent-session\.jsonl|INTERNAL_SRC_NUNC_SECRET|INTERNAL_SRC_TURN_SECRET/);
            assert.match(e2.systemPromptOptions.sections["btw_parent_context"], /Public CLI contract/);
            await side2.emit("session_shutdown", { reason: "quit" });
          },
        );
        await parent.emit("session_shutdown", { reason: "quit" });
      },
    );
  } finally {
    rmSync(agentDir, { recursive: true, force: true });
  }
});

test("btw_open reports launching vs opened on early hello, warns once on expiry, and flags early disconnect", async () => {
  await withEnv(
    {
      LARVA_PI_LAUNCHED: undefined,
      REX_BLOCK: "block:test-launch-states",
      PI_BTW_PARENT_SOCK: undefined,
      PI_BTW_ATTACHMENT_ID: undefined,
      PI_BTW_SIDE_ID: undefined,
    },
    async () => {
      let execBehavior = "noop";
      const main = createHarnessHost({
        sessionId: "sess-launch-states",
        async onExec(_cmd, args) {
          const env = extractEnvFromRexArgs(args);
          if (execBehavior === "early-hello" || execBehavior === "early-disconnect") {
            const conn = createConnection(env.PI_BTW_PARENT_SOCK);
            await new Promise((resolveConn, rejectConn) => {
              conn.once("error", rejectConn);
              conn.once("connect", () => {
                conn.write(
                  `${JSON.stringify({
                    op: "hello",
                    sideId: env.PI_BTW_SIDE_ID,
                    attachmentId: env.PI_BTW_ATTACHMENT_ID,
                    persona: "general",
                    topic: "Early hello",
                    status: "idle",
                    turnCount: 0,
                  })}\n`,
                );
              });
              conn.once("data", () => {
                if (execBehavior === "early-disconnect") {
                  conn.destroy();
                  setTimeout(resolveConn, 30);
                } else {
                  resolveConn();
                }
              });
            });
            if (execBehavior === "early-hello") {
              main._earlyConn = conn;
            }
          }
          return { stdout: "", stderr: "", code: 0, killed: false, truncated: false };
        },
      });

      btwExtension(main.api, { reservationTtlMs: 60 });
      await main.emit("session_start", { reason: "startup" });

      // 1. Normal async launch: returns "launching", then warns once when reservation expires.
      execBehavior = "noop";
      const launching = await main.tools.get("btw_open").execute("l1", {}, undefined, undefined, main.ctx);
      assert.equal(launching.isError, false);
      assert.equal(launching.details.status, "launching");
      await waitFor(() => main.notifications.some((n) => n.level === "warning" && /did not connect/i.test(n.msg)));
      const warningsAfterExpiry = main.notifications.filter((n) => n.level === "warning").length;
      assert.equal(warningsAfterExpiry, 1);

      // 2. Early hello arriving before rex exits: returns "opened" and emits no expiry warning.
      execBehavior = "early-hello";
      const opened = await main.tools.get("btw_open").execute("l2", {}, undefined, undefined, main.ctx);
      assert.equal(opened.isError, false);
      assert.equal(opened.details.status, "opened");
      await waitMs(100);
      assert.equal(main.notifications.filter((n) => n.level === "warning").length, 1);
      main._earlyConn?.destroy();

      // 3. Side connected and already disconnected before rex returned: reports launch_unconfirmed.
      execBehavior = "early-disconnect";
      const unconfirmed = await main.tools.get("btw_open").execute("l3", {}, undefined, undefined, main.ctx);
      assert.equal(unconfirmed.isError, true);
      assert.equal(unconfirmed.details.status, "launch_unconfirmed");

      await main.emit("session_shutdown", { reason: "quit" });
    },
  );
});

test("side delivers startup initialPrompt once after pre-hello reconnect without replaying on later reconnect", async () => {
  const sockDir = mkdtempSync(join(tmpdir(), "btw-recon-"));
  const sockPath = join(sockDir, "main.sock");
  let server;
  let helloCount = 0;
  const serverSockets = new Set();

  try {
    const side = createHarnessHost({
      sessionId: "sess-side-recon",
      sessionFile: undefined,
      cwd: "/tmp/w-recon",
      flags: { "larva-persona": "general" },
    });

    await withEnv(
      {
        LARVA_PI_LAUNCHED: undefined,
        REX_BLOCK: "block:side-recon",
        PI_BTW_PARENT_SOCK: sockPath,
        PI_BTW_ATTACHMENT_ID: "att-recon-1",
        PI_BTW_SIDE_ID: "side-recon-1",
      },
      async () => {
        btwExtension(side.api);
        // Socket does not exist yet: startup handshake fails and schedules reconnect.
        await side.emit("session_start", { reason: "startup" });
        assert.equal(side.sentUserMessages.length, 0);

        // Bind server so the scheduled reconnect receives welcome + initialPrompt.
        server = createServer((sock) => {
          serverSockets.add(sock);
          sock.on("close", () => serverSockets.delete(sock));
          const feed = protocol.createNdjsonFramer(
            (msg) => {
              if (msg.op === "hello") {
                helloCount += 1;
                sock.write(
                  `${JSON.stringify({
                    op: "welcome",
                    ok: true,
                    context: { cwd: "/tmp/w-recon", nuncStatus: "empty", nuncSlots: [], recentTurns: [] },
                    initialPrompt: "@src/app.ts explain /push",
                  })}\n`,
                );
              }
            },
            () => sock.destroy(),
          );
          sock.on("data", feed);
        });
        await new Promise((r) => server.listen(sockPath, r));

        await waitFor(() => side.sentUserMessages.length === 1);
        assert.deepEqual(side.sentUserMessages[0], {
          content: "@src/app.ts explain /push",
          options: { expandPromptTemplates: false },
        });

        // Force a second reconnect; initialPrompt must NOT replay.
        for (const s of serverSockets) s.destroy();
        await waitFor(() => helloCount >= 2);
        await waitMs(50);
        assert.equal(side.sentUserMessages.length, 1);

        await side.emit("session_shutdown", { reason: "quit" });
      },
    );
  } finally {
    for (const s of serverSockets) s.destroy();
    if (server) await new Promise((r) => server.close(r));
    rmSync(sockDir, { recursive: true, force: true });
  }
});

test("push releases dedupKey on pre-commit rejection, isolates ui.notify errors, and isolates compactionQueue siblings", async () => {
  await withEnv(
    {
      LARVA_PI_LAUNCHED: undefined,
      REX_BLOCK: "block:test-push-settle",
      PI_BTW_PARENT_SOCK: undefined,
      PI_BTW_ATTACHMENT_ID: undefined,
      PI_BTW_SIDE_ID: undefined,
    },
    async () => {
      const main = createHarnessHost({ sessionId: "sess-push-settle" });
      let failSendMessage = false;
      let failSendOnMatch = null;
      let failNotify = false;
      const origSendMessage = main.api.sendMessage;
      main.api.sendMessage = (message, opts) => {
        if (failSendMessage || (failSendOnMatch && String(message.content).includes(failSendOnMatch))) {
          throw new Error("simulated sendMessage failure");
        }
        return origSendMessage(message, opts);
      };
      const origNotify = main.ctx.ui.notify;
      main.ctx.ui.notify = (msg, level) => {
        if (failNotify) throw new Error("simulated ui notify failure");
        return origNotify(msg, level);
      };

      btwExtension(main.api);
      await main.emit("session_start", { reason: "startup" });
      await main.tools.get("btw_open").execute("o-settle", {}, undefined, undefined, main.ctx);
      const sideEnv = extractEnvFromRexArgs(main.execCalls[0].args);

      const conn = createConnection(sideEnv.PI_BTW_PARENT_SOCK);
      const received = [];
      const feed = protocol.createNdjsonFramer(
        (msg) => received.push(msg),
        () => conn.destroy(),
      );
      conn.on("data", feed);
      await new Promise((r) => conn.once("connect", r));
      conn.write(
        `${JSON.stringify({
          op: "hello",
          sideId: sideEnv.PI_BTW_SIDE_ID,
          attachmentId: sideEnv.PI_BTW_ATTACHMENT_ID,
          persona: "general",
          topic: "Push settlement",
          status: "idle",
          turnCount: 0,
        })}\n`,
      );
      await waitFor(() => received.some((m) => m.op === "welcome" && m.ok));

      // 1. Pre-commit sendMessage throw -> rejected AND dedupKey released so same reqId retries cleanly.
      failSendMessage = true;
      conn.write(`${JSON.stringify({ op: "push", reqId: "req-retry-1", sideId: sideEnv.PI_BTW_SIDE_ID, content: "Retryable finding", wake: false })}\n`);
      await waitFor(() => received.some((m) => m.op === "push_ack" && m.reqId === "req-retry-1" && m.status === "rejected"));
      assert.equal(main.sentMessages.length, 0);

      failSendMessage = false;
      conn.write(`${JSON.stringify({ op: "push", reqId: "req-retry-1", sideId: sideEnv.PI_BTW_SIDE_ID, content: "Retryable finding", wake: false })}\n`);
      await waitFor(() => received.some((m) => m.op === "push_ack" && m.reqId === "req-retry-1" && m.status === "accepted"));
      assert.equal(main.sentMessages.length, 1);

      // 2. Post-commit ui.notify throw -> still accepted AND duplicate retry does NOT double-deliver.
      failNotify = true;
      conn.write(`${JSON.stringify({ op: "push", reqId: "req-notify-1", sideId: sideEnv.PI_BTW_SIDE_ID, content: "Committed despite notify error", wake: false })}\n`);
      await waitFor(() => received.some((m) => m.op === "push_ack" && m.reqId === "req-notify-1" && m.status === "accepted"));
      assert.equal(main.sentMessages.length, 2);
      failNotify = false;

      conn.write(`${JSON.stringify({ op: "push", reqId: "req-notify-1", sideId: sideEnv.PI_BTW_SIDE_ID, content: "Committed despite notify error", wake: false })}\n`);
      await waitFor(() => received.some((m) => m.op === "push_ack" && m.reqId === "req-notify-1" && m.status === "duplicate"));
      assert.equal(main.sentMessages.length, 2);

      // 3. Compaction queue flush isolates a failing item from its healthy sibling.
      await main.emit("session_before_compact", {});
      conn.write(`${JSON.stringify({ op: "push", reqId: "req-q1", sideId: sideEnv.PI_BTW_SIDE_ID, content: "FAIL_THIS_ITEM", wake: false })}\n`);
      conn.write(`${JSON.stringify({ op: "push", reqId: "req-q2", sideId: sideEnv.PI_BTW_SIDE_ID, content: "HEALTHY_SIBLING", wake: false })}\n`);
      await waitFor(() => received.filter((m) => m.op === "push_ack" && m.status === "queued").length === 2);

      failSendOnMatch = "FAIL_THIS_ITEM";
      await main.emit("session_compact", { reason: "auto" });
      assert.equal(main.sentMessages.length, 3);
      assert.match(main.sentMessages[2].message.content, /HEALTHY_SIBLING/);
      failSendOnMatch = null;

      conn.destroy();
      await main.emit("session_shutdown", { reason: "quit" });
    },
  );
});

