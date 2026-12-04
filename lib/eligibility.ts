import type { LinguaConfig } from "./config.ts";
import { dominantScript, resolveLanguage, scriptedCharacterCount } from "./languages.ts";

export type PromptLanguage = "target" | "native" | "unknown";

export type EligibilitySkipReason =
  | "empty"
  | "command"
  | "unknown-language"
  | "code"
  | "too-short"
  | "native-prompts-disabled";

/**
 * Discriminated so callers that only handle eligible prompts get a narrowed language instead of
 * having to re-check for "unknown".
 */
export type EligibilityResult =
  | { eligible: true; language: "target" | "native"; reason: "eligible"; detail: string }
  | { eligible: false; language: PromptLanguage; reason: EligibilitySkipReason; detail: string };

const TILDE_FENCE_OPEN = /^~{3,}/;
const TILDE_FENCE_CLOSE = /^(~{3,})[ \t]*$/;
const INDENTED_CODE = /^(?: {4}|\t)/;
const URL_LIKE = /\b(?:https?:\/\/|www\.)\S+/gi;
const WORD_LIKE = /[\p{L}\p{N}][\p{L}\p{N}'’_-]*/gu;

/**
 * Removes the two CommonMark code forms the inline regexes cannot see: `~~~` fenced blocks
 * (a closing line needs at least as many tildes as the opening line; an unterminated fence runs
 * to the end of the input) and indented code blocks (four spaces or a tab after a blank line or
 * the start of input, plus their indented continuation lines). Line-based and single-pass so it
 * stays cheap and never throws.
 */
function stripCodeBlocks(text: string): string {
  const kept: string[] = [];
  let openTildes = 0;
  let afterBlank = true;
  let inIndentedBlock = false;
  for (const line of text.split("\n")) {
    if (openTildes > 0) {
      const close = TILDE_FENCE_CLOSE.exec(line);
      if (close && close[1].length >= openTildes) {
        openTildes = 0;
      }
      continue;
    }
    const open = TILDE_FENCE_OPEN.exec(line);
    if (open) {
      openTildes = open[0].length;
      inIndentedBlock = false;
      continue;
    }
    if (INDENTED_CODE.test(line) && (afterBlank || inIndentedBlock)) {
      inIndentedBlock = true;
      continue;
    }
    inIndentedBlock = false;
    afterBlank = line.trim() === "";
    kept.push(line);
  }
  return kept.join("\n");
}

/**
 * Removes backtick fenced blocks while leaving an unmatched backtick run in place for the inline
 * pass. A fence opens on a run of three or more backticks and is closed by the next run at least as
 * long (CommonMark's rule); the unanchored form keeps the historical behaviour for a fence that
 * touches prose. Runs are paired through a next-greater-or-equal stack, so this stays linear and
 * never has to rescan.
 */
function stripBacktickFences(text: string): string {
  const { runStarts, runEnds, runLengths } = collectBacktickRuns(text);
  const closers = nextAtLeastLength(runLengths);
  let out = "";
  let copied = 0;
  let i = 0;
  while (i < runStarts.length) {
    const closer = closers[i];
    if (runLengths[i] >= 3 && closer !== -1) {
      out += text.slice(copied, runStarts[i]) + " ";
      copied = runEnds[closer];
      i = closer + 1;
      continue;
    }
    i++;
  }
  return out + text.slice(copied);
}

interface BacktickRuns {
  runStarts: number[];
  runEnds: number[];
  runLengths: number[];
}

/** One pass over the text, collecting every maximal backtick run. */
function collectBacktickRuns(text: string): BacktickRuns {
  const runStarts: number[] = [];
  const runEnds: number[] = [];
  const runLengths: number[] = [];
  for (const run of text.matchAll(/`+/g)) {
    runStarts.push(run.index);
    runEnds.push(run.index + run[0].length);
    runLengths.push(run[0].length);
  }
  return { runStarts, runEnds, runLengths };
}

/** For each run, the index of the next run at least as long, or -1. Monotonic stack, linear. */
function nextAtLeastLength(runLengths: number[]): number[] {
  const next = new Array<number>(runLengths.length).fill(-1);
  const pending: number[] = [];
  for (let i = runLengths.length - 1; i >= 0; i--) {
    while (pending.length > 0 && runLengths[pending[pending.length - 1]] < runLengths[i]) {
      pending.pop();
    }
    next[i] = pending.length > 0 ? pending[pending.length - 1] : -1;
    pending.push(i);
  }
  return next;
}

/**
 * Index of the first entry >= target, or positions.length when there is none.
 */
function lowerBound(positions: number[], target: number): number {
  let lo = 0;
  let hi = positions.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (positions[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Line breaks as (start, end) pairs, so CRLF counts as one break instead of an empty line between
 * its own halves. A CRLF checkout passes "\r\n" through here.
 */
function collectLineBreaks(text: string): { starts: number[]; ends: number[] } {
  const starts: number[] = [];
  const ends: number[] = [];
  for (let i = 0; i < text.length; ) {
    const code = text.charCodeAt(i);
    if (code === 13) {
      starts.push(i);
      i += text.charCodeAt(i + 1) === 10 ? 2 : 1;
      ends.push(i);
    } else if (code === 10) {
      starts.push(i);
      i += 1;
      ends.push(i);
    } else {
      i += 1;
    }
  }
  return { starts, ends };
}

/**
 * CommonMark backtick-run rule: a run of N backticks opens a code span closed by the next run of
 * exactly N backticks. Multi-backtick spans may cross newlines but never a blank line; single-
 * backtick spans keep the historical single-line behaviour. An unmatched run stays literal text.
 * Runs are collected once and paired through next-same-length links, and barrier checks are binary
 * searches over precomputed line-break positions (CRLF counted as one break), so this stays cheap
 * with no regex backtracking.
 */
function stripInlineCode(text: string): string {
  const { runStarts, runEnds, runLengths } = collectBacktickRuns(text);
  if (runStarts.length === 0) return text;

  const breaks = collectLineBreaks(text);
  const newlines = breaks.starts;
  const blankStarts: number[] = [];
  const blankEnds: number[] = [];
  for (let i = 0; i + 1 < breaks.starts.length; i++) {
    // A blank line is a line break whose whole line holds only spaces or tabs.
    const between = text.slice(breaks.ends[i], breaks.starts[i + 1]);
    if (between.trim() === "") {
      blankStarts.push(breaks.starts[i]);
      blankEnds.push(breaks.ends[i + 1]);
    }
  }

  const nextSameLength = new Array<number>(runStarts.length).fill(-1);
  const lastOfLength = new Map<number, number>();
  for (let i = runStarts.length - 1; i >= 0; i--) {
    nextSameLength[i] = lastOfLength.get(runLengths[i]) ?? -1;
    lastOfLength.set(runLengths[i], i);
  }

  let out = "";
  let copied = 0;
  let i = 0;
  while (i < runStarts.length) {
    const closer = nextSameLength[i];
    if (closer !== -1) {
      let blocked: boolean;
      if (runLengths[i] === 1) {
        const line = lowerBound(newlines, runEnds[i]);
        blocked = line < newlines.length && newlines[line] < runStarts[closer];
      } else {
        const blank = lowerBound(blankStarts, runEnds[i]);
        // A blank line that ends where the closer begins is still inside the span.
        blocked = blank < blankStarts.length && blankEnds[blank] <= runStarts[closer];
      }
      if (!blocked) {
        out += text.slice(copied, runStarts[i]) + " ";
        copied = runEnds[closer];
        i = closer + 1;
        continue;
      }
    }
    i++;
  }
  return out + text.slice(copied);
}

/** Removes the parts of a prompt that are code or references rather than prose. */
export function stripNonProse(text: string): string {
  return stripInlineCode(stripBacktickFences(stripCodeBlocks(text)))
    .replace(URL_LIKE, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function buildProseText(text: string): string {
  return stripNonProse(text);
}

export interface ProseLength {
  /** Whitespace-delimited tokens, meaningful for space-delimited languages. */
  words: number;
  /** Characters belonging to a known script, meaningful for CJK and Thai. */
  characters: number;
}

export function measureProse(text: string): ProseLength {
  return {
    words: text.match(WORD_LIKE)?.length ?? 0,
    characters: scriptedCharacterCount(text),
  };
}

/**
 * Decides locally whether a prompt is worth a Prompt Review. This runs before any model call, so
 * it must be cheap and must never throw; the reason string is surfaced through `/lingua:status`
 * and debug output so a skipped prompt is explainable rather than mysterious.
 */
export function evaluateEligibility(text: string, config: LinguaConfig): EligibilityResult {
  const raw = text.trim();
  if (!raw) {
    return { eligible: false, language: "unknown", reason: "empty", detail: "empty input" } as const;
  }

  if (raw.startsWith("/")) {
    return { eligible: false, language: "unknown", reason: "command", detail: "slash command" } as const;
  }

  const target = resolveLanguage(config.targetLanguage);
  const native = resolveLanguage(config.nativeLanguage);
  if (!target || !native) {
    const missing = !target ? config.targetLanguage : config.nativeLanguage;
    return {
      eligible: false,
      language: "unknown",
      reason: "unknown-language",
      detail: `unrecognized language setting: ${missing}`,
    };
  }

  // Use the untrimmed text so leading indentation (an indented code block) survives.
  const prose = buildProseText(text);
  if (!prose) {
    return { eligible: false, language: "unknown", reason: "code", detail: "no prose left after removing code" };
  }

  const script = dominantScript(prose);
  if (!script) {
    return { eligible: false, language: "unknown", reason: "code", detail: "no letters in prose" };
  }

  let language: "target" | "native" | "unknown" = "unknown";
  if (target.definition.scripts.includes(script)) {
    language = "target";
  } else if (native.definition.scripts.includes(script)) {
    language = "native";
  }

  if (language === "unknown") {
    return {
      eligible: false,
      language,
      reason: "unknown-language",
      detail: `dominant script "${script}" is neither ${target.definition.name} nor ${native.definition.name}`,
    };
  }

  const length = measureProse(prose);
  const spaceDelimited = (language === "target" ? target : native).definition.spaceDelimited;
  if (spaceDelimited) {
    if (length.words < config.minWords) {
      return {
        eligible: false,
        language,
        reason: "too-short",
        detail: `${length.words} word(s), minimum ${config.minWords}`,
      };
    }
  } else if (length.characters < config.minChars) {
    return {
      eligible: false,
      language,
      reason: "too-short",
      detail: `${length.characters} character(s), minimum ${config.minChars}`,
    };
  }

  if (language === "native" && !config.reviewNativeLanguagePrompts) {
    return {
      eligible: false,
      language,
      reason: "native-prompts-disabled",
      detail: "native-language prompts are turned off",
    };
  }

  return { eligible: true, language, reason: "eligible", detail: `${language} prompt` };
}
