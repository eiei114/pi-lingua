import { appendFile, mkdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expandHome, type LinguaConfig } from "../config.ts";
import type { PromptReview } from "../review.ts";
import { normalizeInline, renderSpeakingGuide } from "../render.ts";
import { describeError, failed, type ReviewSink, type SinkResult } from "./types.ts";

export const MARKDOWN_LOG_SINK_ID = "markdown-log";

const pathWriteQueues = new Map<string, Promise<void>>();

/** Serialize writes to one daily log while allowing independent paths to proceed concurrently. */
async function withPathWriteLock<T>(filePath: string, operation: () => Promise<T>): Promise<T> {
  const previous = pathWriteQueues.get(filePath) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const queued = previous.then(() => current);
  pathWriteQueues.set(filePath, queued);

  await previous;
  try {
    return await operation();
  } finally {
    release();
    if (pathWriteQueues.get(filePath) === queued) pathWriteQueues.delete(filePath);
  }
}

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

export function renderReviewLogHeader(review: PromptReview): string {
  return `${[
    "---",
    `date: ${localDateKey(review.createdAt)}`,
    `target_language: ${yamlScalar(review.targetLanguageName)}`,
    `native_language: ${yamlScalar(review.nativeLanguageName)}`,
    "---",
  ].join("\n")}\n\n`;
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

/**
 * True only when the log file already carries content. Checking size rather than existence means a
 * file left empty by an interrupted write still gets its frontmatter on the next attempt.
 */
async function hasContent(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath);
    return info.size > 0;
  } catch {
    return false;
  }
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

        if (await hasContent(filePath)) {
          await appendFile(filePath, sequence, "utf8");
        } else {
          // Create with the header first so the file always opens with valid frontmatter.
          await writeFile(filePath, renderReviewLogHeader(review) + sequence, "utf8");
        }
      });

      return { sinkId: MARKDOWN_LOG_SINK_ID, status: "written", path: filePath };
    } catch (error) {
      return failed(MARKDOWN_LOG_SINK_ID, `${filePath}: ${describeError(error)}`);
    }
  },
};
