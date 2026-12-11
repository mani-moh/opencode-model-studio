import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';

const moduleURL = new URL('../plugins/local-model-info/metadata.js', import.meta.url);
const load = () => import(moduleURL).catch(e => e.code === 'ERR_MODULE_NOT_FOUND' ? {} : Promise.reject(e));

test('provider per-token prices convert to per-million; missing and invalid sides stay unknown', async () => {
  const { normalizeModel } = await load();
  assert.equal(typeof normalizeModel, 'function', 'normalization is not implemented');
  const model = { id: 'sample', providerID: 'numes', cost: [{ input: 99, output: 100 }], limit: { context: 128000, output: 4096 } };
  const row = normalizeModel(model, { id: 'numes', name: 'Numes' }, { pricing: { prompt: '0.000002', completion: '0' } }, []);
  assert.equal(row.price.input, 2);
  assert.equal(row.price.output, 0);
  assert.equal(row.price.source, 'Provider API');
  const partial = normalizeModel(model, {}, { pricing: { prompt: '-1', completion: '' } }, []);
  assert.equal(partial.price.input, null);
  assert.equal(partial.price.output, null);
  assert.equal(normalizeModel({ ...model, cost: [] }, {}, undefined, []).price.input, null);
  assert.equal(normalizeModel(model, {}, undefined, []).price.source, 'OpenCode catalog/config');
});

test('ambiguous prices are kept as reported and metadata cannot reflect credentials', async () => {
  const { normalizeModel } = await load();
  assert.equal(typeof normalizeModel, 'function');
  const secret = 'fixture-private-key-123456';
  const row = normalizeModel({ id: 'x', providerID: 'p', settings: { apiKey: secret } }, {}, {
    pricing: { input: 4, output: 5 }, api_key: secret,
    description: 'Echo ' + secret, nested: { authorization: 'private', good: '<script>alert(1)</script>', [secret]: 'hidden' },
  }, [secret]);
  assert.equal(row.price.input, null);
  assert.equal(row.price.source, 'Provider API (units not reported)');
  const json = JSON.stringify(row);
  assert.ok(!json.includes(secret));
  assert.ok(!json.includes('authorization'));
  assert.ok(!json.includes('settings'));
  assert.match(json, /<script>/);
});

test('all credential field spellings are removed while numeric token limits remain', async () => {
  const { sanitize } = await load();
  const value = sanitize({ api_token: 'private-one', token: 'private-two', auth: 'private-three', nested: { apiToken: 'private-four', token: 42, max_tokens: 1000 } });
  assert.equal(JSON.stringify(value), '{"nested":{"token":42,"max_tokens":1000}}');
});

test('reported currency is validated and conflicts remain unknown instead of becoming USD', async () => {
  const { normalizeModel } = await load();
  const model = { id: 'x', providerID: 'p' };
  assert.equal(normalizeModel(model, {}, { billing_currency: 'EUR', pricing: { prompt: '0.000002' } }).price.currency, 'EUR');
  assert.equal(normalizeModel(model, {}, { billing_currency: 'EUR', pricing: { prompt: '0.000002', currency: 'USD' } }).price.currency, null);
  assert.equal(normalizeModel(model, {}, { pricing: { prompt: '0.000002', currency: { toString: 'broken' } } }).price.currency, null);
});

test('selection references remain stable when display identities collide with a dummy key', async () => {
  const { normalizeModel } = await load();
  const model = { id: 'x', providerID: 'dummy', variants: [{ id: 'dummy' }] };
  const normal = normalizeModel(model, {}, undefined);
  const redacted = normalizeModel(model, {}, undefined, ['dummy']);
  assert.equal(typeof normal.selectionKey, 'string');
  assert.equal(redacted.selectionKey, normal.selectionKey);
  assert.ok(!JSON.stringify(redacted).includes('dummy'));
});

test('nested billing currency is honored and participates in conflict detection', async () => {
  const { normalizeModel } = await load();
  const model = { id: 'x', providerID: 'p' };
  const remote = { pricing: { prompt: '0.000002', completion: '0.000003', billing_currency: 'EUR' } };
  const { price } = normalizeModel(model, {}, remote);
  assert.equal(price.currency, 'EUR');
  assert.equal(price.input, 2);
  assert.equal(price.output, 3);
  assert.equal(normalizeModel(model, {}, { ...remote, billing_currency: 'USD' }).price.currency, null);
  assert.equal(normalizeModel(model, {}, { pricing: { ...remote.pricing, currency: 'USD' } }).price.currency, null);
});

test('TokenHarbor explicitly priced per-million fields retain zero and cache pricing', async () => {
  const { normalizeModel } = await load();
  const row = normalizeModel({ id: 'x', providerID: 'tokenharbor' }, {}, {
    pricing: { input_usd_per_1m: 0, output_usd_per_1m: 15, cache_read_usd_per_1m: 0.3 },
  });
  assert.equal(row.price.input, 0);
  assert.equal(row.price.output, 15);
  assert.equal(row.price.currency, 'USD');
  assert.equal(row.metadata.pricing.cache_read_usd_per_1m, 0.3);
});

test('endpoint reads retain quota headers, reject redirects, errors and oversized responses', async t => {
  const { fetchMetadata } = await load();
  assert.equal(typeof fetchMetadata, 'function');
  const server = createServer((req, res) => {
    if (req.url === '/ok/models') { res.setHeader('x-ratelimit-remaining', '23'); res.end(JSON.stringify({ data: [{ id: 'm', context_length: 4000 }], quota: { remaining: 42 } })); }
    else if (req.url === '/redirect/models') { res.writeHead(302, { location: '/ok/models' }); res.end(); }
    else if (req.url === '/large/models') { res.end(' '.repeat(8 * 1024 * 1024 + 1)); }
    else { res.writeHead(401); res.end('do not return this private response'); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const ok = await fetchMetadata({ baseURL: base + '/ok' });
  assert.equal(ok.models[0].id, 'm');
  assert.equal(ok.headers['x-ratelimit-remaining'], '23');
  assert.equal(ok.extra.quota.remaining, 42);
  for (const path of ['/redirect', '/large', '/error']) {
    await assert.rejects(fetchMetadata({ baseURL: base + path }));
  }
});

test('catalog keeps models after metadata failure and invalidates cached metadata when credentials change', async t => {
  const plugin = await import('../plugins/local-model-info/index.js').catch(e => e.code === 'ERR_MODULE_NOT_FOUND' ? {} : Promise.reject(e));
  assert.equal(typeof plugin.default?.setup, 'function', 'catalog RPC is not implemented');
  let key = 'fixture-key-one-12345', reads = 0, fail = false, methods;
  const server = createServer((req, res) => {
    reads++;
    if (fail) { res.writeHead(503); res.end(); return; }
    res.end(JSON.stringify({ data: [{ id: 'x', description: req.headers.authorization + ' fixture-second-model-secret-54321', pricing: { prompt: '0', completion: '0.000003' } }] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const ctx = {
    location: { directory: 'fixture' },
    provider: { list: async () => ({ data: [{ id: 'p', package: '@opencode/ai/providers/openai-compatible', settings: { baseURL: `http://127.0.0.1:${server.address().port}` } }] }) },
    model: { list: async () => ({ data: [{ id: 'x', providerID: 'p', settings: {} }, { id: 'second', providerID: 'p', settings: { apiKey: 'fixture-second-model-secret-54321' } }] }) },
    integration: { connection: { active: async () => ({ id: key, type: 'credential' }), resolve: async () => ({ type: 'key', key }) } },
    rpc: { register: async (_contract, implementation) => { methods = implementation; } },
  };
  const cleanup = await plugin.default.setup(ctx);
  t.after(() => cleanup?.());
  assert.equal((await methods.catalog({ catalogOnly: true }, {})).models.length, 2);
  assert.equal(reads, 0);
  const first = await methods.catalog({}, {});
  assert.equal(first.models[0].price.output, 3);
  assert.ok(!JSON.stringify(first).includes(key));
  assert.ok(!JSON.stringify(first).includes('fixture-second-model-secret-54321'));
  await methods.catalog({}, {});
  assert.equal(reads, 1);
  key = 'fixture-key-two-98765';
  await methods.catalog({}, {});
  assert.equal(reads, 2);
  fail = true;
  const failed = await methods.catalog({ refresh: true }, {});
  assert.equal(failed.models.length, 2);
  assert.match(failed.providers[0].status, /503/);
});

test('catalog-only reads bypass slow metadata requests and every model key is redacted', async t => {
  const { default: plugin } = await import('../plugins/local-model-info/index.js');
  let handler, finishFetch, enteredFetch;
  const entered = new Promise(r => { enteredFetch = r; });
  const fetchResult = new Promise(r => { finishFetch = r; });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { enteredFetch(); await fetchResult; return new Response(JSON.stringify({ data: [{ id: 'a', description: 'fixture-second-secret-key-12345' }] })); };
  t.after(() => { globalThis.fetch = originalFetch; });
  const ctx = {
    model: { list: async () => ({ data: [{ id: 'a', providerID: 'p', settings: {} }, { id: 'b', providerID: 'p', settings: { apiKey: 'fixture-second-secret-key-12345' } }] }) },
    provider: { list: async () => ({ data: [{ id: 'p', package: '@opencode/ai/providers/openai-compatible', settings: { baseURL: 'https://configured.invalid/v1' } }] }) },
    integration: { connection: { active: async () => undefined } }, rpc: { register: async (_, h) => { handler = h; } },
  };
  const cleanup = await plugin.setup(ctx); t.after(cleanup);
  const remote = handler.catalog({}, {});
  await entered;
  let immediate = false;
  const local = handler.catalog({ catalogOnly: true }, {}).then(result => { immediate = true; return result; });
  await new Promise(setImmediate);
  const bypassed = immediate;
  finishFetch();
  const [result] = await Promise.all([remote, local]);
  assert.ok(bypassed, 'native catalog must not wait for provider HTTP work');
  assert.ok(!JSON.stringify(result).includes('fixture-second-secret-key-12345'));
});

test('RPC contract names stable methods, catalog stays credential-free, and cancellation/cleanup stop work', async t => {
  const mod = await import('../plugins/local-model-info/index.js');
  const plugin = mod.default;
  assert.equal(mod.rpc.id, 'local-model-info');
  assert.deepEqual(Object.keys(mod.rpc.methods).sort(), ['analysis', 'catalog', 'connectAnalysis', 'generateText']);
  assert.deepEqual(mod.rpc.methods.generateText.input.required, ['prompt', 'model']);
  assert.deepEqual(mod.rpc.methods.generateText.input.properties.model.required, ['providerID', 'id']);
  assert.deepEqual(mod.rpc.methods.connectAnalysis.input.required, ['key']);

  let methods;
  const ctx = {
    model: { list: async () => ({ data: [{ id: 'x', providerID: 'p', settings: { apiKey: 'fixture-secret-key-999' } }] }) },
    provider: { list: async () => ({ data: [{ id: 'p', package: '@opencode/ai/providers/openai-compatible', settings: { baseURL: 'https://configured.invalid/v1', apiKey: 'fixture-secret-key-999' } }] }) },
    integration: { connection: { active: async () => undefined } },
    rpc: { register: async (_, h) => { methods = h; } },
    experimental: { generate: { text: async () => ({ data: { text: 'OK' } }) } },
  };
  const cleanup = await plugin.setup(ctx);
  const out = await methods.catalog({ catalogOnly: true }, {});
  assert.ok(Array.isArray(out.models) && Array.isArray(out.providers));
  assert.equal(typeof out.updatedAt, 'string');
  assert.ok('usage' in out);
  assert.ok(!JSON.stringify(out).includes('fixture-secret-key-999'), 'catalog output must not contain credentials');

  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(methods.catalog({}, { signal: aborted.signal }));
  cleanup();
  await assert.rejects(methods.catalog({}, {}), 'cleanup must stop future catalog work');
  t.after(() => cleanup());
});

test('generateText RPC runs stateless generation on the server ctx and redacts raw errors', async t => {
  const { default: plugin } = await import('../plugins/local-model-info/index.js');
  let handler, seen;
  const model = { providerID: 'freegg', id: 'gpt-6.1-sol' };
  const ctx = {
    model: { list: async () => ({ data: [] }) },
    provider: { list: async () => ({ data: [] }) },
    integration: { connection: { active: async () => undefined } },
    rpc: { register: async (_, h) => { handler = h; } },
    experimental: { generate: { text: async (input, options) => { seen = { input, options }; return { data: { text: 'OK' } }; } } },
  };
  const cleanup = await plugin.setup(ctx); t.after(cleanup);
  const controller = new AbortController();
  const ok = await handler.generateText({ prompt: 'Reply OK', model }, { signal: controller.signal });
  assert.deepEqual(ok, { ok: true, text: 'OK' });
  assert.deepEqual(seen.input, { prompt: 'Reply OK', model });
  assert.ok(seen.options.signal instanceof AbortSignal);
  ctx.experimental.generate.text = async () => { throw Object.assign(new Error('credential-sentinel'), { _tag: 'ModelNotFoundError', cause: Object.assign(new Error('downstream'), { status: 503 }) }); };
  const failed = await handler.generateText({ prompt: 'Reply OK', model }, {});
  assert.equal(failed.ok, false);
  assert.equal(failed.error.tag, 'ModelNotFoundError');
  assert.equal(failed.error.causeStatus, 503);
  assert.ok(!JSON.stringify(failed).includes('credential-sentinel'));
});
