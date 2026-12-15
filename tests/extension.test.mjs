import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { registerLinguaCommands } from "../lib/commands.ts";
import { displaySettingsPath } from "../lib/settings.ts";

// Reviews write settings files; keep the machine's real agent settings untouched.
process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "pi-lingua-ext-agent-"));

const { default: extension, REVIEW_ENTRY_TYPE, REVIEW_WIDGET_KEY } = await import(
  "../extensions/index.ts"
);

const REVIEWER_JSON = JSON.stringify({
  rendering: "Fix the login bug",
  changes: [{ from: "the bug of login", to: "the login bug" }],
  note: "noun の修飾は前置が自然",
  vocabulary: [{ from: "fix", to: "resolve", gloss: "強度" }],
});

function createPi() {
  const handlers = new Map();
  const commands = [];
  const entryRenderers = [];
  const entries = [];

  return {
    on(name, handler) {
      handlers.set(name, handler);
    },
    registerCommand(name, options) {
      commands.push({ name, description: options.description, handler: options.handler });
    },
    registerEntryRenderer(type, renderer) {
      entryRenderers.push({ type, renderer });
    },
    appendEntry(type, data) {
      entries.push({ type, data });
    },
    state: { handlers, commands, entryRenderers, entries },
  };
}

function createCtx(cwd, { complete } = {}) {
  const widgets = new Map();
  const notifications = [];
  const model = {
    id: "fake-model",
    provider: "fake",
    api: "anthropic-messages",
    name: "Fake",
    baseUrl: "",
    reasoning: false,
    input: ["text"],
    cost: {},
    contextWindow: 100000,
    maxTokens: 4096,
  };

  return {
    cwd,
    hasUI: true,
    mode: "tui",
    model,
    isProjectTrusted: () => true,
    modelRegistry: {
      find: (provider, id) => (provider === "fake" && id === "fake-model" ? model : undefined),
      getAvailable: () => [model],
      hasConfiguredAuth: () => true,
      complete:
        complete ??
        (async () => ({ content: [{ type: "text", text: REVIEWER_JSON }], stopReason: "stop" })),
      streamSimple: () => ({
        result:
          complete ??
          (async () => ({ content: [{ type: "text", text: REVIEWER_JSON }], stopReason: "stop" })),
      }),
    },
    ui: {
      setWidget(key, content) {
        if (content === undefined) widgets.delete(key);
        else widgets.set(key, content);
      },
      notify(message, type) {
        notifications.push({ message, type });
      },
    },
    state: { widgets, notifications },
  };
}

function createTheme(backgrounds = []) {
  return {
    bg(color, text) {
      backgrounds.push(color);
      return text;
    },
    fg(_color, text) {
      return text;
    },
    bold(text) {
      return text;
    },
  };
}

function backgroundBands(backgrounds) {
  return backgrounds.filter((color, index) => color !== backgrounds[index - 1]);
}

function projectWithConfig() {
  const cwd = mkdtempSync(join(tmpdir(), "pi-lingua-ext-"));
  const logDir = join(cwd, "reviews");
  mkdirSync(join(cwd, ".pi"), { recursive: true });
  writeFileSync(
    join(process.env.PI_CODING_AGENT_DIR, "settings.json"),
    JSON.stringify({ "pi-lingua": { sinks: { reviewLog: { dir: logDir } } } }),
    "utf8",
  );
  return { cwd, logDir };
}

async function waitFor(predicate, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return false;
}

function readOnlyLog(logDir) {
  const files = (existsSync(logDir) ? readdirSync(logDir) : []).filter((name) => name.endsWith(".md"));
  assert.equal(files.length, 1, `expected one log file, found ${files.join(", ")}`);
  return readFileSync(join(logDir, files[0]), "utf8");
}

function logFileCount(logDir) {
  return existsSync(logDir) ? readdirSync(logDir).length : 0;
}

/**
 * The widget is set before the sinks run, on purpose: feedback should appear without waiting on disk
 * I/O. Tests that assert on the log therefore have to wait for the sink separately.
 */
async function waitForLog(logDir) {
  const ok = await waitFor(() => {
    try {
      return readOnlyLogContent(logDir).length > 0;
    } catch {
      return false;
    }
  });
  assert.ok(ok, `expected a review log with content under ${logDir}`);
}

function readOnlyLogContent(logDir) {
  const files = (existsSync(logDir) ? readdirSync(logDir) : []).filter((name) => name.endsWith(".md"));
  return files.map((name) => readFileSync(join(logDir, name), "utf8")).join("");
}

test("the extension registers the input hook, the entry renderer, and eight namespaced commands", () => {
  const pi = createPi();
  extension(pi);

  assert.ok(pi.state.handlers.has("input"), "input hook must be registered");
  assert.deepEqual(
    pi.state.entryRenderers.map((entry) => entry.type),
    [REVIEW_ENTRY_TYPE],
  );
  assert.deepEqual(
    pi.state.commands.map((command) => command.name),
    [
      "lingua:last",
      "lingua:card",
      "lingua:off",
      "lingua:on",
      "lingua:status",
      "lingua:configure",
      "lingua:model",
      "lingua:effort",
    ],
  );
  for (const command of pi.state.commands) {
    assert.match(command.name, /^lingua:[a-z-]+$/, "commands use the flat colon form");
    assert.equal(typeof command.description, "string");
    assert.ok(command.description.length > 0, `${command.name} needs a description`);
    assert.doesNotMatch(command.description, /\.pi\/settings\.json/);
  }
});

/**
 * ADR-0001 as an executable invariant. The prompt must reach the agent untouched, and the handler
 * must return while the reviewer call is still unresolved.
 */
test("submitting a prompt never waits for the review and never rewrites it", async () => {
  const pi = createPi();
  extension(pi);

  const { cwd, logDir } = projectWithConfig();
  let releaseReview;
  const ctx = createCtx(cwd, {
    complete: () =>
      new Promise((resolve) => {
        releaseReview = () =>
          resolve({ content: [{ type: "text", text: REVIEWER_JSON }], stopReason: "stop" });
      }),
  });

  const handler = pi.state.handlers.get("input");
  const result = await handler(
    { type: "input", text: "fix the bug of login", source: "interactive" },
    ctx,
  );

  assert.deepEqual(result, { action: "continue" });
  assert.equal(
    ctx.state.widgets.size,
    0,
    "the widget must not exist yet — the handler returned before the review finished",
  );

  releaseReview();
  assert.ok(await waitFor(() => ctx.state.widgets.size > 0), "the review should land afterwards");

  const backgrounds = [];
  const component = ctx.state.widgets.get(REVIEW_WIDGET_KEY)(undefined, createTheme(backgrounds));
  const widget = component.render(72);
  assert.equal(widget[0].trim(), "EN review");
  assert.ok(widget.some((line) => line.includes("the login bug")));
  assert.ok(widget.some((line) => line.includes("◆ vocab")));
  assert.deepEqual(backgroundBands(backgrounds), ["selectedBg", "customMessageBg", "selectedBg"]);
  assert.equal(widget.filter((line) => line === "").length, 2, "unfilled gaps separate adjacent blocks");
  assert.ok(component.render(12).length > widget.length, "resizing reflows the full review");

  await waitForLog(logDir);
  const log = readOnlyLog(logDir);
  assert.match(log, /target_language: English/);
  assert.match(log, /fix the bug of login/);
  assert.match(log, /fix → resolve/);
});

test("short native reviews keep alternating bands and a gap at narrow widths", async () => {
  const pi = createPi();
  extension(pi);
  const { cwd } = projectWithConfig();
  const ctx = createCtx(cwd, {
    complete: async () => ({
      content: [{ type: "text", text: JSON.stringify({ rendering: "Fix the login bug", changes: [], vocabulary: [] }) }],
      stopReason: "stop",
    }),
  });

  await pi.state.handlers.get("input")(
    { type: "input", text: "ログインのバグを直して", source: "interactive" }, ctx,
  );
  assert.ok(await waitFor(() => ctx.state.widgets.size > 0));
  const backgrounds = [];
  const component = ctx.state.widgets.get(REVIEW_WIDGET_KEY)(undefined, createTheme(backgrounds));
  const lines = component.render(12);
  assert.deepEqual(backgroundBands(backgrounds), ["selectedBg", "customMessageBg"]);
  assert.equal(lines.filter((line) => line === "").length, 1);
  assert.ok(lines.every((line) => visibleWidth(line) <= 12));
  assert.ok(lines.join("").replace(/\s/g, "").includes("Fix the login bug".replace(/\s/g, "")));
});

test("a command-looking prompt is left alone and produces no review", async () => {
  const pi = createPi();
  extension(pi);

  const { cwd } = projectWithConfig();
  const ctx = createCtx(cwd);
  const handler = pi.state.handlers.get("input");

  const result = await handler({ type: "input", text: "/lingua:off", source: "interactive" }, ctx);
  assert.deepEqual(result, { action: "continue" });

  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(ctx.state.widgets.size, 0);
});

test("extension-injected messages are not reviewed", async () => {
  const pi = createPi();
  extension(pi);

  const { cwd, logDir } = projectWithConfig();
  const ctx = createCtx(cwd);
  const handler = pi.state.handlers.get("input");

  await handler(
    { type: "input", text: "an injected message that should not be reviewed", source: "extension" },
    ctx,
  );
  await new Promise((resolve) => setTimeout(resolve, 50));

  assert.equal(ctx.state.widgets.size, 0);
  assert.equal(logFileCount(logDir), 0);
});

for (const toggle of ["on", "off"]) {
  test(`lingua:${toggle} warns without claiming success when the settings writer throws`, async () => {
    const pi = createPi();
    const ctx = createCtx(process.cwd());
    const previousWidget = ["Existing review"];
    if (toggle === "off") ctx.ui.setWidget(REVIEW_WIDGET_KEY, previousWidget);
    const writes = [];
    registerLinguaCommands(pi, {
      persistSettings(changes) {
        writes.push(...changes);
        throw new Error("disk is read-only");
      },
      clearWidget: (ctx) => ctx.ui.setWidget(REVIEW_WIDGET_KEY, undefined),
    });

    await pi.state.commands.find((command) => command.name === `lingua:${toggle}`).handler("", ctx);

    assert.equal(writes.length, 1);
    assert.equal(writes[0].keyPath, "enabled");
    assert.equal(writes[0].value, toggle === "on");
    if (toggle === "off") assert.equal(ctx.state.widgets.get(REVIEW_WIDGET_KEY), previousWidget);
    assert.equal(ctx.state.notifications.length, 1);
    const [notification] = ctx.state.notifications;
    assert.equal(notification.type, "warning");
    assert.match(notification.message, /settings file could not be written.*disk is read-only/);
    assert.doesNotMatch(notification.message, /review is (on|off)|new sessions|saved to/);
  });
}

test("lingua:off stops review and clears the widget, lingua:on resumes", async () => {
  const pi = createPi();
  extension(pi);

  const { cwd, logDir } = projectWithConfig();
  const ctx = createCtx(cwd);
  const handler = pi.state.handlers.get("input");
  const run = (name, args = "") =>
    pi.state.commands.find((command) => command.name === name).handler(args, ctx);

  await handler({ type: "input", text: "fix the bug of login", source: "interactive" }, ctx);
  assert.ok(await waitFor(() => ctx.state.widgets.size > 0));
  await waitForLog(logDir);
  const reviewedFiles = logFileCount(logDir);

  await run("lingua:off");
  assert.equal(ctx.state.widgets.size, 0);

  await handler(
    { type: "input", text: "please review this sentence as well", source: "interactive" },
    ctx,
  );
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(logFileCount(logDir), reviewedFiles, "no review should run while off");

  await run("lingua:on");
  await handler(
    { type: "input", text: "please review this sentence as well", source: "interactive" },
    ctx,
  );
  assert.ok(await waitFor(() => ctx.state.widgets.size > 0), "review should resume");
});

test("lingua:last appends an entry that does not enter the LLM context", async () => {
  const pi = createPi();
  extension(pi);

  const { cwd } = projectWithConfig();
  const ctx = createCtx(cwd);
  const handler = pi.state.handlers.get("input");

  await handler({ type: "input", text: "fix the bug of login", source: "interactive" }, ctx);
  assert.ok(await waitFor(() => ctx.state.widgets.size > 0));

  const last = pi.state.commands.find((command) => command.name === "lingua:last");
  await last.handler("", ctx);

  assert.equal(pi.state.entries.length, 1);
  assert.equal(pi.state.entries[0].type, REVIEW_ENTRY_TYPE);
  assert.equal(pi.state.entries[0].data.rendering, "Fix the login bug");

  const backgrounds = [];
  const renderer = pi.state.entryRenderers[0].renderer;
  const component = renderer({ data: pi.state.entries[0].data }, { expanded: false }, createTheme(backgrounds));
  const detail = component.render(80);
  assert.deepEqual(backgroundBands(backgrounds), [
    "selectedBg", "customMessageBg", "selectedBg", "customMessageBg", "selectedBg",
  ]);
  assert.equal(detail.filter((line) => line === "").length, 4);
});

test("lingua:last explains itself when nothing has been reviewed yet", async () => {
  const pi = createPi();
  extension(pi);

  const { cwd } = projectWithConfig();
  const ctx = createCtx(cwd);
  const last = pi.state.commands.find((command) => command.name === "lingua:last");
  await last.handler("", ctx);

  assert.equal(pi.state.entries.length, 0);
  assert.match(ctx.state.notifications.at(-1).message, /No Prompt Review/);
});

test("lingua:card reports that the Anki sink is disabled instead of failing silently", async () => {
  const pi = createPi();
  extension(pi);

  const { cwd } = projectWithConfig();
  const ctx = createCtx(cwd);
  const handler = pi.state.handlers.get("input");
  await handler({ type: "input", text: "fix the bug of login", source: "interactive" }, ctx);
  assert.ok(await waitFor(() => ctx.state.widgets.size > 0));

  const card = pi.state.commands.find((command) => command.name === "lingua:card");
  await card.handler("", ctx);

  const notification = ctx.state.notifications.at(-1);
  assert.equal(notification.type, "warning");
  assert.match(notification.message, /Anki sink is disabled/);
  assert.match(notification.message, /Set pi-lingua\.sinks\.anki\.enabled to true in /);
  assert.ok(notification.message.includes(displaySettingsPath("global", cwd)));
  assert.doesNotMatch(notification.message, /\.pi\/settings\.json/);
});

test("lingua:status reports the reviewer model and sink state", async () => {
  const pi = createPi();
  extension(pi);

  const { cwd } = projectWithConfig();
  const ctx = createCtx(cwd);
  const handler = pi.state.handlers.get("input");
  await handler({ type: "input", text: "fix the bug of login", source: "interactive" }, ctx);
  assert.ok(await waitFor(() => ctx.state.widgets.size > 0));

  const status = pi.state.commands.find((command) => command.name === "lingua:status");
  await status.handler("", ctx);

  const message = ctx.state.notifications.at(-1).message;
  assert.match(message, /pi-lingua: on/);
  assert.match(message, /reviewer: fake\/fake-model/);
  assert.match(message, /reviewed 1/);
  assert.match(message, /sink markdown-log: enabled/);
  assert.match(message, /settings file: /);
});

test("lingua:status shows the eligibility detail for a skip and clears it after a review", async () => {
  const pi = createPi();
  extension(pi);

  const { cwd } = projectWithConfig();
  const ctx = createCtx(cwd);
  const handler = pi.state.handlers.get("input");
  const status = pi.state.commands.find((command) => command.name === "lingua:status");

  await handler({ type: "input", text: "hi", source: "interactive" }, ctx);
  await status.handler("", ctx);
  assert.match(
    ctx.state.notifications.at(-1).message,
    /reviewed 0, skipped 1 \(last skip: too-short — 1 word\(s\), minimum 3\)/,
  );

  await handler({ type: "input", text: "fix the bug of login", source: "interactive" }, ctx);
  assert.ok(await waitFor(() => ctx.state.widgets.size > 0));
  await status.handler("", ctx);
  const message = ctx.state.notifications.at(-1).message;
  assert.match(message, /reviewed 1, skipped 1/);
  assert.doesNotMatch(message, /last skip/);
});

test("lingua:configure prints a pasteable settings block", async () => {
  const pi = createPi();
  extension(pi);

  const { cwd } = projectWithConfig();
  const ctx = createCtx(cwd);
  const configure = pi.state.commands.find((command) => command.name === "lingua:configure");
  await configure.handler("", ctx);

  const message = ctx.state.notifications.at(-1).message;
  assert.match(message, /"pi-lingua"/);
  assert.match(message, /"targetLanguage": "en"/);
});

test("a reviewer that returns unusable output warns instead of showing an empty widget", async () => {
  const pi = createPi();
  extension(pi);

  const { cwd } = projectWithConfig();
  const ctx = createCtx(cwd, {
    complete: async () => ({ content: [{ type: "text", text: "I cannot review this." }], stopReason: "stop" }),
  });

  const handler = pi.state.handlers.get("input");
  await handler({ type: "input", text: "fix the bug of login", source: "interactive" }, ctx);

  assert.ok(await waitFor(() => ctx.state.notifications.length > 0));
  assert.equal(ctx.state.widgets.size, 0);
  assert.match(ctx.state.notifications.at(-1).message, /did not return usable JSON/);
});

test("a failing reviewer call is reported and does not reject the input handler", async () => {
  const pi = createPi();
  extension(pi);

  const { cwd } = projectWithConfig();
  const ctx = createCtx(cwd, {
    complete: async () => {
      throw new Error("provider exploded");
    },
  });

  const handler = pi.state.handlers.get("input");
  const result = await handler(
    { type: "input", text: "fix the bug of login", source: "interactive" },
    ctx,
  );
  assert.deepEqual(result, { action: "continue" });

  assert.ok(await waitFor(() => ctx.state.notifications.length > 0));
  assert.match(ctx.state.notifications.at(-1).message, /provider exploded/);
});

/**
 * The point of `/lingua:off`: it has to outlive the session that typed it. Settings resolve project
 * over global, so a toggle nobody has set belongs in the global file, where every session sees it.
 */
test("lingua:off is remembered by the next session and by another project", async () => {
  const agentSettings = join(process.env.PI_CODING_AGENT_DIR, "settings.json");
  const pi = createPi();
  extension(pi);

  const { cwd } = projectWithConfig();
  const ctx = createCtx(cwd);
  const off = pi.state.commands.find((command) => command.name === "lingua:off");
  await off.handler("", ctx);

  const notification = ctx.state.notifications.at(-1);
  assert.equal(notification.type, "info");
  assert.match(notification.message, /new sessions/);
  assert.match(notification.message, /saved to/);
  assert.equal(JSON.parse(readFileSync(agentSettings, "utf8"))["pi-lingua"].enabled, false);

  // A new session in a project that says nothing about pi-lingua starts from the saved state.
  const other = mkdtempSync(join(tmpdir(), "pi-lingua-other-"));
  const pi2 = createPi();
  extension(pi2);
  const ctx2 = createCtx(other);
  await pi2.state.handlers.get("input")(
    { type: "input", text: "fix the bug of login", source: "interactive" },
    ctx2,
  );
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(ctx2.state.widgets.size, 0, "the saved off state stops the review");

  const status = pi2.state.commands.find((command) => command.name === "lingua:status");
  await status.handler("", ctx2);
  assert.match(ctx2.state.notifications.at(-1).message, /pi-lingua: off/);

  // Turning it back on clears every `false`, so the session after that starts reviewing again.
  const on = pi2.state.commands.find((command) => command.name === "lingua:on");
  await on.handler("", ctx2);
  assert.equal(JSON.parse(readFileSync(agentSettings, "utf8"))["pi-lingua"].enabled, true);

  const pi3 = createPi();
  extension(pi3);
  const ctx3 = createCtx(other);
  await pi3.state.handlers.get("input")(
    { type: "input", text: "fix the bug of login", source: "interactive" },
    ctx3,
  );
  assert.ok(await waitFor(() => ctx3.state.widgets.size > 0), "review resumes in the next session");

  // Leave the shared agent settings the way the rest of this file expects them.
  rmSync(agentSettings, { force: true });
});

test("legacy project settings stay untouched while the shared toggle changes", async () => {
  const agentSettings = join(process.env.PI_CODING_AGENT_DIR, "settings.json");
  const cwd = mkdtempSync(join(tmpdir(), "pi-lingua-project-owner-"));
  mkdirSync(join(cwd, ".pi"), { recursive: true });
  writeFileSync(
    join(cwd, ".pi", "settings.json"),
    JSON.stringify({ "pi-lingua": { enabled: true } }),
    "utf8",
  );

  const pi = createPi();
  extension(pi);
  const ctx = createCtx(cwd);
  const off = pi.state.commands.find((command) => command.name === "lingua:off");
  await off.handler("", ctx);

  const projectSettings = JSON.parse(readFileSync(join(cwd, ".pi", "settings.json"), "utf8"));
  assert.equal(projectSettings["pi-lingua"].enabled, true);
  assert.equal(JSON.parse(readFileSync(agentSettings, "utf8"))["pi-lingua"].enabled, false);
});

test("lingua:status says which settings file decided the toggle", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "pi-lingua-status-owner-"));
  mkdirSync(join(cwd, ".pi"), { recursive: true });
  writeFileSync(
    join(cwd, ".pi", "settings.json"),
    JSON.stringify({ "pi-lingua": { enabled: false } }),
    "utf8",
  );

  const pi = createPi();
  extension(pi);
  const ctx = createCtx(cwd);
  const status = pi.state.commands.find((command) => command.name === "lingua:status");
  await status.handler("", ctx);

  const message = ctx.state.notifications.at(-1).message;
  assert.match(message, /pi-lingua: off \(set in .*settings\.json\)/);
  assert.match(message, /project Lingua settings are ignored/);
});

test("an already-open OFF session follows another session's ON command", async () => {
  const { cwd } = projectWithConfig();
  const a = createPi(), b = createPi();
  extension(a); extension(b);
  const ctxA = createCtx(cwd), ctxB = createCtx(cwd);
  await a.state.commands.find(c => c.name === "lingua:off").handler("", ctxA);
  await b.state.commands.find(c => c.name === "lingua:on").handler("", ctxB);
  await a.state.handlers.get("input")({ text: "fix the bug of login", source: "interactive" }, ctxA);
  assert.ok(await waitFor(() => ctxA.state.widgets.size === 1));
});

test("model and effort changes replace earlier choices in an already-open session", async () => {
  const { cwd } = projectWithConfig();
  const a = createPi(), b = createPi(); extension(a); extension(b);
  const ctxA = createCtx(cwd), ctxB = createCtx(cwd);
  const x = { ...ctxA.model, id: "x", reasoning: true };
  const y = { ...x, id: "y" };
  for (const ctx of [ctxA, ctxB]) {
    ctx.scopedModels = [];
    ctx.modelRegistry.find = (_provider, id) => id === "x" ? x : id === "y" ? y : ctx.model;
    ctx.ui.select = async () => "Choose from model catalog…";
  }
  ctxA.ui.custom = async () => x;
  ctxB.ui.custom = async () => y;
  await a.state.commands.find(c => c.name === "lingua:model").handler("", ctxA);
  await b.state.commands.find(c => c.name === "lingua:model").handler("", ctxB);
  ctxB.ui.custom = async () => "low";
  await b.state.commands.find(c => c.name === "lingua:effort").handler("", ctxB);
  let received;
  ctxA.modelRegistry.streamSimple = (model, _prompt, options) => {
    received = { model: model.id, effort: options.reasoning };
    return { result: async () => ({ content: [{ type: "text", text: REVIEWER_JSON }], stopReason: "stop" }) };
  };
  await a.state.handlers.get("input")({ text: "fix the bug of login", source: "interactive" }, ctxA);
  assert.ok(await waitFor(() => ctxA.state.widgets.size === 1));
  assert.deepEqual(received, { model: "y", effort: "low" });
});

test("global OFF clears an idle session's widget without another prompt", async () => {
  const { cwd } = projectWithConfig();
  const pi = createPi(); extension(pi); const ctx = createCtx(cwd);
  await pi.state.handlers.get("session_start")({}, ctx);
  try {
    await pi.state.handlers.get("input")({ text: "fix the bug of login", source: "interactive" }, ctx);
    assert.ok(await waitFor(() => ctx.state.widgets.size === 1));
    const { spawnSync } = await import("node:child_process");
    const result = spawnSync(process.execPath, ["-e", `const fs=require('node:fs');const p=process.argv[1];const d=JSON.parse(fs.readFileSync(p));d['pi-lingua'].enabled=false;fs.writeFileSync(p,JSON.stringify(d));`, join(process.env.PI_CODING_AGENT_DIR, "settings.json")]);
    assert.equal(result.status, 0, result.stderr.toString());
    assert.ok(await waitFor(() => ctx.state.widgets.size === 0), "watcher clears the widget across processes");
  } finally {
    await pi.state.handlers.get("session_shutdown")({}, ctx);
  }
});

test("OFF aborts pending reviews and late completion cannot restore the widget", async () => {
  const { cwd } = projectWithConfig();
  const pi = createPi(); extension(pi);
  let release, signal;
  const ctx = createCtx(cwd, { complete: (_model, _prompt, options) => {
    signal = options.signal;
    return new Promise(resolve => { release = resolve; });
  } });
  await pi.state.handlers.get("input")({ text: "fix the bug of login", source: "interactive" }, ctx);
  await pi.state.commands.find(c => c.name === "lingua:off").handler("", ctx);
  assert.equal(signal.aborted, true);
  release({ content: [{ type: "text", text: REVIEWER_JSON }], stopReason: "stop" });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(ctx.state.widgets.size, 0);
  assert.equal(logFileCount(join(cwd, "reviews")), 0);
});

test("session start names ignored settings keys once; a clean block stays silent", async () => {
  const agentSettings = join(process.env.PI_CODING_AGENT_DIR, "settings.json");
  const cwd = mkdtempSync(join(tmpdir(), "pi-lingua-warnings-"));
  writeFileSync(
    agentSettings,
    JSON.stringify({ "pi-lingua": { target_lang: "fr", sinks: { reviewlog: { dir: "notes" } }, minWords: "3" } }),
    "utf8",
  );
  const pi = createPi(); extension(pi);
  try {
    const ctx = createCtx(cwd);
    await pi.state.handlers.get("session_start")({}, ctx);

    const warnings = ctx.state.notifications.filter((n) => n.type === "warning");
    assert.equal(warnings.length, 1, "one bounded startup report, not one notification per key");
    const message = warnings[0].message;
    assert.match(message, /pi-lingua\.target_lang: unknown key, ignored; using defaults/);
    assert.match(message, /pi-lingua\.sinks\.reviewlog: unknown key, ignored; using defaults/);
    assert.match(message, /pi-lingua\.minWords: unusable value "3"; using fallback 3/);

    // The config itself keeps loading: defaults everywhere, no throw, no session failure.
    const status = pi.state.commands.find((command) => command.name === "lingua:status");
    await status.handler("", ctx);
    const detail = ctx.state.notifications.at(-1).message;
    assert.match(detail, /ignored settings \(3\):/);
    assert.match(detail, /pi-lingua\.target_lang: unknown key/);
    assert.match(detail, /pi-lingua\.minWords: unusable value "3"/);
    assert.match(detail, /languages: en \(target\)/);

    // A clean block neither notifies at startup nor adds a status line.
    writeFileSync(agentSettings, JSON.stringify({ "pi-lingua": { targetLanguage: "fr" } }), "utf8");
    const ctx2 = createCtx(cwd);
    await pi.state.handlers.get("session_start")({}, ctx2);
    assert.equal(ctx2.state.notifications.length, 0);
    await status.handler("", ctx2);
    assert.doesNotMatch(ctx2.state.notifications.at(-1).message, /ignored settings/);
  } finally {
    await pi.state.handlers.get("session_shutdown")({}, createCtx(cwd));
    rmSync(agentSettings, { force: true });
  }
});
