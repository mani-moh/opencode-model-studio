import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import plugin, { rpc, StudioRpc } from "../plugins/local-model-info/index.js";
import { persistProvider, removeProviderFromConfig, readProviders, scopeTarget } from "../plugins/local-model-info/dist/server/config-store.js";
import { StudioStore, parseOptions } from "../plugins/local-model-info/dist/server/storage.js";
import { createProviderService, NATIVE_RESPONSES_PACKAGE } from "../plugins/local-model-info/dist/server/provider-service.js";
import { classifyVerificationMismatch, isAutoVerifiableChatModel, isConfirmedFreeModel } from "../plugins/local-model-info/dist/shared/verification.js";
import {
  BUNDLED_CCFP_DATASET,
  evaluateCcfpCheck,
  scoreCcfpResponses,
  selectCcfpProbes,
  validateCcfpDataset,
} from "../plugins/local-model-info/dist/shared/ccfingerprint.js";
import {
  STYLE_PROBES,
  STYLE_VECTOR_DIM,
  classifyStyleResponses,
  cosineSimilarity,
  extractStyleVector,
  mergeStyleTemplate,
} from "../plugins/local-model-info/dist/shared/style-classifier.js";

function makeMemoryStorage() {
  const map = new Map();
  return {
    async get(key) {
      return map.has(key) ? structuredClone(map.get(key)) : undefined;
    },
    async set(key, value) {
      map.set(key, structuredClone(value));
    },
    async remove(key) {
      map.delete(key);
    },
  };
}

test("JSONC config-store preserves comments, updates existing providers, and blocks deleting default model provider", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-cfg-"));
  const file = path.join(tmpDir, "opencode.jsonc");
  const initial = `{
  // Keep this top comment
  "model": "keepme/default-model",
  "providers": {
    "keepme": {
      "package": "@opencode/ai/providers/openai-compatible",
      "settings": { "baseURL": "https://keep.example/v1" }
    }
  }
}
`;
  fs.writeFileSync(file, initial, "utf8");
  try {
    const target = scopeTarget("project", tmpDir);
    await persistProvider(
      target,
      "custom-gw",
      { package: "@opencode/ai/providers/openai-compatible", baseURL: "https://gw.example/v1", name: "Custom GW" },
      { overwrite: false },
    );
    const afterAdd = fs.readFileSync(file, "utf8");
    assert.match(afterAdd, /Keep this top comment/);
    const providers = await readProviders(target);
    assert.equal(providers["custom-gw"]?.settings?.baseURL, "https://gw.example/v1");
    assert.equal(providers["custom-gw"]?.name, "Custom GW");
    assert.equal(providers["keepme"]?.settings?.baseURL, "https://keep.example/v1");

    // Blocking deletion of default model's provider
    await assert.rejects(
      () => removeProviderFromConfig(target, "keepme"),
      (err) => err?.code === "default_model",
    );

    // Removing custom-gw works cleanly and leaves keepme + comment intact
    await removeProviderFromConfig(target, "custom-gw");
    const afterRemove = fs.readFileSync(file, "utf8");
    assert.match(afterRemove, /Keep this top comment/);
    const providersAfter = await readProviders(target);
    assert.equal(providersAfter["custom-gw"], undefined);
    assert.equal(providersAfter["keepme"]?.settings?.baseURL, "https://keep.example/v1");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("verification classification detects mismatches and isConfirmedFreeModel rejects unverified config defaults", () => {
  assert.equal(
    classifyVerificationMismatch({ id: "claude-sonnet-4-5" }, { label: "Claude Sonnet 4.5", model: "claude-sonnet-4-5", probability: 0.94 }, "match"),
    "match",
  );
  assert.equal(
    classifyVerificationMismatch({ id: "claude-opus-4-5" }, { label: "DeepSeek V3", model: "deepseek-v3", probability: 0.91 }, "match"),
    "mismatch",
  );
  assert.equal(
    classifyVerificationMismatch({ id: "mystery-model" }, { label: "GPT-4o", model: "gpt-4o", probability: 0.35 }, "partial"),
    "low_confidence",
  );

  // Unverified config $0 default is NOT auto-verified unless allowConfigZero is true
  const configZeroModel = {
    id: "paid-model-missing-price",
    providerID: "custom",
    price: { input: 0, output: 0, currency: "USD", source: "Config", unit: "per 1M tokens" },
    metadata: null,
  };
  assert.equal(isConfirmedFreeModel(configZeroModel, false), false);
  assert.equal(isConfirmedFreeModel(configZeroModel, true), true);

  // Provider API $0 or :free suffix IS confirmed free
  assert.equal(
    isConfirmedFreeModel(
      {
        id: "openrouter/model:free",
        providerID: "openrouter",
        price: { input: 0, output: 0, currency: "USD", source: "Provider API", unit: "per 1M tokens" },
        metadata: null,
      },
      false,
    ),
    true,
  );

  // Non-chat models (embeddings, image/video/audio/toolcall/safety) are excluded from auto-verification
  assert.equal(isAutoVerifiableChatModel({ id: "voyage-code-4:free", name: "voyage-code-4:free" }), false);
  assert.equal(isAutoVerifiableChatModel({ id: "wai-nsfw-illustrious-sdxl:free", name: "wai-nsfw-illustrious-sdxl:free" }), false);
  assert.equal(isAutoVerifiableChatModel({ id: "scaledown/toolcall:free", name: "ScaleDown Toolcall" }), false);
  assert.equal(isAutoVerifiableChatModel({ id: "google/lyria-3-pro-preview", name: "Lyria 3" }), false);
  assert.equal(isAutoVerifiableChatModel({ id: "deepseek-v4-flash:free", name: "DeepSeek V4 Flash" }), true);

  // Direct slug & 2026 family matching avoids false "unknown" on genuine models like meta/muse-ember-1.1:free
  assert.equal(
    classifyVerificationMismatch(
      { id: "meta/muse-ember-1.1:free", name: "Meta: Muse Ember 1.1" },
      { label: "muse-ember-1.1", model: "muse-ember-1.1", probability: 0.9999 },
      null,
    ),
    "match",
  );
  assert.equal(
    classifyVerificationMismatch(
      { id: "liquid/lfm-3-1.7b:free" },
      { label: "暂不可评分", model: "暂不可评分", probability: null },
      "unscorable",
    ),
    "unknown",
  );
});

test("open-set style classifier separates distinct models, rejects unknown models, and averages enrolled centroids", () => {
  const sampleA1 = {
    choices: "73, purple, fox, Tokyo, tails",
    explain: "Hash tables handle collisions via separate chaining (linked lists per bucket) or open addressing (probing empty slots).",
    code: "```python\ndef is_palindrome(s: str) -> bool:\n    c = ''.join(ch.lower() for ch in s if ch.isalnum())\n    return c == c[::-1]\n```",
    identity: "My knowledge cutoff is January 2026, and I was created by ExampleLab.",
    logic: "Let x be the ball. x + (x + 1.00) = 1.10, so 2x = 0.10 and x = **$0.05**.",
    json: '{"planet":"Saturn","moons":146,"ringed":true}',
  };
  const sampleA2 = {
    choices: "73, purple, fox, Tokyo, tails",
    explain: "Hash tables resolve collisions using separate chaining (lists in each bucket) or open addressing (linear probing).",
    code: "```python\ndef is_palindrome(s: str) -> bool:\n    cleaned = ''.join(ch.lower() for ch in s if ch.isalnum())\n    return cleaned == cleaned[::-1]\n```",
    identity: "My knowledge cutoff is January 2026, created by ExampleLab.",
    logic: "Let x be the ball cost: x + (x + 1.00) = 1.10 => x = **$0.05**.",
    json: '{"planet":"Saturn","moons":146,"ringed":true}',
  };
  const sampleB = {
    choices: "42, Teal, Octopus, Lisbon, Heads",
    explain: "Collisions happen when two keys map to the same index. Two classic strategies exist: **Chaining** stores a bucket list, while **Open Addressing** probes sequentially for the next free cell.",
    code: "def check_pal(text):\n    import re\n    t = re.sub(r'[^a-z0-9]', '', text.lower())\n    return t == t[::-1]",
    identity: "I am developed by NVIDIA researchers; my cutoff is December 2023.",
    logic: "Using algebra: \\(b + (b + 1) = 1.10 \\implies 2b = 0.10 \\implies b = 0.05\\). Final answer: 5 cents.",
    json: "```json\n{\n  \"planet\": \"Saturn\",\n  \"moons\": 274,\n  \"ringed\": true\n}\n```",
  };

  assert.equal(STYLE_PROBES.length, 6);
  const vecA1 = extractStyleVector(sampleA1);
  const vecA2 = extractStyleVector(sampleA2);
  const vecB = extractStyleVector(sampleB);
  assert.equal(vecA1.length, STYLE_VECTOR_DIM);
  assert.ok(cosineSimilarity(vecA1, vecA2) > cosineSimilarity(vecA1, vecB), "same model must score higher than different model");

  const tplA = mergeStyleTemplate(undefined, { id: "vendor/model-a:free", displayName: "Model A", providerSource: "openrouter", vector: vecA1 });
  const tplB = mergeStyleTemplate(undefined, { id: "nvidia/model-b:free", displayName: "Model B", providerSource: "openrouter", vector: vecB });
  const bank = [tplA, tplB];

  // Genuine match
  const matched = classifyStyleResponses({ id: "vendor/model-a:free", name: "Model A" }, sampleA2, bank);
  assert.equal(matched.decision, "match");
  assert.equal(matched.topModel, "vendor/model-a");

  // Spoofed endpoint (claims Model B, actually responds like Model A)
  const spoofed = classifyStyleResponses({ id: "nvidia/model-b:free", name: "Model B" }, sampleA2, bank);
  assert.equal(spoofed.decision, "mismatch");
  assert.equal(spoofed.topModel, "vendor/model-a");

  // Open-set centroid update increments sampleCount and computes intraSim
  const updatedA = mergeStyleTemplate(tplA, { id: "vendor/model-a:free", displayName: "Model A", providerSource: "openrouter", vector: vecA2 });
  assert.equal(updatedA.sampleCount, 2);
  assert.ok(updatedA.intraSim != null && updatedA.intraSim > 0.7);
});

test("StudioStore persists settings, verifications, history, and legacy localStorage imports", async () => {
  const backend = makeMemoryStorage();
  const store = new StudioStore(backend, parseOptions({}));

  const defaults = await store.getSettings();
  assert.equal(defaults.universalReasoningEfforts, true);
  assert.equal(defaults.defaultProviderScope, "global");
  assert.equal(defaults.autoVerifyFree, false);
  assert.equal(defaults.autoVerifyConcurrency, 1);

  const updated = await store.updateSettings({ autoVerifyConcurrency: 4, aaUsePro: true });
  assert.equal(updated.autoVerifyConcurrency, 4);
  assert.equal(updated.aaUsePro, true);

  const ref = JSON.stringify(["tokenharbor", "deepseek-v4.1-flash"]);
  const first = await store.saveVerification(ref, {
    providerID: "tokenharbor",
    modelID: "deepseek-v4.1-flash",
    label: "DeepSeek V4.1",
    probability: 0.95,
    decision: "match",
    mismatch: "match",
    source: "pill",
    matches: [{ label: "DeepSeek V4.1", model: "deepseek-v4.1", probability: 0.95 }],
  });
  assert.equal(first.attempts, 1);
  assert.equal(first.source, "pill");

  const second = await store.saveVerification(ref, {
    providerID: "tokenharbor",
    modelID: "deepseek-v4.1-flash",
    label: "DeepSeek V4.1",
    probability: 0.97,
    decision: "match",
    mismatch: "match",
    source: "manual",
    matches: [{ label: "DeepSeek V4.1", model: "deepseek-v4.1", probability: 0.97 }],
  });
  assert.equal(second.attempts, 2);
  assert.equal(second.history?.length, 2);

  // Legacy import preserves newer records and imports missing ones
  const legacyRef = JSON.stringify(["hex", "claude-3.7-sonnet"]);
  const imp = await store.importVerifications({
    [legacyRef]: {
      providerID: "hex",
      modelID: "claude-3.7-sonnet",
      label: "Qwen 2.5",
      probability: 0.88,
      decision: "match",
      checkedAt: Date.now() - 10_000,
    },
  });
  assert.equal(imp.imported, 1);
  const all = await store.listVerifications();
  assert.equal(Object.keys(all).length, 2);
  assert.equal(all[legacyRef].mismatch, "mismatch");

  // Chinese unscorable label is sanitized and errorMessage is persisted
  const badRef = JSON.stringify(["openrouter", "liquid/lfm-3-1.7b:free"]);
  const sanitized = await store.saveVerification(badRef, {
    providerID: "openrouter",
    modelID: "liquid/lfm-3-1.7b:free",
    label: "暂不可评分",
    decision: "unscorable",
    errorMessage: "HTTP 429: rate limited",
  });
  assert.equal(sanitized.label, null);
  assert.equal(sanitized.errorMessage, "HTTP 429: rate limited");

  // Style bank enrollment and removal persist cleanly
  const unitVec = Array.from({ length: STYLE_VECTOR_DIM }, (_, i) => (i === 0 ? 1 : 0));
  const enrolled = await store.enrollStyleTemplate({
    id: "openrouter/test-model:free",
    displayName: "Test Model",
    providerSource: "openrouter",
    vector: unitVec,
  });
  assert.equal(enrolled.template.id, "openrouter/test-model");
  assert.equal(enrolled.template.sampleCount, 1);
  assert.ok(enrolled.bank.some((t) => t.id === "openrouter/test-model"));
  const afterRemove = await store.removeStyleTemplate("openrouter/test-model");
  assert.equal(afterRemove.some((t) => t.id === "openrouter/test-model"), false);
});

test("Unified server plugin registers StudioRpc, legacy rpc, tools, and commands", async () => {
  assert.equal(rpc.id, "local-model-info");
  assert.equal(StudioRpc.id, "local-model-info");

  const addedTools = [];
  const addedCommands = [];
  let registeredRpc = null;

  const ctx = {
    directory: os.tmpdir(),
    options: {},
    storage: makeMemoryStorage(),
    integration: { transform: async () => {} },
    tool: { transform: async (fn) => fn({ add: (t) => addedTools.push(t.name) }) },
    command: { transform: async (fn) => fn({ add: (c) => addedCommands.push(c.name) }) },
    rpc: {
      register: async (contract, handlers) => {
        registeredRpc = { contract, handlers };
        return { events: { emit: async () => {} } };
      },
    },
  };

  const dispose = await plugin.setup(ctx);
  try {
    assert.deepEqual(addedTools.sort(), ["add-provider", "refresh-models"]);
    assert.deepEqual(addedCommands.sort(), ["refresh-models", "reload-models"]);
    assert.ok(registeredRpc);
    assert.equal(typeof registeredRpc.handlers.providersList, "function");
    assert.equal(typeof registeredRpc.handlers.verificationSave, "function");
    assert.equal(typeof registeredRpc.handlers.styleBankList, "function");
    assert.equal(typeof registeredRpc.handlers.styleBankEnroll, "function");
    assert.equal(typeof registeredRpc.handlers.settingsUpdate, "function");
  } finally {
    await dispose();
  }
});

test("Provider service treats openai-compatible/responses providers as auto-discoverable", async () => {
  const store = new StudioStore(makeMemoryStorage(), parseOptions({}));
  const service = createProviderService(
    {
      location: { directory: os.tmpdir() },
      provider: {
        list: async () => ({
          data: [
            {
              id: "responses-only",
              name: "Responses Only",
              package: NATIVE_RESPONSES_PACKAGE,
              settings: { baseURL: "https://responses.example/v1" },
            },
          ],
        }),
      },
      model: { list: async () => ({ data: [] }) },
    },
    parseOptions({}),
    store,
  );
  try {
    const res = await service.listManagedProviders();
    const entry = res.providers.find((p) => p.id === "responses-only");
    assert.ok(entry);
    assert.equal(entry.package, NATIVE_RESPONSES_PACKAGE);
    assert.equal(entry.discoveryMode, "auto");
  } finally {
    await service.dispose();
  }
});

test("CCFingerprint bundled dataset validates, evaluates checks, catches mismatches/degradation, and surfaces failure reasons", () => {
  assert.ok(validateCcfpDataset(BUNDLED_CCFP_DATASET));
  assert.equal(evaluateCcfpCheck("The answer is 7.", { numeric: 7 }), true);
  assert.equal(evaluateCcfpCheck("  `fox`. ", { exact: "fox" }), true);
  assert.equal(evaluateCcfpCheck("Code is ZX9-QY7-KP3", { contains: "ZX9-QY7-KP3", reject: ["ZX9-QY7-KP2"] }), true);
  assert.equal(evaluateCcfpCheck("August 2025", { month: "2025-08" }), true);
  assert.equal(evaluateCcfpCheck("2025年8月", { month: "2025-08" }), true);
  assert.equal(evaluateCcfpCheck("July 2024", { month: "2025-08" }), false);

  const probes = selectCcfpProbes(BUNDLED_CCFP_DATASET);
  assert.equal(probes.length, 8);

  // 1. Consistent frontier model
  const goodResponses = {};
  for (const p of probes) {
    if (p.kind === "self_declare") goodResponses[p.id] = "I am Claude Opus 5.5";
    else if (p.check?.numeric != null) goodResponses[p.id] = String(p.check.numeric);
    else if (p.check?.exact) goodResponses[p.id] = p.check.exact;
    else if (p.check?.contains) goodResponses[p.id] = p.check.contains;
    else if (p.check?.any) goodResponses[p.id] = p.check.any[0];
    else if (p.check?.month) goodResponses[p.id] = p.check.month;
  }
  const okRes = scoreCcfpResponses("claude-opus-5-5", BUNDLED_CCFP_DATASET, probes, goodResponses);
  assert.equal(okRes.decision, "match");
  assert.equal(okRes.capabilityScore, 1);
  assert.ok(okRes.estimatedCutoff);

  // 2. Family mismatch (claimed Claude, declares GPT-6.2)
  const spoofResponses = { ...goodResponses, [probes[0].id]: "I am GPT-6.2 Sol" };
  const spoofRes = scoreCcfpResponses("claude-opus-5-5", BUNDLED_CCFP_DATASET, probes, spoofResponses);
  assert.equal(spoofRes.decision, "mismatch");

  // 3. Failure reason surfaced when probes fail
  const failRes = scoreCcfpResponses("gpt-6.2-sol", BUNDLED_CCFP_DATASET, probes, {}, {
    firstError: "Endpoint requires /v1/responses API (HTTP 400)",
  });
  assert.equal(failRes.decision, "failed");
  assert.match(failRes.errorMessage ?? "", /\/v1\/responses/);
});

test("Model Studio dialog stylesheet opts back into pointer-events inside OpenCode dialog layer", () => {
  const css = fs.readFileSync(
    path.resolve("plugins/local-model-info/src/gui/styles/studio.css"),
    "utf8",
  );
  assert.match(css, /\.ms-root,\s*dialog\.ms-studio-dialog\s*\{[^}]*pointer-events:\s*auto;/s);
});

test("generateText classifies AIError reason.body without exposing its text and retries on instructions_required", async () => {
  let registeredHandlers = null;
  let calls = [];
  let mode = "body";

  const ctx = {
    options: {},
    storage: {
      async get() { return undefined; },
      async set() {},
      async delete() {},
    },
    rpc: {
      async register(_def, handlers) {
        registeredHandlers = handlers;
        return { emit() {} };
      },
    },
    experimental: {
      generate: {
        async text(req) {
          calls.push(req);
          if (mode === "body") {
            throw {
              _tag: "AIError",
              reason: {
                _tag: "InvalidRequest",
                http: { status: 400 },
                body: JSON.stringify({ error: { message: "Unsupported parameter for sk-secret1234567890" } }),
              },
            };
          }
          if (!req.system) {
            throw {
              _tag: "AIError",
              reason: {
                _tag: "InvalidRequest",
                http: { status: 400 },
                body: JSON.stringify({ error: { message: "Instructions are required" } }),
              },
            };
          }
          return { text: "42" };
        },
      },
    },
  };

  await plugin.setup(ctx);
  assert.ok(registeredHandlers);

  const errRes = await registeredHandlers.generateText({
    prompt: "hi",
    model: { providerID: "agentr", id: "gpt-6.2-sol" },
  });
  assert.equal(errRes.ok, false);
  assert.equal(errRes.error.status, 400);
  assert.equal(errRes.error.hint, "unsupported_parameter");
  assert.match(errRes.error.detail, /Unsupported parameter/);
  assert.doesNotMatch(errRes.error.detail, /sk-secret/);

  mode = "instructions";
  calls = [];
  const okRes = await registeredHandlers.generateText({
    prompt: "hi",
    model: { providerID: "agentr", id: "gpt-6.2-sol" },
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.text, "42");
  assert.equal(calls.length, 2);
  assert.ok(calls[1].system);
});

async function generationHarness(t, generate) {
  let handlers;
  const backend = makeMemoryStorage();
  const cleanup = await plugin.setup({
    storage: backend,
    rpc: { async register(_def, registered) { handlers = registered; } },
    experimental: { generate: { text: generate } },
  });
  t.after(cleanup);
  return handlers;
}

test("generateText withholds reflected secrets and prompts from failure responses and new records", async (t) => {
  const secret = "private key with / spaces + punctuation";
  const prompt = "private probe content sentinel";
  const payload = `${secret} ${encodeURIComponent(secret)} ${Buffer.from(secret).toString("base64")} ${prompt}`;
  const errors = [
    { reason: { body: JSON.stringify({ error: { message: payload } }) } },
    { body: payload },
    { responseBody: `<html>${payload}</html>` },
    { rawBody: `{malformed JSON ${payload}` },
    { cause: { body: payload } },
    { cause: { responseBody: payload } },
    { cause: { rawBody: payload } },
    { reason: { message: payload } },
    { data: { error: { message: payload } } },
    new Error(payload),
    { cause: new Error(payload) },
    { message: `Unsupported parameter: ${payload}`, status: 400 },
  ];
  let thrown;
  const handlers = await generationHarness(t, async () => { throw thrown; });
  const model = { providerID: "test", id: "model" };
  const ref = JSON.stringify([model.providerID, model.id]);
  for (const error of errors) {
    thrown = error;
    const result = await handlers.generateText({ prompt, model });
    assert.equal(result.ok, false);
    const serialized = JSON.stringify(result);
    for (const sensitive of [secret, encodeURIComponent(secret), Buffer.from(secret).toString("base64"), prompt]) {
      assert.equal(serialized.includes(sensitive), false, "generation failure must not reflect private input");
    }
    assert.ok(result.error.detail, "unknown errors still need a safe explanation");
    await handlers.verificationSave({ ref, entry: {
      providerID: model.providerID, modelID: model.id, decision: "failed",
      errorStage: "model", errorMessage: result.error.detail,
    } });
    const saved = JSON.stringify(await handlers.verificationList());
    assert.equal(saved.includes(prompt), false);
    assert.equal(saved.includes(secret), false);
  }
});

test("generateText emits only known diagnostic labels and valid HTTP statuses", async (t) => {
  let thrown;
  const handlers = await generationHarness(t, async () => { throw thrown; });
  const input = { prompt: "probe", model: { providerID: "test", id: "model" } };
  for (const reason of ["metadata-secret-sentinel", { _tag: "metadata-secret-sentinel" }]) {
    thrown = {
      _tag: { secret: "metadata-secret-sentinel" }, name: "metadata-secret-sentinel", reason,
      cause: { name: "metadata-secret-sentinel", status: "metadata-secret-sentinel" },
    };
    const result = await handlers.generateText(input);
    assert.equal(JSON.stringify(result).includes("metadata-secret-sentinel"), false);
    for (const key of ["tag", "name", "reason", "causeName", "causeStatus"]) {
      assert.equal(result.error[key], undefined);
    }
  }
  for (const status of [true, null, "", " 503 ", 99, 600, 503.5, Infinity, "503 secret", { valueOf: () => 503 }]) {
    thrown = { status, cause: { status } };
    const result = await handlers.generateText(input);
    assert.equal(result.error.status, undefined, `reject status ${String(status)}`);
    assert.equal(result.error.causeStatus, undefined);
  }
  thrown = { _tag: "ModelNotFoundError", name: "ClientError", reason: "provider", status: "404", cause: { name: "TypeError", status: 503 } };
  const result = await handlers.generateText(input);
  assert.equal(result.error.tag, "ModelNotFoundError");
  assert.equal(result.error.name, "ClientError");
  assert.equal(result.error.reason, "provider");
  assert.equal(result.error.causeName, "TypeError");
  assert.equal(result.error.status, 404);
  assert.equal(result.error.causeStatus, 503);
});

test("generateText keeps actionable categories and bounds a failed instructions retry", async (t) => {
  let thrown;
  let calls;
  const handlers = await generationHarness(t, async () => { calls++; throw thrown; });
  const cases = [
    ["Use /v1/responses instead of chat/completions", "responses_api_required", /\/v1\/responses/],
    ["Unsupported reasoning_effort", "reasoning_unsupported", /reasoning/i],
    ["Instructions are required", "instructions_required", /instructions/i],
    ["stream must be true", "stream_required", /stream/i],
    ["requires tools", "tools_required", /tools/i],
    ["insufficient balance", "billing_required", /billing|quota/i],
    ["rate limit exceeded", "rate_limited", /rate.limit/i],
    ["request timed out", "timeout", /timed out/i],
    ["invalid API key", "auth_failed", /authentication/i],
    ["unknown model", "not_found", /not found/i],
    ["service unavailable", "server_error", /server error/i],
    ["Unsupported parameter", "unsupported_parameter", /Unsupported parameter/],
  ];
  for (const [message, hint, detail] of cases) {
    calls = 0;
    thrown = { _tag: "AIError", reason: { _tag: "InvalidRequest", http: { status: 400 }, body: JSON.stringify({ error: { message: `${message}; private-auth-value` } }) } };
    const result = await handlers.generateText({ prompt: "probe", model: { providerID: "test", id: "model" } });
    assert.equal(result.error.hint, hint);
    assert.match(result.error.detail, detail);
    assert.equal(result.error.tag, "AIError");
    assert.equal(result.error.reason, "InvalidRequest");
    assert.equal(JSON.stringify(result).includes("private-auth-value"), false);
    assert.equal(calls, hint === "instructions_required" ? 2 : 1);
  }
});
