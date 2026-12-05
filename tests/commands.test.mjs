import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// summarizeSettingsWrite only formats paths, but redirect the agent directory anyway so the
// displaySettingsPath assertions never point at the machine's real `~/.pi/agent/settings.json`.
process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "pi-lingua-commands-agent-"));

const { formatStatus, summarizeSettingsWrite } = await import("../lib/commands.ts");
const { displaySettingsPath, settingsFilePath } = await import("../lib/settings.ts");
const { createDefaultConfig } = await import("../lib/config.ts");
const { evaluateEligibility } = await import("../lib/eligibility.ts");

function tempProject(label) {
  return mkdtempSync(join(tmpdir(), `pi-lingua-${label}-`));
}

/** A synthetic SettingsWrite, as a writer would report one file it touched. */
function settingsWrite(scope, cwd, overrides = {}) {
  return {
    scope,
    path: settingsFilePath(scope, cwd),
    applied: ["enabled"],
    removed: [],
    shadowed: false,
    ...overrides,
  };
}

test("no writes means no settings change was needed", () => {
  const cwd = tempProject("summary-empty");
  assert.deepEqual(summarizeSettingsWrite([], cwd), {
    text: "no settings change was needed",
    warning: false,
  });
});

test("one unshadowed write is reported with its display path", () => {
  const cwd = tempProject("summary-one");
  const summary = summarizeSettingsWrite([settingsWrite("global", cwd)], cwd);

  assert.deepEqual(summary, {
    text: `saved to ${displaySettingsPath("global", cwd)}`,
    warning: false,
  });
});

test("the global path in the saved clause is ~-relative when it is under home", () => {
  const cwd = tempProject("summary-home");
  const previousHome = process.env.HOME;
  // displaySettingsPath reads HOME at call time; aim it at the redirected agent directory so the
  // global settings file displays as `~/settings.json` without touching the real home directory.
  process.env.HOME = process.env.PI_CODING_AGENT_DIR;
  try {
    assert.deepEqual(summarizeSettingsWrite([settingsWrite("global", cwd)], cwd), {
      text: "saved to ~/settings.json",
      warning: false,
    });
  } finally {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
  }
});

test("two unshadowed writes are joined with 'and' in write order", () => {
  const cwd = tempProject("summary-two");
  const writes = [settingsWrite("global", cwd), settingsWrite("project", cwd)];
  const summary = summarizeSettingsWrite(writes, cwd);

  assert.deepEqual(summary, {
    text: `saved to ${displaySettingsPath("global", cwd)} and ${displaySettingsPath("project", cwd)}`,
    warning: false,
  });
  assert.equal(displaySettingsPath("project", cwd), ".pi/settings.json");
});

// The shadowed clause is unreachable today: writeLinguaSettings groups only the `global` scope and
// writeScope returns `shadowed: false` unconditionally (lib/settings.ts). These synthetic writes pin
// the notification contract for a future writer that can report a shadowed write; they document the
// clause rather than claim a live code path.
test("a shadowed write warns that the untrusted project file still wins", () => {
  const cwd = tempProject("summary-shadowed");
  const summary = summarizeSettingsWrite([settingsWrite("global", cwd, { shadowed: true })], cwd);

  assert.deepEqual(summary, {
    text: `saved to ${displaySettingsPath("global", cwd)}, but .pi/settings.json still sets the same keys and this project is not trusted`,
    warning: true,
  });
});

test("any shadowed write turns the whole summary into a warning", () => {
  const cwd = tempProject("summary-mixed");
  const writes = [settingsWrite("global", cwd), settingsWrite("project", cwd, { shadowed: true })];
  const summary = summarizeSettingsWrite(writes, cwd);

  assert.deepEqual(summary, {
    text: `saved to ${displaySettingsPath("global", cwd)} and .pi/settings.json, but .pi/settings.json still sets the same keys and this project is not trusted`,
    warning: true,
  });
});

/** The `reviewed …, skipped …` line of formatStatus, with default config and one skip recorded. */
function statusCountsLine(statsOverrides = {}) {
  const stats = {
    reviewed: 0,
    skipped: 1,
    lastSkipReason: undefined,
    lastSkipDetail: undefined,
    reviewerLabel: undefined,
    lastSinkResults: [],
    ...statsOverrides,
  };
  const status = formatStatus({ config: createDefaultConfig(), stats, enabled: true });
  return status.split("\n").find((line) => line.startsWith("reviewed "));
}

test("formatStatus appends the eligibility detail to a too-short skip", () => {
  const eligibility = evaluateEligibility("hello there", createDefaultConfig());
  assert.equal(eligibility.reason, "too-short");

  assert.equal(
    statusCountsLine({ lastSkipReason: eligibility.reason, lastSkipDetail: eligibility.detail }),
    "reviewed 0, skipped 1 (last skip: too-short — 2 word(s), minimum 3)",
  );
});

test("formatStatus names the dominant script for an unknown-language skip", () => {
  const eligibility = evaluateEligibility("Привет как дела", createDefaultConfig());
  assert.equal(eligibility.reason, "unknown-language");

  assert.equal(
    statusCountsLine({ lastSkipReason: eligibility.reason, lastSkipDetail: eligibility.detail }),
    'reviewed 0, skipped 1 (last skip: unknown-language — dominant script "cyrillic" is neither English nor Japanese)',
  );
});

test("formatStatus keeps the one-clause form for a skip without a detail", () => {
  assert.equal(
    statusCountsLine({ lastSkipReason: "unparseable reviewer response" }),
    "reviewed 0, skipped 1 (last skip: unparseable reviewer response)",
  );
});
