import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expandHome, type LinguaConfig } from "../config.ts";
import type { PromptReview } from "../review.ts";
import { normalizeInline, renderSpeakingGuide } from "../render.ts";
import { hasContent, withPathWriteLock } from "./append.ts";
import { describeError, failed, type ReviewSink, type SinkResult } from "./types.ts";

export const MARKDOWN_LOG_SINK_ID = "markdown-log";

/** Local calendar date, not UTC, so a review lands in the file the user is living in. */
export function localDateKey(isoTimestamp: string): string {
  const date = new Date(isoTimestamp);
  if (Number.isNaN(date.getTime())) return "unknown-date";
  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, "0");
  const day = `${date.getDate()}`.padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function localTimeLabel(isoTimestamp: string): string {
  const date = new Date(isoTimestamp);
  if (Number.isNaN(date.getTime())) return "--:--";
  const hours = `${date.getHours()}`.padStart(2, "0");
  const minutes = `${date.getMinutes()}`.padStart(2, "0");
  return `${hours}:${minutes}`;
}

export function reviewLogPath(config: LinguaConfig, review: PromptReview): string {
  return join(expandHome(config.sinks.reviewLog.dir), `${localDateKey(review.createdAt)}.md`);
}

const PLAIN_YAML_LABEL = /^\p{L}[\p{L}\p{N} ._()-]*$/u;
const YAML_RESERVED_WORDS = new Set(["null", "true", "false", "yes", "no", "on", "off", "y", "n"]);

/**
 * Serialize a configurable language label as a single-line YAML scalar.
 * Ordinary labels (`English`, `日本語`) stay plain; anything that could change the
 * YAML structure is emitted as an escaped double-quoted scalar.
 */
export function yamlScalar(value: string): string {
  if (
    PLAIN_YAML_LABEL.test(value) &&
    !value.endsWith(" ") &&
    !YAML_RESERVED_WORDS.has(value.toLowerCase())
  ) {
    return value;
  }
  return JSON.stringify(value).replace(
    /[\u0085\u2028\u2029]/g,
    (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

/** Frontmatter for a new day's file, naming the pair of the review that creates it. */
export function renderReviewLogHeader(review: PromptReview): string {
  return `${[
    "---",
    `date: ${localDateKey(review.createdAt)}`,
    `target_language: ${yamlScalar(review.targetLanguageName)}`,
    `native_language: ${yamlScalar(review.nativeLanguageName)}`,
    "---",
  ].join("\n")}\n\n`;
}

/** The configured language labels one review was produced with. */
interface LanguagePair {
  targetLanguageName: string;
  nativeLanguageName: string;
}

const TARGET_LANGUAGE_KEY = "target_language";
const NATIVE_LANGUAGE_KEY = "native_language";
const TARGET_LANGUAGE_ALT_KEY = "target_language_alt";
const NATIVE_LANGUAGE_ALT_KEY = "native_language_alt";
const LANGUAGE_KEYS = new Set([
  TARGET_LANGUAGE_KEY,
  NATIVE_LANGUAGE_KEY,
  TARGET_LANGUAGE_ALT_KEY,
  NATIVE_LANGUAGE_ALT_KEY,
]);

const FRONTMATTER_DELIMITER = "---";
/** Any `key: value` line, however the key is spelled: Obsidian property names may hold spaces. */
const FRONTMATTER_ENTRY = /^([^:\s][^:]*):(?:[ \t](.*))?$/;
/** A YAML sequence item, which belongs to the property above it (`tags:` plus `- study`). */
const FRONTMATTER_SEQUENCE_ITEM = /^-(?:[ \t]|$)/;
/** A block scalar (`|`, `>`, `|-`, `>+`) cannot be a one-line label. */
const BLOCK_SCALAR = /^[|>]/;
/** A collection, anchor, alias or tag indicator: a scalar this sink never wrote. */
const NON_SCALAR_START = /^[[{&*!]/;

interface ReviewLogFrontmatter {
  /** File text up to and including the line break of the opening delimiter. */
  open: string;
  /** The lines between the two delimiters, verbatim, so a rewrite cannot touch what it does not own. */
  lines: string[];
  /** File text from the closing delimiter onwards. */
  close: string;
  /** The pair the day's first review recorded, or null when the block names no pair. */
  primary: LanguagePair | null;
  /** The day's second pair, or null while every section so far used the first one. */
  alt: LanguagePair | null;
}

function stripCarriageReturn(line: string): string {
  return line.endsWith("\r") ? line.slice(0, -1) : line;
}

/** The property name a `key: value` line carries, with quotes removed: `'tags'` and `tags` agree. */
function entryKey(line: string): string | undefined {
  const key = stripCarriageReturn(line).match(FRONTMATTER_ENTRY)?.[1];
  return key === undefined ? undefined : unquotedKey(key);
}

function unquotedKey(key: string): string {
  const trimmed = key.trim();
  if (trimmed.length > 1 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replaceAll("''", "'");
  }
  if (trimmed.startsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed === "string") return parsed;
    } catch {
      // A key that is not a valid double-quoted scalar is kept as written; it can never be one of ours.
    }
  }
  return trimmed;
}

/** Index of the `"` that closes a double-quoted scalar, honouring backslash escapes; -1 if none. */
function closingDoubleQuote(value: string): number {
  for (let index = 1; index < value.length; index += 1) {
    if (value[index] === "\\") {
      index += 1;
    } else if (value[index] === '"') {
      return index;
    }
  }
  return -1;
}

/** Index of the `'` that closes a single-quoted scalar, where `''` is the escaped quote; -1 if none. */
function closingSingleQuote(value: string): number {
  let index = 1;
  while (index < value.length) {
    if (value[index] !== "'") {
      index += 1;
    } else if (value[index + 1] === "'") {
      index += 2;
    } else {
      return index;
    }
  }
  return -1;
}

/**
 * Decode one of the language properties this sink writes: a plain, single-quoted or double-quoted
 * scalar on one line, optionally followed by a YAML comment. Anything else means the block no longer
 * says which pair the note holds, so the caller fails the write instead of appending a section the
 * frontmatter would contradict.
 */
function languageScalar(raw: string | undefined, key: string, lineNumber: number): string {
  const value = raw?.trim() ?? "";
  const malformed = (reason: string): Error =>
    new Error(`review log frontmatter line ${lineNumber}: ${key} ${reason}`);
  /** Only a YAML comment may follow a closed quoted scalar, never another value. */
  const trailing = (rest: string): void => {
    const leftover = rest.trim();
    if (leftover && !leftover.startsWith("#")) throw malformed("has text after its quoted scalar");
  };

  if (!value) throw malformed("has no scalar value");
  if (value.startsWith('"')) {
    const close = closingDoubleQuote(value);
    if (close === -1) throw malformed("is not a valid quoted scalar");
    let parsed: unknown;
    try {
      parsed = JSON.parse(value.slice(0, close + 1));
    } catch {
      throw malformed("is not a valid quoted scalar");
    }
    if (typeof parsed !== "string") throw malformed("is not a valid quoted scalar");
    trailing(value.slice(close + 1));
    return parsed;
  }
  if (value.startsWith("'")) {
    const close = closingSingleQuote(value);
    if (close === -1) throw malformed("is not a valid quoted scalar");
    trailing(value.slice(close + 1));
    return value.slice(1, close).replaceAll("''", "'");
  }
  if (BLOCK_SCALAR.test(value)) throw malformed("is a block scalar, not a single-line label");
  if (NON_SCALAR_START.test(value)) throw malformed("must be a scalar, not a collection or alias");
  // A plain scalar ends at the first ` #`: YAML starts a comment there, so `English # learning` is `English`.
  const comment = value.search(/[ \t]#/);
  const plain = comment === -1 ? value : value.slice(0, comment).trim();
  if (!plain) throw malformed("has no scalar value");
  return plain;
}

function pairFrom(values: Map<string, string>, targetKey: string, nativeKey: string): LanguagePair | null {
  const targetLanguageName = values.get(targetKey);
  const nativeLanguageName = values.get(nativeKey);
  if (targetLanguageName === undefined || nativeLanguageName === undefined) return null;
  return { targetLanguageName, nativeLanguageName };
}

/**
 * Read the YAML block a daily review log opens with.
 *
 * Returns null when the file carries no block at all — a note the user wrote themselves, where there
 * is no recorded pair to disagree with. Throws when a block is there but cannot be trusted: an
 * unterminated block, a line that is not a `key: value` entry or a sequence item, or a language
 * property that is not a single-line scalar. Lines this sink does not own (`tags:`, a comment,
 * whatever nests or sequences under them) are kept verbatim, so the parse only has to understand
 * the four language properties.
 */
function parseReviewLogFrontmatter(content: string): ReviewLogFrontmatter | null {
  const lines = content.split("\n");
  if (stripCarriageReturn(lines[0] ?? "") !== FRONTMATTER_DELIMITER) return null;

  let closing = -1;
  for (let index = 1; index < lines.length; index += 1) {
    if (stripCarriageReturn(lines[index]) === FRONTMATTER_DELIMITER) {
      closing = index;
      break;
    }
  }
  if (closing === -1) throw new Error("review log frontmatter is not closed by a `---` line");

  const values = new Map<string, string>();
  for (const [offset, rawLine] of lines.slice(1, closing).entries()) {
    const line = stripCarriageReturn(rawLine);
    // Blank lines, comments and indented lines belong to a property above them, which is never one
    // of ours, so they are kept verbatim and never decoded.
    if (line.trim() === "" || line.startsWith("#") || /^\s/.test(line)) continue;
    // A sequence item belongs to the property above it, so `tags:` plus an unindented `- study` is
    // valid YAML the user may have written, not a corrupted block.
    if (FRONTMATTER_SEQUENCE_ITEM.test(line)) continue;
    const match = line.match(FRONTMATTER_ENTRY);
    if (!match) throw new Error(`review log frontmatter line ${offset + 2} is not a \`key: value\` entry`);
    const key = unquotedKey(match[1]);
    if (!LANGUAGE_KEYS.has(key)) continue;
    if (values.has(key)) throw new Error(`review log frontmatter names ${key} twice`);
    values.set(key, languageScalar(match[2], key, offset + 2));
  }

  return {
    open: `${lines[0]}\n`,
    lines: lines.slice(1, closing),
    close: lines.slice(closing).join("\n"),
    primary: pairFrom(values, TARGET_LANGUAGE_KEY, NATIVE_LANGUAGE_KEY),
    alt: pairFrom(values, TARGET_LANGUAGE_ALT_KEY, NATIVE_LANGUAGE_ALT_KEY),
  };
}

function samePair(left: LanguagePair, right: LanguagePair): boolean {
  return (
    left.targetLanguageName === right.targetLanguageName &&
    left.nativeLanguageName === right.nativeLanguageName
  );
}

/**
 * The file text with the day's second language pair recorded in its frontmatter, or null when a plain
 * append is the honest write: the block already names the pair this review used, or it names no pair
 * at all. A day that mixes three or more pairs keeps naming the first two, so a block is rewritten
 * at most once. Throws when the block cannot be parsed.
 */
function recordSecondPair(content: string, review: PromptReview): string | null {
  const frontmatter = parseReviewLogFrontmatter(content);
  if (!frontmatter?.primary || frontmatter.alt) return null;

  const pair = {
    targetLanguageName: review.targetLanguageName,
    nativeLanguageName: review.nativeLanguageName,
  };
  if (samePair(frontmatter.primary, pair)) return null;
  return rewriteReviewLogFrontmatter(frontmatter, pair);
}

/**
 * The file text with only the YAML block changed: `pair` becomes the day's second pair, named by
 * `target_language_alt` / `native_language_alt` right after the properties of the first pair. Every
 * other line, including properties the user added, stays byte-identical.
 *
 * The alt keys hold single scalars rather than turning `target_language` into a list, so the
 * property keeps one Obsidian type in every note of the vault instead of being text on a single-pair
 * day and a list on a mixed one.
 */
function rewriteReviewLogFrontmatter(frontmatter: ReviewLogFrontmatter, pair: LanguagePair): string {
  const carriageReturn = frontmatter.open.endsWith("\r\n") ? "\r" : "";
  const lines = frontmatter.lines.filter((line) => {
    const key = entryKey(line);
    return key !== TARGET_LANGUAGE_ALT_KEY && key !== NATIVE_LANGUAGE_ALT_KEY;
  });
  lines.splice(
    lines.findIndex((line) => entryKey(line) === NATIVE_LANGUAGE_KEY) + 1,
    0,
    `${TARGET_LANGUAGE_ALT_KEY}: ${yamlScalar(pair.targetLanguageName)}${carriageReturn}`,
    `${NATIVE_LANGUAGE_ALT_KEY}: ${yamlScalar(pair.nativeLanguageName)}${carriageReturn}`,
  );
  return `${frontmatter.open}${lines.join("\n")}\n${frontmatter.close}`;
}

/** One review as a self-contained markdown section, readable in any markdown viewer. */
export function renderReviewLogSection(review: PromptReview): string {
  // Language labels come from configuration, so they get the same single-line treatment as model
  // text: a malformed label must not open a heading or a bullet of its own. The frontmatter keeps
  // the raw label through `yamlScalar()` so the file still round-trips what the user configured.
  const targetLabel = normalizeInline(review.targetLanguageName);
  const nativeLabel = normalizeInline(review.nativeLanguageName);
  const direction =
    review.language === "native" ? `${nativeLabel} → ${targetLabel}` : `${targetLabel} review`;

  const lines: string[] = [];
  lines.push(`## ${localTimeLabel(review.createdAt)} · ${direction}`);
  lines.push("");
  lines.push(`- **wrote:** ${normalizeInline(review.prompt)}`);
  lines.push(`- **${targetLabel}:** ${normalizeInline(review.rendering)}`);
  lines.push(...renderSpeakingGuide(review).map((line) => `- ${normalizeInline(line)}`));

  // A native-language review is a translation, so any `changes` the model volunteered would be a
  // restatement of the whole sentence rather than a correction. Only target-language reviews have
  // something to diff.
  if (review.language === "target" && review.changes.length > 0) {
    lines.push("- **changes:**");
    for (const change of review.changes) {
      lines.push(`  - \`${normalizeInline(change.from)}\` → \`${normalizeInline(change.to)}\``);
    }
  }

  const note = normalizeInline(review.note);
  if (note) lines.push(`- **note:** ${note}`);

  if (review.vocabulary.length > 0) {
    lines.push("- **vocabulary:**");
    for (const item of review.vocabulary) {
      const gloss = normalizeInline(item.gloss ?? "");
      lines.push(`  - ${normalizeInline(item.from)} → ${normalizeInline(item.to)}${gloss ? ` (${gloss})` : ""}`);
    }
  }

  // Two newlines: one closes the last line, the second separates this section from the next one.
  lines.push("", "");
  return lines.join("\n");
}

export const markdownLogSink: ReviewSink = {
  id: MARKDOWN_LOG_SINK_ID,
  trigger: "auto",

  isEnabled(config: LinguaConfig): boolean {
    return config.sinks.reviewLog.enabled;
  },

  async write(review: PromptReview, config: LinguaConfig): Promise<SinkResult> {
    const directory = expandHome(config.sinks.reviewLog.dir);
    const filePath = reviewLogPath(config, review);

    try {
      await withPathWriteLock(filePath, async () => {
        await mkdir(directory, { recursive: true });

        const sequence = renderReviewLogSection(review);

        if (!(await hasContent(filePath))) {
          // Create with the header first so the file always opens with valid frontmatter.
          await writeFile(filePath, renderReviewLogHeader(review) + sequence, "utf8");
          return;
        }

        // A parse failure throws out of the lock and becomes a failed sink result, so a section is
        // never appended next to a frontmatter block nobody can read the pair of.
        const rewritten = recordSecondPair(await readFile(filePath, "utf8"), review);

        if (rewritten) {
          // One write for the rewritten block and the section that needs it, so the file never
          // claims a pair no section has used yet.
          await writeFile(filePath, rewritten + sequence, "utf8");
          return;
        }

        await appendFile(filePath, sequence, "utf8");
      });

      return { sinkId: MARKDOWN_LOG_SINK_ID, status: "written", path: filePath };
    } catch (error) {
      return failed(MARKDOWN_LOG_SINK_ID, `${filePath}: ${describeError(error)}`);
    }
  },
};
