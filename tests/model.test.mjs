import assert from "node:assert/strict";
import test from "node:test";

const { resolveReviewerTarget } = await import("../lib/model.ts");
const { createDefaultConfig } = await import("../lib/config.ts");

function fakeModel(provider, id, overrides = {}) {
  return {
    id,
    provider,
    api: "anthropic-messages",
    name: `${provider}/${id}`,
    baseUrl: "",
    reasoning: true,
    input: ["text"],
    cost: {},
    contextWindow: 100000,
    maxTokens: 4096,
    ...overrides,
  };
}

/**
 * Routing is resolution only: a registry that throws from either completion path proves the
 * resolver never reaches a provider while choosing a reviewer.
 */
function fakeRegistry(models) {
  return {
    find: (provider, id) => models.find((candidate) => candidate.provider === provider && candidate.id === id),
    getAvailable: () => models,
    complete() {
      throw new Error("resolveReviewerTarget must not request a provider completion");
    },
    streamSimple() {
      throw new Error("resolveReviewerTarget must not open a provider stream");
    },
  };
}

function fakeCtx({ model, models = [] }) {
  return { model, modelRegistry: fakeRegistry(models) };
}

function configWith(reviewer) {
  const config = createDefaultConfig();
  return { ...config, reviewer: { ...reviewer } };
}

const SESSION_MODEL = fakeModel("session-provider", "session-model");

test("a known configured pair wins over the session model and reports settings", () => {
  const configured = fakeModel("configured-provider", "configured-model");
  const ctx = fakeCtx({ model: SESSION_MODEL, models: [SESSION_MODEL, configured] });
  const target = resolveReviewerTarget(
    ctx,
    configWith({ provider: "configured-provider", model: "configured-model", thinkingLevel: "high" }),
  );

  assert.equal(target.model, configured);
  assert.equal(target.label, "configured-provider/configured-model");
  assert.equal(target.source, "settings");
  assert.equal(target.thinkingLevel, "high");
});

test("a stale provider/model pair falls back to the session model with the configured effort", () => {
  const ctx = fakeCtx({ model: SESSION_MODEL, models: [SESSION_MODEL] });
  const target = resolveReviewerTarget(
    ctx,
    configWith({ provider: "removed-provider", model: "retired-model", thinkingLevel: "low" }),
  );

  assert.equal(target.model, SESSION_MODEL, "the removed reviewer pair must not be returned");
  assert.equal(target.label, "session-provider/session-model");
  assert.equal(target.source, "session");
  assert.equal(target.thinkingLevel, "low", "the configured reviewer effort is forwarded unchanged");
});

test("a stale model-only setting falls back to the session model", () => {
  const ctx = fakeCtx({ model: SESSION_MODEL, models: [SESSION_MODEL] });
  const target = resolveReviewerTarget(ctx, configWith({ model: "retired-model", thinkingLevel: "minimal" }));

  assert.equal(target.model, SESSION_MODEL, "an unavailable model id must not be matched loosely");
  assert.equal(target.label, "session-provider/session-model");
  assert.equal(target.source, "session");
  assert.equal(target.thinkingLevel, "minimal");
});

test("a stale pair with no session model resolves to nothing", () => {
  const configured = fakeModel("configured-provider", "configured-model");
  const ctx = fakeCtx({ model: undefined, models: [configured] });
  const target = resolveReviewerTarget(
    ctx,
    configWith({ provider: "removed-provider", model: "retired-model", thinkingLevel: "high" }),
  );

  assert.equal(target, undefined);
});

test("a stale model-only setting with no session model resolves to nothing", () => {
  const configured = fakeModel("configured-provider", "configured-model");
  const ctx = fakeCtx({ model: undefined, models: [configured] });
  const target = resolveReviewerTarget(ctx, configWith({ model: "retired-model" }));

  assert.equal(target, undefined);
});
