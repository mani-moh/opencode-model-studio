import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as discovery from '../plugins/local-model-info/dist/server/discovery.js';
import { StudioStore, parseOptions } from '../plugins/local-model-info/dist/server/storage.js';
import { createProviderService } from '../plugins/local-model-info/dist/server/provider-service.js';

const CHAT = '@opencode/ai/providers/openai-compatible';
const RESPONSES = `${CHAT}/responses`;
const ref = (id) => JSON.stringify(['example', id]);
function storage() {
  const values = new Map();
  return { async get(key) { return structuredClone(values.get(key)); }, async set(key, value) { values.set(key, structuredClone(value)); } };
}

test('endpoint discovery requires explicit unambiguous metadata, never model names or URLs', () => {
  assert.equal(typeof discovery.detectEndpoint, 'function');
  for (const [metadata, expected] of [
    [{ supported_endpoints: ['/v1/responses'] }, 'responses'],
    [{ supported_endpoint_types: ['responses'] }, 'responses'],
    [{ supported_endpoint_types: ['openai'] }, 'chat-completions'],
    [{ supported_endpoint_types: ['openai', 'openai-response'] }, undefined],
    [{ supported_endpoint_types: ['openai-response', 'anthropic'] }, undefined],
    [{ supported_endpoints: ['/v1/responses', '/v1/messages'] }, undefined],
    [{ api_type: 'chat_completions' }, 'chat-completions'],
    [{ endpoint: '/v1/chat/completions' }, 'chat-completions'],
    [{ supported_endpoints: ['/v1/responses', '/v1/chat/completions'] }, undefined],
    [{ api_type: 'responses', endpoint: '/v1/chat/completions' }, undefined],
    [{ id: 'gpt-responses-only', name: 'Responses Model' }, undefined],
    [{ endpoint: 'https://untrusted.example/responses' }, undefined],
    [{ supported_endpoints: { responses: true } }, undefined],
    [{ supported_endpoints: ['https://untrusted.example/responses'] }, undefined],
    [{ api_type: '@untrusted/package' }, undefined],
    [null, undefined],
  ]) assert.equal(discovery.detectEndpoint(metadata), expected, JSON.stringify(metadata));
});

test('endpoint preferences survive restart, serialize concurrent edits and reject failed persistence', async () => {
  const backend = storage();
  const store = new StudioStore(backend, parseOptions({}));
  assert.equal(typeof store.setModelEndpoint, 'function');
  await Promise.all([store.setModelEndpoint(ref('first'), 'responses'), store.setModelEndpoint(ref('second'), 'chat-completions')]);
  const restored = new StudioStore(backend, parseOptions({}));
  assert.deepEqual(await restored.getModelEndpoints(), { [ref('first')]: 'responses', [ref('second')]: 'chat-completions' });
  await restored.setModelEndpoint(ref('first'), 'auto');
  assert.equal((await restored.getModelEndpoints())[ref('first')], undefined);
  const failing = new StudioStore({ async get() {}, async set() { throw new Error('disk unavailable'); } }, parseOptions({}));
  await assert.rejects(() => failing.setModelEndpoint(ref('first'), 'responses'), /disk unavailable/);
  assert.deepEqual(await failing.getModelEndpoints(), {});
});

test('normal discovery carries endpoint evidence without adding any probe requests or forwarding provider keys to the catalog', async (t) => {
  const previousFetch = globalThis.fetch;
  const previousCache = process.env.XDG_CACHE_HOME;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-endpoint-discovery-'));
  process.env.XDG_CACHE_HOME = tmp;
  const requests = [];
  t.after(() => {
    globalThis.fetch = previousFetch;
    if (previousCache === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = previousCache;
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  globalThis.fetch = async (url, init) => {
    requests.push({ url: String(url), init });
    assert.equal(init.method ?? 'GET', 'GET', 'discovery must never generate content');
    if (String(url) === 'https://fixture.invalid/v1/models') return Response.json({ data: [
      { id: 'first', supported_endpoints: ['/v1/responses'] },
      { id: 'second', supported_endpoint_types: ['openai', 'openai-response'] },
    ] });
    assert.equal(String(url), 'https://models.dev/api.json');
    assert.equal(JSON.stringify(init).includes('provider-secret'), false);
    return Response.json({});
  };
  const output = await discovery.discoverAndEnrich('https://fixture.invalid/v1', { apiKey: 'provider-secret' });
  assert.deepEqual(output.nativeModels.map(model => [model.id, model.endpoint]), [['first', 'responses'], ['second', undefined]]);
  assert.equal(requests.length, 2, 'only existing model discovery and metadata catalog requests');
});

function hostHarness(options = {}) {
  const provider = { id: 'example', package: CHAT, settings: { baseURL: 'https://example.invalid/v1', apiKey: 'local-secret' } };
  const source = [
    { id: 'first', providerID: 'example', settings: { baseURL: provider.settings.baseURL, apiKey: 'local-secret' }, headers: { 'X-Custom': 'keep' }, body: { store: false }, variants: [{ id: 'high' }] },
    { id: 'second', providerID: 'example', package: RESPONSES, settings: { apiKey: 'local-secret' } },
  ];
  let models = structuredClone(source);
  let service;
  const providerRecord = { provider, models: new Map([['second', { package: RESPONSES }]]) };
  const host = {
    provider: { transform: async () => {}, async list() { return { data: [provider] }; } },
    model: {
      transform: async () => {},
      async list() { return { data: models }; },
      async reload() {
        models = structuredClone(source);
        service.transformModels({
          list: () => models,
          update: (_pid, id, update) => update(models.find(m => m.id === id)),
          provider: { list: () => [providerRecord], get: () => providerRecord },
        });
      },
    },
  };
  const store = new StudioStore(storage(), parseOptions({}));
  service = createProviderService(host, parseOptions(options), store);
  return { host, service, source, provider, models: () => models };
}

test('endpoint switching changes one model, restores configured/default protocols and makes no HTTP requests', async (t) => {
  const h = hostHarness();
  t.after(() => h.service.dispose());
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('endpoint preference must make zero HTTP requests'); };
  t.after(() => { globalThis.fetch = originalFetch; });
  assert.equal(typeof h.service.setModelEndpoint, 'function');
  const original = structuredClone(h.models()[0]);
  assert.equal((await h.service.setModelEndpoint({ providerID: 'example', modelID: 'first', mode: 'responses' })).ok, true);
  assert.equal(h.models()[0].package, RESPONSES);
  const { package: _selectedPackage, ...remaining } = h.models()[0];
  assert.deepEqual({ ...remaining, variants: original.variants }, original);
  assert.equal(h.models()[1].package, RESPONSES);
  const catalog = await h.service.getCatalog({ catalogOnly: true });
  assert.equal(catalog.models[0].endpoint.mode, 'responses');
  assert.equal(catalog.models[0].endpoint.effective, 'responses');
  assert.equal(JSON.stringify(catalog).includes('local-secret'), false);
  await h.service.setModelEndpoint({ providerID: 'example', modelID: 'second', mode: 'provider-default' });
  assert.equal(h.models()[1].package, CHAT);
  await h.service.setModelEndpoint({ providerID: 'example', modelID: 'second', mode: 'auto' });
  assert.equal(h.models()[1].package, RESPONSES);
  await h.service.setModelEndpoint({ providerID: 'example', modelID: 'first', mode: 'auto' });
  assert.equal(h.models()[0].package, undefined);
  for (const input of [
    { providerID: 'example', modelID: 'missing', mode: 'responses' },
    { providerID: 'example', modelID: 'first', mode: 'https://evil.example' },
    { providerID: '__proto__', modelID: 'first', mode: 'responses' },
  ]) assert.equal((await h.service.setModelEndpoint(input)).ok, false);
  h.provider.package = '@opencode/ai/providers/anthropic';
  assert.equal((await h.service.setModelEndpoint({ providerID: 'example', modelID: 'first', mode: 'responses' })).ok, false);
});

test('automatic endpoint hints use matching cached discovery only and preserve explicit model configuration', async (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('cached endpoint detection must make no requests'); };
  t.after(() => { globalThis.fetch = originalFetch; });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-endpoints-'));
  const previousCache = process.env.XDG_CACHE_HOME;
  t.after(() => {
    if (previousCache === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = previousCache;
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  process.env.XDG_CACHE_HOME = tmp;
  const folder = path.join(tmp, 'opencode-model-studio');
  fs.mkdirSync(folder);
  for (const [baseURL, incomingPackage] of [
    ['https://example.invalid/v1', undefined],
    ['https://old-provider.invalid/v1', undefined],
    ['https://example.invalid/v1', RESPONSES],
  ]) {
    fs.writeFileSync(path.join(folder, 'provider-inventory.json'), JSON.stringify({ example: {
      source: JSON.stringify([baseURL, CHAT, 'example']), baseURL,
      models: [{ id: 'first', endpoint: incomingPackage ? 'chat-completions' : 'responses' }, { id: 'second', endpoint: 'chat-completions' }],
    } }));
    const h = hostHarness({ providers: { example: { discover: true } } });
    t.after(() => h.service.dispose());
    if (incomingPackage) h.source[0].package = incomingPackage;
    await h.host.model.reload();
    const expected = incomingPackage ?? (baseURL === 'https://example.invalid/v1' ? RESPONSES : undefined);
    assert.equal(h.models()[0].package, expected, 'stale endpoint hints cannot affect a new provider origin');
    assert.equal(h.models()[1].package, RESPONSES, 'automatic mode preserves explicitly configured model package');
    const catalog = await h.service.getCatalog({ catalogOnly: true });
    assert.equal(catalog.models.find(m => m.id === 'second').endpoint.source, 'configured');
    await h.service.dispose();
  }
});
