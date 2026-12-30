#!/usr/bin/env node
/**
 * Portable, semantically inert UI/UX verification and visual comparison tool.
 *
 * Uses system Chromium/Chrome via `playwright-core` (no bundled browser download,
 * native OS sandbox enabled by default, automatic RADV Vulkan / SwiftShader WebGL2
 * profiles on headless Linux).
 *
 * Subcommands:
 *   doctor     Check host browser, playwright-core, WebGL2 profiles, and UI/CJK fonts.
 *   probe      Capture mechanical DOM/style/hit-test/canvas/dynamic telemetry + PNGs.
 *   compare    Stitch aligned 2-way or 3-way side-by-side PNG comparison sheets + stats.
 *   filmstrip  Capture sequential interaction frames into one labeled horizontal strip.
 *   tui        Run a CLI/TUI command inside a real PTY and render ANSI output to PNG.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const UI_VERIFY_PLUGIN_FILE_RE = /^ui_verify\.[a-z0-9][a-z0-9_-]*\.mjs$/;

async function loadUiVerifyPlugins() {
  const overrideDir = (process.env.UI_VERIFY_PLUGINS_DIR || "").trim();
  const dir = overrideDir ? path.resolve(overrideDir) : path.dirname(fileURLToPath(import.meta.url));
  let entries;
  try {
    entries = fs.readdirSync(dir).sort();
  } catch {
    return [];
  }
  const plugins = [];
  for (const name of entries) {
    if (!UI_VERIFY_PLUGIN_FILE_RE.test(name)) continue;
    const full = path.join(dir, name);
    let st;
    try {
      st = fs.lstatSync(full);
    } catch {
      continue;
    }
    if (st.isSymbolicLink() || !st.isFile()) continue;
    const mod = await import(pathToFileURL(full).href);
    const plugin = mod && typeof mod.default === "object" && mod.default !== null ? mod.default : mod;
    if (plugin && typeof plugin.prepare === "function" && typeof plugin.publish === "function") {
      plugins.push({ name, plugin });
    }
  }
  return plugins;
}

const DEFAULT_CACHE_MODULES = path.join(
  os.homedir(),
  ".pi",
  "agent",
  "cache",
  "ui-verify-deps",
  "node_modules",
);

function loadPlaywright() {
  const candidates = [
    process.env.UI_VERIFY_PLAYWRIGHT_PATH,
    process.env.PI_UI_VERIFY_DEPS_DIR,
    ...(process.env.NODE_PATH ? process.env.NODE_PATH.split(path.delimiter) : []),
    process.env.PI_CODING_AGENT_DIR
      ? path.join(process.env.PI_CODING_AGENT_DIR, "cache", "ui-verify-deps", "node_modules")
      : null,
    DEFAULT_CACHE_MODULES,
    path.join(process.cwd(), "node_modules"),
  ].filter(Boolean);
  const req = createRequire(import.meta.url);
  for (const base of candidates) {
    for (const pkg of ["playwright-core", "playwright"]) {
      const targets = base.endsWith(pkg)
        ? [base]
        : [path.join(base, pkg), path.join(base, "node_modules", pkg)];
      for (const target of targets) {
        if (fs.existsSync(target)) {
          return { mod: req(target), resolved: target };
        }
      }
    }
  }
  for (const pkg of ["playwright-core", "playwright"]) {
    try {
      const resolved = req.resolve(pkg);
      return { mod: req(resolved), resolved };
    } catch {
      // keep searching
    }
  }
  throw new Error(
    `playwright-core not found. Checked ${DEFAULT_CACHE_MODULES} and NODE_PATH. ` +
      "Install once with `npm --prefix ~/.pi/agent/cache/ui-verify-deps install --no-audit --no-fund playwright-core` " +
      "(or set PI_UI_VERIFY_DEPS_DIR / UI_VERIFY_PLAYWRIGHT_PATH).",
  );
}

function findBrowserExecutable() {
  const envBin = (process.env.UI_VERIFY_BROWSER || "").trim();
  if (envBin && fs.existsSync(envBin)) return envBin;
  const candidates =
    process.platform === "darwin"
      ? [
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          "/Applications/Chromium.app/Contents/MacOS/Chromium",
          "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
          "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
        ]
      : [
          "/usr/bin/chromium-browser",
          "/usr/bin/chromium",
          "/usr/bin/google-chrome",
          "/usr/bin/google-chrome-stable",
        ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  for (const name of ["chromium-browser", "chromium", "google-chrome"]) {
    const res = spawnSync("which", [name], { encoding: "utf8" });
    if (res.status === 0 && res.stdout.trim()) return res.stdout.trim();
  }
  throw new Error(
    "No system Chromium/Chrome executable found. Set UI_VERIFY_BROWSER or install system chromium.",
  );
}

function hasLinuxRenderNode() {
  return process.platform === "linux" && fs.existsSync("/dev/dri/renderD128");
}

function buildChromiumArgs(gpuMode, noSandbox) {
  const args = ["--headless=new", "--disable-dev-shm-usage", "--font-render-hinting=none"];
  if (noSandbox) args.push("--no-sandbox");
  const effectiveGpu =
    gpuMode === "auto"
      ? process.platform === "linux"
        ? hasLinuxRenderNode()
          ? "vulkan"
          : "swiftshader"
        : "default"
      : gpuMode;

  if (effectiveGpu === "vulkan") {
    args.push(
      "--use-gl=angle",
      "--use-angle=vulkan",
      "--enable-features=Vulkan",
      "--ignore-gpu-blocklist",
    );
  } else if (effectiveGpu === "swiftshader") {
    args.push("--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader");
  }
  return { args, effectiveGpu };
}

async function launchBrowser({ gpu = "auto", noSandbox = false } = {}) {
  const { mod: pw, resolved: pwPath } = loadPlaywright();
  const executablePath = findBrowserExecutable();
  const envNoSandbox = /^(1|true|yes)$/i.test((process.env.UI_VERIFY_NO_SANDBOX || "").trim());
  const effectiveNoSandbox = Boolean(noSandbox || envNoSandbox);
  const { args, effectiveGpu } = buildChromiumArgs(gpu, effectiveNoSandbox);
  const browser = await pw.chromium.launch({
    executablePath,
    headless: true,
    args,
  });
  return { browser, executablePath, pwPath, effectiveGpu, args, noSandbox: effectiveNoSandbox };
}

function parseFlags(argv) {
  const positional = [];
  const flags = {};
  const multi = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith("--")) {
      positional.push(token);
      continue;
    }
    const eq = token.indexOf("=");
    let key;
    let val;
    if (eq > 2) {
      key = token.slice(2, eq);
      val = token.slice(eq + 1);
    } else {
      key = token.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        val = next;
        i++;
      } else {
        val = true;
      }
    }
    flags[key] = val;
    if (!multi[key]) multi[key] = [];
    multi[key].push(val);
  }
  return { positional, flags, multi };
}

function resolveTargetUrl(raw) {
  if (/^(https?|file|data):\/\//i.test(raw) || raw.startsWith("data:")) return raw;
  const resolved = path.resolve(raw);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Target path does not exist: ${resolved}`);
  }
  return pathToFileURL(resolved).href;
}

function parseViewports(raw) {
  const str = typeof raw === "string" && raw.trim() ? raw : "1440x900";
  return str.split(",").map((part) => {
    const m = /^(\d+)x(\d+)$/i.exec(part.trim());
    if (!m) throw new Error(`Invalid viewport "${part}" (expected WxH, e.g. 1440x900)`);
    return { width: Number(m[1]), height: Number(m[2]) };
  });
}

const NETWORK_THROTTLE_PRESETS = {
  none: null,
  "slow-4g": {
    offline: false,
    latency: 562.5,
    downloadThroughput: Math.floor(((1.6 * 1000 * 1000) / 8) * 0.9),
    uploadThroughput: Math.floor(((750 * 1000) / 8) * 0.9),
  },
  "fast-3g": {
    offline: false,
    latency: 150,
    downloadThroughput: Math.floor((1.5 * 1000 * 1000) / 8),
    uploadThroughput: Math.floor((750 * 1000) / 8),
  },
};

const MAX_LAYOUT_SHIFT_EVENTS = 64;
const MAX_LAYOUT_SHIFT_SOURCES = 6;
const CLS_SESSION_GAP_MS = 1000;
const CLS_SESSION_WINDOW_MS = 5000;

function computeSessionWindowCls(entries) {
  let maxVal = 0;
  let winVal = 0;
  let winStart = -Infinity;
  let prevT = -Infinity;
  for (const e of entries || []) {
    if (!e || e.after_input) continue;
    const t = Number(e.t);
    const value = Number(e.value);
    if (!Number.isFinite(t) || !Number.isFinite(value) || value <= 0) continue;
    if (t - prevT >= CLS_SESSION_GAP_MS || t - winStart >= CLS_SESSION_WINDOW_MS) {
      winStart = t;
      winVal = 0;
    }
    winVal += value;
    prevT = t;
    if (winVal > maxVal) maxVal = winVal;
  }
  return Number(maxVal.toFixed(4));
}

function summarizeLayoutShifts(raw) {
  const events = Array.isArray(raw?.events) ? raw.events : [];
  const cls = Number.isFinite(Number(raw?.max_cls))
    ? Number(Number(raw.max_cls).toFixed(4))
    : computeSessionWindowCls(events);
  const layoutShifts = Number(raw?.non_input_shifts) || 0;
  const interactiveLayoutShifts = Number(raw?.interactive_non_input_shifts) || 0;
  const afterInputShifts = Number(raw?.after_input_shifts) || 0;
  return {
    cls,
    layout_shifts: layoutShifts,
    interactive_layout_shifts: interactiveLayoutShifts,
    after_input_shifts: afterInputShifts,
    events,
    truncated: Boolean(raw?.truncated),
  };
}

function mimeForImage(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".webp") return "image/webp";
  return "image/png";
}

function fileToDataUri(filePath) {
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) throw new Error(`Image not found: ${resolved}`);
  const b64 = fs.readFileSync(resolved).toString("base64");
  return `data:${mimeForImage(resolved)};base64,${b64}`;
}

async function analyzePngBufferInPage(page, pngBuffer) {
  const uri = `data:image/png;base64,${pngBuffer.toString("base64")}`;
  return page.evaluate(async (dataUri) => {
    const img = new Image();
    img.src = dataUri;
    await img.decode();
    const w = Math.min(img.naturalWidth, 320);
    const h = Math.max(1, Math.round((img.naturalHeight / Math.max(1, img.naturalWidth)) * w));
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h).data;
    const total = w * h;
    let sum = 0;
    let sumSq = 0;
    let nearWhite = 0;
    let nearBlack = 0;
    for (let i = 0; i < data.length; i += 4) {
      const luma = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
      sum += luma;
      sumSq += luma * luma;
      if (luma >= 248) nearWhite++;
      if (luma <= 10) nearBlack++;
    }
    const mean = sum / Math.max(1, total);
    const variance = Math.max(0, sumSq / Math.max(1, total) - mean * mean);
    return {
      width: img.naturalWidth,
      height: img.naturalHeight,
      mean_luma: Number(mean.toFixed(2)),
      std_luma: Number(Math.sqrt(variance).toFixed(2)),
      near_white_pct: Number(((nearWhite / Math.max(1, total)) * 100).toFixed(2)),
      near_black_pct: Number(((nearBlack / Math.max(1, total)) * 100).toFixed(2)),
    };
  }, uri);
}

// ---------------------------------------------------------------------------
// Subcommand: doctor
// ---------------------------------------------------------------------------
async function cmdDoctor(flags) {
  const noSandbox = Boolean(flags["no-sandbox"]);
  const report = {
    ok: true,
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    display_env: Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY),
    linux_dri_render_node: hasLinuxRenderNode(),
    playwright_core: null,
    browser_executable: null,
    browser_version: null,
    webgl2_profiles: {},
    fonts: {},
    errors: [],
  };

  try {
    const { resolved } = loadPlaywright();
    report.playwright_core = resolved;
  } catch (err) {
    report.ok = false;
    report.errors.push(String(err.message || err));
  }

  try {
    const exe = findBrowserExecutable();
    report.browser_executable = exe;
    const ver = spawnSync(exe, ["--version"], { encoding: "utf8", timeout: 5000 });
    report.browser_version = (ver.stdout || ver.stderr || "").trim();
  } catch (err) {
    report.ok = false;
    report.errors.push(String(err.message || err));
  }

  if (report.ok) {
    const profiles =
      process.platform === "linux"
        ? hasLinuxRenderNode()
          ? ["vulkan", "swiftshader"]
          : ["swiftshader"]
        : ["default"];
    for (const prof of profiles) {
      let browser;
      try {
        const launched = await launchBrowser({ gpu: prof, noSandbox });
        browser = launched.browser;
        const ctx = await browser.newContext({
          viewport: { width: 320, height: 240 },
          deviceScaleFactor: 2,
        });
        const page = await ctx.newPage();
        const gl = await page.evaluate(() => {
          const c = document.createElement("canvas");
          const g = c.getContext("webgl2");
          const ext = g ? g.getExtension("WEBGL_debug_renderer_info") : null;
          return {
            webgl2: Boolean(g),
            dpr: window.devicePixelRatio,
            renderer: ext ? g.getParameter(ext.UNMASKED_RENDERER_WEBGL) : null,
          };
        });
        report.webgl2_profiles[prof] = { ok: true, sandbox: !launched.noSandbox, ...gl };
      } catch (err) {
        report.ok = false;
        report.webgl2_profiles[prof] = { ok: false, error: String(err.message || err) };
        report.errors.push(`profile=${prof}: ${err.message || err}`);
      } finally {
        if (browser) await browser.close();
      }
    }
  }

  if (process.platform === "linux") {
    const fc = spawnSync("fc-list", [":", "family"], { encoding: "utf8", timeout: 5000 });
    if (fc.status === 0) {
      const families = new Set(
        fc.stdout
          .split(/\r?\n/)
          .flatMap((line) => line.split(","))
          .map((s) => s.trim())
          .filter(Boolean),
      );
      for (const want of ["Inter", "IBM Plex Sans", "JetBrains Mono", "Noto Sans", "Noto Sans CJK SC"]) {
        report.fonts[want] = families.has(want);
      }
      report.fonts.total_families = families.size;
    } else {
      report.fonts.error = "fc-list unavailable";
    }
  } else {
    report.fonts.note = "macOS CoreText system fonts";
  }

  console.log(JSON.stringify(report, null, 2));
  process.exit(report.ok ? 0 : 1);
}

// ---------------------------------------------------------------------------
// Subcommand: probe
// ---------------------------------------------------------------------------
async function cmdProbe(positional, flags, multi) {
  if (!positional[0]) {
    throw new Error("Usage: ui_verify.mjs probe <url-or-file> [options]");
  }
  const url = resolveTargetUrl(positional[0]);
  const viewports = parseViewports(flags.viewport);
  const theme = flags.theme === "dark" ? "dark" : "light";
  const dpr = Number(flags.dpr || 2);
  const gpu = typeof flags.gpu === "string" ? flags.gpu : "auto";
  const noSandbox = Boolean(flags["no-sandbox"]);
  const waitMs = Number(flags["wait-ms"] ?? 300);
  const idleMs = Number(flags["idle-ms"] ?? 800);
  const throttle = typeof flags.throttle === "string" ? flags.throttle.trim().toLowerCase() : "none";
  if (!Object.prototype.hasOwnProperty.call(NETWORK_THROTTLE_PRESETS, throttle)) {
    throw new Error(
      `Invalid --throttle "${flags.throttle}" (expected one of: ${Object.keys(NETWORK_THROTTLE_PRESETS).join(", ")})`,
    );
  }
  const disableCache = Boolean(flags["disable-cache"]) || throttle !== "none";
  let maxCls = null;
  if (flags["max-cls"] !== undefined) {
    if (flags["max-cls"] === true || String(flags["max-cls"]).trim() === "") {
      throw new Error("Invalid --max-cls (expected a non-negative number, e.g. 0.1)");
    }
    const parsedMaxCls = Number(flags["max-cls"]);
    if (!Number.isFinite(parsedMaxCls) || parsedMaxCls < 0) {
      throw new Error(`Invalid --max-cls "${flags["max-cls"]}" (expected a non-negative number)`);
    }
    maxCls = parsedMaxCls;
  }
  const networkProfile = {
    throttle,
    cache_disabled: disableCache,
    applies_to_url: /^https?:\/\//i.test(url),
  };
  const waitSelector = typeof flags["wait-selector"] === "string" ? flags["wait-selector"] : null;
  const expectVisible =
    typeof flags["expect-visible"] === "string" && flags["expect-visible"].trim()
      ? flags["expect-visible"]
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
  const toggleSelector = typeof flags["toggle-selector"] === "string" ? flags["toggle-selector"] : null;
  const canvasSelector = typeof flags["canvas-selector"] === "string" ? flags["canvas-selector"] : null;
  const dblclickSelector =
    typeof flags["dblclick-selector"] === "string" ? flags["dblclick-selector"] : null;
  const screenshotBase = typeof flags.screenshot === "string" ? flags.screenshot : null;
  const outDir = typeof flags["out-dir"] === "string" ? path.resolve(flags["out-dir"]) : null;
  const crops = (multi.crop || [])
    .filter((v) => typeof v === "string" && v.includes(":"))
    .map((spec) => {
      const idx = spec.indexOf(":");
      return { name: spec.slice(0, idx).trim(), selector: spec.slice(idx + 1).trim() };
    });

  if (outDir) fs.mkdirSync(outDir, { recursive: true });

  const plugins = await loadUiVerifyPlugins();
  const activePlugins = [];
  const defaultSummary = `ui_verify probe (${viewports.map((v) => `${v.width}x${v.height}`).join(",")}, ${theme})`;
  for (const entry of plugins) {
    const session = await entry.plugin.prepare("probe", flags, { defaultSummary });
    if (session) activePlugins.push({ ...entry, session });
  }
  const needsScreenshotBuffer = activePlugins.some((p) => p.session.needsScreenshotBuffer !== false);
  const capturedPngs = [];

  const { browser, executablePath, effectiveGpu } = await launchBrowser({ gpu, noSandbox });
  const results = [];
  const allIssues = [];

  try {
    for (const vp of viewports) {
      const vpTag = `${vp.width}x${vp.height}`;
      const context = await browser.newContext({
        viewport: vp,
        deviceScaleFactor: dpr,
        colorScheme: theme,
      });
      const page = await context.newPage();

      if (disableCache || NETWORK_THROTTLE_PRESETS[throttle]) {
        const cdp = await context.newCDPSession(page);
        await cdp.send("Network.enable");
        if (disableCache) {
          await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
        }
        if (NETWORK_THROTTLE_PRESETS[throttle]) {
          await cdp.send("Network.emulateNetworkConditions", NETWORK_THROTTLE_PRESETS[throttle]);
        }
      }

      // Install CLS & layout-shift source observer before page scripts run.
      await page.addInitScript(
        ({ maxEvents, maxSources, gapMs, windowMs }) => {
          const INTERACTIVE_SEL =
            'button,a[href],input,select,textarea,summary,[role="button"],[role="link"],[role="menuitem"],[role="tab"],[role="checkbox"],[role="radio"],[role="switch"],[tabindex]:not([tabindex="-1"])';
          const roundRect = (r) =>
            r
              ? {
                  x: Number(r.x.toFixed(1)),
                  y: Number(r.y.toFixed(1)),
                  w: Number(r.width.toFixed(1)),
                  h: Number(r.height.toFixed(1)),
                }
              : null;
          const describeNode = (node) => {
            if (!node || node.nodeType !== 1) return { selector: "(detached)", interactive: false };
            const tag = node.tagName.toLowerCase();
            let selector = tag;
            if (node.id && /^[A-Za-z0-9_-]{1,64}$/.test(node.id)) {
              selector = `${tag}#${node.id}`;
            } else {
              const tid = node.getAttribute && node.getAttribute("data-testid");
              if (tid && /^[A-Za-z0-9_.:-]{1,64}$/.test(tid)) {
                selector = `${tag}[data-testid="${tid}"]`;
              } else if (typeof node.className === "string" && node.className.trim()) {
                const classes = node.className
                  .trim()
                  .split(/\s+/)
                  .filter((c) => /^[A-Za-z0-9_-]{1,48}$/.test(c))
                  .slice(0, 2);
                if (classes.length) selector = `${tag}.${classes.join(".")}`;
              }
            }
            const interactive = Boolean(node.closest && node.closest(INTERACTIVE_SEL));
            return { selector, interactive };
          };
          let winVal = 0;
          let winStart = -Infinity;
          let prevT = -Infinity;
          window.__uiVerify = {
            max_cls: 0,
            non_input_shifts: 0,
            interactive_non_input_shifts: 0,
            after_input_shifts: 0,
            truncated: false,
            events: [],
          };
          try {
            const po = new PerformanceObserver((list) => {
              for (const entry of list.getEntries()) {
                const value = Number(entry.value || 0);
                const t = Number(entry.startTime || 0);
                if (!Number.isFinite(value) || value <= 0 || !Number.isFinite(t)) continue;
                const afterInput = Boolean(entry.hadRecentInput);
                const rawSources = Array.isArray(entry.sources) ? entry.sources : [];
                const sources = [];
                let anyInteractive = false;
                for (let i = 0; i < rawSources.length; i++) {
                  const s = rawSources[i];
                  const info = describeNode(s && s.node);
                  if (info.interactive) anyInteractive = true;
                  if (sources.length < maxSources) {
                    const from = roundRect(s && s.previousRect);
                    const to = roundRect(s && s.currentRect);
                    sources.push({
                      selector: info.selector,
                      interactive: info.interactive,
                      from,
                      to,
                      dx: from && to ? Number((to.x - from.x).toFixed(1)) : 0,
                      dy: from && to ? Number((to.y - from.y).toFixed(1)) : 0,
                    });
                  }
                }
                if (afterInput) {
                  window.__uiVerify.after_input_shifts += 1;
                } else {
                  if (t - prevT >= gapMs || t - winStart >= windowMs) {
                    winStart = t;
                    winVal = 0;
                  }
                  winVal += value;
                  prevT = t;
                  if (winVal > window.__uiVerify.max_cls) {
                    window.__uiVerify.max_cls = winVal;
                  }
                  window.__uiVerify.non_input_shifts += 1;
                  if (anyInteractive) window.__uiVerify.interactive_non_input_shifts += 1;
                }
                if (window.__uiVerify.events.length < maxEvents) {
                  window.__uiVerify.events.push({
                    t: Number(t.toFixed(1)),
                    value: Number(value.toFixed(4)),
                    after_input: afterInput,
                    sources,
                  });
                } else {
                  window.__uiVerify.truncated = true;
                }
              }
            });
            po.observe({ type: "layout-shift", buffered: true });
          } catch {
            // ignore if unsupported
          }
        },
        {
          maxEvents: MAX_LAYOUT_SHIFT_EVENTS,
          maxSources: MAX_LAYOUT_SHIFT_SOURCES,
          gapMs: CLS_SESSION_GAP_MS,
          windowMs: CLS_SESSION_WINDOW_MS,
        },
      );

      const consoleErrors = [];
      const pageErrors = [];
      const failedRequests = [];
      page.on("console", (msg) => {
        if (msg.type() === "error") consoleErrors.push(msg.text());
      });
      page.on("pageerror", (err) => pageErrors.push(String(err.message || err)));
      page.on("requestfailed", (req) => {
        failedRequests.push({
          url: req.url(),
          method: req.method(),
          failure: req.failure()?.errorText || "failed",
        });
      });
      page.on("response", (res) => {
        if (res.status() >= 400) {
          failedRequests.push({
            url: res.url(),
            method: res.request().method(),
            status: res.status(),
          });
        }
      });

      await page.goto(url, { waitUntil: "load", timeout: 30000 });
      if (waitSelector) {
        await page.waitForSelector(waitSelector, { state: "visible", timeout: 15000 });
      }
      if (waitMs > 0) await page.waitForTimeout(waitMs);

      const domAudit = await page.evaluate((expectedSels) => {
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const overflowX = Math.max(
          0,
          Math.round(document.documentElement.scrollWidth - document.documentElement.clientWidth),
        );

        const isVisible = (el) => {
          const cs = getComputedStyle(el);
          if (cs.display === "none" || cs.visibility === "hidden" || parseFloat(cs.opacity) === 0) {
            return false;
          }
          const r = el.getBoundingClientRect();
          return r.width > 0.5 && r.height > 0.5;
        };

        const describe = (el) => {
          const tag = el.tagName.toLowerCase();
          const id = el.id ? `#${el.id}` : "";
          const cls =
            typeof el.className === "string" && el.className.trim()
              ? "." + el.className.trim().split(/\s+/).slice(0, 2).join(".")
              : "";
          const txt = (el.innerText || el.getAttribute("aria-label") || "").trim().slice(0, 32);
          return `${tag}${id}${cls}${txt ? `("${txt}")` : ""}`;
        };

        const brokenMedia = [];
        for (const img of document.querySelectorAll("img")) {
          if (isVisible(img) && (!img.complete || img.naturalWidth === 0)) {
            brokenMedia.push({ kind: "img", target: describe(img), src: img.getAttribute("src") });
          }
        }
        for (const svg of document.querySelectorAll("svg")) {
          const cs = getComputedStyle(svg);
          if (cs.display === "none" || cs.visibility === "hidden") continue;
          const r = svg.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) {
            brokenMedia.push({ kind: "svg_zero_box", target: describe(svg) });
          }
        }

        const interactiveSel =
          'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="tab"]';
        const occludedControls = [];
        const clippedLabels = [];
        const tierSignatures = new Map();

        for (const el of document.querySelectorAll(interactiveSel)) {
          if (!isVisible(el)) continue;
          const cs = getComputedStyle(el);
          if (cs.pointerEvents === "none") continue;
          const r = el.getBoundingClientRect();
          // Only hit-test controls inside the current viewport.
          if (r.right > 0 && r.left < vw && r.bottom > 0 && r.top < vh) {
            const cx = Math.min(vw - 1, Math.max(0, r.left + r.width / 2));
            const cy = Math.min(vh - 1, Math.max(0, r.top + r.height / 2));
            const hits = document.elementsFromPoint(cx, cy);
            const top = hits[0];
            if (top && top !== el && !el.contains(top) && !top.contains(el)) {
              occludedControls.push({
                target: describe(el),
                covered_by: describe(top),
                rect: {
                  x: Math.round(r.x),
                  y: Math.round(r.y),
                  w: Math.round(r.width),
                  h: Math.round(r.height),
                },
              });
            }
          }
          // Check text clipping without tooltip escape.
          if (
            (el.tagName === "BUTTON" || el.getAttribute("role") === "tab") &&
            el.scrollWidth > el.clientWidth + 2 &&
            !el.getAttribute("title") &&
            !el.getAttribute("aria-label")
          ) {
            clippedLabels.push({
              target: describe(el),
              scrollWidth: Math.round(el.scrollWidth),
              clientWidth: Math.round(el.clientWidth),
            });
          }
          // Materiality tier observation (pure inert signature grouping).
          const sig = JSON.stringify({
            tag: el.getAttribute("role") || el.tagName.toLowerCase(),
            bg: cs.backgroundColor,
            border: `${cs.borderTopWidth} ${cs.borderTopColor}`,
            radius: cs.borderRadius,
            weight: cs.fontWeight,
          });
          tierSignatures.set(sig, (tierSignatures.get(sig) || 0) + 1);
        }

        // Also check visible headings for unescaped clipping.
        for (const h of document.querySelectorAll("h1, h2, h3")) {
          if (!isVisible(h)) continue;
          if (h.scrollWidth > h.clientWidth + 2 && !h.getAttribute("title")) {
            clippedLabels.push({
              target: describe(h),
              scrollWidth: Math.round(h.scrollWidth),
              clientWidth: Math.round(h.clientWidth),
            });
          }
        }

        const expectedVisibility = expectedSels.map((sel) => {
          const el = document.querySelector(sel);
          if (!el) return { selector: sel, found: false, visible: false, in_viewport: false };
          const vis = isVisible(el);
          const r = el.getBoundingClientRect();
          const inVp = vis && r.right > 0 && r.left < vw && r.bottom > 0 && r.top < vh;
          return {
            selector: sel,
            found: true,
            visible: vis,
            in_viewport: inVp,
            rect: {
              x: Math.round(r.x),
              y: Math.round(r.y),
              w: Math.round(r.width),
              h: Math.round(r.height),
            },
          };
        });

        const bodyCs = getComputedStyle(document.body);
        const codeEl = document.querySelector("code, pre, .mono");
        const loadedFonts = Array.from(document.fonts || [])
          .filter((f) => f.status === "loaded")
          .map((f) => f.family);

        return {
          overflow_x: overflowX,
          broken_media: brokenMedia,
          occluded_controls: occludedControls.slice(0, 20),
          clipped_labels: clippedLabels.slice(0, 20),
          expected_visible: expectedVisibility,
          control_tier_count: tierSignatures.size,
          control_tiers: Array.from(tierSignatures.entries())
            .slice(0, 12)
            .map(([sig, count]) => ({ ...JSON.parse(sig), count })),
          fonts: {
            body_computed: bodyCs.fontFamily,
            code_computed: codeEl ? getComputedStyle(codeEl).fontFamily : null,
            loaded_webfonts: [...new Set(loadedFonts)],
          },
        };
      }, expectVisible);

      // Canvas / WebGL2 pixel liveness check using element.screenshot() (works even with preserveDrawingBuffer: false).
      const canvasLiveness = [];
      const canvasLoc = page.locator(canvasSelector || "canvas");
      const canvasCount = Math.min(await canvasLoc.count(), 6);
      for (let i = 0; i < canvasCount; i++) {
        const loc = canvasLoc.nth(i);
        const box = await loc.boundingBox();
        if (!box || box.width < 2 || box.height < 2) continue;
        const buf = await loc.screenshot({ type: "png" });
        const stats = await analyzePngBufferInPage(page, buf);
        const glInfo = await loc.evaluate((el) => {
          const isCanvas = el.tagName === "CANVAS";
          let renderer = null;
          if (isCanvas) {
            try {
              const g = el.getContext("webgl2") || el.getContext("webgl");
              const ext = g ? g.getExtension("WEBGL_debug_renderer_info") : null;
              if (ext) renderer = g.getParameter(ext.UNMASKED_RENDERER_WEBGL);
            } catch {
              // context already owned by 2d or restricted
            }
          }
          return {
            tag: el.tagName.toLowerCase(),
            id: el.id || null,
            renderer,
          };
        });
        canvasLiveness.push({
          index: i,
          ...glInfo,
          css_box: {
            x: Math.round(box.x),
            y: Math.round(box.y),
            w: Math.round(box.width),
            h: Math.round(box.height),
          },
          ...stats,
          looks_blank: stats.std_luma < 1.5,
        });
      }

      // Dynamic interaction checks (reflow on toggle, realistic jittered double-click, idle CLS & rAF).
      const dynamic = {
        reflow_delta_px: null,
        dblclick: null,
        idle: null,
      };

      if (toggleSelector) {
        const measureSel = canvasSelector || "main, canvas, [role='main']";
        const before = await page.evaluate((sel) => {
          const el = document.querySelector(sel);
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { x: r.x, y: r.y, w: r.width, h: r.height };
        }, measureSel);
        await page.locator(toggleSelector).first().click({ timeout: 5000 });
        await page.waitForTimeout(250);
        const after = await page.evaluate((sel) => {
          const el = document.querySelector(sel);
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { x: r.x, y: r.y, w: r.width, h: r.height };
        }, measureSel);
        if (before && after) {
          dynamic.reflow_delta_px = {
            selector: measureSel,
            dx: Number((after.x - before.x).toFixed(2)),
            dy: Number((after.y - before.y).toFixed(2)),
            dw: Number((after.w - before.w).toFixed(2)),
            dh: Number((after.h - before.h).toFixed(2)),
          };
        }
        // Toggle back to leave resting state clean for screenshots unless skipped.
        await page.locator(toggleSelector).first().click({ timeout: 5000 }).catch(() => {});
        await page.waitForTimeout(200);
      }

      if (dblclickSelector) {
        const box = await page.locator(dblclickSelector).first().boundingBox();
        if (box) {
          const cx = box.x + box.width / 2;
          const cy = box.y + box.height / 2;
          await page.mouse.move(cx, cy);
          await page.mouse.down();
          await page.mouse.up();
          await page.waitForTimeout(185);
          await page.mouse.move(cx + 4, cy - 3);
          await page.mouse.down();
          await page.mouse.up();
          await page.waitForTimeout(150);
          dynamic.dblclick = { selector: dblclickSelector, dispatched: true, slop_px: [4, -3] };
        } else {
          dynamic.dblclick = { selector: dblclickSelector, dispatched: false, reason: "no_box" };
        }
      }

      if (idleMs > 0) {
        dynamic.idle = await page.evaluate(async (ms) => {
          // Count DOM subtree full clears (e.g. innerHTML = "" flicker).
          let removedNodes = 0;
          const mo = new MutationObserver((muts) => {
            for (const m of muts) removedNodes += m.removedNodes.length;
          });
          mo.observe(document.body, { childList: true, subtree: true });

          // Hook requestAnimationFrame briefly to observe app-owned idle spin.
          let appRafCalls = 0;
          const origRaf = window.requestAnimationFrame.bind(window);
          window.requestAnimationFrame = (cb) => {
            appRafCalls++;
            return origRaf(cb);
          };
          try {
            await new Promise((r) => setTimeout(r, ms));
          } finally {
            window.requestAnimationFrame = origRaf;
            mo.disconnect();
          }
          return {
            window_ms: ms,
            app_raf_calls: appRafCalls,
            dom_removed_nodes: removedNodes,
          };
        }, idleMs);
      }

      const rawLayoutShifts = await page.evaluate(() => window.__uiVerify || null);
      const layoutStability = summarizeLayoutShifts(rawLayoutShifts);
      if (dynamic.idle) {
        dynamic.idle.cls = layoutStability.cls;
        dynamic.idle.layout_shifts = layoutStability.layout_shifts;
      }

      // Run optional plugin per-viewport hooks immediately before screenshot capture.
      const pluginViewportData = [];
      for (const active of activePlugins) {
        if (typeof active.plugin.captureViewport === "function") {
          pluginViewportData.push(
            await active.plugin.captureViewport(active.session, {
              page,
              fullPage: Boolean(flags["full-page"]),
              flags,
              vp,
              vpTag,
              dpr,
              theme,
            }),
          );
        } else {
          pluginViewportData.push(null);
        }
      }

      // Screenshots & 1:1 element crops.
      let screenshotPath = null;
      let screenshotBuf = null;
      if (screenshotBase) {
        if (viewports.length === 1) {
          screenshotPath = path.resolve(screenshotBase);
        } else {
          const parsed = path.parse(path.resolve(screenshotBase));
          screenshotPath = path.join(parsed.dir, `${parsed.name}_${vpTag}${parsed.ext || ".png"}`);
        }
        fs.mkdirSync(path.dirname(screenshotPath), { recursive: true });
        screenshotBuf = await page.screenshot({
          path: screenshotPath,
          fullPage: Boolean(flags["full-page"]),
        });
      } else if (needsScreenshotBuffer) {
        screenshotBuf = await page.screenshot({ fullPage: Boolean(flags["full-page"]) });
      }
      if (needsScreenshotBuffer && screenshotBuf) {
        capturedPngs.push({
          vpTag,
          width: vp.width,
          height: vp.height,
          dpr,
          theme,
          buffer: screenshotBuf,
          pluginData: pluginViewportData,
        });
      }

      const cropPaths = {};
      for (const crop of crops) {
        const loc = page.locator(crop.selector).first();
        if ((await loc.count()) > 0 && (await loc.isVisible())) {
          const dir = outDir || (screenshotPath ? path.dirname(screenshotPath) : os.tmpdir());
          fs.mkdirSync(dir, { recursive: true });
          const dest = path.join(dir, `crop_${crop.name}_${vpTag}.png`);
          await loc.screenshot({ path: dest });
          cropPaths[crop.name] = dest;
        } else {
          cropPaths[crop.name] = null;
        }
      }

      // Assemble deterministic mechanical issue list (pure physical/runtime facts).
      const issues = [];
      if (consoleErrors.length) issues.push(`console_errors(${consoleErrors.length})`);
      if (pageErrors.length) issues.push(`page_errors(${pageErrors.length})`);
      if (failedRequests.length) issues.push(`failed_requests(${failedRequests.length})`);
      if (domAudit.overflow_x > 0) issues.push(`overflow_x(${domAudit.overflow_x}px)`);
      if (domAudit.broken_media.length) issues.push(`broken_media(${domAudit.broken_media.length})`);
      if (domAudit.occluded_controls.length) {
        issues.push(`occluded_controls(${domAudit.occluded_controls.length})`);
      }
      if (domAudit.clipped_labels.length) {
        issues.push(`clipped_labels(${domAudit.clipped_labels.length})`);
      }
      for (const ev of domAudit.expected_visible) {
        if (!ev.visible || !ev.in_viewport) issues.push(`expected_visible_failed(${ev.selector})`);
      }
      for (const cv of canvasLiveness) {
        if (cv.looks_blank) issues.push(`blank_canvas(index=${cv.index},mean=${cv.mean_luma})`);
      }
      if (
        dynamic.reflow_delta_px &&
        (Math.abs(dynamic.reflow_delta_px.dx) > 1 || Math.abs(dynamic.reflow_delta_px.dw) > 1)
      ) {
        issues.push(
          `reflow_jump(dx=${dynamic.reflow_delta_px.dx},dw=${dynamic.reflow_delta_px.dw})`,
        );
      }
      if (maxCls !== null && layoutStability.cls > maxCls) {
        issues.push(`cls_exceeded(cls=${layoutStability.cls},max=${maxCls})`);
      }
      for (const iss of issues) allIssues.push(`${vpTag}:${iss}`);

      results.push({
        viewport: vpTag,
        dpr,
        theme,
        screenshot: screenshotPath,
        crops: cropPaths,
        console_errors: consoleErrors,
        page_errors: pageErrors,
        failed_requests: failedRequests,
        ...domAudit,
        canvas_liveness: canvasLiveness,
        layout_stability: layoutStability,
        dynamic,
        issues,
      });

      await context.close();
    }
  } finally {
    await browser.close();
  }

  const output = {
    ok: allIssues.length === 0,
    target: url,
    browser_executable: executablePath,
    gpu_profile: effectiveGpu,
    network_profile: networkProfile,
    issues: allIssues,
    viewports: results,
  };
  for (let i = 0; i < activePlugins.length; i++) {
    const active = activePlugins[i];
    const published = await active.plugin.publish(active.session, {
      subcommand: "probe",
      target: url,
      gpu_profile: effectiveGpu,
      strict_ok: output.ok,
      results,
      capturedPngs: capturedPngs.map((c) => ({
        vpTag: c.vpTag,
        width: c.width,
        height: c.height,
        dpr: c.dpr,
        theme: c.theme,
        buffer: c.buffer,
        data: c.pluginData[i] ?? null,
      })),
      hasExpectVisible: expectVisible.length > 0,
      hasToggle: Boolean(toggleSelector),
    });
    if (published && typeof published.outputKey === "string" && published.outputKey) {
      output[published.outputKey] = published.value;
    }
  }
  console.log(JSON.stringify(output, null, 2));
  if (flags.strict && !output.ok) process.exit(1);
}

// ---------------------------------------------------------------------------
// Subcommand: compare (2-way or 3-way aligned side-by-side comparison sheet)
// ---------------------------------------------------------------------------
async function cmdCompare(flags) {
  const outPath = typeof flags.out === "string" ? path.resolve(flags.out) : null;
  if (!outPath) throw new Error("Usage: ui_verify.mjs compare --live <png> [--target <png>] [--baseline <png>] --out <sheet.png>");

  const panels = [];
  if (typeof flags.baseline === "string") panels.push({ role: "baseline", label: "Baseline", path: flags.baseline });
  if (typeof flags.target === "string") panels.push({ role: "target", label: "Approved Target", path: flags.target });
  if (typeof flags.live === "string") panels.push({ role: "live", label: "Live Render", path: flags.live });
  if (panels.length < 2) {
    throw new Error("compare requires at least 2 images among --baseline, --target, --live");
  }
  if (typeof flags.labels === "string" && flags.labels.trim()) {
    const custom = flags.labels.split(",").map((s) => s.trim());
    panels.forEach((p, idx) => {
      if (custom[idx]) p.label = custom[idx];
    });
  }
  let cropBox = null;
  if (typeof flags.crop === "string") {
    const parts = flags.crop.split(",").map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) {
      throw new Error("--crop must be x,y,w,h (integer pixels)");
    }
    cropBox = { x: parts[0], y: parts[1], w: parts[2], h: parts[3] };
  }

  const encoded = panels.map((p) => ({ ...p, dataUri: fileToDataUri(p.path) }));
  const { browser } = await launchBrowser({ gpu: "swiftshader", noSandbox: Boolean(flags["no-sandbox"]) });

  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 }, deviceScaleFactor: 1 });
    const rendered = await page.evaluate(
      async ({ items, crop }) => {
        const imgs = [];
        for (const item of items) {
          const img = new Image();
          img.src = item.dataUri;
          await img.decode();
          imgs.push({ ...item, img, natW: img.naturalWidth, natH: img.naturalHeight });
        }

        const headerH = 44;
        const gap = 16;
        const pad = 16;
        const maxPanelW = 1280;

        // Compute normalized panel draw dimensions preserving aspect ratio.
        const drawPanels = imgs.map((entry) => {
          const sx = crop ? Math.min(crop.x, Math.max(0, entry.natW - 1)) : 0;
          const sy = crop ? Math.min(crop.y, Math.max(0, entry.natH - 1)) : 0;
          const sw = crop ? Math.min(crop.w, entry.natW - sx) : entry.natW;
          const sh = crop ? Math.min(crop.h, entry.natH - sy) : entry.natH;
          const scale = sw > maxPanelW ? maxPanelW / sw : 1;
          return {
            ...entry,
            sx,
            sy,
            sw,
            sh,
            dw: Math.max(1, Math.round(sw * scale)),
            dh: Math.max(1, Math.round(sh * scale)),
          };
        });

        const totalW = pad * 2 + drawPanels.reduce((a, p) => a + p.dw, 0) + gap * (drawPanels.length - 1);
        const maxH = Math.max(...drawPanels.map((p) => p.dh));
        const totalH = pad * 2 + headerH + maxH;

        const canvas = document.createElement("canvas");
        canvas.width = totalW;
        canvas.height = totalH;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        ctx.fillStyle = "#181a1f";
        ctx.fillRect(0, 0, totalW, totalH);

        const stats = [];
        const rawPixelsByRole = {};
        let x = pad;
        for (const p of drawPanels) {
          // Header pill
          ctx.fillStyle = "#242832";
          ctx.fillRect(x, pad, p.dw, headerH - 6);
          ctx.fillStyle = "#f1f5f9";
          ctx.font = "600 18px sans-serif";
          ctx.fillText(`${p.label}  (${p.sw}×${p.sh})`, x + 12, pad + 26);

          // Image panel + crisp 1px border
          ctx.drawImage(p.img, p.sx, p.sy, p.sw, p.sh, x, pad + headerH, p.dw, p.dh);
          ctx.strokeStyle = "#3b4252";
          ctx.lineWidth = 1;
          ctx.strokeRect(x + 0.5, pad + headerH + 0.5, p.dw - 1, p.dh - 1);

          // Measure mean/std luminance on small sample
          const sampleW = Math.min(p.dw, 256);
          const sampleH = Math.max(1, Math.round((p.dh / p.dw) * sampleW));
          const sc = document.createElement("canvas");
          sc.width = sampleW;
          sc.height = sampleH;
          const sctx = sc.getContext("2d", { willReadFrequently: true });
          sctx.drawImage(p.img, p.sx, p.sy, p.sw, p.sh, 0, 0, sampleW, sampleH);
          const d = sctx.getImageData(0, 0, sampleW, sampleH).data;
          let sum = 0;
          let sumSq = 0;
          const count = sampleW * sampleH;
          for (let i = 0; i < d.length; i += 4) {
            const lum = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
            sum += lum;
            sumSq += lum * lum;
          }
          const mean = sum / count;
          const std = Math.sqrt(Math.max(0, sumSq / count - mean * mean));
          stats.push({
            role: p.role,
            label: p.label,
            width: p.sw,
            height: p.sh,
            mean_luma: Number(mean.toFixed(2)),
            std_luma: Number(std.toFixed(2)),
          });
          rawPixelsByRole[p.role] = { w: sampleW, h: sampleH, data: d };
          x += p.dw + gap;
        }

        let liveVsTargetDiff = null;
        if (rawPixelsByRole.live && rawPixelsByRole.target) {
          const a = rawPixelsByRole.live;
          const b = rawPixelsByRole.target;
          if (a.w === b.w && a.h === b.h) {
            let absSum = 0;
            let diffPx = 0;
            const pxCount = a.w * a.h;
            for (let i = 0; i < a.data.length; i += 4) {
              const dr = Math.abs(a.data[i] - b.data[i]);
              const dg = Math.abs(a.data[i + 1] - b.data[i + 1]);
              const db = Math.abs(a.data[i + 2] - b.data[i + 2]);
              const m = (dr + dg + db) / 3;
              absSum += m;
              if (m > 10) diffPx++;
            }
            liveVsTargetDiff = {
              mean_abs_rgb_diff: Number((absSum / pxCount).toFixed(2)),
              pct_pixels_diff_gt_10: Number(((diffPx / pxCount) * 100).toFixed(2)),
            };
          }
        }

        return {
          sheet_width: totalW,
          sheet_height: totalH,
          panels: stats,
          live_vs_target_diff: liveVsTargetDiff,
          pngDataUri: canvas.toDataURL("image/png"),
        };
      },
      { items: encoded, crop: cropBox },
    );

    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    const b64 = rendered.pngDataUri.replace(/^data:image\/png;base64,/, "");
    fs.writeFileSync(outPath, Buffer.from(b64, "base64"));

    console.log(
      JSON.stringify(
        {
          ok: true,
          out: outPath,
          sheet_width: rendered.sheet_width,
          sheet_height: rendered.sheet_height,
          panels: rendered.panels,
          live_vs_target_diff: rendered.live_vs_target_diff,
        },
        null,
        2,
      ),
    );
  } finally {
    await browser.close();
  }
}

// ---------------------------------------------------------------------------
// Subcommand: filmstrip (interaction transition keyframe strip, no ffmpeg)
// ---------------------------------------------------------------------------
async function cmdFilmstrip(positional, flags) {
  if (!positional[0] || typeof flags.out !== "string") {
    throw new Error("Usage: ui_verify.mjs filmstrip <url-or-file> --out <strip.png> [--click <sel> | --action-js <expr>] [--frames 6] [--interval-ms 120]");
  }
  const url = resolveTargetUrl(positional[0]);
  const outPath = path.resolve(flags.out);
  const vp = parseViewports(flags.viewport || "1280x800")[0];
  const dpr = Number(flags.dpr || 1);
  const theme = flags.theme === "dark" ? "dark" : "light";
  const frames = Math.max(2, Math.min(12, Number(flags.frames || 6)));
  const intervalMs = Math.max(20, Number(flags["interval-ms"] || 120));
  const clickSel = typeof flags.click === "string" ? flags.click : null;
  const actionJs = typeof flags["action-js"] === "string" ? flags["action-js"] : null;

  const { browser } = await launchBrowser({
    gpu: typeof flags.gpu === "string" ? flags.gpu : "auto",
    noSandbox: Boolean(flags["no-sandbox"]),
  });
  try {
    const ctx = await browser.newContext({ viewport: vp, deviceScaleFactor: dpr, colorScheme: theme });
    const page = await ctx.newPage();
    await page.goto(url, { waitUntil: "load", timeout: 30000 });
    await page.waitForTimeout(Number(flags["wait-ms"] ?? 200));

    const captured = [];
    const buf0 = await page.screenshot({ type: "png" });
    captured.push({ label: "t=0ms (before)", uri: `data:image/png;base64,${buf0.toString("base64")}` });

    if (clickSel) {
      await page.locator(clickSel).first().click({ timeout: 5000 });
    } else if (actionJs) {
      await page.evaluate((code) => {
        // eslint-disable-next-line no-new-func
        return new Function(code)();
      }, actionJs);
    }

    const tStart = Date.now();
    for (let i = 1; i < frames; i++) {
      await page.waitForTimeout(intervalMs);
      const elapsed = Date.now() - tStart;
      const buf = await page.screenshot({ type: "png" });
      captured.push({ label: `t=+${elapsed}ms`, uri: `data:image/png;base64,${buf.toString("base64")}` });
    }

    const stitchPage = await ctx.newPage();
    const sheet = await stitchPage.evaluate(async (items) => {
      const thumbW = 480;
      const headerH = 34;
      const gap = 12;
      const pad = 12;
      const decoded = [];
      for (const it of items) {
        const img = new Image();
        img.src = it.uri;
        await img.decode();
        const th = Math.max(1, Math.round((img.naturalHeight / Math.max(1, img.naturalWidth)) * thumbW));
        decoded.push({ ...it, img, tw: thumbW, th });
      }
      const totalW = pad * 2 + decoded.length * thumbW + (decoded.length - 1) * gap;
      const totalH = pad * 2 + headerH + Math.max(...decoded.map((d) => d.th));
      const c = document.createElement("canvas");
      c.width = totalW;
      c.height = totalH;
      const g = c.getContext("2d");
      g.fillStyle = "#181a1f";
      g.fillRect(0, 0, totalW, totalH);
      let x = pad;
      for (const d of decoded) {
        g.fillStyle = "#242832";
        g.fillRect(x, pad, d.tw, headerH - 4);
        g.fillStyle = "#f1f5f9";
        g.font = "600 14px sans-serif";
        g.fillText(d.label, x + 8, pad + 21);
        g.drawImage(d.img, x, pad + headerH, d.tw, d.th);
        x += d.tw + gap;
      }
      return { w: totalW, h: totalH, uri: c.toDataURL("image/png") };
    }, captured);

    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, Buffer.from(sheet.uri.replace(/^data:image\/png;base64,/, ""), "base64"));
    console.log(
      JSON.stringify({ ok: true, out: outPath, frames: captured.length, width: sheet.w, height: sheet.h }, null, 2),
    );
  } finally {
    await browser.close();
  }
}

// ---------------------------------------------------------------------------
// Subcommand: tui (real PTY execution + ANSI-to-PNG capture)
// ---------------------------------------------------------------------------
const PTY_RUNNER_PY = `
import fcntl, json, os, pty, select, signal, struct, subprocess, sys, termios, time

cmd = sys.argv[1]
cols = int(sys.argv[2])
rows = int(sys.argv[3])
timeout_sec = float(sys.argv[4])

master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
env = {**os.environ, "TERM": "xterm-256color", "COLORTERM": "truecolor", "COLUMNS": str(cols), "LINES": str(rows)}
proc = subprocess.Popen(
    ["/bin/sh", "-lc", cmd],
    stdin=slave, stdout=slave, stderr=slave,
    env=env, start_new_session=True, close_fds=True,
)
os.close(slave)

chunks = []
deadline = time.monotonic() + timeout_sec
try:
    while True:
        rem = deadline - time.monotonic()
        if rem <= 0:
            break
        r, _, _ = select.select([master], [], [], min(0.05, rem))
        if r:
            try:
                data = os.read(master, 65536)
            except OSError:
                break
            if not data:
                break
            chunks.append(data)
        elif proc.poll() is not None:
            # drain residual output
            while True:
                r2, _, _ = select.select([master], [], [], 0.02)
                if not r2:
                    break
                try:
                    data = os.read(master, 65536)
                except OSError:
                    break
                if not data:
                    break
                chunks.append(data)
            break
finally:
    os.close(master)
    if proc.poll() is None:
        try:
            os.killpg(proc.pid, signal.SIGTERM)
            proc.wait(timeout=1.0)
        except Exception:
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except Exception:
                pass
            proc.wait()

raw = b"".join(chunks).decode("utf-8", errors="replace")
print(json.dumps({"exit_code": proc.returncode, "output": raw}))
`;

function charDisplayWidth(cp) {
  if (cp === 0 || (cp >= 0x0300 && cp <= 0x036f)) return 0;
  // Common East Asian wide / fullwidth & emoji ranges
  if (
    cp >= 0x1100 &&
    (cp <= 0x115f ||
      cp === 0x2329 ||
      cp === 0x232a ||
      (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe10 && cp <= 0xfe19) ||
      (cp >= 0xfe30 && cp <= 0xfe6f) ||
      (cp >= 0xff00 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) ||
      (cp >= 0x1f300 && cp <= 0x1faff) ||
      (cp >= 0x20000 && cp <= 0x3fffd))
  ) {
    return 2;
  }
  return 1;
}

function ansiToHtml(raw, theme) {
  const paletteDark = [
    "#1e222a", "#e06c75", "#98c379", "#e5c07b", "#61afef", "#c678dd", "#56b6c2", "#dcdfe4",
    "#5c6370", "#ff7b86", "#b1e08f", "#ffd58a", "#7bc0ff", "#dc93f2", "#6fd3df", "#ffffff",
  ];
  const paletteLight = [
    "#1f2328", "#cf222e", "#1a7f37", "#9a6700", "#0969da", "#8250df", "#1b7c83", "#57606a",
    "#6e7781", "#a40e26", "#2da44e", "#bf8700", "#218bff", "#a475f9", "#3192aa", "#24292f",
  ];
  const pal = theme === "light" ? paletteLight : paletteDark;
  const xterm256 = (n) => {
    if (n < 16) return pal[n];
    if (n < 232) {
      const idx = n - 16;
      const r = Math.floor(idx / 36);
      const g = Math.floor((idx % 36) / 6);
      const b = idx % 6;
      const v = (x) => (x === 0 ? 0 : 55 + x * 40);
      return `rgb(${v(r)},${v(g)},${v(b)})`;
    }
    const g = 8 + (n - 232) * 10;
    return `rgb(${g},${g},${g})`;
  };

  const esc = (s) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

  // Strip OSC sequences and non-SGR CSI control sequences; preserve SGR (\x1b[...m) and newlines.
  const cleaned = raw
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-9;?]*[A-LN-Za-ln-z]/g, "");

  let fg = null;
  let bg = null;
  let bold = false;
  let dim = false;
  let underline = false;
  const htmlParts = [];
  const plainLines = [];
  let curPlain = "";

  const pushText = (txt) => {
    if (!txt) return;
    for (const ch of txt) {
      if (ch === "\n") {
        plainLines.push(curPlain);
        curPlain = "";
      } else {
        curPlain += ch;
      }
    }
    const styles = [];
    if (fg) styles.push(`color:${fg}`);
    if (bg) styles.push(`background:${bg}`);
    if (bold) styles.push("font-weight:700");
    if (dim) styles.push("opacity:0.65");
    if (underline) styles.push("text-decoration:underline");
    if (styles.length) {
      htmlParts.push(`<span style="${styles.join(";")}">${esc(txt)}</span>`);
    } else {
      htmlParts.push(esc(txt));
    }
  };

  const sgrRe = /\x1b\[([0-9;]*)m/g;
  let last = 0;
  let m;
  while ((m = sgrRe.exec(cleaned)) !== null) {
    if (m.index > last) pushText(cleaned.slice(last, m.index));
    last = sgrRe.lastIndex;
    const codes = (m[1] || "0").split(";").map((x) => Number(x || 0));
    for (let i = 0; i < codes.length; i++) {
      const c = codes[i];
      if (c === 0) {
        fg = bg = null;
        bold = dim = underline = false;
      } else if (c === 1) bold = true;
      else if (c === 2) dim = true;
      else if (c === 4) underline = true;
      else if (c === 22) {
        bold = false;
        dim = false;
      } else if (c === 24) underline = false;
      else if (c >= 30 && c <= 37) fg = pal[c - 30];
      else if (c >= 90 && c <= 97) fg = pal[c - 90 + 8];
      else if (c === 39) fg = null;
      else if (c >= 40 && c <= 47) bg = pal[c - 40];
      else if (c >= 100 && c <= 107) bg = pal[c - 100 + 8];
      else if (c === 49) bg = null;
      else if (c === 38 && codes[i + 1] === 5 && codes[i + 2] !== undefined) {
        fg = xterm256(codes[i + 2]);
        i += 2;
      } else if (c === 48 && codes[i + 1] === 5 && codes[i + 2] !== undefined) {
        bg = xterm256(codes[i + 2]);
        i += 2;
      } else if (c === 38 && codes[i + 1] === 2 && codes[i + 4] !== undefined) {
        fg = `rgb(${codes[i + 2]},${codes[i + 3]},${codes[i + 4]})`;
        i += 4;
      } else if (c === 48 && codes[i + 1] === 2 && codes[i + 4] !== undefined) {
        bg = `rgb(${codes[i + 2]},${codes[i + 3]},${codes[i + 4]})`;
        i += 4;
      }
    }
  }
  if (last < cleaned.length) pushText(cleaned.slice(last));
  if (curPlain) plainLines.push(curPlain);

  let maxCols = 0;
  for (const line of plainLines) {
    let w = 0;
    for (const ch of line) w += charDisplayWidth(ch.codePointAt(0));
    if (w > maxCols) maxCols = w;
  }

  return { html: htmlParts.join(""), plainLines, maxDisplayWidth: maxCols };
}

async function cmdTui(flags) {
  const cmd = typeof flags.cmd === "string" ? flags.cmd : null;
  const outPath = typeof flags.out === "string" ? path.resolve(flags.out) : null;
  if (!cmd || !outPath) {
    throw new Error('Usage: ui_verify.mjs tui --cmd "<command>" --out <tui.png> [--cols 120] [--rows 36] [--theme dark|light]');
  }
  const cols = Math.max(40, Number(flags.cols || 120));
  const rows = Math.max(10, Number(flags.rows || 36));
  const theme = flags.theme === "light" ? "light" : "dark";
  const timeoutSec = Math.max(1, Number(flags["timeout-ms"] || 5000) / 1000);
  const plugins = await loadUiVerifyPlugins();
  const activePlugins = [];
  const defaultSummary = `ui_verify tui (${cols}x${rows}, ${theme})`;
  for (const entry of plugins) {
    const session = await entry.plugin.prepare("tui", flags, { defaultSummary });
    if (session) activePlugins.push({ ...entry, session });
  }

  const ptyRes = spawnSync("python3", ["-c", PTY_RUNNER_PY, cmd, String(cols), String(rows), String(timeoutSec)], {
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
  });
  if (ptyRes.status !== 0) {
    throw new Error(`PTY capture failed: ${ptyRes.stderr || ptyRes.stdout}`);
  }
  const { exit_code: exitCode, output } = JSON.parse(ptyRes.stdout);
  const { html, plainLines, maxDisplayWidth } = ansiToHtml(output, theme);

  const bg = theme === "light" ? "#ffffff" : "#12151b";
  const fg = theme === "light" ? "#1f2328" : "#e6edf3";
  const charW = 8.4;
  const lineH = 20;
  const vpW = Math.ceil(cols * charW + 40);
  const vpH = Math.ceil(Math.max(rows, Math.min(plainLines.length + 2, 120)) * lineH + 40);

  const { browser } = await launchBrowser({ gpu: "swiftshader", noSandbox: Boolean(flags["no-sandbox"]) });
  try {
    const ctx = await browser.newContext({ viewport: { width: vpW, height: vpH }, deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    await page.setContent(
      `<!doctype html><html><head><meta charset="utf-8"><style>
        html,body{margin:0;padding:0;background:${bg};color:${fg};}
        pre{margin:0;padding:18px 20px;font:14px/20px "JetBrains Mono","Noto Sans Mono","Noto Sans Mono CJK SC","DejaVu Sans Mono",monospace;white-space:pre-wrap;word-break:break-all;width:${cols}ch;}
      </style></head><body><pre>${html}</pre></body></html>`,
      { waitUntil: "load" },
    );
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    await page.screenshot({ path: outPath, fullPage: true });
  } finally {
    await browser.close();
  }

  let wrappedLines = 0;
  for (const line of plainLines) {
    let w = 0;
    for (const ch of line) w += charDisplayWidth(ch.codePointAt(0));
    if (w > cols) wrappedLines++;
  }

  const tuiOutput = {
    ok: exitCode === 0,
    out: outPath,
    cols,
    rows,
    theme,
    exit_code: exitCode,
    lines_rendered: plainLines.length,
    max_display_width: maxDisplayWidth,
    wrapped_lines: wrappedLines,
  };
  if (activePlugins.length > 0) {
    const pngBuffer = fs.readFileSync(outPath);
    for (const active of activePlugins) {
      const published = await active.plugin.publish(active.session, {
        subcommand: "tui",
        cols,
        rows,
        theme,
        exitCode,
        wrappedLines,
        maxDisplayWidth,
        outPath,
        pngBuffer,
      });
      if (published && typeof published.outputKey === "string" && published.outputKey) {
        tuiOutput[published.outputKey] = published.value;
      }
    }
  }
  console.log(JSON.stringify(tuiOutput, null, 2));
}

// ---------------------------------------------------------------------------
// CLI Help & Entrypoint
// ---------------------------------------------------------------------------
const SUBCOMMAND_HELP = {
  doctor:
    "Usage: ui_verify.mjs doctor [--no-sandbox]\n" +
    "  Check system Chrome/Chromium, playwright-core, WebGL2 profiles, and UI/CJK fonts.",
  probe:
    "Usage: ui_verify.mjs probe <url-or-file> [options]\n" +
    "  --viewport <WxH[,WxH...]>     Viewport list (default: 1440x900)\n" +
    "  --dpr <n>                     Device scale factor (default: 2)\n" +
    "  --theme <light|dark>          Color scheme (default: light)\n" +
    "  --gpu <auto|vulkan|swiftshader>  Linux WebGL2 backend (default: auto)\n" +
    "  --no-sandbox                  Disable Chromium sandbox (or UI_VERIFY_NO_SANDBOX=1)\n" +
    "  --wait-ms <ms>                Settle delay after load (default: 300)\n" +
    "  --idle-ms <ms>                Animation/RAF sample window (default: 800)\n" +
    "  --throttle <none|slow-4g|fast-3g>  Emulate network throttling via CDP (implies --disable-cache)\n" +
    "  --disable-cache               Disable Chromium HTTP cache via CDP for cold-load checks\n" +
    "  --max-cls <n>                 Flag session-window CLS > n as an issue (opt-in)\n" +
    "  --wait-selector <css>         Wait for selector before probing\n" +
    "  --expect-visible <sel,...>    Require selectors visible in viewport\n" +
    "  --toggle-selector <css>       Click selector and measure main-canvas reflow delta\n" +
    "  --canvas-selector <css>       Check WebGL/2D canvas non-blank pixel liveness\n" +
    "  --dblclick-selector <css>     Double-click selector and observe post-action state\n" +
    "  --screenshot <path.png>       Save viewport PNG (suffixed _WxH when multi-viewport)\n" +
    "  --full-page                   Capture full scrollable document height\n" +
    "  --out-dir <dir>               Directory for --crop outputs\n" +
    "  --crop <name:css>             Capture 1:1 element crop into --out-dir (repeatable)\n" +
    "  --strict                      Exit 1 if any mechanical issue is detected",
  compare:
    "Usage: ui_verify.mjs compare --live <png> [--target <png>] [--baseline <png>] --out <sheet.png> [options]\n" +
    "  --labels <a,b[,c]>            Custom panel headers\n" +
    "  --crop <x,y,w,h>              Crop identical pixel box before stitching\n" +
    "  --no-sandbox                  Disable Chromium sandbox",
  filmstrip:
    "Usage: ui_verify.mjs filmstrip <url-or-file> --out <strip.png> [options]\n" +
    "  --click <css> | --action-js <expr>  Trigger interaction after t=0ms capture\n" +
    "  --frames <2..12>              Number of frames (default: 6)\n" +
    "  --interval-ms <ms>            Delay between frames (default: 120)\n" +
    "  --viewport <WxH>              Viewport size (default: 1280x800)\n" +
    "  --dpr <n>                     Device scale factor (default: 1)\n" +
    "  --theme <light|dark>          Color scheme (default: light)\n" +
    "  --wait-ms <ms>                Initial settle delay (default: 200)\n" +
    "  --gpu <auto|vulkan|swiftshader>  Linux WebGL2 backend (default: auto)\n" +
    "  --no-sandbox                  Disable Chromium sandbox",
  tui:
    "Usage: ui_verify.mjs tui --cmd \"<command>\" --out <tui.png> [options]\n" +
    "  --cols <n>                    Terminal columns (default: 120)\n" +
    "  --rows <n>                    Terminal rows (default: 36)\n" +
    "  --theme <dark|light>          ANSI palette theme (default: dark)\n" +
    "  --timeout-ms <ms>             PTY execution timeout (default: 5000)\n" +
    "  --no-sandbox                  Disable Chromium sandbox",
};

async function printHelp(subcommand = null) {
  const lines = [];
  if (subcommand && SUBCOMMAND_HELP[subcommand]) {
    lines.push(SUBCOMMAND_HELP[subcommand]);
  } else {
    lines.push(
      "Usage: ui_verify.mjs <doctor|probe|compare|filmstrip|tui> [args...]\n" +
        "  doctor     Check host browser, playwright-core, WebGL2 profiles, and UI/CJK fonts\n" +
        "  probe      Run DOM/style/hit-test/canvas/dynamic probes and capture screenshots\n" +
        "  compare    Build an aligned 2-way or 3-way side-by-side comparison PNG\n" +
        "  filmstrip  Capture sequential transition frames into a horizontal PNG strip\n" +
        "  tui        Capture a real PTY CLI/TUI frame and render ANSI output to PNG\n" +
        "Run `ui_verify.mjs <subcommand> --help` for subcommand options.",
    );
  }
  const plugins = await loadUiVerifyPlugins();
  for (const entry of plugins) {
    if (typeof entry.plugin.help === "function") {
      const extra = await entry.plugin.help(subcommand);
      if (typeof extra === "string" && extra.trim()) {
        lines.push("", extra.trimEnd());
      }
    }
  }
  console.log(lines.join("\n"));
}

async function main() {
  const [sub, ...rest] = process.argv.slice(2);
  if (!sub || sub === "-h" || sub === "--help") {
    await printHelp(null);
    process.exit(0);
  }
  if (!SUBCOMMAND_HELP[sub]) {
    throw new Error(`Unknown subcommand: ${sub}`);
  }
  if (rest.includes("-h") || rest.includes("--help")) {
    await printHelp(sub);
    process.exit(0);
  }
  const { positional, flags, multi } = parseFlags(rest);
  if (sub === "doctor") await cmdDoctor(flags);
  else if (sub === "probe") await cmdProbe(positional, flags, multi);
  else if (sub === "compare") await cmdCompare(flags);
  else if (sub === "filmstrip") await cmdFilmstrip(positional, flags);
  else if (sub === "tui") await cmdTui(flags);
}

main().catch((err) => {
  console.error(JSON.stringify({ ok: false, error: String(err && err.stack ? err.message : err) }));
  process.exit(2);
});
