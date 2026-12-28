# Changelog

All notable changes to this project will be documented in this file.

This project follows semantic versioning.

## [0.7.2] - 2026-12-29

### Changed

- Dependabot: chore(deps-dev): bump the npm-dependencies group across 1 directory with 2 updates (#51).

## [0.7.1] - 2026-12-22

### Changed

- Dependabot: chore(deps-dev): bump the pi-sdk group across 1 directory with 4 updates (#46).

## [0.7.0] - 2026-12-16

### Added

- Let `PI_LINGUA_ANKI_TIMEOUT_MS` raise the AnkiConnect deadline. The 2 500 ms default is generous
  for a warm Anki, but AnkiConnect answers only after Anki's collection is open and loaded, so a
  cold Anki or a large deck regularly exceeds it and `/lingua:card` reports a `failed` sink even
  though nothing is misconfigured. The variable now raises the deadline for the probe and for every
  card of the same push, up to a 60 000 ms ceiling. Resolution follows pi-localgpt's MCP client
  (explicit argument > env > default) and the value is parsed strictly: plain decimal digits only,
  so `0`, `-1`, `2.5`, `2500ms` and an empty value keep the default instead of removing or
  shrinking the deadline, and a value above the ceiling uses the ceiling. No settings key, no new
  dependency. A timeout failure now names the dial
  (`AnkiConnect did not answer within 2500 ms; set PI_LINGUA_ANKI_TIMEOUT_MS to allow a slower Anki`).

## [Unreleased]

### Changed

- Verify pi-lingua against Pi SDK 1.8.0 while preserving the public peer dependency ranges. Pi
  1.8.0's extension-facing breaking changes (`getShellConfig()` returning `commandTransport: "env"`
  for Windows `bash.exe`, the `SessionManager.open()` default session directory, and the
  `openrouter-images` API rename) do not affect pi-lingua: the package never spawns shells, never
  uses `SessionManager`, and never references OpenRouter API names. The behavior-v2 smoke evidence
  is regenerated from an actual Pi 1.8.0 run.

## [0.6.16] - 2026-12-15

### Added

- Name the settings keys that were ignored instead of loading them silently. `applyOverrides`
  tolerated unknown keys and unusable values on purpose — a config written for a newer version
  still loads — but a wrong-cased key (`sinks.reviewlog`), a snake-cased one (`target_lang`), or a
  value a known key cannot use (`"minWords": "3"`, `"explainIn": "Native"`, a bad `anki.mode`)
  simply did nothing, and `/lingua:status` showed a plausible configuration that was not the one
  in the file. `applyOverridesWithReport` now returns the config plus one warning per rejected key
  or value, naming the full dotted path, the value read and the fallback in use
  (`pi-lingua.sinks.reviewlog: unknown key, ignored; using defaults`). Session start emits the
  warnings once, concatenated and bounded to 10 lines with the rest summarised as `(+N more)`,
  and `/lingua:status` lists them all under `ignored settings (N):`. Loading never throws and
  never drops the rest of a block: an unknown key changes no config value, an unusable value
  falls back exactly as before, a clean block is byte-identical and silent, and a missing or
  malformed settings file stays silent.

## [0.6.15] - 2026-12-14

### Fixed

- Keep the daily review log's frontmatter matching the language pair the note actually holds.
  `renderReviewLogHeader` wrote `target_language` / `native_language` from the day's first review and
  every later section was appended with no header, so switching pairs inside one day — studying two
  pairs, or changing `nativeLanguage` after a settings tweak — left an Obsidian note whose properties
  claimed one pair while half its sections used another. An appended review whose labels differ from
  the pair the frontmatter records now rewrites only the YAML block, inside the existing per-path
  write lock and in the same write as its section, and names the second pair as `target_language_alt`
  / `native_language_alt`. The alt properties stay single scalars instead of turning
  `target_language` into a list, so the property keeps one Obsidian type in every note of the vault;
  a day that mixes three or more pairs names the first two. Sections are untouched, properties the
  user added to the block survive the rewrite — including trailing comments, quoted property names
  and unindented YAML sequences — a day that keeps one pair writes byte-identical output, and
  `yamlScalar` still quotes a malformed label in every pair entry. A block that cannot be parsed
  (unterminated, a stray line, a block scalar, an unmatched quote, a collection, or a language
  property named twice) leaves the file untouched and reports a `failed` sink result instead of
  appending a mismatched pair.

## [0.6.14] - 2026-12-10

### Fixed

- Write Anki's text-import header once into the TSV fallback so the file imports as written.
  `writeTsv` appended bare Front / Back / Tags / Deck rows and nothing that told Anki how to read
  them, so the import dialog had to be told the separator, that HTML is off, and which column holds
  the tags and which holds the deck — a wrong guess imported the tags column as a field, on the path
  that runs precisely when a review would otherwise be lost. A file that does not exist yet, or
  exists with size 0 (the same rule the daily review log uses), now opens with `#separator:tab`,
  `#html:false`, `#tags column:3` and `#deck column:4` — the `#key:value` headers Anki 2.1.54+ reads
  at the top of a text file — followed by one row per vocabulary item. Writes to a non-empty file
  still append bare rows only, so an existing file stays valid and no header can land mid-file where
  Anki would import it as a card of its own. Row rendering, the `tsvCell` collapsing of tabs and
  newlines, the tag set, the trailing newline and the `wrote N card row(s) as TSV` detail are
  unchanged, and the AnkiConnect path is untouched.

## [0.6.13] - 2026-12-10

### Fixed

- Treat an AnkiConnect duplicate answer as a card already present instead of a failed batch.
  `/lingua:card` sends notes with `allowDuplicate: false`, so a word already in the deck came back as
  `cannot create note because it is a duplicate` and the sink reported
  `AnkiConnect: confirmed 0 of 3 requested card(s); no confirmation for card 1 (…)` without ever
  attempting cards 2 and 3. A duplicate answer, matched case-insensitively rather than as one exact
  string, is now counted as `already present` and the rest of the review is still added: one result
  reports `added 2 note(s) to English::PromptReview, 1 already present: fix` as `written`, or
  `skipped` with the same wording when every card was already in the deck. A non-duplicate
  AnkiConnect error and a transport error still abort with the confirmed count and the card they
  stopped on, and the TSV mode and the AnkiConnect probe fallback are unchanged.

## [0.6.12] - 2026-12-07

### Fixed

- Normalize the configured language labels in the daily review log. `renderReviewLogSection` now
  collapses every whitespace run in `targetLanguageName` and `nativeLanguageName` before
  interpolating them into the section heading and the rendering field label, so a malformed label
  carrying newlines can no longer open a second `## ` heading or an unindented bullet and break the
  one-review-per-section shape the other fields already guarantee. The frontmatter keeps the raw
  label through `yamlScalar()`, so it stays YAML-safe and still round-trips exactly what was
  configured.

## [0.6.11] - 2026-12-07

### Fixed

- Use the native language tag in native-language Prompt Review widget headings.
  `parseReviewResponse` now stores `nativeLanguageTag` alongside `nativeLanguageName`, and
  `renderReviewWidgetSections` prefers that tag for the native side of the heading, so a Spanish
  native review renders `ES → …` instead of the name-prefix `SP → …` (likewise `ZH` for Chinese,
  `DE` for German, `PT` for Portuguese). Saved reviews without the tag keep the existing
  name-prefix fallback.

## [0.6.10] - 2026-12-05

### Fixed

- Keep a pasted multi-line prompt from breaking the daily review log and the review widget.
  `renderReviewLogSection` and `renderReviewWidgetSections` now collapse every whitespace run
  (newlines and blank lines included) in the prompt, rendering, change from/to, note, vocabulary and
  speaking fields to a single space before interpolation, so a log section keeps exactly one
  `## ` heading and its one-bullet-per-line shape, and widget lines carry no embedded newlines. The
  full multi-line text stays readable through `/lingua:last`.

## [0.6.9] - 2026-12-05

### Changed

- `/lingua:status` now shows the eligibility detail next to the skip code in its last-skip line,
  e.g. `(last skip: too-short — 2 word(s), minimum 3)` or
  `(last skip: unknown-language — dominant script "cyrillic" is neither English nor Japanese)`,
  so a skipped prompt is explainable instead of only naming a rule code. Non-eligibility skips
  (`no reviewer model available`, `reviewer call failed`, `unparseable reviewer response`) keep
  their one-clause form, and a successful review clears both the code and the detail.

## [0.6.8] - 2026-12-04

### Fixed

- Keep the Anki fallback TSV structurally sound when a model-written vocabulary field or a configured
  deck name contains a tab or a newline. `renderAnkiTsvRows` now collapses each run of tabs and line
  breaks inside a cell to a single space and trims it, so the file always holds exactly one
  `from / to+gloss / tags / deck` row per vocabulary item and Anki's importer keeps mapping the right
  text to the Front / Back / Tags / Deck columns. The AnkiConnect JSON payload is unchanged.

## [0.6.7] - 2026-12-04

### Changed

- Verify pi-lingua against Pi SDK 1.7.0 while preserving the public peer dependency ranges. Pi 1.7.0
  removes install telemetry (`PI_TELEMETRY` and the `enableInstallTelemetry` setting) and 1.6.1
  removes `SettingsManager.getShowCacheMissNotices()`; pi-lingua uses neither, so the only change is
  that the SDK smoke harness no longer exports the ignored `PI_TELEMETRY=0` to its Pi processes.

### Fixed

- Strip multi-backtick inline code spans (`` ``code`` `` and longer backtick runs) in prompt
  eligibility using CommonMark's backtick-run rule, so a code-only prompt pasted with double
  backticks is skipped locally with reason `code` instead of costing a reviewer model call.
  Unmatched backtick runs stay literal text, and single-backtick behaviour is unchanged.
- Keep an unmatched backtick run out of the fenced-block pass, so prose between unequal runs (as in
  `` Please review ````important words``` now ``) stays measurable instead of being read as a fence.
- Treat a CRLF blank line as a blank line, so a Windows checkout measures a multi-backtick span across
  one newline exactly as the same input does with LF and blocks it only on a real blank line.

## [0.6.6] - 2026-12-02

### Fixed

- Treat `~~~` fenced blocks (with or without an info string, including unterminated fences) and
  indented code blocks as code in prompt eligibility, so code-only prompts are skipped locally
  with reason `code` instead of costing a reviewer model call. Prose containing `~~strikethrough~~`
  or a lone `~` is still measured normally.
- Warn when `/lingua:on` or `/lingua:off` cannot save the review setting, and leave the current
  widget visible when `/lingua:off` fails.

## [0.6.5] - 2026-11-08

### Fixed

- Document the release as two manual dispatches. `auto-release.yml` only creates the tag and the
  GitHub Release; `publish.yml` has to be dispatched for that tag separately, which is what
  `.github/workflows/auto-release.yml` has actually done since the manual-dispatch gate. The guide
  now says to wait for the release run and to take the publish ref from the tag it created, not
  from the local `package.json`. The release step captures the run-id baseline immediately before
  each dispatch and selects the **newest** run above it, so a run from an earlier dispatch or a
  lagging list result cannot redirect the watch or the publish; `set -e` and a non-empty assertion
  stop the block instead of publishing from a failed release. A second dispatch that starts after
  this shell's own dispatch outranks it and cannot be told apart from it by id, tag or `headSha`, so
  the guide states that residual race instead of claiming to cover it. The smoke test now reads
  those steps and the release prose with the same strictness the guide needs: wrapped sentences
  (including ones inside a list item or a quote), single-quoted `'main'` dispatches,
  runtime-resolved `--limit 1` lookups and an inverted oldest-first run selection are caught.

## [0.6.4] - 2026-11-07

### Changed

- Verify pi-lingua against Pi SDK 1.5.0 while preserving the public peer dependency ranges.

## [0.6.3] - 2026-11-07

### Fixed

- Derive Pi SDK smoke expectations from the exact development dependency pins so SDK updates do not
  fail against a stale hard-coded version; verify compatibility with SDK 1.4.0.

## [0.6.2] - 2026-10-15

### Changed

- Share settings-file parsing between tolerant reads and strict writes while preserving their
  distinct error handling.
## [0.6.2] - 2026-10-16

### Changed

- Verify pi-lingua against Pi SDK 1.2.0 while preserving the public peer dependency ranges.

## [0.6.1] - 2026-10-05

### Changed

- All Lingua preferences are global-only. Legacy project blocks are ignored and left untouched;
  move desired values into the agent settings file explicitly.
- Already-open sessions follow shared toggles, reviewer models, effort, language, and sink settings.
  Idle widgets update within the 250 ms polling interval; pending outdated reviews are aborted
  and cannot restore an OFF widget or publish results using an old configuration.

## [0.6.0] - 2026-10-02

### Added

- `/lingua:off` and `/lingua:on` are saved to Pi's settings as `pi-lingua.enabled`, so the next
  session and any other project start from the same state. `/lingua:status` reports the settings file
  in use.
- `/lingua:model` and `/lingua:effort` save `reviewer.provider` / `reviewer.model` /
  `reviewer.thinkingLevel` instead of only lasting for the session. Choosing "Session model" or `off`
  removes those keys, which is what makes the reviewer fall back.

### Changed

- A value is written to the settings file that already sets that key, because a write to any other
  file would be shadowed by it. Keys no file sets go to the agent settings file, so a toggle reaches
  every project.
- An untrusted project's `.pi/settings.json` no longer changes pi-lingua behaviour, matching how Pi
  resolves settings. A command that would have to write there reports it and saves globally instead.

## [0.5.1] - 2026-09-30

### Changed

- Update `@earendil-works/pi-*` dependencies to `0.99.1`.

## [0.5.0] - 2026-09-26

### Added

- `/lingua:model` — Pi model catalog selector for the Reviewer Model (session override).
- `/lingua:effort` — Pi thinking selector for reviewer effort only (task-run thinking unchanged).
- Optional `pi-lingua.reviewer.thinkingLevel` in settings; `/lingua:status` shows current effort.

## [0.4.1] - 2026-09-25

### Changed

- Alternate neutral theme backgrounds and separate review blocks with an unfilled row in the widget
  and `/lingua:last` for clearer vertical contrast.

## [0.4.0] - 2026-09-23

### Changed

- Compact long URLs and file paths in the widget's source excerpts while keeping full text in
  `/lingua:last` and review logs.
- Use subtle, theme-aware background colors to distinguish review sections in the widget and detail
  entry.

## [0.3.0] - 2026-09-23

### Added

- Speaking pauses and IPA pronunciation for the full target-language rendering.
- Approximate Katakana readings alongside IPA when the configured native language is Japanese.
- Speaking guidance in the widget, detail view, transcript entry, and Markdown review log; older reviews remain supported.

## [0.2.0] - 2026-09-23

### Changed

- Display full review examples, translations, explanations, and vocabulary without ellipsis truncation.
- Wrap review content to the current terminal width and reflow it when the terminal is resized.

## [0.1.0] - 2026-09-21

### Added

- Non-blocking Prompt Review: the `input` hook always returns `continue`, and the reviewer call is
  never awaited, so no task ever waits for language feedback.
- In-process reviewer call through `ctx.modelRegistry.complete`, reusing Pi's resolved provider auth.
  No child process and no Windows shell shims.
- Language table and script classifier so the extension is language-agnostic. The target and native
  languages are settings, and prompts are classified locally before any model call.
- Eligibility filter that skips short replies, slash commands, code-only input, and unrecognized
  scripts without spending a token.
- Prompt-top review widget: the Target Language rendering, the changed fragments, one line explaining
  why, and up to two vocabulary suggestions.
- `markdown-log` Sink writing one markdown file per day with frontmatter. The default destination sits
  under Pi's agent directory, so no configuration is required, and pointing it at a notes folder makes
  the same implementation produce Obsidian-ready notes.
- `anki` Sink with AnkiConnect support and a TSV fallback that reports why it fell back, invoked only
  by explicit command so a deck never fills with cards the user did not choose.
- Commands: `/lingua:last`, `/lingua:card`, `/lingua:off`, `/lingua:on`, `/lingua:status`,
  `/lingua:configure`. None take inline arguments.
- CI covering typecheck, tests, workflow guardrails, an `npm pack --dry-run`, and a publish guard that
  keeps a stored npm token out of the release path.
- Review guardrails that accept both `npm pack --json` output shapes (`[ … ]` on npm 11, an object
  keyed by package name on npm 12) so validation gives the same answer in CI and in the publish job.
