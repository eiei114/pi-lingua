import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { expandHome, type LinguaConfig } from "../config.ts";
import type { PromptReview, VocabularySuggestion } from "../review.ts";
import { hasContent, withPathWriteLock } from "./append.ts";
import {
  describeError,
  failed,
  skipped,
  type ReviewSink,
  type SinkResult,
} from "./types.ts";

export const ANKI_SINK_ID = "anki";
export const ANKI_CONNECT_TIMEOUT_MS = 2500;
export const ANKI_CONNECT_TIMEOUT_ENV = "PI_LINGUA_ANKI_TIMEOUT_MS";
export const ANKI_CONNECT_MAX_TIMEOUT_MS = 60_000;
export const ANKI_MODEL_NAME = "Basic";

/**
 * `PI_LINGUA_ANKI_TIMEOUT_MS` is the only dial the operator has for a cold or busy Anki, so it is
 * parsed strictly: plain decimal digits only. `"0"`, `"-1"`, `"2.5"`, `"2500ms"`, `"  "` and an
 * empty string are all ignored, which keeps the deadline in place instead of removing or shrinking
 * it, and a value above `ANKI_CONNECT_MAX_TIMEOUT_MS` uses the ceiling rather than the raw number
 * so a mistyped extra digit cannot make `/lingua:card` look hung.
 *
 * Resolution order (explicit argument > `PI_LINGUA_ANKI_TIMEOUT_MS` > `ANKI_CONNECT_TIMEOUT_MS`)
 * follows pi-localgpt's MCP client, so a reader of either repository sees one convention.
 */
const STRICT_POSITIVE_INTEGER = /^[1-9]\d*$/;

export function resolveAnkiConnectTimeoutMs(
  explicitMs?: number,
  env: Record<string, string | undefined> = process.env,
): number {
  if (explicitMs !== undefined && Number.isInteger(explicitMs) && explicitMs > 0) {
    return Math.min(explicitMs, ANKI_CONNECT_MAX_TIMEOUT_MS);
  }
  const configured = (env[ANKI_CONNECT_TIMEOUT_ENV] ?? "").trim();
  if (!STRICT_POSITIVE_INTEGER.test(configured)) return ANKI_CONNECT_TIMEOUT_MS;
  return Math.min(Number(configured), ANKI_CONNECT_MAX_TIMEOUT_MS);
}

/**
 * A timeout is not a broken configuration: AnkiConnect answers only after Anki's collection is open
 * and loaded, so a cold or large collection regularly exceeds the 2.5-second default. Naming the
 * default, the dial and the limit in one sentence keeps the failure actionable.
 */
export class AnkiConnectTimeoutError extends Error {
  readonly timeoutMs: number;

  constructor(timeoutMs: number) {
    super(`AnkiConnect did not answer within ${timeoutMs} ms; set ${ANKI_CONNECT_TIMEOUT_ENV} to allow a slower Anki`);
    this.name = "AnkiConnectTimeoutError";
    this.timeoutMs = timeoutMs;
  }
}

/**
 * Anki's text importer reads `#key:value` lines at the top of a file (Anki 2.1.54+,
 * <https://docs.ankiweb.net/importing/text-files.html#file-headers>), so the fallback file says how
 * to read itself instead of leaving the import dialog to guess: tab-separated, no HTML, tags in
 * column 3 and the deck in column 4. The column numbers are 1-based and follow
 * `renderAnkiTsvRows` (Front / Back / Tags / Deck); Anki keeps those two out of the field mapping
 * and maps the remaining columns to the note type's fields in order.
 */
export const ANKI_TSV_HEADER = [
  "#separator:tab",
  "#html:false",
  "#tags column:3",
  "#deck column:4",
].join("\n");

/**
 * One TSV cell. A tab or a newline inside a model-written field or a configured deck name would
 * shift every later column and split the card over two lines, so each run collapses to one space
 * and the cell is trimmed. The rest of the text is kept as written.
 */
function tsvCell(value: string): string {
  return value.replace(/[\t\r\n]+/g, " ").trim();
}

/** Tab-separated Front / Back / Tags / Deck columns, declared to Anki's importer by `ANKI_TSV_HEADER`. */
export function renderAnkiTsvRows(review: PromptReview, deck: string): string {
  const tags = tsvCell(
    ["pi-lingua", review.targetLanguageTag, review.createdAt.slice(0, 10)]
      .filter(Boolean)
      .join(" "),
  );
  const deckCell = tsvCell(deck);
  return review.vocabulary
    .map((item) => {
      const to = tsvCell(item.to);
      const gloss = item.gloss ? tsvCell(item.gloss) : "";
      const back = gloss ? `${to} (${gloss})` : to;
      return [tsvCell(item.from), back, tags, deckCell].join("\t");
    })
    .join("\n");
}

export function buildAnkiNote(item: VocabularySuggestion, review: PromptReview, deck: string): unknown {
  const back = item.gloss ? `${item.to} — ${item.gloss}` : item.to;
  return {
    action: "addNote",
    version: 6,
    params: {
      note: {
        deckName: deck,
        modelName: ANKI_MODEL_NAME,
        fields: { Front: item.from, Back: back },
        tags: ["pi-lingua", review.targetLanguageTag, review.createdAt.slice(0, 10)].filter(Boolean),
        options: { allowDuplicate: false, duplicateScope: "deck" },
      },
    },
  };
}

export interface AnkiConnectResponse {
  result?: unknown;
  error?: unknown;
}

/**
 * `buildAnkiNote` asks for `allowDuplicate: false`, so a word that is already in the deck comes back
 * as `{"result": null, "error": "cannot create note because it is a duplicate"}`. That answer is the
 * expected outcome of pushing a review twice, not a failed write, and the wording is matched
 * case-insensitively rather than compared as one exact string because AnkiConnect's phrasing has
 * varied across versions.
 */
const ANKI_DUPLICATE_ERROR = /cannot\s+create\s+note\s+because\s+it\s+is\s+a\s+duplicate/i;

function isAnkiDuplicateError(error: unknown): boolean {
  return ANKI_DUPLICATE_ERROR.test(String(error));
}

export async function callAnkiConnect(
  endpoint: string,
  body: unknown,
  timeoutMs?: number,
  env: Record<string, string | undefined> = process.env,
): Promise<AnkiConnectResponse> {
  const limitMs = resolveAnkiConnectTimeoutMs(timeoutMs, env);
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, limitMs);
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return (await response.json()) as AnkiConnectResponse;
  } catch (error) {
    if (timedOut) throw new AnkiConnectTimeoutError(limitMs);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * AnkiConnect only exists when the add-on is installed and Anki is running, so this is probed
 * rather than assumed. A failed probe is never silent: the caller falls back to a TSV file and
 * reports the reason, because a review that quietly never reaches the deck is worse than an
 * explicit "install the add-on".
 *
 * `timedOut` lets the caller report a slow Anki as a slow Anki: the install advice would be wrong
 * there, because the add-on is running and the collection is simply still loading.
 */
export async function probeAnkiConnect(
  endpoint: string,
  timeoutMs?: number,
  env: Record<string, string | undefined> = process.env,
): Promise<{ ok: true } | { ok: false; detail: string; timedOut?: boolean }> {
  try {
    const response = await callAnkiConnect(endpoint, { action: "version", version: 6 }, timeoutMs, env);
    if (response.error) return { ok: false, detail: String(response.error) };
    return { ok: true };
  } catch (error) {
    const timedOut = error instanceof AnkiConnectTimeoutError;
    return { ok: false, detail: describeError(error), ...(timedOut ? { timedOut } : {}) };
  }
}

async function writeTsv(
  review: PromptReview,
  config: LinguaConfig,
  reason: string,
): Promise<SinkResult> {
  const path = expandHome(config.sinks.anki.tsvPath);
  const rows = renderAnkiTsvRows(review, config.sinks.anki.deck);
  try {
    await withPathWriteLock(path, async () => {
      await mkdir(dirname(path), { recursive: true });
      if (await hasContent(path)) {
        await appendFile(path, `${rows}\n`, "utf8");
      } else {
        // Create with the header first so the file always opens with the import directives. A
        // non-empty file keeps appending bare rows: Anki only reads `#` lines at the top, so one
        // written later would be imported as a card of its own.
        await writeFile(path, `${ANKI_TSV_HEADER}\n${rows}\n`, "utf8");
      }
    });
    return {
      sinkId: ANKI_SINK_ID,
      status: "written",
      path,
      detail: `wrote ${review.vocabulary.length} card row(s) as TSV; ${reason}`,
    };
  } catch (error) {
    return failed(ANKI_SINK_ID, `${path}: ${describeError(error)}`);
  }
}

export const ankiSink: ReviewSink = {
  id: ANKI_SINK_ID,
  trigger: "manual",

  isEnabled(config: LinguaConfig): boolean {
    return config.sinks.anki.enabled;
  },

  async write(review: PromptReview, config: LinguaConfig): Promise<SinkResult> {
    if (review.vocabulary.length === 0) {
      return skipped(ANKI_SINK_ID, "this review has no vocabulary suggestions to add");
    }

    const { mode, endpoint, deck } = config.sinks.anki;

    if (mode === "tsv") {
      return writeTsv(review, config, "Anki file import maps Front / Back / Tags");
    }

    // One resolution per push, so the probe, every card and the failure text all quote the same
    // deadline even if the environment changes mid-command.
    const timeoutMs = resolveAnkiConnectTimeoutMs();

    const probe = await probeAnkiConnect(endpoint, timeoutMs);
    if (!probe.ok) {
      return writeTsv(
        review,
        config,
        probe.timedOut
          ? probe.detail
          : `AnkiConnect did not answer at ${endpoint} (${probe.detail}); install and start the AnkiConnect add-on to push directly`,
      );
    }

    const added: string[] = [];
    const present: string[] = [];
    // A duplicate still confirms the card reached the deck, so it counts towards the progress a
    // later real failure reports and towards the ordinal of the card it stopped on.
    let confirmed = 0;
    const addFailed = (front: string, reason: string) => failed(
      ANKI_SINK_ID,
      `AnkiConnect: confirmed ${confirmed} of ${review.vocabulary.length} requested card(s); ` +
        `no confirmation for card ${confirmed + 1} (${JSON.stringify(front)}): ${reason}`,
    );
    for (const item of review.vocabulary) {
      try {
        const response = await callAnkiConnect(endpoint, buildAnkiNote(item, review, deck), timeoutMs);
        if (response.error) {
          if (!isAnkiDuplicateError(response.error)) return addFailed(item.from, String(response.error));
          present.push(item.from);
        } else {
          added.push(item.from);
        }
        confirmed += 1;
      } catch (error) {
        return addFailed(item.from, describeError(error));
      }
    }

    const detail = present.length === 0
      ? `added ${added.length} note(s) to ${deck}: ${added.join(", ")}`
      : `added ${added.length} note(s) to ${deck}, ${present.length} already present: ${present.join(", ")}`;
    return {
      sinkId: ANKI_SINK_ID,
      status: added.length > 0 ? "written" : "skipped",
      detail,
    };
  },
};
