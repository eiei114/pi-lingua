import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const { createDefaultConfig } = await import("../lib/config.ts");
const {
  localDateKey,
  localTimeLabel,
  markdownLogSink,
  renderReviewLogHeader,
  renderReviewLogSection,
  yamlScalar,
  reviewLogPath,
} = await import("../lib/sinks/markdown-log.ts");
const {
  ANKI_CONNECT_MAX_TIMEOUT_MS,
  ANKI_CONNECT_TIMEOUT_ENV,
  ANKI_CONNECT_TIMEOUT_MS,
  ANKI_TSV_HEADER,
  ankiSink,
  buildAnkiNote,
  callAnkiConnect,
  probeAnkiConnect,
  renderAnkiTsvRows,
  resolveAnkiConnectTimeoutMs,
} = await import(
  "../lib/sinks/anki.ts"
);
const { formatSinkResults, runSinks } = await import("../lib/sinks/dispatch.ts");

function review(overrides = {}) {
  return {
    prompt: "ログインのバグを直して",
    language: "native",
    targetLanguageName: "English",
    targetLanguageTag: "en",
    nativeLanguageName: "Japanese",
    rendering: "Fix the login bug",
    changes: [],
    note: "動詞で始めると指示が明確",
    vocabulary: [{ from: "fix", to: "resolve", gloss: "強度" }],
    createdAt: "2026-09-21T09:12:00.000Z",
    ...overrides,
  };
}

function tempConfig(reviewLogDir) {
  const config = createDefaultConfig();
  config.sinks.reviewLog.dir = reviewLogDir;
  config.sinks.anki.tsvPath = join(reviewLogDir, "anki-cards.tsv");
  return config;
}

function tsvAnkiConfig() {
  const config = tempConfig(mkdtempSync(join(tmpdir(), "pi-lingua-anki-tsv-")));
  config.sinks.anki.enabled = true;
  config.sinks.anki.mode = "tsv";
  return config;
}

/** How many `#` lines Anki reads before the first card row. */
const HEADER_LINES = ANKI_TSV_HEADER.split("\n").length;

test("the log file is keyed by local date", () => {
  assert.equal(localDateKey("2026-09-21T09:12:00.000Z"), "2026-09-21");
  assert.equal(localDateKey("not-a-date"), "unknown-date");
});

test("the time label is zero padded and falls back", () => {
  assert.match(localTimeLabel("2026-09-21T09:12:00.000Z"), /^\d{2}:\d{2}$/);
  assert.equal(localTimeLabel("not-a-date"), "--:--");
});

test("a native-language review has nothing to diff, so no changes block is written", () => {
  const section = renderReviewLogSection(
    review({ language: "native", changes: [{ from: "whole", to: "sentence" }] }),
  );
  assert.doesNotMatch(section, /changes:/);
  assert.doesNotMatch(section, /whole/);
});

test("a target-language review keeps its changes block", () => {
  const section = renderReviewLogSection(
    review({ language: "target", changes: [{ from: "the bug of login", to: "the login bug" }] }),
  );
  assert.match(section, /\*\*changes:\*\*/);
  assert.match(section, /`the bug of login` → `the login bug`/);
});

test("consecutive sections are separated by a blank line", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-lingua-sep-"));
  const config = tempConfig(dir);

  await markdownLogSink.write(review(), config);
  const second = await markdownLogSink.write(
    review({ language: "target", prompt: "the bug of login", createdAt: "2026-09-21T10:30:00.000Z" }),
    config,
  );

  const content = readFileSync(second.path, "utf8");
  assert.equal(content.match(/^## /gm).length, 2);
  assert.doesNotMatch(content, /[^\n]\n## /, "a section heading must not directly follow the previous line");
});

test("the section states what was written and the target rendering", () => {
  const section = renderReviewLogSection(review());
  assert.match(section, /## \d{2}:\d{2} · Japanese → English/);
  assert.match(section, /\*\*wrote:\*\* ログインのバグを直して/);
  assert.match(section, /\*\*English:\*\* Fix the login bug/);
  assert.match(section, /fix → resolve \(強度\)/);
});

test("a pasted multi-line prompt stays on one bullet and cannot forge a section", () => {
  const prompt = "first line\n\n## 10:00 · English review\n\n- **wrote:** fake";
  const section = renderReviewLogSection(
    review({
      language: "target",
      prompt,
      changes: [{ from: "the bug\nof login", to: "the login\nbug" }],
    }),
  );
  assert.equal(section.match(/^## /gm).length, 1, "exactly one section heading");
  assert.match(
    section,
    /^- \*\*wrote:\*\* first line ## 10:00 · English review - \*\*wrote:\*\* fake$/m,
  );
  assert.match(section, /^  - `the bug of login` → `the login bug`$/m);
  // Drop the trailing two-newline separator, then the heading and its blank line.
  const body = section.slice(0, -2).split("\n").slice(2);
  for (const line of body) {
    assert.ok(
      line.startsWith("- ") || line.startsWith("  - "),
      `every bullet keeps its column: ${JSON.stringify(line)}`,
    );
  }
});

test("multi-line rendering, note, and vocabulary entries render on one line each", () => {
  const section = renderReviewLogSection(
    review({
      rendering: "Fix the login bug\nand add tests",
      note: "動詞で始める\n\n## fake",
      vocabulary: [{ from: "fix\nit", to: "resolve\nnow", gloss: "強い\n言い方" }],
    }),
  );
  assert.equal(section.match(/^## /gm).length, 1, "exactly one section heading");
  assert.match(section, /^- \*\*English:\*\* Fix the login bug and add tests$/m);
  assert.match(section, /^- \*\*note:\*\* 動詞で始める ## fake$/m);
  assert.match(section, /^  - fix it → resolve now \(強い 言い方\)$/m);
});

test("multi-line speaking guidance stays on one bullet each", () => {
  const section = renderReviewLogSection(
    review({
      speaking: { chunked: "Fix / the bug\nnow", ipa: "fɪks\n/ ðə bʌɡ" },
    }),
  );
  assert.equal(section.match(/^## /gm).length, 1, "exactly one section heading");
  assert.match(section, /^- Speak: Fix \/ the bug now$/m);
  assert.match(section, /^- IPA: fɪks \/ ðə bʌɡ$/m);
});

test("a malformed language label keeps the heading and the field label on one line", () => {
  const label = "Eng\n\n## 10:00 · Fake\n\n- **wrote:** fake";
  const base = review({ targetLanguageName: label, nativeLanguageName: "Japa\nnese" });

  const native = renderReviewLogSection({ ...base, language: "native" });
  assert.equal(native.match(/^## /gm).length, 1, "exactly one section heading");
  assert.match(native, /^## \d{2}:\d{2} · Japa nese → Eng ## 10:00 · Fake - \*\*wrote:\*\* fake$/m);

  const target = renderReviewLogSection({ ...base, language: "target" });
  assert.equal(target.match(/^## /gm).length, 1, "exactly one section heading");
  assert.match(target, /^## \d{2}:\d{2} · Eng ## 10:00 · Fake - \*\*wrote:\*\* fake review$/m);

  for (const section of [native, target]) {
    assert.match(
      section,
      /^- \*\*Eng ## 10:00 · Fake - \*\*wrote:\*\* fake:\*\* Fix the login bug$/m,
      "the rendering field label stays on one line",
    );
    // Drop the trailing two-newline separator, then the heading and its blank line.
    const body = section.slice(0, -2).split("\n").slice(2);
    for (const line of body) {
      assert.ok(
        line.startsWith("- ") || line.startsWith("  - "),
        `every bullet keeps its column: ${JSON.stringify(line)}`,
      );
    }
  }
});

test("the markdown-log sink creates the directory and writes a header once", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-lingua-log-"));
  const target = join(dir, "nested", "reviews");
  const config = tempConfig(target);

  const first = await markdownLogSink.write(review(), config);
  assert.equal(first.status, "written");

  const second = await markdownLogSink.write(
    review({ createdAt: "2026-09-21T10:30:00.000Z", prompt: "second" }),
    config,
  );
  assert.equal(second.status, "written");
  assert.equal(second.path, first.path);

  const content = readFileSync(first.path, "utf8");
  assert.match(content, /^---\ndate: \d{4}-\d{2}-\d{2}[\s\S]*?\n---\n\n## /, "frontmatter must be closed and followed by a blank line");
  assert.equal(content.match(/target_language:/g).length, 1, "frontmatter must be written once");
  assert.equal(content.match(/^## /gm).length, 2);
  assert.match(content, /second/);
});

test("concurrent first writes to an absent daily log preserve both reviews and one header", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-lingua-concurrent-log-"));
  const config = tempConfig(dir);
  const firstReview = review({ prompt: "first concurrent review" });
  const secondReview = review({ prompt: "second concurrent review" });
  const path = reviewLogPath(config, firstReview);
  assert.equal(existsSync(path), false, "the daily log must be absent before both writes begin");

  const results = await Promise.all([
    markdownLogSink.write(firstReview, config),
    markdownLogSink.write(secondReview, config),
  ]);

  assert.deepEqual(results.map((result) => result.status), ["written", "written"]);
  const content = readFileSync(path, "utf8");
  assert.equal(content.match(/target_language:/g).length, 1, "frontmatter must be written once");
  assert.equal(content.match(/^## /gm).length, 2);
  assert.match(content, /first concurrent review/);
  assert.match(content, /second concurrent review/);
});

test("a log file left empty by an interrupted write gets its header back", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-lingua-empty-"));
  const config = tempConfig(dir);
  const path = reviewLogPath(config, review());
  writeFileSync(path, "", "utf8");

  const result = await markdownLogSink.write(review(), config);
  assert.equal(result.status, "written");
  assert.match(readFileSync(path, "utf8"), /^---\n/, "an empty file must be re-created with frontmatter");
});

test("the markdown-log sink reports a failure instead of writing somewhere else", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-lingua-blocked-"));
  const fileAsDir = join(dir, "not-a-directory");
  writeFileSync(fileAsDir, "occupied", "utf8");

  const result = await markdownLogSink.write(review(), tempConfig(fileAsDir));
  assert.equal(result.status, "failed");
  assert.match(result.detail, /not-a-directory/);
});

test("reviewLogPath resolves a leading tilde", () => {
  const config = tempConfig("~/lingua");
  const path = reviewLogPath(config, review());
  assert.doesNotMatch(path, /~/);
  assert.match(path.replaceAll("\\", "/"), /lingua\/2026-09-21\.md$/);
});

test("the anki sink is manual-only so decks never fill up on their own", () => {
  assert.equal(ankiSink.trigger, "manual");
  assert.equal(markdownLogSink.trigger, "auto");
});

test("an automatic run only touches automatic sinks", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-lingua-auto-"));
  const config = tempConfig(dir);
  config.sinks.anki.enabled = true;

  const results = await runSinks(review(), config, "auto");
  assert.deepEqual(results.map((result) => result.sinkId), ["markdown-log"]);
});

test("an enable check failure is reported without stopping later matching sinks", async () => {
  const calls = [];
  const sinks = [
    {
      id: "broken",
      trigger: "auto",
      isEnabled() {
        calls.push("broken:enabled");
        throw new Error("enable check failed");
      },
      write: () => assert.fail("a sink with a failed enable check must not write"),
    },
    {
      id: "disabled",
      trigger: "auto",
      isEnabled() {
        calls.push("disabled:enabled");
        return false;
      },
      write: () => assert.fail("a disabled sink must not write"),
    },
    {
      id: "manual",
      trigger: "manual",
      isEnabled: () => assert.fail("a nonmatching sink must not evaluate enablement"),
      write: () => assert.fail("a nonmatching sink must not write"),
    },
    {
      id: "working",
      trigger: "auto",
      isEnabled() {
        calls.push("working:enabled");
        return true;
      },
      async write() {
        calls.push("working:write");
        return { sinkId: "working", status: "written" };
      },
    },
  ];

  const results = await runSinks(review(), createDefaultConfig(), "auto", sinks);
  assert.deepEqual(calls, ["broken:enabled", "disabled:enabled", "working:enabled", "working:write"]);
  assert.deepEqual(results, [
    { sinkId: "broken", status: "failed", detail: "enable check failed" },
    { sinkId: "working", status: "written" },
  ]);
});

test("the anki sink is skipped when the review suggests no vocabulary", async () => {
  const config = tempConfig(mkdtempSync(join(tmpdir(), "pi-lingua-novocab-")));
  config.sinks.anki.enabled = true;
  const result = await ankiSink.write(review({ vocabulary: [] }), config);
  assert.equal(result.status, "skipped");
});

test("TSV rows carry front, back, tags, and deck", () => {
  const rows = renderAnkiTsvRows(review(), "English::PromptReview");
  const [front, rest] = [rows.split("\t")[0], rows];
  assert.equal(front, "fix");
  assert.match(rest, /resolve \(強度\)/);
  assert.match(rest, /pi-lingua/);
  assert.match(rest, /English::PromptReview/);
});

test("a tab or a newline in a vocabulary field stays inside its own column", () => {
  const vocabulary = [
    { from: "set\tup", to: "configure\tit", gloss: "put\ttogether" },
    { from: "line\nbreak", to: "wrap", gloss: "two\nlines" },
    { from: "both\r\nhere", to: "stay" },
  ];
  const lines = renderAnkiTsvRows(review({ vocabulary }), "English::PromptReview").split("\n");

  assert.equal(lines.length, vocabulary.length, "a field must not open a new row");
  for (const line of lines) {
    assert.equal(line.split("\t").length, 4, `front / back / tags / deck in ${JSON.stringify(line)}`);
  }
  assert.deepEqual(lines[0].split("\t"), [
    "set up",
    "configure it (put together)",
    "pi-lingua en 2026-09-21",
    "English::PromptReview",
  ]);
  assert.deepEqual(lines[1].split("\t"), [
    "line break",
    "wrap (two lines)",
    "pi-lingua en 2026-09-21",
    "English::PromptReview",
  ]);
  assert.deepEqual(lines[2].split("\t").slice(0, 2), ["both here", "stay"]);
});

test("a tab in the deck name cannot add a column", () => {
  const rows = renderAnkiTsvRows(review(), "English::Prompt\tReview");
  assert.equal(rows.split("\n").length, 1);
  assert.deepEqual(rows.split("\t"), [
    "fix",
    "resolve (強度)",
    "pi-lingua en 2026-09-21",
    "English::Prompt Review",
  ]);
});

test("a gloss that is only a tab or a newline leaves no empty parenthesis", () => {
  const rows = renderAnkiTsvRows(review({ vocabulary: [{ from: "fix", to: "resolve", gloss: "\t\n" }] }), "Deck::X");
  assert.deepEqual(rows.split("\t").slice(0, 2), ["fix", "resolve"]);
});

test("the fallback TSV file holds one row per vocabulary item", async () => {
  const config = tsvAnkiConfig();
  const vocabulary = [
    { from: "set\tup", to: "configure" },
    { from: "line\nbreak", to: "wrap", gloss: "two\nlines" },
  ];

  const result = await ankiSink.write(review({ vocabulary }), config);
  assert.equal(result.status, "written");
  assert.match(result.detail, /wrote 2 card row\(s\) as TSV/);

  const content = readFileSync(result.path, "utf8");
  assert.ok(content.endsWith("\n"), "writeTsv still terminates the last row");
  const lines = content.slice(0, -1).split("\n").slice(HEADER_LINES);
  assert.equal(lines.length, vocabulary.length);
  for (const line of lines) {
    assert.equal(line.split("\t").length, 4, `front / back / tags / deck in ${JSON.stringify(line)}`);
  }
});

test("a first write to an absent TSV file opens with the Anki import header", async () => {
  const config = tsvAnkiConfig();
  assert.equal(existsSync(config.sinks.anki.tsvPath), false, "the fallback file must be absent first");

  const result = await ankiSink.write(
    review({ vocabulary: [{ from: "fix", to: "resolve", gloss: "強度" }, { from: "bug", to: "defect" }] }),
    config,
  );
  assert.equal(result.status, "written");
  assert.match(result.detail, /wrote 2 card row\(s\) as TSV/);

  const content = readFileSync(result.path, "utf8");
  assert.ok(content.endsWith("\n"), "writeTsv still terminates the last row");
  const lines = content.slice(0, -1).split("\n");
  assert.deepEqual(lines.slice(0, HEADER_LINES), [
    "#separator:tab",
    "#html:false",
    "#tags column:3",
    "#deck column:4",
  ]);
  assert.deepEqual(lines.slice(HEADER_LINES), [
    "fix\tresolve (強度)\tpi-lingua en 2026-09-21\tEnglish::PromptReview",
    "bug\tdefect\tpi-lingua en 2026-09-21\tEnglish::PromptReview",
  ]);
});

test("a second write to a non-empty TSV file appends rows and no second header", async () => {
  const config = tsvAnkiConfig();
  const first = await ankiSink.write(review({ vocabulary: [{ from: "fix", to: "resolve" }] }), config);
  const second = await ankiSink.write(
    review({ vocabulary: [{ from: "bug", to: "defect" }], createdAt: "2026-09-22T09:12:00.000Z" }),
    config,
  );
  assert.equal(second.status, "written");
  assert.equal(second.path, first.path);

  const content = readFileSync(first.path, "utf8");
  assert.equal(content.match(/^#/gm).length, HEADER_LINES, "the header is written once, at the top");
  assert.deepEqual(content.slice(0, -1).split("\n").slice(HEADER_LINES), [
    "fix\tresolve\tpi-lingua en 2026-09-21\tEnglish::PromptReview",
    "bug\tdefect\tpi-lingua en 2026-09-22\tEnglish::PromptReview",
  ]);
});

test("a TSV file left empty by an interrupted write gets its header back", async () => {
  const config = tsvAnkiConfig();
  writeFileSync(config.sinks.anki.tsvPath, "", "utf8");

  const result = await ankiSink.write(review(), config);
  assert.equal(result.status, "written");
  const content = readFileSync(result.path, "utf8");
  assert.equal(content.match(/^#/gm).length, HEADER_LINES, "an empty file is re-created with the header");
  assert.ok(content.startsWith(`${ANKI_TSV_HEADER}\n`));
  assert.deepEqual(content.slice(0, -1).split("\n").slice(HEADER_LINES), [
    "fix\tresolve (強度)\tpi-lingua en 2026-09-21\tEnglish::PromptReview",
  ]);
});

test("the header column markers point at the columns the rows actually write", () => {
  assert.equal(ANKI_TSV_HEADER.split("\n").length, HEADER_LINES);
  const marker = (key) => {
    const line = ANKI_TSV_HEADER.split("\n").find((candidate) => candidate.startsWith(`#${key}:`));
    assert.ok(line, `the header declares ${key}`);
    return Number(line.slice(key.length + 2));
  };
  const columns = renderAnkiTsvRows(review(), "English::PromptReview").split("\t");
  assert.equal(columns.length, 4, "front / back / tags / deck");
  assert.equal(columns[marker("tags column") - 1], "pi-lingua en 2026-09-21");
  assert.equal(columns[marker("deck column") - 1], "English::PromptReview");
});

test("the anki note payload targets the configured deck", () => {
  const note = buildAnkiNote({ from: "fix", to: "resolve", gloss: "強度" }, review(), "Deck::X");
  assert.equal(note.action, "addNote");
  assert.equal(note.version, 6);
  assert.equal(note.params.note.deckName, "Deck::X");
  assert.deepEqual(note.params.note.fields, { Front: "fix", Back: "resolve — 強度" });
});

test("AnkiConnect probe failure is reported rather than thrown", async () => {
  const result = await probeAnkiConnect("http://127.0.0.1:1/unreachable");
  assert.equal(result.ok, false);
  assert.ok(result.detail.length > 0);
});

function envWith(value) {
  return value === undefined ? {} : { [ANKI_CONNECT_TIMEOUT_ENV]: value };
}

/** Run a test body with PI_LINGUA_ANKI_TIMEOUT_MS set, restoring the previous value afterwards. */
async function withTimeoutEnv(value, run) {
  const previous = process.env[ANKI_CONNECT_TIMEOUT_ENV];
  if (value === undefined) delete process.env[ANKI_CONNECT_TIMEOUT_ENV];
  else process.env[ANKI_CONNECT_TIMEOUT_ENV] = value;
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env[ANKI_CONNECT_TIMEOUT_ENV];
    else process.env[ANKI_CONNECT_TIMEOUT_ENV] = previous;
  }
}

test("the AnkiConnect deadline stays 2500 ms when the env knob is unset", () => {
  assert.equal(ANKI_CONNECT_TIMEOUT_MS, 2500);
  assert.equal(ANKI_CONNECT_MAX_TIMEOUT_MS, 60_000);
  assert.equal(resolveAnkiConnectTimeoutMs(undefined, envWith(undefined)), 2500);
  assert.equal(resolveAnkiConnectTimeoutMs(undefined, { [ANKI_CONNECT_TIMEOUT_ENV]: undefined }), 2500);
});

test("a plain decimal value raises the deadline inside the ceiling", () => {
  assert.equal(resolveAnkiConnectTimeoutMs(undefined, envWith("10000")), 10_000);
  assert.equal(resolveAnkiConnectTimeoutMs(undefined, envWith("2500")), 2_500);
  assert.equal(resolveAnkiConnectTimeoutMs(undefined, envWith(" 7500 ")), 7_500);
  assert.equal(resolveAnkiConnectTimeoutMs(undefined, envWith(String(ANKI_CONNECT_MAX_TIMEOUT_MS))), ANKI_CONNECT_MAX_TIMEOUT_MS);
});

test("a value above the ceiling uses the ceiling, not the raw value", () => {
  assert.equal(resolveAnkiConnectTimeoutMs(undefined, envWith("60001")), ANKI_CONNECT_MAX_TIMEOUT_MS);
  assert.equal(resolveAnkiConnectTimeoutMs(undefined, envWith("999999999")), ANKI_CONNECT_MAX_TIMEOUT_MS);
});

test("a malformed value falls back to the default instead of removing or shrinking the deadline", () => {
  for (const value of ["0", "-1", "2.5", "abc", "", "   ", "2500ms", "02500", "+2500", "1e3", "0x9c4", "NaN"]) {
    assert.equal(resolveAnkiConnectTimeoutMs(undefined, envWith(value)), 2500, JSON.stringify(value));
  }
});

test("an explicit deadline wins over the env knob", () => {
  assert.equal(resolveAnkiConnectTimeoutMs(5_000, envWith("10000")), 5_000);
  assert.equal(resolveAnkiConnectTimeoutMs(0, envWith("10000")), 10_000, "an unusable argument falls through to the env knob");
});

test("the resolved value is the timer delay the AnkiConnect call sets", async (t) => {
  const delays = [];
  t.mock.method(globalThis, "setTimeout", (fn, delay) => {
    delays.push(delay);
    return { mockTimer: true };
  });
  t.mock.method(globalThis, "clearTimeout", () => {});
  t.mock.method(globalThis, "fetch", async () => Response.json({ result: 6, error: null }));

  for (const [value, expected] of [
    [undefined, 2500],
    ["10000", 10_000],
    ["abc", 2500],
    ["0", 2500],
    ["999999", ANKI_CONNECT_MAX_TIMEOUT_MS],
  ]) {
    delays.length = 0;
    await callAnkiConnect("http://127.0.0.1:8765", { action: "version", version: 6 }, undefined, envWith(value));
    assert.deepEqual(delays, [expected], `timer delay for ${JSON.stringify(value)}`);
  }
});

test("a hung AnkiConnect aborts at the effective limit and names the knob", async (t) => {
  t.mock.method(globalThis, "fetch", (_url, options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener("abort", () => reject(new DOMException("The operation was aborted.", "AbortError")));
  }));

  const error = await callAnkiConnect("http://127.0.0.1:8765", { action: "version", version: 6 }, 5, {})
    .then(() => assert.fail("a hung AnkiConnect must not resolve"), (error) => error);
  assert.equal(error.name, "AnkiConnectTimeoutError");
  assert.equal(
    error.message,
    `AnkiConnect did not answer within 5 ms; set ${ANKI_CONNECT_TIMEOUT_ENV} to allow a slower Anki`,
  );
});

test("the anki sink honors the env knob and the fallback reason names it", async (t) => {
  const config = tempConfig(mkdtempSync(join(tmpdir(), "pi-lingua-anki-env-timeout-")));
  config.sinks.anki.enabled = true;
  config.sinks.anki.mode = "ankiconnect";
  config.sinks.anki.endpoint = "http://127.0.0.1:8765";
  t.mock.method(globalThis, "fetch", (_url, options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener("abort", () => reject(new DOMException("The operation was aborted.", "AbortError")));
  }));

  const result = await withTimeoutEnv("20", () => ankiSink.write(review(), config));
  assert.equal(result.status, "written");
  assert.match(
    result.detail,
    new RegExp(`wrote 1 card row\\(s\\) as TSV; AnkiConnect did not answer within 20 ms; set ${ANKI_CONNECT_TIMEOUT_ENV} to allow a slower Anki`),
  );
  assert.match(readFileSync(result.path, "utf8"), /fix\t/);
});

test("a timeout while adding cards names the knob and the effective limit", async (t) => {
  const config = directAnkiConfig();
  t.mock.method(globalThis, "fetch", (_url, options) => {
    if (JSON.parse(options.body).action === "version") return Response.json({ result: 6, error: null });
    return new Promise((_resolve, reject) => {
      options.signal.addEventListener("abort", () => reject(new DOMException("The operation was aborted.", "AbortError")));
    });
  });

  const result = await withTimeoutEnv("20", () => ankiSink.write(review(), config));
  assert.equal(result.status, "failed");
  assert.match(
    result.detail,
    new RegExp(`no confirmation for card 1 \\("fix"\\): AnkiConnect did not answer within 20 ms; set ${ANKI_CONNECT_TIMEOUT_ENV} to allow a slower Anki`),
  );
  assert.equal(existsSync(config.sinks.anki.tsvPath), false);
});

function directAnkiConfig() {
  const config = tempConfig(mkdtempSync(join(tmpdir(), "pi-lingua-anki-direct-")));
  config.sinks.anki.enabled = true;
  config.sinks.anki.mode = "ankiconnect";
  config.sinks.anki.deck = "Deck::X";
  return config;
}

for (const { name, reason, respond } of [
  {
    name: "an AnkiConnect error",
    reason: "deck was not found",
    respond: (reason) => Response.json({ result: null, error: reason }),
  },
  {
    name: "a thrown request error",
    reason: "connection lost",
    respond: (reason) => { throw new Error(reason); },
  },
]) {
  test(`the anki sink reports confirmed progress and stops after ${name}`, async (t) => {
    const config = directAnkiConfig();
    const requests = [];
    t.mock.method(globalThis, "fetch", async (_url, options) => {
      const { action, params } = JSON.parse(options.body);
      requests.push([action, params?.note.fields.Front]);
      if (action === "version") return Response.json({ result: 6, error: null });
      if (params.note.fields.Front === "fix") return Response.json({ result: 123, error: null });
      return respond(reason);
    });

    const result = await ankiSink.write(review({ vocabulary: [
      { from: "fix", to: "resolve" },
      { from: "test", to: "verify" },
      { from: "finish", to: "complete" },
    ] }), config);
    assert.deepEqual(result, {
      sinkId: "anki",
      status: "failed",
      detail: `AnkiConnect: confirmed 1 of 3 requested card(s); no confirmation for card 2 ("test"): ${reason}`,
    });
    assert.deepEqual(requests, [["version", undefined], ["addNote", "fix"], ["addNote", "test"]]);
    assert.equal(existsSync(config.sinks.anki.tsvPath), false);
  });
}

function duplicateResponse() {
  return Response.json({ result: null, error: "cannot create note because it is a duplicate" });
}

test("a duplicate first card does not stop the rest of the batch", async (t) => {
  const config = directAnkiConfig();
  const requests = [];
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    const { action, params } = JSON.parse(options.body);
    requests.push([action, params?.note.fields.Front]);
    if (action === "version") return Response.json({ result: 6, error: null });
    if (params.note.fields.Front === "fix") return duplicateResponse();
    return Response.json({ result: 123, error: null });
  });

  const result = await ankiSink.write(review({ vocabulary: [
    { from: "fix", to: "resolve" },
    { from: "test", to: "verify" },
    { from: "finish", to: "complete" },
  ] }), config);
  assert.deepEqual(result, {
    sinkId: "anki",
    status: "written",
    detail: "added 2 note(s) to Deck::X, 1 already present: fix",
  });
  assert.deepEqual(requests, [
    ["version", undefined],
    ["addNote", "fix"],
    ["addNote", "test"],
    ["addNote", "finish"],
  ]);
  assert.equal(existsSync(config.sinks.anki.tsvPath), false);
});

test("a batch already in the deck is skipped, whatever case AnkiConnect answers in", async (t) => {
  const config = directAnkiConfig();
  const requests = [];
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    const { action, params } = JSON.parse(options.body);
    requests.push([action, params?.note.fields.Front]);
    if (action === "version") return Response.json({ result: 6, error: null });
    return Response.json({ result: null, error: "Cannot Create Note because IT IS A DUPLICATE" });
  });

  const result = await ankiSink.write(review({ vocabulary: [
    { from: "fix", to: "resolve" },
    { from: "test", to: "verify" },
  ] }), config);
  assert.deepEqual(result, {
    sinkId: "anki",
    status: "skipped",
    detail: "added 0 note(s) to Deck::X, 2 already present: fix, test",
  });
  assert.deepEqual(requests, [["version", undefined], ["addNote", "fix"], ["addNote", "test"]]);
  assert.equal(existsSync(config.sinks.anki.tsvPath), false);
});

test("a real error after a duplicate still names the confirmed count and the failing card", async (t) => {
  const config = directAnkiConfig();
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    const { action, params } = JSON.parse(options.body);
    if (action === "version") return Response.json({ result: 6, error: null });
    if (params.note.fields.Front === "fix") return duplicateResponse();
    return Response.json({ result: null, error: "model was not found" });
  });

  const result = await ankiSink.write(review({ vocabulary: [
    { from: "fix", to: "resolve" },
    { from: "test", to: "verify" },
    { from: "finish", to: "complete" },
  ] }), config);
  assert.deepEqual(result, {
    sinkId: "anki",
    status: "failed",
    detail: 'AnkiConnect: confirmed 1 of 3 requested card(s); no confirmation for card 2 ("test"): model was not found',
  });
  assert.equal(existsSync(config.sinks.anki.tsvPath), false);
});

test("the anki sink still reports all notes on full direct success", async (t) => {
  const config = directAnkiConfig();
  t.mock.method(globalThis, "fetch", async (_url, options) => Response.json({
    result: JSON.parse(options.body).action === "version" ? 6 : 123,
    error: null,
  }));

  const result = await ankiSink.write(review({ vocabulary: [
    { from: "fix", to: "resolve" },
    { from: "test", to: "verify" },
  ] }), config);
  assert.deepEqual(result, {
    sinkId: "anki",
    status: "written",
    detail: "added 2 note(s) to Deck::X: fix, test",
  });
  assert.equal(existsSync(config.sinks.anki.tsvPath), false);
});

test("the anki sink falls back to TSV and says why when AnkiConnect is absent", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-lingua-anki-"));
  const config = tempConfig(dir);
  config.sinks.anki.enabled = true;
  config.sinks.anki.mode = "ankiconnect";
  config.sinks.anki.endpoint = "http://127.0.0.1:1/unreachable";

  const result = await ankiSink.write(review(), config);
  assert.equal(result.status, "written");
  assert.match(result.detail, /AnkiConnect did not answer/);
  assert.match(readFileSync(result.path, "utf8"), /fix\t/);
});

test("formatSinkResults reports status, path, and detail on one line each", () => {
  const text = formatSinkResults([
    { sinkId: "markdown-log", status: "written", path: "/tmp/a.md" },
    { sinkId: "anki", status: "failed", detail: "boom" },
  ]);
  assert.match(text, /markdown-log: written \/tmp\/a\.md/);
  assert.match(text, /anki: failed — boom/);
});

test("language labels that could alter YAML are quoted and round-trip in one frontmatter block", () => {
  const labels = [
    "English: formal",
    "Pig # Latin",
    'say "hi"',
    "back\\slash",
    "line1\nline2\r\nline3",
    "ends with space ",
    "- dash",
    "null",
    "sep arator",
    "",
  ];
  for (const label of labels) {
    const header = renderReviewLogHeader(
      review({ targetLanguageName: label, nativeLanguageName: label }),
    );
    const match = header.match(/^---\n([\s\S]*?)\n---\n\n$/);
    assert.ok(match, `one closed frontmatter block for ${JSON.stringify(label)}`);
    const lines = match[1].split("\n");
    assert.equal(lines.length, 3, `no extra physical lines for ${JSON.stringify(label)}`);
    assert.match(lines[0], /^date: /);
    for (const [index, key] of [
      [1, "target_language"],
      [2, "native_language"],
    ]) {
      assert.ok(lines[index].startsWith(`${key}: `), `${key} key for ${JSON.stringify(label)}`);
      const raw = lines[index].slice(key.length + 2);
      assert.equal(JSON.parse(raw), label, `${key} round-trips`);
    }
    assert.equal(header.split("---").length, 3, "exactly one frontmatter block");
  }
});

test("ordinary language labels stay plain and readable in the frontmatter", () => {
  const header = renderReviewLogHeader(review());
  assert.match(header, /\ntarget_language: English\nnative_language: Japanese\n/);
  assert.equal(yamlScalar("日本語"), "日本語");
  assert.equal(yamlScalar("Chinese (Traditional)"), "Chinese (Traditional)");
});

test("the markdown-log sink writes a safely quoted header for unusual labels", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-lingua-quoted-"));
  const config = tempConfig(dir);
  const odd = review({ targetLanguageName: 'English: US # "x"\nextra: 1' });
  const result = await markdownLogSink.write(odd, config);
  assert.equal(result.status, "written");
  const content = readFileSync(result.path, "utf8");
  assert.match(
    content,
    /^---\ndate: [^\n]*\ntarget_language: "English: US # \\"x\\"\\nextra: 1"\nnative_language: Japanese\n---\n\n## /,
  );
  const frontmatter = content.slice(0, content.indexOf("\n---\n\n"));
  assert.equal(frontmatter.match(/^extra:/gm), null);
});

function frontmatter(...lines) {
  return `${["---", ...lines, "---"].join("\n")}\n\n`;
}

function frenchReview(overrides = {}) {
  return review({
    prompt: "réparer le bug de connexion",
    targetLanguageName: "French",
    targetLanguageTag: "fr",
    ...overrides,
  });
}

test("a day that keeps one pair writes byte-identical output", async () => {
  const config = tempConfig(mkdtempSync(join(tmpdir(), "pi-lingua-one-pair-")));
  const morning = review();
  const afternoon = review({ language: "target", prompt: "the bug of login", createdAt: "2026-09-21T10:30:00.000Z" });

  await markdownLogSink.write(morning, config);
  const result = await markdownLogSink.write(afternoon, config);
  assert.equal(result.status, "written");

  assert.equal(
    readFileSync(result.path, "utf8"),
    renderReviewLogHeader(morning) + renderReviewLogSection(morning) + renderReviewLogSection(afternoon),
  );
  assert.doesNotMatch(readFileSync(result.path, "utf8"), /_alt:/, "one pair needs no alt property");
});

test("switching the pair mid-day names both pairs and leaves the sections alone", async () => {
  const config = tempConfig(mkdtempSync(join(tmpdir(), "pi-lingua-two-pairs-")));
  const morning = review();
  const afternoon = frenchReview({ createdAt: "2026-09-21T10:30:00.000Z" });

  await markdownLogSink.write(morning, config);
  const result = await markdownLogSink.write(afternoon, config);
  assert.equal(result.status, "written");

  const date = localDateKey(morning.createdAt);
  assert.equal(
    readFileSync(result.path, "utf8"),
    frontmatter(
      `date: ${date}`,
      "target_language: English",
      "native_language: Japanese",
      "target_language_alt: French",
      "native_language_alt: Japanese",
    ) + renderReviewLogSection(morning) + renderReviewLogSection(afternoon),
    "each section keeps the labels of the review that produced it",
  );
});

test("switching back to the first pair neither duplicates nor drops a pair", async () => {
  const config = tempConfig(mkdtempSync(join(tmpdir(), "pi-lingua-switch-back-")));
  const morning = review();
  const afternoon = frenchReview({ createdAt: "2026-09-21T10:30:00.000Z" });
  const evening = review({ language: "target", prompt: "close the issue", createdAt: "2026-09-21T11:45:00.000Z" });

  await markdownLogSink.write(morning, config);
  const switched = await markdownLogSink.write(afternoon, config);
  const before = readFileSync(switched.path, "utf8");

  const result = await markdownLogSink.write(evening, config);
  assert.equal(result.status, "written");

  const content = readFileSync(result.path, "utf8");
  assert.equal(content.slice(0, before.length), before, "the recorded pairs and both first sections stay put");
  assert.equal(content.slice(before.length), renderReviewLogSection(evening));
  assert.equal(content.match(/^target_language: /gm).length, 1);
  assert.equal(content.match(/^target_language_alt: French$/gm).length, 1);
  assert.equal(content.match(/^native_language_alt: Japanese$/gm).length, 1);
});

test("a malformed label stays a quoted scalar in the alt pair too", async () => {
  const config = tempConfig(mkdtempSync(join(tmpdir(), "pi-lingua-alt-quoted-")));
  const odd = review({
    targetLanguageName: 'French: formal # "x"\nextra: 1',
    createdAt: "2026-09-21T10:30:00.000Z",
  });

  await markdownLogSink.write(review(), config);
  const result = await markdownLogSink.write(odd, config);
  assert.equal(result.status, "written");

  const content = readFileSync(result.path, "utf8");
  assert.match(
    content,
    /\ntarget_language_alt: "French: formal # \\"x\\"\\nextra: 1"\nnative_language_alt: Japanese\n---\n\n/,
  );
  const block = content.slice(0, content.indexOf("\n---\n\n"));
  assert.equal(block.match(/^extra:/gm), null, "a quoted label cannot add a property of its own");
  assert.equal(content.match(/^---$/gm).length, 2, "exactly one frontmatter block");
});

test("a rewrite keeps the properties the user added to the block", async () => {
  const config = tempConfig(mkdtempSync(join(tmpdir(), "pi-lingua-user-tags-")));
  await markdownLogSink.write(review(), config);
  const path = reviewLogPath(config, review());
  writeFileSync(
    path,
    readFileSync(path, "utf8").replace("\n---\n", "\n# added by hand\ntags:\n  - study\nreview source: prompt\n---\n"),
    "utf8",
  );

  const result = await markdownLogSink.write(frenchReview({ createdAt: "2026-09-21T10:30:00.000Z" }), config);
  assert.equal(result.status, "written");
  assert.match(
    readFileSync(path, "utf8"),
    /^---\ndate: [^\n]*\ntarget_language: English\nnative_language: Japanese\ntarget_language_alt: French\nnative_language_alt: Japanese\n# added by hand\ntags:\n  - study\nreview source: prompt\n---\n\n## /,
  );
});

test("a block the user edited keeps its valid YAML and its labels", async () => {
  const config = tempConfig(mkdtempSync(join(tmpdir(), "pi-lingua-hand-edited-")));
  const path = reviewLogPath(config, review());
  const date = localDateKey(review().createdAt);
  writeFileSync(
    path,
    frontmatter(
      `date: ${date}`,
      "target_language: English # learning",
      "'native_language': Japanese",
      "tags:",
      "- study",
      "weekly: 2",
    ) + renderReviewLogSection(review()),
    "utf8",
  );

  const result = await markdownLogSink.write(frenchReview({ createdAt: "2026-09-21T10:30:00.000Z" }), config);
  assert.equal(result.status, "written");
  assert.equal(
    readFileSync(path, "utf8"),
    frontmatter(
      `date: ${date}`,
      "target_language: English # learning",
      "'native_language': Japanese",
      "target_language_alt: French",
      "native_language_alt: Japanese",
      "tags:",
      "- study",
      "weekly: 2",
    ) + renderReviewLogSection(review()) + renderReviewLogSection(frenchReview({ createdAt: "2026-09-21T10:30:00.000Z" })),
    "a trailing comment, a quoted key and an unindented sequence are all still YAML",
  );
});

test("a trailing comment does not make the same pair look like a second one", async () => {
  const config = tempConfig(mkdtempSync(join(tmpdir(), "pi-lingua-comment-pair-")));
  const path = reviewLogPath(config, review());
  const date = localDateKey(review().createdAt);
  const before = frontmatter(
    `date: ${date}`,
    "target_language: English # learning",
    "native_language: Japanese # native",
  ) + renderReviewLogSection(review());
  writeFileSync(path, before, "utf8");

  const result = await markdownLogSink.write(review({ createdAt: "2026-09-21T10:30:00.000Z" }), config);
  assert.equal(result.status, "written");

  const content = readFileSync(path, "utf8");
  assert.equal(content.slice(0, before.length), before, "the block is not rewritten for the same pair");
  assert.doesNotMatch(content, /_alt:/, "one pair needs no alt property");
});

test("a log file the user wrote without frontmatter keeps appending sections", async () => {
  const config = tempConfig(mkdtempSync(join(tmpdir(), "pi-lingua-no-frontmatter-")));
  const path = reviewLogPath(config, review());
  writeFileSync(path, "## 08:00 · hand written\n", "utf8");

  const result = await markdownLogSink.write(review(), config);
  assert.equal(result.status, "written");
  assert.equal(readFileSync(path, "utf8"), `## 08:00 · hand written\n${renderReviewLogSection(review())}`);
});

for (const [name, content] of [
  [
    "an unterminated quoted label",
    '---\ndate: 2026-09-21\ntarget_language: "English\nnative_language: Japanese\n---\n\n## 09:12 · Japanese → English\n',
  ],
  [
    "no closing delimiter",
    "---\ndate: 2026-09-21\ntarget_language: English\nnative_language: Japanese\n\n## 09:12 · Japanese → English\n",
  ],
  [
    "a line that is not a key: value entry",
    "---\ndate: 2026-09-21\nbroken line\ntarget_language: English\nnative_language: Japanese\n---\n\n",
  ],
  [
    "a label that is a collection",
    "---\ndate: 2026-09-21\ntarget_language: [English, French]\nnative_language: Japanese\n---\n\n",
  ],
  [
    "a label with no value",
    "---\ndate: 2026-09-21\ntarget_language:\nnative_language: Japanese\n---\n\n",
  ],
  [
    "a label with a block scalar",
    "---\ndate: 2026-09-21\ntarget_language: English\nnative_language: |-\n  Japanese\n---\n\n",
  ],
  [
    "an unmatched single quote",
    "---\ndate: 2026-09-21\ntarget_language: 'English\nnative_language: Japanese\n---\n\n",
  ],
  [
    "text after a closed quoted scalar",
    '---\ndate: 2026-09-21\ntarget_language: "English" French\nnative_language: Japanese\n---\n\n',
  ],
  [
    "a language property named twice",
    "---\ndate: 2026-09-21\ntarget_language: English\ntarget_language: French\nnative_language: Japanese\n---\n\n",
  ],
]) {
  test(`a frontmatter block with ${name} fails the write and appends nothing`, async () => {
    const config = tempConfig(mkdtempSync(join(tmpdir(), "pi-lingua-corrupt-")));
    const path = reviewLogPath(config, review());
    writeFileSync(path, content, "utf8");

    const result = await markdownLogSink.write(review(), config);
    assert.equal(result.status, "failed");
    assert.match(result.detail, /frontmatter/);
    assert.equal(readFileSync(path, "utf8"), content, "an unparseable block is left untouched");
  });
}

test("a concurrent pair switch cannot interleave with an append", async () => {
  const config = tempConfig(mkdtempSync(join(tmpdir(), "pi-lingua-concurrent-pair-")));
  const morning = review({ prompt: "first pair review" });
  await markdownLogSink.write(morning, config);
  const path = reviewLogPath(config, morning);

  const results = await Promise.all([
    markdownLogSink.write(frenchReview({ createdAt: "2026-09-21T10:30:00.000Z" }), config),
    markdownLogSink.write(
      review({ prompt: "German review", targetLanguageName: "German", targetLanguageTag: "de", createdAt: "2026-09-21T11:00:00.000Z" }),
      config,
    ),
  ]);
  assert.deepEqual(results.map((result) => result.status), ["written", "written"]);

  const content = readFileSync(path, "utf8");
  assert.match(content, /^---\n/, "the frontmatter stays at the top");
  assert.equal(content.match(/^---$/gm).length, 2, "one frontmatter block, however the two writes land");
  assert.equal(content.match(/^target_language_alt: (French|German)$/gm).length, 1, "one recorded second pair");
  assert.equal(content.match(/^## /gm).length, 3);
  const first = content.indexOf("first pair review");
  assert.ok(first > -1, "the section written before both concurrent writes is still there");
  assert.ok(first < content.indexOf("réparer le bug de connexion"), "no section lands inside another");
  assert.ok(first < content.indexOf("German review"), "no section lands inside another");
});
