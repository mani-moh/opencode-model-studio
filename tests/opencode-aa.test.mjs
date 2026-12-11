import { test } from 'node:test';
import assert from 'node:assert/strict';
const load = () => import('../plugins/local-model-info/artificial-analysis.js').catch(e => e.code === 'ERR_MODULE_NOT_FOUND' ? {} : Promise.reject(e));

test('AA v2 normalization retains benchmark context, cost/task, nulls and v3 performance', async () => {
  const { normalizeAA } = await load(); assert.equal(typeof normalizeAA, 'function');
  const result = normalizeAA({ intelligence_index_version: '5.0', data: [{ id: 'aa', slug: 'a', name: 'A (high)', evaluations: { artificial_analysis_intelligence_index: 50, retired: null, aa_omniscience_index: -2 }, artificial_analysis_intelligence_index_cost: { cost_per_task: { total_cost: 0 } }, performance_v3: { mean_output_tokens_per_second: 120, mean_time_to_first_token_seconds: 1.2 }, pricing: { price_1m_input_tokens: 1 } }] });
  assert.equal(result[0].version, '5.0'); assert.equal(result[0].costPerTask, 0);
  assert.equal(result[0].speed, 120); assert.equal(result[0].evaluations.retired, null);
  assert.equal(result[0].evaluations.aa_omniscience_index, -2);
});

test('AA client uses only AA credentials, paginates, caches and redacts reflected keys', async t => {
  const { createAnalysis } = await load(); assert.equal(typeof createAnalysis, 'function');
  const original = globalThis.fetch; t.after(() => { globalThis.fetch = original; });
  let calls = 0;
  globalThis.fetch = async (url, options) => {
    calls++; assert.ok(String(url).startsWith('https://artificialanalysis.ai/api/v2/language/models/free?page='));
    assert.equal(options.headers['x-api-key'], 'fixture-aa-private-key'); assert.equal(options.redirect, 'error');
    const page = Number(new URL(url).searchParams.get('page'));
    return new Response(JSON.stringify({ tier: 'free', intelligence_index_version: '5.0', pagination: { has_more: page === 1, total_pages: 2 }, data: [{ id: 'm' + page, slug: 'm' + page, name: 'fixture-aa-private-key', evaluations: { artificial_analysis_intelligence_index: 40 } }] }), { headers: { 'x-ratelimit-remaining': '98' } });
  };
  const ctx = { integration: { connection: { active: async () => ({}), resolve: async () => ({ type: 'key', key: 'fixture-aa-private-key' }) } } };
  const client = createAnalysis(ctx);
  const first = await client.get({}); assert.equal(first.models.length, 2);
  assert.equal(first.quota.remaining, '98'); assert.ok(!JSON.stringify(first).includes('fixture-aa-private-key'));
  await client.get({}); assert.equal(calls, 2);
});

test('no AA key and failed AA calls leave a usable safe response', async t => {
  const { createAnalysis } = await load(); assert.equal(typeof createAnalysis, 'function');
  const original = globalThis.fetch; t.after(() => { globalThis.fetch = original; });
  let calls = 0; globalThis.fetch = async () => { calls++; return new Response('private detail', { status: 429, headers: { 'retry-after': '120' } }); };
  const ctx = { integration: { connection: { active: async () => undefined } } };
  assert.equal((await createAnalysis(ctx).get({})).status, 'Not connected'); assert.equal(calls, 0);
  ctx.integration.connection.active = async () => ({});
  ctx.integration.connection.resolve = async () => ({ type: 'key', key: 'aa-test' });
  const client = createAnalysis(ctx);
  const failed = await client.get({}); assert.equal(failed.status, 'Artificial Analysis HTTP 429');
  await client.get({ refresh: true }); assert.equal(calls, 1, 'cooldown survives refresh');
  assert.ok(!JSON.stringify(failed).includes('private detail'));
});

test('AA envelopes cannot reflect the key through tier, version or quota headers', async t => {
  const { createAnalysis } = await load();
  const original = globalThis.fetch; t.after(() => { globalThis.fetch = original; });
  const key = 'fixture-aa-reflected-secret';
  globalThis.fetch = async () => new Response(JSON.stringify({ tier: key, intelligence_index_version: key, data: [] }), { headers: { 'x-ratelimit-remaining': key } });
  const client = createAnalysis({ integration: { connection: { active: async () => ({}), resolve: async () => ({ type: 'key', key }) } } });
  assert.ok(!JSON.stringify(await client.get({})).includes(key));
});

test('AA server registers a dedicated key integration and separate RPCs', async () => {
  const plugin = (await import('../plugins/local-model-info/index.js')).default;
  let handler, integration;
  const ctx = {
    rpc: { register: async (_, methods) => { handler = methods; } },
    integration: { transform: async fn => fn({ update: (id, fn) => { integration = { id }; fn(integration); }, method: { update: () => {} } }), connection: { active: async () => undefined } },
  };
  const stop = await plugin.setup(ctx);
  assert.equal(integration?.name, 'Artificial Analysis');
  assert.equal(typeof handler.analysis, 'function');
  assert.equal((await handler.analysis({})).status, 'Not connected');
  assert.equal((await handler.connectAnalysis({ key: '\r\n' })).connected, false);
  stop();
});

test('AA cancellation does not supply a cancelled response to another caller', async t => {
  const { createAnalysis } = await load();
  const original = globalThis.fetch; t.after(() => { globalThis.fetch = original; });
  let started; const ready = new Promise(resolve => { started = resolve; }); let calls = 0;
  globalThis.fetch = async (_, options) => {
    if (++calls === 1) { started(); return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true })); }
    return new Response(JSON.stringify({ data: [], intelligence_index_version: 5, tier: 'free' }));
  };
  const client = createAnalysis({ integration: { connection: { active: async () => ({}), resolve: async () => ({ type: 'key', key: 'aa-test' }) } } });
  const controller = new AbortController();
  const first = client.get({}, controller.signal); await ready;
  const next = client.get({}); controller.abort();
  await assert.rejects(first, { name: 'AbortError' });
  assert.equal((await next).status, 'Loaded'); assert.equal(calls, 2);
});

test('AA key input validation and native saving never return a credential', async () => {
  const { createAnalysis, analysisIntegration } = await load(); let saved;
  const client = createAnalysis({ integration: { connect: { key: async value => { saved = value; } } } });
  await assert.rejects(client.connect('bad\r\nkey'));
  const result = await client.connect('  fixture-aa-new-key  ');
  assert.deepEqual(saved, { integrationID: analysisIntegration, key: 'fixture-aa-new-key' });
  assert.deepEqual(result, { connected: true });
});

test('simultaneous cold AA calls serialize before credential resolution and cache isolation', async t => {
  const { createAnalysis } = await load();
  const original = globalThis.fetch; t.after(() => { globalThis.fetch = original; });
  let calls = 0;
  globalThis.fetch = async () => { calls++; await new Promise(setImmediate); return new Response(JSON.stringify({ data: [], intelligence_index_version: 5 })); };
  const ctx = { integration: { connection: { active: async () => ({}), resolve: async () => ({ type: 'key', key: 'same-aa-key' }) } } };
  await Promise.all([createAnalysis(ctx)].flatMap(client => [client.get({}), client.get({})]));
  assert.equal(calls, 1, 'one pagination run for simultaneous identical calls');
});

test('new AA authentication and tier cannot inherit another request cache after failure', async t => {
  const { createAnalysis } = await load();
  const original = globalThis.fetch; t.after(() => { globalThis.fetch = original; });
  let credentials = 0;
  const client = createAnalysis({ integration: { connection: { active: async () => ({}), resolve: async () => ({ type: 'key', key: ++credentials === 1 ? 'old-key' : 'new-key' }) } } });
  globalThis.fetch = async url => {
    if (!String(url).includes('/free?')) return new Response(JSON.stringify({ data: [{ id: 'private-pro', slug: 'private-pro', name: 'Private pro' }], tier: 'pro', intelligence_index_version: 5 }));
    await new Promise(setImmediate); return new Response('', { status: 403 });
  };
  const [old, fresh] = await Promise.all([client.get({ pro: true }), client.get({ pro: false })]);
  assert.equal(old.models.length, 1); assert.equal(fresh.status, 'Artificial Analysis HTTP 403');
  assert.deepEqual(fresh.models, []); assert.deepEqual((await client.get({})).models, []);
});

test('v3 performance nulls remain unknown with consistent metric provenance', async () => {
  const { normalizeAA } = await load();
  const [model] = normalizeAA({ data: [{ id: 'x', slug: 'x', performance_v3: { mean_output_tokens_per_second: null, mean_time_to_first_token_seconds: 2 }, performance: { median_output_tokens_per_second: 90 } }] });
  assert.equal(model.speed, null); assert.equal(model.latency, 2);
  assert.equal(model.performanceSource, 'Performance v3 mean');
});
