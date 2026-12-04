import assert from "node:assert/strict";
import test from "node:test";

const { buildProseText, evaluateEligibility, measureProse, stripNonProse } = await import(
  "../lib/eligibility.ts"
);
const { createDefaultConfig } = await import("../lib/config.ts");

const config = createDefaultConfig();

function evaluate(text, overrides = {}) {
  return evaluateEligibility(text, { ...config, ...overrides });
}

test("empty input is skipped", () => {
  const result = evaluate("   ");
  assert.equal(result.eligible, false);
  assert.equal(result.reason, "empty");
});

test("slash commands are skipped before expansion happens", () => {
  for (const text of ["/lingua:off", "/skill:grilling please grill me", "/template foo"]) {
    const result = evaluate(text);
    assert.equal(result.eligible, false, text);
    assert.equal(result.reason, "command");
  }
});

test("short replies are skipped", () => {
  for (const text of ["ok", "yes", "continue", "looks good"]) {
    const result = evaluate(text);
    assert.equal(result.eligible, false, text);
    assert.equal(result.reason, "too-short");
  }
});

test("the minimum length is a floor, so a three-word acknowledgement still qualifies", () => {
  // Default minWords is 3. "yes, do it" is exactly 3 words, so it is eligible by the rule even
  // though it is unlikely to teach anything. Raise minWords to suppress short directives.
  const result = evaluate("yes, do it");
  assert.equal(result.eligible, true);
  assert.equal(evaluate("yes, do it", { minWords: 4 }).reason, "too-short");
});

test("a Japanese prompt shorter than the character minimum is skipped", () => {
  const result = evaluate("はい");
  assert.equal(result.eligible, false);
  assert.equal(result.reason, "too-short");
});

test("code-only input is skipped", () => {
  const result = evaluate("```ts\nconst value = compute(input);\n```");
  assert.equal(result.eligible, false);
  assert.equal(result.reason, "code");
});

test("a double-backtick code span is skipped as code", () => {
  const result = evaluate("``const answer = computeValue(input)``");
  assert.equal(result.eligible, false);
  assert.equal(result.reason, "code");
});

test("a triple-backtick inline code span is skipped as code", () => {
  const result = evaluate("```const answer = computeValue(input)```");
  assert.equal(result.eligible, false);
  assert.equal(result.reason, "code");
});

test("a double-backtick span containing a single backtick is removed as one span", () => {
  const prompt = "please fix ``const s = `tick` `` now";
  assert.equal(stripNonProse(prompt), "please fix now");
  const codeOnly = evaluate("``const s = `tick` ``");
  assert.equal(codeOnly.eligible, false);
  assert.equal(codeOnly.reason, "code");
});

test("a double-backtick span may cross a newline", () => {
  const prose = stripNonProse("please fix ``const a = 1;\nconst b = 2;`` now");
  assert.equal(prose, "please fix now");
});

test("a double-backtick span cannot contain a blank line", () => {
  const prose = stripNonProse("``const a = 1;\n\nconst b = 2;``");
  assert.match(prose, /const a = 1;/);
  assert.match(prose, /const b = 2;/);
});

test("a CRLF blank line blocks a span exactly like its LF equivalent", () => {
  for (const [lf, crlf] of [
    ["``a\nb``", "``a\r\nb``"],
    ["``a\n\nb``", "``a\r\n\r\nb``"],
    ["``a\n   \nb``", "``a\r\n   \r\nb``"],
    ["``a\n\t\nb``", "``a\r\n\t\r\nb``"],
  ]) {
    assert.equal(stripNonProse(crlf), stripNonProse(lf), crlf);
  }
});

test("an unequal backtick run is not consumed as a fence", () => {
  const prompt = "Please review ````important words``` now";
  assert.match(stripNonProse(prompt), /important words/);
  const result = evaluate(prompt);
  assert.equal(result.eligible, true);
  assert.equal(result.language, "target");
});

test("an unmatched backtick run stays literal and does not swallow prose", () => {
  const prompt = "`` please fix the login flow";
  assert.match(stripNonProse(prompt), /please fix the login flow/);
  const result = evaluate(prompt);
  assert.equal(result.eligible, true);
  assert.equal(result.language, "target");
});

test("a run closed only by a different-length run stays literal", () => {
  const prompt = "`` please fix the login flow `";
  assert.match(stripNonProse(prompt), /please fix the login flow/);
  assert.equal(evaluate(prompt).eligible, true);
});

test("single-backtick spans keep their single-line behaviour", () => {
  const prose = stripNonProse("please fix `const a = 1;\nconst b = 2;` now");
  assert.match(prose, /const a = 1;/);
  assert.match(prose, /const b = 2;/);
});

test("a tilde-fenced code block is skipped as code", () => {
  const result = evaluate("~~~ts\nconst value = compute(input);\n~~~");
  assert.equal(result.eligible, false);
  assert.equal(result.reason, "code");
});

test("a tilde fence with an info string is skipped as code", () => {
  const result = evaluate("~~~sh\nnpm run ci\n~~~");
  assert.equal(result.eligible, false);
  assert.equal(result.reason, "code");
});

test("an unterminated tilde fence runs to the end of the input", () => {
  const result = evaluate("~~~ts\nconst value = compute(input);");
  assert.equal(result.eligible, false);
  assert.equal(result.reason, "code");
});

test("a closing fence with fewer tildes than the opening fence does not end the block", () => {
  const result = evaluate("~~~~ts\nconst a = 1;\n~~~\nconst b = 2;\n~~~~");
  assert.equal(result.eligible, false);
  assert.equal(result.reason, "code");
});

test("an indented code block is skipped as code", () => {
  const result = evaluate("    const value = compute(input);\n    return value;");
  assert.equal(result.eligible, false);
  assert.equal(result.reason, "code");
});

test("a tab-indented code block is skipped as code", () => {
  const result = evaluate("\tconst value = compute(input);\n\treturn value;");
  assert.equal(result.eligible, false);
  assert.equal(result.reason, "code");
});

test("an indented line right after prose is not a code block", () => {
  const result = evaluate("please fix\n    the login flow");
  assert.equal(result.eligible, true);
  assert.equal(result.language, "target");
});

test("prose next to a tilde fence stays eligible", () => {
  const prompt = "please fix the login flow\n~~~ts\nconst a = 1;\n~~~";
  const prose = buildProseText(prompt);
  assert.match(prose, /please fix the login flow/);
  assert.doesNotMatch(prose, /const a/);
  const result = evaluate(prompt);
  assert.equal(result.eligible, true);
  assert.equal(result.language, "target");
});

test("strikethrough and a lone tilde path prefix still count as prose", () => {
  const result = evaluate("please fix the ~~broken~~ login flow in ~/project");
  assert.equal(result.eligible, true);
  assert.equal(result.language, "target");
});

test("an English prompt is eligible and classified as the target language", () => {
  const result = evaluate("fix the bug of login");
  assert.equal(result.eligible, true);
  assert.equal(result.language, "target");
  assert.equal(result.reason, "eligible");
});

test("a Japanese prompt is eligible and classified as the native language", () => {
  const result = evaluate("ログインのバグを直して");
  assert.equal(result.eligible, true);
  assert.equal(result.language, "native");
});

test("a mixed prompt follows its dominant script", () => {
  const japanese = evaluate("npm の install が 失敗するので 直して ほしい");
  assert.equal(japanese.language, "native");

  const english = evaluate("the install step in package.json keeps failing on windows machines");
  assert.equal(english.language, "target");
});

test("native-language prompts can be turned off", () => {
  const result = evaluate("ログインのバグを直して", { reviewNativeLanguagePrompts: false });
  assert.equal(result.eligible, false);
  assert.equal(result.reason, "native-prompts-disabled");
  assert.equal(result.language, "native");
});

test("an unrecognized language setting is reported instead of guessed", () => {
  const result = evaluate("fix the bug", { targetLanguage: "klingon" });
  assert.equal(result.eligible, false);
  assert.equal(result.reason, "unknown-language");
  assert.match(result.detail, /klingon/);
});

test("a prompt in a third script is skipped as unknown", () => {
  const result = evaluate("исправить ошибку входа в систему");
  assert.equal(result.eligible, false);
  assert.equal(result.reason, "unknown-language");
});

test("minimum length is configurable and applies per language unit", () => {
  assert.equal(evaluate("fix login", { minWords: 5 }).reason, "too-short");
  assert.equal(evaluate("fix login", { minWords: 2 }).eligible, true);
  assert.equal(evaluate("修正して", { minChars: 10 }).reason, "too-short");
  assert.equal(evaluate("修正して", { minChars: 3 }).eligible, true);
});

test("stripNonProse removes fences, inline code, and URLs", () => {
  const stripped = stripNonProse("see `config.ts` at https://example.com/a ```js\nlet x = 1;\n``` now");
  assert.doesNotMatch(stripped, /config\.ts/);
  assert.doesNotMatch(stripped, /example\.com/);
  assert.doesNotMatch(stripped, /let x/);
  assert.match(stripped, /^see\s+at\s+now$/);
});

test("buildProseText keeps prose that surrounds a code block", () => {
  const prose = buildProseText("please fix\nthe login flow\n```ts\nconst a = 1;\n```");
  assert.match(prose, /please fix/);
  assert.match(prose, /login flow/);
  assert.doesNotMatch(prose, /const a/);
});

test("a fenced code block touching two words preserves their boundary", () => {
  const prompt = "fix```ts\nconst a = 1;\n```login";
  const prose = buildProseText(prompt);
  assert.equal(prose, "fix login");
  assert.equal(measureProse(prose).words, 2);

  const result = evaluate(prompt, { minWords: 2 });
  assert.equal(result.eligible, true);
  assert.equal(result.language, "target");
});

test("measureProse reports both words and scripted characters", () => {
  assert.deepEqual(measureProse("fix the login bug"), { words: 4, characters: 14 });
  assert.deepEqual(measureProse("ログインのバグ"), { words: 1, characters: 7 });
});
