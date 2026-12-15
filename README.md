# pi-lingua

[![CI](https://github.com/eiei114/pi-lingua/actions/workflows/ci.yml/badge.svg)](https://github.com/eiei114/pi-lingua/actions/workflows/ci.yml)
[![Publish](https://github.com/eiei114/pi-lingua/actions/workflows/publish.yml/badge.svg)](https://github.com/eiei114/pi-lingua/actions/workflows/publish.yml)
[![npm version](https://img.shields.io/npm/v/pi-lingua.svg)](https://www.npmjs.com/package/pi-lingua)
[![npm downloads](https://img.shields.io/npm/dm/pi-lingua.svg)](https://www.npmjs.com/package/pi-lingua)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Pi package](https://img.shields.io/badge/pi-package-purple.svg)](https://pi.dev/packages)
[![Trusted Publishing](https://img.shields.io/badge/npm-Trusted%20Publishing-blue.svg)](docs/release.md)

> Review the language you write to Pi while the agent does the real work.

## What this is

You already type dozens of messages a day into Pi. Those messages are the densest language practice
material you own, and today they are consumed as input and thrown away.

`pi-lingua` reviews them on a side lane. Every prompt you send also gets a **Prompt Review**: the
Target Language rendering of what you meant, the parts that changed, one line saying why, and up to
two vocabulary suggestions. It appears above the prompt editor while the agent is working.

Two things it never does:

- **It never blocks the task.** The prompt goes to the agent immediately, unchanged. The review runs
  in parallel and lands whenever it lands.
- **It never rewrites your prompt.** What you wrote is what the agent reads. The corrected version is
  shown and saved, never substituted.

## Features

- **Speaking guidance.** `Speak` marks natural pauses with `/`; `IPA` gives model-generated
  pronunciation. When `nativeLanguage` resolves to Japanese (for example `ja`, `ja-JP`, or
  `Japanese`), an approximate Katakana reading is shown too, never instead of IPA.
  Guidance covers the full target rendering and is saved in review logs. Missing or malformed
  guidance is omitted without blocking the task; older reviews still display normally.
  Katakana cannot represent all target-language sounds and is only a reading aid.
  Pronunciation adds output tokens; the reviewer output budget is capped at 8,192 tokens.

- **Readable review sections.** The widget and `/lingua:last` alternate two neutral backgrounds from
  the active Pi theme, with an unfilled row between sections to make their vertical boundaries clear.
  Long URLs and file paths are abbreviated in the compact widget only; full text remains available
  through `/lingua:last`. A review log keeps every field on one line — the configured target and
  native language labels included — so a pasted multi-line prompt or a malformed language label
  cannot open a heading or a bullet of its own there.

- **Non-blocking by construction.** The `input` hook always returns `continue`, and the reviewer call
  is never awaited. See [ADR-0001](docs/adr/0001-review-never-blocks-the-task-run.md).
- **In-process review.** One call through Pi's own model registry, reusing resolved provider auth. No
  child process, no Windows shell shims. See [ADR-0002](docs/adr/0002-in-process-reviewer-call.md).
- **Language-agnostic.** Set a target and a native language. English/Japanese is the default, not an
  assumption.
- **Two directions.** Write in the Target Language and get a correction. Write in your native
  language and get the Target Language rendering — production practice on the prompts you were
  writing anyway.
- **Cheap where it can be.** Short acknowledgements, slash commands, and code paste are filtered out
  locally, before any model call.
- **Sinks.** The review log is plain markdown on disk, so pointing it at an Obsidian folder makes it
  a vault note. Vocabulary reaches Anki on demand, never automatically.

- **The toggle sticks.** `/lingua:off` is written to a Pi settings file, so the next session — and
  any other project — starts off too. Nothing has to be remembered from one session to the next.

## Install

```bash
pi install npm:pi-lingua
```

## Quick start

Install, restart Pi, and send any normal prompt in your target language:

```
fix the bug of login
```

While the agent works, the review appears above the editor:

```
EN review
- the bug of login
+ the login bug
noun の修飾は前置が自然

◆ vocab
  fix → resolve  動詞の強度
```

Write in your native language instead and you get the translation:

```
JA → EN
> ログインのバグを直して
+ Fix the login bug
動詞で始めると指示が明確
```

No configuration is required. Out of the box, reviews are written to Pi's own agent directory, which
exists on every machine.

## Commands

Arguments are never typed inline. Every command either reports immediately or reads what it needs from
the current session.

| Command | What it does |
|---|---|
| `/lingua:last` | Print the full text of the most recent Prompt Review into the transcript |
| `/lingua:card` | Send the most recent vocabulary suggestions to Anki |
| `/lingua:off` | Stop reviewing, clear the widget, and save that for new sessions |
| `/lingua:on` | Resume reviewing and save that for new sessions |
| `/lingua:status` | Review counts, the reason and measured detail of the last skip, sinks, the Reviewer Model in use, the settings file in use, and any ignored settings keys |
| `/lingua:configure` | Print the shared settings block for the agent settings file |
| `/lingua:model` | Pick the Reviewer Model with Pi's model selector |
| `/lingua:effort` | Pick reviewer thinking effort with Pi's thinking selector (does not change task-run thinking) |

`/lingua:off`, `/lingua:on`, `/lingua:model`, and `/lingua:effort` save what you chose, so the next
session starts from it. [Where those writes land](#where-a-commands-change-is-saved) is explained
below.
If `/lingua:on` or `/lingua:off` cannot write the settings file, it warns instead of reporting
success. A failed `/lingua:off` leaves the current review widget visible.

`/lingua:last` writes a transcript entry, not a message. It is rendered for you and is **not** sent to
the model, so asking for a review never costs context.

## Settings

All Lingua preferences live in the agent settings file (`~/.pi/agent/settings.json`, or
`PI_CODING_AGENT_DIR/settings.json` when that environment variable is set). Project
`pi-lingua` blocks are ignored, even in trusted projects. Move any wanted project settings
to the agent settings file explicitly; there is no automatic migration.

```json
{
  "pi-lingua": {
    "enabled": true,
    "targetLanguage": "en",
    "nativeLanguage": "ja",
    "explainIn": "native",
    "minWords": 3,
    "minChars": 6,
    "reviewNativeLanguagePrompts": true,
    "reviewer": { "provider": "deepseek", "model": "deepseek-chat" },
    "sinks": {
      "reviewLog": { "enabled": true, "dir": "~/.pi/agent/lingua/reviews" },
      "anki": {
        "enabled": false,
        "mode": "ankiconnect",
        "deck": "English::PromptReview",
        "endpoint": "http://127.0.0.1:8765",
        "tsvPath": "~/.pi/agent/lingua/anki-cards.tsv"
      }
    }
  }
}
```

| Key | Meaning |
|---|---|
| `enabled` | `false` stops Prompt Review. `/lingua:off` and `/lingua:on` write this key. |
| `targetLanguage` | The language you are learning. Accepts a tag (`en`) or a name (`English`). |
| `nativeLanguage` | The language you think in. Source of translations. |
| `explainIn` | `native` or `target` — the language of the one-line reason. |
| `minWords` | Minimum word count for space-delimited languages. |
| `minChars` | Minimum character count for languages written without spaces. |
| `reviewNativeLanguagePrompts` | Set `false` to review only Target Language prompts. |
| `reviewer` | The Reviewer Model. Omit to use the session model. |
| `sinks.reviewLog.dir` | Where the markdown review log goes. Point it at an Obsidian folder to get vault notes. |
| `sinks.anki.enabled` | Off by default. Anki only ever receives cards you ask for. |

Keys are read exactly as spelled above. An unknown key — including a wrong-cased one such as
`reviewlog` instead of `reviewLog` — or a value the key cannot use (`"minWords": "3"`) is ignored
and the fallback stays in use, but not silently: session start reports one line per ignored key
or value, naming the full dotted path (bounded to 10 lines, the rest summarised as `(+N more)`),
and `/lingua:status` lists them all under `ignored settings`. A clean block reports nothing, and
a config written for a newer version still loads.

### Where a command's change is saved

`/lingua:off`, `/lingua:on`, `/lingua:model`, and `/lingua:effort` always write to the
**agent settings file**. Languages, eligibility rules, and sink settings use that same file.
Every other key is preserved; project files are never modified by Lingua commands.

Already-open sessions sharing that agent directory follow changes without restarting.
Input and status commands read current preferences immediately; a 250 ms file poll also
clears idle sessions' stale widgets and aborts outdated pending reviews. A completed old
review cannot restore a widget after OFF or a reviewer change. The next eligible prompt
uses the new model and effort; old reviews are not automatically rerun.

Choosing "Session model" shares the fallback policy, not a fixed model ID: each session
then uses its own Task Run model. Select a specific reviewer to use one model everywhere.
Sessions with different `PI_CODING_AGENT_DIR` values remain separate.

Which key each command writes:

| Command | Key | Cleared when you pick |
|---|---|---|
| `/lingua:off` | `enabled: false` | — |
| `/lingua:on` | `enabled: true` | — |
| `/lingua:model` | `reviewer.provider`, `reviewer.model` | "Session model", which removes both |
| `/lingua:effort` | `reviewer.thinkingLevel` | `off`, which removes the key |

### Making the review log an Obsidian note

Point the review log at any folder in your vault:

```json
{ "pi-lingua": { "sinks": { "reviewLog": { "dir": "4_Project/English-Study/Review" } } } }
```

The same sink writes it. One file per day, with frontmatter, so it is readable as a note and
greppable as text. Each review stays one section: a newline inside the prompt or a model-written
field becomes a space, so text you paste cannot forge a heading or a new bullet.

The frontmatter names the pair of the day's first review, as `target_language` and `native_language`.
A day that mixes two pairs — you study two, or you change `nativeLanguage` after a settings tweak —
adds the second one as `target_language_alt` and `native_language_alt`, so the note's properties stay
true whatever its sections hold. The alt properties stay single values instead of turning
`target_language` into a list, which keeps one Obsidian property type per key across the vault; a day
that mixes three or more pairs names the first two. Every section keeps the labels of the review that
produced it. Only the four language properties are read, so anything else you add to the block —
`tags:`, a comment, an unindented `- study` line, a property name in quotes — is kept byte-identical.
A log whose frontmatter cannot be parsed (unterminated, a stray line, a block scalar, an unmatched
quote, a collection, a language property named twice) is left untouched and reported as a failed
sink rather than gaining a section the properties would contradict.

### Anki

`/lingua:card` pushes the current vocabulary suggestions. With `mode: "ankiconnect"` (the default) it
talks to the [AnkiConnect](https://ankiweb.net/shared/info/2055492159) add-on on `127.0.0.1:8765`.
If the add-on is not installed or Anki is not running, the cards are written to `tsvPath` instead and
the command tells you why — the review is never lost silently. `mode: "tsv"` skips the add-on
entirely and always writes the file for Anki's importer (Front / Back / Tags / Deck columns). A tab
or a newline inside a vocabulary field or a deck name becomes a space there, so the row and its
columns survive intact.

A file that does not exist yet — or exists but is empty — opens with Anki's
[text-import header](https://docs.ankiweb.net/importing/text-files.html#file-headers)
(`#separator:tab`, `#html:false`, `#tags column:3`, `#deck column:4`), so Anki reads the columns as
written and the import dialog needs no hand-mapping. Later writes append bare rows only: the header
stays at the top, and an existing file without one keeps working as before.

Pushing the same review twice is safe: a word that is already in the deck is reported as
`already present` instead of failing the batch, so the words that are new still land and the command
tells you which ones were already there.

#### A slower Anki

AnkiConnect only answers once Anki's collection is open and loaded, so a cold Anki or a large deck
regularly needs more than the 2.5-second default. `PI_LINGUA_ANKI_TIMEOUT_MS` raises that deadline
for the probe and for every card of the same `/lingua:card` push (ceiling: 60 000 ms). Only plain
decimal digits are read: `0`, `-1`, `2.5`, `2500ms` and an empty value all keep the 2 500 ms default
rather than removing or shrinking the deadline, and anything above the ceiling uses the ceiling.
With the variable unset nothing changes. A push that still times out says so and names the dial:
`AnkiConnect did not answer within 2500 ms; set PI_LINGUA_ANKI_TIMEOUT_MS to allow a slower Anki`.
When the probe itself times out the cards still land in `tsvPath`, so the review is never lost.

## Package contents

| Path | Purpose |
|---|---|
| `extensions/` | Pi extension entrypoint |
| `lib/` | Config, language tables, eligibility, reviewer call, rendering, sinks |
| `docs/` | Release notes and design records |

## Development

```bash
npm install
npm run ci
```

`npm run ci` runs typecheck, the test suite, workflow guardrails, an `npm pack --dry-run`, the
publish guard, and an actual Pi SDK behavior smoke. The smoke uses a local deterministic provider
and isolated Pi settings; see [`docs/verification/pi-sdk-smoke.md`](docs/verification/pi-sdk-smoke.md).

The unit tests do not contact external services: reviewer calls are injected, sinks write to temp
directories, and AnkiConnect is probed against an unreachable port. The separate Pi smoke uses an
offline deterministic provider on loopback.

## Release

Version bump and push, then dispatch `auto-release.yml` to tag the commit and `publish.yml` to
publish through npm Trusted Publishing. The two workflows are separate manual dispatches. See
[`docs/release.md`](docs/release.md).

## Security

Pi packages run with your local permissions. Review any extension before installing it.

`pi-lingua` reads your prompts, writes markdown files, and makes one model call per eligible prompt.
It can also POST to a local AnkiConnect endpoint. It sends nothing anywhere else and runs no shell
commands. See [`SECURITY.md`](SECURITY.md).

## Links

- npm: https://www.npmjs.com/package/pi-lingua
- GitHub: https://github.com/eiei114/pi-lingua
- Issues: https://github.com/eiei114/pi-lingua/issues

## License

MIT
