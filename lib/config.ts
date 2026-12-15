import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { readSettingsFile } from "./settings.ts";

export type ExplainLanguage = "native" | "target";

export interface ReviewerRoute {
  provider?: string;
  model?: string;
  /** Default reviewer effort when not overridden in-session (`/lingua:effort`). */
  thinkingLevel?: string;
}

export interface ReviewLogSinkConfig {
  enabled: boolean;
  dir: string;
}

export interface AnkiSinkConfig {
  enabled: boolean;
  mode: "ankiconnect" | "tsv";
  deck: string;
  endpoint: string;
  tsvPath: string;
}

export interface LinguaSinksConfig {
  reviewLog: ReviewLogSinkConfig;
  anki: AnkiSinkConfig;
}

export interface LinguaConfig {
  /** When false, the `input` hook stops reviewing. Persisted by `/lingua:off` and `/lingua:on`. */
  enabled: boolean;
  targetLanguage: string;
  nativeLanguage: string;
  explainIn: ExplainLanguage;
  minWords: number;
  minChars: number;
  reviewNativeLanguagePrompts: boolean;
  reviewer: ReviewerRoute;
  sinks: LinguaSinksConfig;
}

/**
 * The default destination. It resolves through Pi's own agent directory, so it works on any
 * machine without configuration and never assumes a particular vault layout.
 */
export function defaultReviewLogDir(): string {
  return join(getAgentDir(), "lingua", "reviews");
}

export function defaultAnkiTsvPath(): string {
  return join(getAgentDir(), "lingua", "anki-cards.tsv");
}

export function createDefaultConfig(): LinguaConfig {
  return {
    enabled: true,
    targetLanguage: "en",
    nativeLanguage: "ja",
    explainIn: "native",
    minWords: 3,
    minChars: 6,
    reviewNativeLanguagePrompts: true,
    reviewer: {},
    sinks: {
      reviewLog: { enabled: true, dir: defaultReviewLogDir() },
      anki: {
        enabled: false,
        mode: "ankiconnect",
        deck: "English::PromptReview",
        endpoint: "http://127.0.0.1:8765",
        tsvPath: defaultAnkiTsvPath(),
      },
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function booleanValue(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function positiveInteger(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const rounded = Math.floor(value);
  return rounded > 0 ? rounded : undefined;
}

function explainLanguage(value: unknown): ExplainLanguage | undefined {
  return value === "native" || value === "target" ? value : undefined;
}

function ankiMode(value: unknown): AnkiSinkConfig["mode"] | undefined {
  return value === "ankiconnect" || value === "tsv" ? value : undefined;
}

/** A short, safe rendering of a settings value for a warning line. Never throws. */
function describeValue(value: unknown): string {
  let text: string;
  try {
    text = JSON.stringify(value) ?? String(value);
  } catch {
    text = String(value);
  }
  return text.length > 80 ? `${text.slice(0, 77)}...` : text;
}

function describeFallback(fallback: unknown): string {
  return fallback === undefined ? "(unset)" : describeValue(fallback);
}

/** Reads one known key. A present but unusable value falls back and reports itself. */
function readKey<T>(
  block: Record<string, unknown>,
  key: string,
  path: string,
  fallback: T,
  coerce: (value: unknown) => T | undefined,
  warnings: string[],
): T {
  if (!Object.hasOwn(block, key)) return fallback;
  const value = block[key];
  const coerced = coerce(value);
  if (coerced === undefined) {
    warnings.push(`${path}: unusable value ${describeValue(value)}; using fallback ${describeFallback(fallback)}`);
    return fallback;
  }
  return coerced;
}

/** Reads a known nested block. A present but non-object value falls back and reports itself. */
function readBlock(
  block: Record<string, unknown>,
  key: string,
  path: string,
  warnings: string[],
): Record<string, unknown> {
  if (!Object.hasOwn(block, key)) return {};
  const value = block[key];
  if (!isRecord(value)) {
    warnings.push(`${path}: unusable value ${describeValue(value)}; using defaults`);
    return {};
  }
  return value;
}

function warnUnknownKeys(
  block: Record<string, unknown>,
  known: readonly string[],
  path: string,
  warnings: string[],
): void {
  for (const key of Object.keys(block)) {
    if (!known.includes(key)) warnings.push(`${path}.${key}: unknown key, ignored; using defaults`);
  }
}

const ROOT_KEYS = [
  "enabled", "targetLanguage", "nativeLanguage", "explainIn", "minWords", "minChars",
  "reviewNativeLanguagePrompts", "reviewer", "sinks",
] as const;
const REVIEWER_KEYS = ["provider", "model", "thinkingLevel"] as const;
const SINKS_KEYS = ["reviewLog", "anki"] as const;
const REVIEW_LOG_KEYS = ["enabled", "dir"] as const;
const ANKI_KEYS = ["enabled", "mode", "deck", "endpoint", "tsvPath"] as const;

export interface LinguaConfigReport {
  config: LinguaConfig;
  /** One line per ignored key or unusable value, each naming the full dotted path. */
  warnings: string[];
}

/**
 * Applies one settings block over a base config and reports what was ignored. Unknown keys are
 * ignored rather than rejected so a config written for a newer version still loads; a known key
 * whose value is unusable falls back exactly as before. Neither ever throws or drops the rest of
 * the block — but neither is silent anymore.
 */
export function applyOverridesWithReport(base: LinguaConfig, raw: unknown): LinguaConfigReport {
  if (raw === undefined) return { config: base, warnings: [] };
  const warnings: string[] = [];
  if (!isRecord(raw)) {
    warnings.push(`pi-lingua: unusable value ${describeValue(raw)}; using defaults`);
    return { config: base, warnings };
  }

  warnUnknownKeys(raw, ROOT_KEYS, "pi-lingua", warnings);
  const reviewer = readBlock(raw, "reviewer", "pi-lingua.reviewer", warnings);
  warnUnknownKeys(reviewer, REVIEWER_KEYS, "pi-lingua.reviewer", warnings);
  const sinks = readBlock(raw, "sinks", "pi-lingua.sinks", warnings);
  warnUnknownKeys(sinks, SINKS_KEYS, "pi-lingua.sinks", warnings);
  const reviewLog = readBlock(sinks, "reviewLog", "pi-lingua.sinks.reviewLog", warnings);
  warnUnknownKeys(reviewLog, REVIEW_LOG_KEYS, "pi-lingua.sinks.reviewLog", warnings);
  const anki = readBlock(sinks, "anki", "pi-lingua.sinks.anki", warnings);
  warnUnknownKeys(anki, ANKI_KEYS, "pi-lingua.sinks.anki", warnings);

  const config: LinguaConfig = {
    enabled: readKey(raw, "enabled", "pi-lingua.enabled", base.enabled, booleanValue, warnings),
    targetLanguage: readKey(raw, "targetLanguage", "pi-lingua.targetLanguage", base.targetLanguage, optionalString, warnings),
    nativeLanguage: readKey(raw, "nativeLanguage", "pi-lingua.nativeLanguage", base.nativeLanguage, optionalString, warnings),
    explainIn: readKey(raw, "explainIn", "pi-lingua.explainIn", base.explainIn, explainLanguage, warnings),
    minWords: readKey(raw, "minWords", "pi-lingua.minWords", base.minWords, positiveInteger, warnings),
    minChars: readKey(raw, "minChars", "pi-lingua.minChars", base.minChars, positiveInteger, warnings),
    reviewNativeLanguagePrompts: readKey(
      raw, "reviewNativeLanguagePrompts", "pi-lingua.reviewNativeLanguagePrompts",
      base.reviewNativeLanguagePrompts, booleanValue, warnings,
    ),
    reviewer: {
      provider: readKey(reviewer, "provider", "pi-lingua.reviewer.provider", base.reviewer.provider, optionalString, warnings),
      model: readKey(reviewer, "model", "pi-lingua.reviewer.model", base.reviewer.model, optionalString, warnings),
      thinkingLevel: readKey(reviewer, "thinkingLevel", "pi-lingua.reviewer.thinkingLevel", base.reviewer.thinkingLevel, optionalString, warnings),
    },
    sinks: {
      reviewLog: {
        enabled: readKey(reviewLog, "enabled", "pi-lingua.sinks.reviewLog.enabled", base.sinks.reviewLog.enabled, booleanValue, warnings),
        dir: readKey(reviewLog, "dir", "pi-lingua.sinks.reviewLog.dir", base.sinks.reviewLog.dir, optionalString, warnings),
      },
      anki: {
        enabled: readKey(anki, "enabled", "pi-lingua.sinks.anki.enabled", base.sinks.anki.enabled, booleanValue, warnings),
        mode: readKey(anki, "mode", "pi-lingua.sinks.anki.mode", base.sinks.anki.mode, ankiMode, warnings),
        deck: readKey(anki, "deck", "pi-lingua.sinks.anki.deck", base.sinks.anki.deck, optionalString, warnings),
        endpoint: readKey(anki, "endpoint", "pi-lingua.sinks.anki.endpoint", base.sinks.anki.endpoint, optionalString, warnings),
        tsvPath: readKey(anki, "tsvPath", "pi-lingua.sinks.anki.tsvPath", base.sinks.anki.tsvPath, optionalString, warnings),
      },
    },
  };
  return { config, warnings };
}

/**
 * Applies one settings block over a base config. Unknown keys are ignored rather than rejected so
 * a config written for a newer version still loads. Use `applyOverridesWithReport` to learn which
 * keys were ignored.
 */
export function applyOverrides(base: LinguaConfig, raw: unknown): LinguaConfig {
  return applyOverridesWithReport(base, raw).config;
}

/**
 * All preferences are agent-global. Project blocks are intentionally ignored so that
 * toggles, reviewer routing, languages, and sinks agree across running sessions.
 */
export function loadLinguaConfigWithReport(
  cwd: string,
  options: { projectTrusted?: boolean } = {},
): LinguaConfigReport {
  const withDefaults = createDefaultConfig();
  const agentSettings = readSettingsFile(join(getAgentDir(), "settings.json"));
  return applyOverridesWithReport(withDefaults, agentSettings?.["pi-lingua"]);
}

export function loadLinguaConfig(
  cwd: string,
  options: { projectTrusted?: boolean } = {},
): LinguaConfig {
  return loadLinguaConfigWithReport(cwd, options).config;
}

/**
 * The startup rendering of ignored settings: at most `maxLines` warning lines, the rest summed up
 * as `(+N more)`. A clean block renders as the empty string.
 */
export function formatSettingsWarnings(warnings: readonly string[], maxLines = 10): string {
  const lines = warnings.slice(0, maxLines);
  if (warnings.length > maxLines) lines.push(`(+${warnings.length - maxLines} more)`);
  return lines.join("\n");
}

/** Expands a leading `~` so settings can be written the way a shell user expects. */
export function expandHome(path: string, homeDirectory: string = process.env.HOME ?? process.env.USERPROFILE ?? ""): string {
  if (path === "~") return homeDirectory || path;
  if (path.startsWith("~/") || path.startsWith("~\\")) {
    return homeDirectory ? join(homeDirectory, path.slice(2)) : path;
  }
  return path;
}
