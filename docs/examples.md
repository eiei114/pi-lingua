# Examples

Every command takes no inline arguments. Run it, read the result.

## A Target Language prompt gets a correction

```
fix the bug of login
```

```
EN review
- the bug of login
+ the login bug
noun の修飾は前置が自然

◆ vocab
  fix → resolve  動詞の強度
  bug → defect  形式語
```

The agent still receives `fix the bug of login`, verbatim and immediately.

## A native-language prompt gets the translation

```
ログインのバグを直して
```

```
JA → EN
> ログインのバグを直して
+ Fix the login bug
動詞で始めると指示が明確
```

This is the highest-value case: you were going to write the sentence anyway, so producing it in the
Target Language costs you nothing extra.

## Prompts that are skipped

No model call happens for any of these:

| Prompt | Why |
|---|---|
| `ok` | shorter than `minWords` |
| `/lingua:off` | slash command |
| ```` ```ts … ``` ```` | code, no prose left |
| `исправить ошибку` | dominant script is neither the target nor the native language |

Run `/lingua:status` to see how many prompts were reviewed, how many were skipped, and why the
most recent skip happened — for an eligibility skip it also shows the measured detail, e.g.
`last skip: too-short — 2 word(s), minimum 3` or
`last skip: unknown-language — dominant script "cyrillic" is neither English nor Japanese`.

## Reading the full review later

```
/lingua:last
```

Writes a transcript entry with the complete review. The entry renders in the TUI and does **not** enter
the model's context, so it costs nothing on later turns.

## Sending vocabulary to Anki

```
/lingua:card
```

Reports one of:

```
anki: written — added 2 note(s) to English::PromptReview: fix, bug
anki: written — added 1 note(s) to English::PromptReview, 1 already present: fix
anki: written /home/you/.pi/agent/lingua/anki-cards.tsv — wrote 2 card row(s) as TSV; AnkiConnect did not answer at http://127.0.0.1:8765 (fetch failed); install and start the AnkiConnect add-on to push directly
anki: skipped — added 0 note(s) to English::PromptReview, 2 already present: fix, bug
anki: skipped — this review has no vocabulary suggestions to add
```

The fallback is deliberate: a review that silently never reaches the deck is worse than an explicit
"install the add-on". Pushing the same review twice is safe: a card AnkiConnect reports as a
duplicate is already in the deck, so it counts as `already present` and the rest of the batch is
still added.

The written file opens with Anki's text-import header (`#separator:tab`, `#html:false`,
`#tags column:3`, `#deck column:4`) the first time it is created, so importing it maps Front / Back /
Tags / Deck without hand-picking the columns. Later pushes append rows only, and a file that already
holds rows keeps them as they are.

## A slower Anki

AnkiConnect answers only after Anki's collection is open and loaded, so a cold Anki or a large deck
can exceed the 2 500 ms deadline on a healthy install. Raise it for the current shell:

```bash
export PI_LINGUA_ANKI_TIMEOUT_MS=10000
```

The variable applies to the probe and to every card of the same `/lingua:card` push. Its default is
`2500` and its ceiling is `60000`; a value above the ceiling uses the ceiling. Only plain decimal
digits are read, so `0`, `-1`, `2.5`, `2500ms` and an empty value all keep the 2 500 ms default rather
than removing or shrinking the deadline. A push that times out reports it and names the dial:

```
anki: written /home/you/.pi/agent/lingua/anki-cards.tsv — wrote 2 card row(s) as TSV; AnkiConnect did not answer within 2500 ms; set PI_LINGUA_ANKI_TIMEOUT_MS to allow a slower Anki
```

## Turning it off for a while

```
/lingua:off
```

Stops reviewing and clears the widget. `/lingua:on` resumes.

## Pointing the log at an Obsidian folder

```json
{
  "pi-lingua": {
    "sinks": { "reviewLog": { "dir": "4_Project/English-Study/Review" } }
  }
}
```

The same `markdown-log` sink now writes vault notes. One file per day:

```markdown
---
date: 2026-09-21
target_language: English
native_language: Japanese
---

## 09:12 · Japanese → English

- **wrote:** ログインのバグを直して
- **English:** Fix the login bug
- **note:** 動詞で始めると指示が明確
- **vocabulary:**
  - fix → resolve (強度)
```

A day that switches pairs names both, so the note's properties keep telling the truth:

```markdown
---
date: 2026-09-21
target_language: English
native_language: Japanese
target_language_alt: French
native_language_alt: Japanese
---

## 10:30 · Japanese → French
```

`target_language_alt` and `native_language_alt` hold the second pair of the day; the pair of the
first review stays in `target_language` and `native_language`. Both stay single values rather than
turning `target_language` into a list, so Obsidian keeps one property type per key across the vault,
and a day that mixes three or more pairs names the first two. Sections are never rewritten: each one
keeps the labels of the review that produced it. Only the four language properties are read, so
whatever else you add to the block — `tags:`, a comment, an unindented `- study` line, a property
name in quotes — survives the rewrite byte for byte. A log whose frontmatter cannot be parsed
(unterminated, a stray line, a block scalar, an unmatched quote, a collection, a language property
named twice) is left untouched and reported as `markdown-log: failed — …` instead of gaining a
section the properties would contradict.

## Learning a language other than English

```json
{
  "pi-lingua": {
    "targetLanguage": "fr",
    "nativeLanguage": "en",
    "explainIn": "native",
    "sinks": { "anki": { "deck": "French::PromptReview" } }
  }
}
```

Language values accept either a tag (`fr`) or a name (`French`). Supported languages are listed in
`lib/languages.ts`; each entry declares the scripts used to tell the two languages apart locally.

## When a settings key is ignored

An unknown key (including a wrong-cased one) or a value the key cannot use never blocks the
session — the fallback stays in use — but it is reported once at session start:

```
pi-lingua.sinks.reviewlog: unknown key, ignored; using defaults
pi-lingua.minWords: unusable value "3"; using fallback 3
```

The startup report shows at most 10 lines and summarises the rest as `(+N more)`.
`/lingua:status` lists every ignored key under `ignored settings (N):`, so a setting that
"does nothing" can be traced to the exact key or value that was rejected. A clean block
reports nothing, and a missing settings file stays silent.
