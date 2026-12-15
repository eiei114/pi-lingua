import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// Keep the machine's real agent settings out of these assertions.
process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "pi-lingua-config-agent-"));

const {
  applyOverrides,
  applyOverridesWithReport,
  createDefaultConfig,
  expandHome,
  formatSettingsWarnings,
  loadLinguaConfig,
  loadLinguaConfigWithReport,
  defaultReviewLogDir,
} = await import("../lib/config.ts");

function writeSettings(cwd, settings) {
  mkdirSync(join(cwd, ".pi"), { recursive: true });
  writeFileSync(join(cwd, ".pi", "settings.json"), JSON.stringify(settings), "utf8");
}

test("the default review log lives under Pi's own agent directory", () => {
  assert.match(defaultReviewLogDir().replaceAll("\\", "/"), /lingua\/reviews$/);
});

test("defaults work with no configuration at all", () => {
  const config = createDefaultConfig();
  assert.equal(config.enabled, true);
  assert.equal(config.targetLanguage, "en");
  assert.equal(config.nativeLanguage, "ja");
  assert.equal(config.explainIn, "native");
  assert.equal(config.minWords, 3);
  assert.equal(config.sinks.reviewLog.enabled, true);
  assert.equal(config.sinks.anki.enabled, false);
});

test("applyOverrides keeps defaults for keys the settings block omits", () => {
  const config = applyOverrides(createDefaultConfig(), { targetLanguage: "fr" });
  assert.equal(config.targetLanguage, "fr");
  assert.equal(config.nativeLanguage, "ja");
  assert.equal(config.sinks.reviewLog.enabled, true);
});

test("applyOverrides ignores wrong types instead of throwing", () => {
  const config = applyOverrides(createDefaultConfig(), {
    minWords: "three",
    minChars: "six",
    explainIn: "sideways",
    reviewNativeLanguagePrompts: "yes",
  });
  assert.equal(config.minWords, 3);
  assert.equal(config.minChars, 6);
  assert.equal(config.explainIn, "native");
  assert.equal(config.reviewNativeLanguagePrompts, true);
});

test("applyOverrides ignores non-object input", () => {
  const base = createDefaultConfig();
  assert.deepEqual(applyOverrides(base, undefined), base);
  assert.deepEqual(applyOverrides(base, "nope"), base);
  assert.deepEqual(applyOverrides(base, []), base);
});

test("applyOverrides clamps a non-positive minimum length", () => {
  assert.equal(applyOverrides(createDefaultConfig(), { minWords: 0 }).minWords, 3);
  assert.equal(applyOverrides(createDefaultConfig(), { minWords: -4 }).minWords, 3);
});

test("sink settings merge field by field", () => {
  const config = applyOverrides(createDefaultConfig(), {
    sinks: { anki: { enabled: true, mode: "tsv" } },
  });
  assert.equal(config.sinks.anki.enabled, true);
  assert.equal(config.sinks.anki.mode, "tsv");
  assert.equal(config.sinks.anki.deck, "English::PromptReview");
  assert.equal(config.sinks.anki.endpoint, "http://127.0.0.1:8765");
});

test("project settings are ignored, including languages and sinks", () => {
  const cwd = mkdtempSync(join(tmpdir(), "pi-lingua-config-"));
  writeSettings(cwd, {
    "pi-lingua": { targetLanguage: "fr", sinks: { reviewLog: { dir: "notes/lingua" } } },
  });

  const config = loadLinguaConfig(cwd);
  assert.equal(config.targetLanguage, "en");
  assert.equal(config.sinks.reviewLog.dir, defaultReviewLogDir());
  assert.equal(config.nativeLanguage, "ja");
});

test("applyOverrides reads the session toggle", () => {
  assert.equal(applyOverrides(createDefaultConfig(), { enabled: false }).enabled, false);
  assert.equal(applyOverrides(createDefaultConfig(), { enabled: "sometimes" }).enabled, true);
});

test("an untrusted project contributes no settings", () => {
  const cwd = mkdtempSync(join(tmpdir(), "pi-lingua-untrusted-"));
  writeSettings(cwd, { "pi-lingua": { enabled: false, targetLanguage: "fr" } });

  assert.equal(loadLinguaConfig(cwd).targetLanguage, "en", "trusted projects also ignore Lingua blocks");
  const untrusted = loadLinguaConfig(cwd, { projectTrusted: false });
  assert.equal(untrusted.enabled, true);
  assert.equal(untrusted.targetLanguage, "en");
});

test("a malformed settings file falls back to defaults", () => {
  const cwd = mkdtempSync(join(tmpdir(), "pi-lingua-bad-"));
  mkdirSync(join(cwd, ".pi"), { recursive: true });
  writeFileSync(join(cwd, ".pi", "settings.json"), "{ not json", "utf8");

  const config = loadLinguaConfig(cwd);
  assert.equal(config.targetLanguage, "en");
});

test("expandHome resolves the leading tilde forms users write in settings", () => {
  assert.equal(expandHome("~/reviews", "/home/u"), join("/home/u", "reviews"));
  assert.equal(expandHome("~", "/home/u"), "/home/u");
  assert.equal(expandHome("/absolute/path", "/home/u"), "/absolute/path");
  assert.equal(expandHome("relative/path", "/home/u"), "relative/path");
});

test("a clean settings block reports nothing and configures byte-identically", () => {
  const raw = {
    enabled: false,
    targetLanguage: "fr",
    nativeLanguage: "en",
    explainIn: "target",
    minWords: 5,
    minChars: 12,
    reviewNativeLanguagePrompts: false,
    reviewer: { provider: "deepseek", model: "deepseek-chat", thinkingLevel: "low" },
    sinks: {
      reviewLog: { enabled: false, dir: "notes/lingua" },
      anki: { enabled: true, mode: "tsv", deck: "French::PromptReview", endpoint: "http://127.0.0.1:9999", tsvPath: "cards.tsv" },
    },
  };
  const base = createDefaultConfig();
  const report = applyOverridesWithReport(base, raw);
  assert.deepEqual(report.warnings, []);
  assert.deepEqual(report.config, applyOverrides(base, raw));
});

test("an unknown key is named by its dotted path and changes no config value", () => {
  const base = createDefaultConfig();
  const report = applyOverridesWithReport(base, { target_lang: "en" });
  assert.deepEqual(report.warnings, ["pi-lingua.target_lang: unknown key, ignored; using defaults"]);
  assert.deepEqual(report.config, applyOverrides(base, {}));
});

test("a wrong-cased known key is reported, not silently applied", () => {
  const base = createDefaultConfig();
  const report = applyOverridesWithReport(base, {
    sinks: { reviewlog: { dir: "notes/lingua" } },
  });
  assert.deepEqual(report.warnings, ["pi-lingua.sinks.reviewlog: unknown key, ignored; using defaults"]);
  assert.equal(report.config.sinks.reviewLog.dir, base.sinks.reviewLog.dir);
  assert.deepEqual(report.config, applyOverrides(base, {}));
});

test("an unusable value for a known key is reported with the value and the fallback", () => {
  const report = applyOverridesWithReport(createDefaultConfig(), {
    minWords: "3",
    explainIn: "Native",
    targetLanguage: 12,
  });
  assert.deepEqual(report.warnings, [
    'pi-lingua.targetLanguage: unusable value 12; using fallback "en"',
    'pi-lingua.explainIn: unusable value "Native"; using fallback "native"',
    'pi-lingua.minWords: unusable value "3"; using fallback 3',
  ]);
  assert.equal(report.config.minWords, 3);
  assert.equal(report.config.explainIn, "native");
  assert.equal(report.config.targetLanguage, "en");
});

test("out-of-range numbers and a bad anki mode fall back exactly as before, with a warning", () => {
  const report = applyOverridesWithReport(createDefaultConfig(), {
    minWords: 0,
    minChars: -4,
    sinks: { anki: { mode: "anki-connect", enabled: true } },
  });
  assert.equal(report.config.minWords, 3);
  assert.equal(report.config.minChars, 6);
  assert.equal(report.config.sinks.anki.mode, "ankiconnect");
  assert.equal(report.config.sinks.anki.enabled, true, "the rest of the block still loads");
  assert.deepEqual(report.warnings, [
    "pi-lingua.minWords: unusable value 0; using fallback 3",
    "pi-lingua.minChars: unusable value -4; using fallback 6",
    'pi-lingua.sinks.anki.mode: unusable value "anki-connect"; using fallback "ankiconnect"',
  ]);
});

test("a non-object value for a known block is reported and the defaults stay in use", () => {
  const base = createDefaultConfig();
  const report = applyOverridesWithReport(base, { sinks: "vault", reviewer: ["deepseek"] });
  assert.deepEqual(report.warnings, [
    'pi-lingua.reviewer: unusable value ["deepseek"]; using defaults',
    'pi-lingua.sinks: unusable value "vault"; using defaults',
  ]);
  assert.deepEqual(report.config, applyOverrides(base, {}));
});

test("a config written by a newer version still loads and reports only its unknown keys", () => {
  const report = applyOverridesWithReport(createDefaultConfig(), {
    targetLanguage: "fr",
    futureToggle: true,
    sinks: { anki: { enabled: true, futureMode: "auto" } },
  });
  assert.equal(report.config.targetLanguage, "fr");
  assert.equal(report.config.sinks.anki.enabled, true);
  assert.deepEqual(report.warnings, [
    "pi-lingua.futureToggle: unknown key, ignored; using defaults",
    "pi-lingua.sinks.anki.futureMode: unknown key, ignored; using defaults",
  ]);
});

test("a non-object settings block keeps the base config and reports one warning", () => {
  const base = createDefaultConfig();
  for (const raw of ["nope", 7, []]) {
    const report = applyOverridesWithReport(base, raw);
    assert.deepEqual(report.config, base);
    assert.equal(report.warnings.length, 1);
    assert.match(report.warnings[0], /^pi-lingua: unusable value .*; using defaults$/);
  }
  assert.deepEqual(applyOverridesWithReport(base, undefined), { config: base, warnings: [] });
});

test("warning rendering never throws, even for values JSON cannot express", () => {
  const circular = {};
  circular.self = circular;
  const report = applyOverridesWithReport(createDefaultConfig(), { minWords: circular });
  assert.equal(report.config.minWords, 3);
  assert.equal(report.warnings.length, 1);
  const long = applyOverridesWithReport(createDefaultConfig(), { targetLanguage: "x".repeat(500) });
  assert.deepEqual(long.warnings, []);
  const longBad = applyOverridesWithReport(createDefaultConfig(), { reviewer: { provider: "x".repeat(500) } });
  assert.equal(longBad.config.reviewer.provider, "x".repeat(500));
  const longWarn = applyOverridesWithReport(createDefaultConfig(), { minChars: "x".repeat(500) });
  assert.ok(longWarn.warnings[0].length < 200, "a huge value is truncated in the warning");
});

test("a missing settings file stays silent", () => {
  const cwd = mkdtempSync(join(tmpdir(), "pi-lingua-missing-"));
  const report = loadLinguaConfigWithReport(cwd);
  assert.deepEqual(report.warnings, []);
  assert.deepEqual(report.config, createDefaultConfig());
});

test("a malformed settings file stays silent and falls back to defaults", () => {
  const agentSettings = join(process.env.PI_CODING_AGENT_DIR, "settings.json");
  writeFileSync(agentSettings, "{ not json", "utf8");
  try {
    const cwd = mkdtempSync(join(tmpdir(), "pi-lingua-malformed-"));
    const report = loadLinguaConfigWithReport(cwd);
    assert.deepEqual(report.warnings, []);
    assert.deepEqual(report.config, createDefaultConfig());
  } finally {
    rmSync(agentSettings, { force: true });
  }
});

test("startup warnings are bounded and summarize the rest as (+N more)", () => {
  const warnings = Array.from({ length: 12 }, (_, index) => `pi-lingua.key${index}: unknown key, ignored; using defaults`);
  const lines = formatSettingsWarnings(warnings).split("\n");
  assert.equal(lines.length, 11);
  assert.deepEqual(lines.slice(0, 10), warnings.slice(0, 10));
  assert.equal(lines[10], "(+2 more)");
  assert.equal(formatSettingsWarnings(warnings.slice(0, 10)), warnings.slice(0, 10).join("\n"));
  assert.equal(formatSettingsWarnings([]), "");
});
