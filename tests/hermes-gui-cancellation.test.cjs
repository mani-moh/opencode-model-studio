const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createHermesHarness, flush, plain } = require('./hermes-gui-harness.cjs');
const { button, click, until } = require('./model-studio-harness.cjs');

const ref = '["p","x"]';
const prior = { ref, providerID: 'p', modelID: 'x', label: 'Previous evidence', probability: .9, mismatch: 'match',
  decision: 'match', matches: [], free: false, source: 'manual', attempts: 1, checkedAt: 1000 };
const abortError = () => Object.assign(new Error('Synthetic cancellation'), { name: 'AbortError' });

async function fixture(t, options = {}) {
  const h = await createHermesHarness(options);
  t.after(() => h.dispose());
  h.saved.set('local-model-info:ccfp-dataset:v1', JSON.stringify({ fetchedAt: Date.now(), dataset: h.exports.BUNDLED_CCFP_DATASET }));
  const studio = h.exports.createHermesStudio(h.ctx);
  await until(() => studio.current()?.screen.composer.model());
  const target = studio.current(), store = studio.store(target);
  await store.loadVerifications();
  return { h, studio, target, store, model: { ...h.data.models[0], variant: 'high' } };
}

test('a manual check binds every probe and saved evidence to its captured route', async t => {
  const provenance = { host: 'hermes', route: 'a'.repeat(64), endpoint: 'responses' };
  const { h, store, model } = await fixture(t, { rpc: {
    verificationBegin: async () => ({ ok: true, provenance }),
    generateText: async () => ({ ok: true, text: 'Synthetic fixture response' }),
  } });
  h.records[ref] = { ...prior, provenance: { ...provenance, route: 'b'.repeat(64) } };
  await store.loadVerifications();
  const result = await store.verifyModel(model, 'manual', 'ccfp');
  const begin = h.calls.find(call => call.params?.method === 'verificationBegin');
  assert.ok(begin, 'Capture the route before a check starts');
  assert.deepEqual(begin.params.input.model, { providerID: 'p', id: 'x', variant: 'high' });
  const probes = h.calls.filter(call => call.params?.method === 'generateText');
  assert.ok(probes.length > 1);
  for (const call of probes) {
    assert.deepEqual(call.params.verification, { model: { providerID: 'p', id: 'x', variant: 'high' }, route: provenance.route });
    assert.deepEqual(call.params.input.model, { providerID: 'p', id: 'x', variant: 'high' });
  }
  assert.deepEqual(plain(result.provenance), provenance);
  assert.equal(result.label, null, 'Do not merge a previous route\'s successful detector evidence');
  assert.deepEqual(h.calls.find(call => call.params?.method === 'verificationSave').params.input.entry.provenance, provenance);
});

test('a refused verification save never paints a local model badge', async t => {
  const { store, model } = await fixture(t, { rpc: {
    verificationBegin: async () => ({ ok: true, provenance: { host: 'hermes', route: 'a'.repeat(64), endpoint: 'responses' } }),
    generateText: async () => ({ ok: true, text: 'Synthetic fixture response' }),
    verificationSave: async () => ({ ok: false, code: 'stale_route', message: 'The model route changed.' }),
  } });
  await assert.rejects(store.verifyModel(model, 'manual', 'ccfp'), /route changed/);
  assert.equal(store.verifications[ref], undefined);
});

test('canceling route capture stops a manual check before any probes', async t => {
  let finish;
  const { h, target, store, model } = await fixture(t, { rpc: {
    verificationBegin: () => new Promise(resolve => { finish = resolve; }),
  } });
  const pending = store.verifyModel(model, 'manual', 'ccfp');
  const outcome = pending.then(value => ({ value }), error => ({ error }));
  await until(() => finish);
  target.cancelChecks();
  assert.equal((await outcome).value, null);
  assert.equal(h.calls.filter(call => ['generateText', 'verificationSave'].includes(call.params?.method)).length, 0);
  finish({ ok: true, provenance: { host: 'hermes', route: 'a'.repeat(64) } });
});

for (const method of ['ccfp', 'both', 'style']) {
  test(`canceling ${method} keeps the captured signal, stops probes and preserves previous evidence`, async t => {
    let completed = false;
    const { h, target, store, model } = await fixture(t, {
      rpc: { generateText: () => completed ? { ok: true, text: 'Synthetic fixture response' } : new Promise(() => {}) },
    });
    h.records[ref] = prior;
    await store.loadVerifications();
    const nativeClient = target.session.server.client;
    const getSignal = Object.getOwnPropertyDescriptor(nativeClient, 'studioSignal').get;
    const original = getSignal.call(nativeClient);
    let reads = 0;
    Object.defineProperty(nativeClient, 'studioSignal', { get() { reads++; return getSignal.call(nativeClient); } });
    const pending = store.verifyModel(model, 'pill', method);
    await until(() => h.calls.some(call => call.params?.method === 'generateText'));
    const started = h.calls.filter(call => call.params?.method === 'generateText').length;
    completed = true;
    target.cancelChecks();
    assert.equal(original.aborted, true);
    assert.equal(getSignal.call(nativeClient).aborted, false, 'Host renews the signal for the next check');
    assert.equal(await pending, null);
    assert.equal(reads, 1, 'One verifyModel invocation must capture the native signal exactly once');
    assert.equal(h.calls.filter(call => call.params?.method === 'generateText').length, started, 'Cancellation must not start the remaining probes');
    assert.equal(h.calls.filter(call => call.params?.method === 'verificationSave').length, 0);
    assert.deepEqual(plain(store.verifications[ref]), prior);
    assert.equal(store.activeChecks[ref], undefined);
    assert.equal(h.timers.size, 0, 'Detector deadlines must be cleared');
  });
}

test('canceling Dubias during its detector download aborts that request without changing history', async t => {
  let download;
  const { h, target, store, model } = await fixture(t, { fetch: (_url, init) => new Promise((_resolve, reject) => {
    download = { signal: init.signal, reject };
    init.signal.addEventListener('abort', () => reject(abortError()), { once: true });
  }) });
  const pending = store.verifyModel(model, 'manual', 'dubias');
  const outcome = pending.catch(error => error);
  await until(() => download);
  target.cancelChecks();
  const stopped = download.signal.aborted;
  if (!stopped) download.reject(abortError());
  assert.equal(await outcome, null);
  assert.equal(stopped, true, 'The detector fetch must share the check cancellation signal');
  assert.equal(h.calls.filter(call => ['generateText', 'verificationSave'].includes(call.params?.method)).length, 0);
  assert.equal(store.verifications[ref], undefined);
  assert.equal(store.activeChecks[ref], undefined);
  assert.equal(h.timers.size, 0);
});

test('canceling the Dubias stage of both discards the completed CCFP stage without a partial save', async t => {
  let download;
  const { h, target, store, model } = await fixture(t, {
    rpc: { generateText: async () => ({ ok: true, text: 'Synthetic fixture response' }) },
    fetch: (_url, init) => new Promise((_resolve, reject) => {
      download = { signal: init.signal, reject };
      init.signal.addEventListener('abort', () => reject(abortError()), { once: true });
    }),
  });
  h.records[ref] = prior;
  await store.loadVerifications();
  const pending = store.verifyModel(model, 'manual', 'both');
  await until(() => download);
  target.cancelChecks();
  if (!download.signal.aborted) download.reject(abortError());
  assert.equal(await pending, null);
  assert.deepEqual(plain(store.verifications[ref]), prior);
  assert.equal(h.calls.filter(call => call.params?.method === 'verificationSave').length, 0);
  assert.equal(store.activeChecks[ref], undefined);
});

test('canceling retry backoff clears its timer and does not retry the model', async t => {
  const deadlines = new Map();
  let tick = 0;
  const { h, target, store, model } = await fixture(t, {
    setTimeout(fn, ms) { const id = ++tick; deadlines.set(id, { fn, ms }); return id; },
    clearTimeout(id) { deadlines.delete(id); },
    rpc: { generateText: async () => ({ ok: false, error: { status: 503 } }) },
  });
  const pending = store.verifyModel(model, 'manual', 'style');
  await until(() => [...deadlines.values()].some(timer => timer.ms === 1200));
  const started = h.calls.filter(call => call.params?.method === 'generateText').length;
  target.cancelChecks();
  let result;
  void pending.then(value => { result = { value }; });
  await until(() => result, 'Cancellation must settle backoff without advancing the clock');
  assert.equal(result.value, null);
  assert.equal(deadlines.size, 0, 'Cancellation must clear the backoff and detector deadline without waiting for time to pass');
  assert.equal(h.calls.filter(call => call.params?.method === 'generateText').length, started);
  assert.equal(h.calls.filter(call => call.params?.method === 'verificationSave').length, 0);
  assert.equal(store.activeChecks[ref], undefined);
  assert.equal(h.timers.size, 0);
});

test('already aborted checks and style enrollment do no work and return null', async t => {
  const { h, target, store, model } = await fixture(t, { rpc: { generateText: async () => ({ ok: true, text: 'Synthetic fixture response' }) } });
  const controller = new AbortController();
  controller.abort();
  Object.defineProperty(target.session.server.client, 'studioSignal', { get: () => controller.signal });
  for (const method of ['ccfp', 'both', 'style', 'dubias']) assert.equal(await store.verifyModel(model, 'manual', method), null);
  const style = { vector: Array(256).fill(.1), probesAnswered: 6, signals: {} };
  assert.equal(await store.enrollStyleReference(model, style), null);
  assert.equal(await store.enrollStyleReference(model), null);
  assert.equal(h.calls.filter(call => ['generateText', 'verificationSave', 'styleBankEnroll'].includes(call.params?.method)).length, 0);
});

test('canceled style enrollment returns null without retrying the check or saving a template', async t => {
  let completed = false;
  const { h, target, store, model } = await fixture(t, {
    rpc: { generateText: () => completed ? { ok: true, text: 'Synthetic fixture response' } : new Promise(() => {}) },
  });
  const pending = store.enrollStyleReference(model).catch(error => error);
  await until(() => h.calls.some(call => call.params?.method === 'generateText'));
  const started = h.calls.filter(call => call.params?.method === 'generateText').length;
  completed = true;
  target.cancelChecks();
  assert.equal(await pending, null);
  assert.equal(h.calls.filter(call => call.params?.method === 'generateText').length, started);
  assert.equal(h.calls.filter(call => ['verificationSave', 'styleBankEnroll'].includes(call.params?.method)).length, 0);
});

test('canceling enrollment while its save is pending ignores the late template and keeps the style bank unchanged', async t => {
  let finish;
  const { h, target, store, model } = await fixture(t, {
    rpc: { styleBankEnroll: () => new Promise(resolve => { finish = resolve; }) },
  });
  const previousBank = plain(store.styleBank());
  const style = { vector: Array(256).fill(.1), probesAnswered: 6, signals: {} };
  const pending = store.enrollStyleReference(model, style).catch(error => error);
  await until(() => finish);
  target.cancelChecks();
  finish({ bank: [{ id: 'late-template' }], template: { id: 'late-template' } });
  assert.equal(await pending, null);
  assert.deepEqual(plain(store.styleBank()), previousBank);
  assert.equal(h.calls.filter(call => call.params?.method === 'generateText').length, 0);
  const request = h.calls.find(call => call.params?.method === 'styleBankEnroll');
  assert.ok(h.calls.some(call => call.method === 'plugin.model-studio.cancel' && call.params.request_id === request.params.request_id));
});

test('free models never start checks on catalog load even with an old enabled setting', async t => {
  const downloads = [];
  const { h, store, model } = await fixture(t, {
    rpc: { settingsGet: async () => ({ autoVerifyFree: true }) },
    fetch: (_url, init) => new Promise((_resolve, reject) => {
      downloads.push(init.signal);
      init.signal.addEventListener('abort', () => reject(abortError()), { once: true });
    }),
  });
  h.data.models = [model, { ...model, id: 'y' }].map(item => ({ ...item, price: { input: 0, output: 0, source: 'Provider API', currency: 'USD' } }));
  await store.loadCatalog();
  await store.loadCatalog(true);
  await flush();
  assert.equal(downloads.length, 0);
  assert.equal(h.calls.filter(call => call.params?.method === 'generateText').length, 0);
  assert.equal(h.calls.filter(call => call.params?.method === 'verificationSave').length, 0);
  h.handlers.generateText = async () => ({ ok: true, text: 'Synthetic fixture response' });
  const retry = await store.verifyModel(model, 'manual', 'ccfp');
  assert.ok(retry?.ccfp, 'An explicit check after cancellation may use the renewed host signal');
  assert.equal(h.calls.filter(call => call.params?.method === 'verificationSave').length, 1);
});

test('a genuine detector failure retains the completed CCFP result and saves the combined record once', async t => {
  const { h, store, model } = await fixture(t, {
    fetch: async () => new Response('', { status: 404 }),
    rpc: { generateText: async () => ({ ok: true, text: 'Synthetic fixture response' }) },
  });
  const result = await store.verifyModel(model, 'manual', 'both');
  assert.equal(result.decision, 'failed');
  assert.equal(result.errorStage, 'detector');
  assert.equal(result.ccfp.probesAnswered, 8);
  assert.equal(h.calls.filter(call => call.params?.method === 'verificationSave').length, 1);
  assert.equal(store.activeChecks[ref], undefined);
  assert.equal(h.timers.size, 0);
});

test('disposing a store cancels manual checks and rejects later checks without restarting generation', async t => {
  let completed = false;
  const { h, store, model } = await fixture(t, {
    rpc: { generateText: () => completed ? { ok: true, text: 'Synthetic fixture response' } : new Promise(() => {}) },
  });
  let result;
  void store.verifyModel(model, 'manual', 'style').then(value => { result = { value }; });
  await until(() => h.calls.some(call => call.params?.method === 'generateText'));
  h.data.models = [model, { ...model, id: 'y' }].map(item => ({ ...item, price: { input: 0, output: 0, source: 'Provider API', currency: 'USD' } }));
  await store.loadCatalog();
  const started = h.calls.filter(call => call.params?.method === 'generateText').length;
  completed = true;
  store.dispose();
  await until(() => result, 'Store disposal must settle active verification');
  assert.equal(result.value, null);
  assert.equal(await store.verifyModel(model, 'manual', 'ccfp'), null);
  await flush();
  assert.equal(h.calls.filter(call => call.params?.method === 'generateText').length, started);
  assert.equal(h.calls.filter(call => call.params?.method === 'verificationSave').length, 0);
  assert.equal(h.timers.size, 0);
});

for (const buttonName of ['CCFP', 'Run both']) {
  test(`popover ${buttonName} uses the selected effort even when the catalog model already exists`, async t => {
    const h = await createHermesHarness({ rpc: { generateText: () => new Promise(() => {}) } });
    t.after(() => h.dispose());
    h.saved.set('local-model-info:ccfp-dataset:v1', JSON.stringify({ fetchedAt: Date.now(), dataset: h.exports.BUNDLED_CCFP_DATASET }));
    h.exports.default.register(h.ctx);
    h.mount('titleBar.right', 'studio');
    await until(() => h.calls.some(call => call.method === 'model.options'));
    await flush();
    const composer = h.mount('composer.top', 'studio');
    await click(button(composer.node, 'Check model'));
    await until(() => h.calls.some(call => call.params?.method === 'catalog'));
    await flush();
    await click(button(composer.node, buttonName));
    await until(() => h.calls.some(call => call.params?.method === 'generateText'));
    const probes = h.calls.filter(call => call.params?.method === 'generateText');
    assert.ok(probes.length > 0);
    for (const probe of probes) assert.equal(probe.params.input.model.variant, 'high');
    await click(button(composer.node, 'Cancel check'));
    await until(() => !composer.node.textContent.includes('Cancel check'));
    assert.equal(h.calls.filter(call => call.params?.method === 'verificationSave').length, 0);
  });
}
