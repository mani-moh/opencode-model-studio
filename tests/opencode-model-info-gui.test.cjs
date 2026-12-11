const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { createHash, webcrypto } = require('node:crypto');
const { gzipSync } = require('node:zlib');
const { createStudioHarness, elements, hasClass, byLabel, button, field, fire, click, input, until } = require('./model-studio-harness.cjs');

class Element {
  constructor(tag) { this.tag = tag; this.children = []; this.style = {}; this.attributes = {}; this.value = ''; this.textContent = ''; }
  append(...children) { for (const child of children) { if (child instanceof Element) child.parentElement = this; } this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  setAttribute(k, v) { this.attributes[k] = v; }
  addEventListener(k, fn) { this['on' + k] = fn; }
  focus() {}
}
function nodes(root) { return root instanceof Element ? [root, ...root.children.flatMap(nodes)] : []; }
function text(root) { return nodes(root).map(node => String(node.textContent)).join(' '); }
// Legacy detector/picker checks keep their imperative fixture; current Studio tests use real Solid below.
function harness(options = {}) {
  const file = path.join(__dirname, '../plugins/local-model-info/picker.cjs');
  assert.ok(fs.existsSync(file), 'GUI picker is not implemented');
  let root, current, rpcInput, pending, owner = null, chosen = { providerID: 'p', modelID: 'x', variant: 'high' };
  const commands = [], pills = [], cleanups = [], selections = [], generations = [];
  const screen = { composer: {
    model: () => chosen,
    setModel: model => { selections.push(model); chosen = { ...chosen, ...model }; return true; },
    setVariant: variant => { chosen.variant = variant; return true; },
  } };
  const selectionKey = createHash('sha256').update(JSON.stringify(['p', 'x', ['none', 'high']])).digest('hex');
  const row = { selectionKey, id: 'x', name: '<script>model</script>', providerID: 'p', provider: 'Provider', price: { input: 0, output: 2, currency: 'USD', source: 'Provider API' }, limit: { context: 4000, output: null }, variants: ['none', 'high'], metadata: { description: '<script>unsafe</script>' } };
  const data = { models: [row], providers: [{ id: 'p', status: 'Provider API loaded', limits: null }], updatedAt: '2026-12-08T00:00:00.000Z', usage: null };
  const client = {
    session: { prompt: () => assert.fail('Model checks must not mutate conversation history') },
    model: { list: async () => ({ data: [{ id: 'x', providerID: 'p', variants: [{ id: 'none' }, { id: 'high' }] }] }) },
    rpc: () => ({ catalog: async (input, options) => { rpcInput = { input, options }; return pending ? pending : data; }, analysis: async () => ({ status: 'Loaded', models: options.analysisModels ?? [{ id: 'aa-x', slug: 'x', name: 'X (high)', version: '5', evaluations: { artificial_analysis_intelligence_index: 50 }, speed: 100, latency: 1, costPerTask: 2 }] }), connectAnalysis: async () => ({ connected: true }), generateText: async (input, callOptions) => { const request = { signal: callOptions.signal, headers: { 'x-opencode-directory': encodeURIComponent(callOptions.location.directory) } }; generations.push({ input, request, location: callOptions.location }); try { const result = options.generate ? await options.generate(input, request) : { text: 'numbers' }; return { ok: true, text: result?.text }; } catch (error) { return { ok: false, error: { tag: error?._tag, name: error?.name, reason: error?.reason, causeName: error?.cause?.name, causeStatus: Number(error?.cause?.status ?? error?.cause?.statusCode ?? error?.cause?.response?.status) || undefined, status: Number(error?.status ?? error?.statusCode ?? error?.response?.status) || undefined } }; } } }),
  };
  current = { key: 'sidecar\ns', visit: {}, directory: 'D:\\fixture', server: { id: 'sidecar', client } };
  const component = tag => props => { assert.ok(owner, 'host components need their Solid owner after async work'); const e = new Element(tag); e.props = props; e.onClick = props.onClick; e.append(props.children); return e; };
  const ctx = {
    sessions: { current: () => current }, screen: { current: () => screen },
    add: (kind, item) => (kind === 'command' ? commands : pills).push(item),
    ui: { Dialog: component('dialog'), Button: component('button'), TextInput: component('input'), Loader: component('loader') },
    dialogs: { open: render => { owner = {}; try { root = render({ close: () => cleanups.splice(0).forEach(fn => fn()) }); } finally { owner = null; } return { close() {} }; } },
    toast: { show: () => {} },
  };
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    exports: module.exports, module, document: { createElement: tag => new Element(tag) },
    AbortController, AbortSignal, console, crypto: webcrypto, TextEncoder, TextDecoder, Response, Blob, URL, DecompressionStream,
    setTimeout: options.setTimeout ?? setTimeout, clearTimeout: options.clearTimeout ?? clearTimeout,
    fetch: options.fetch ?? (() => assert.fail('Unexpected public download')),
    localStorage: { getItem: key => harness.saved?.get(key) ?? null, setItem: (key, value) => { if (options.localStorageThrows) throw new Error('quota'); (harness.saved ??= new Map()).set(key, String(value)); }, removeItem: key => { harness.saved?.delete(key); } },
    indexedDB: options.indexedDB,
    require: id => id === '@opencode/plugin/gui' ? { Plugin: { define: x => x }, Command: 'command', ComposerPill: 'pill' }
      : id === './explorer.cjs' ? require('../plugins/local-model-info/explorer.cjs')
      : id === './dubias-detector.cjs' ? options.scorer
      : id === 'solid-js' ? {
        createComponent: (fn, props) => fn(props), onCleanup: fn => cleanups.push(fn), createSignal: value => [() => value, v => { value = v; }],
        getOwner: () => owner,
        runWithOwner: (next, fn) => { const previous = owner; owner = next; try { return fn(); } finally { owner = previous; } },
        createRoot: fn => fn(() => {}),
      }
      : id === 'solid-js/web' ? { insert: (parent, child) => parent.append(child) } : assert.fail(id),
  });
  module.exports.default.setup(ctx);
  return { commands, pills, selections, generations, data, screen, ctx, client, setChosen: model => { chosen = model; }, get chosen() { return chosen; }, get root() { return root; }, get rpcInput() { return rpcInput; }, changeSession: () => { current = { ...current, key: 'sidecar\nother', visit: {} }; }, defer: promise => { pending = promise; }, close: () => cleanups.splice(0).forEach(fn => fn()) };
}
const flush = () => new Promise(setImmediate);

function checkFixture() {
  const bytes = gzipSync(Buffer.from('detector'));
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const bundle = { schema: 'lmfpd-data-v1', detector_schema: 'shared-detector-v2', built_at: 'now', models: [{ id: 'reference', display_name: 'Reference', family: 'test', family_name: 'Test', response_count: 36 }], files: { shared_detector_gzip: { url: `/dubias/data/shared_detector.bin.${sha256}.gz`, bytes: bytes.length, sha256 } } };
  const downloads = [], scored = [];
  const scorer = {
    generateChallenges: () => [1, 2, 3].map(i => ({ prompt: `probe ${i}`, expected_count: 300 })),
    decodeDetector: () => ({ schema: 'shared-detector-v2', bank_built_at: 'now', model_ids: ['reference'], response_counts: [36] }),
    analyzeSharedOutputs: (outputs, bank) => { scored.push({ outputs, bank }); return { prediction_name: 'Reference', probability: .75, used_outputs: 3, results: [{ display_name: 'Reference' }] }; },
  };
  return { bundle, downloads, scored, scorer, fetch: async (url, init) => { downloads.push({ url: String(url), init }); return new Response(String(url).endsWith('bundle.json') ? JSON.stringify(bundle) : bytes); } };
}

function fakeIndexedDB(options = {}) {
  const stores = new Map();
  const db = {
    objectStoreNames: { contains: name => stores.has(name) },
    createObjectStore: () => ({}),
    transaction: () => {
      const tx = { onerror: null, oncomplete: null, error: null,
        objectStore: () => ({
          get: key => { const req = { result: undefined, onsuccess: null, onerror: null }; queueMicrotask(() => { req.result = stores.get(key); req.onsuccess?.({ target: req }); }); return req; },
          put: (value, key) => { const req = { result: undefined, onsuccess: null, onerror: null }; if (!options.hangPut) queueMicrotask(() => { stores.set(key, value); req.onsuccess?.({ target: req }); tx.oncomplete?.(); }); return req; },
          delete: key => { const req = { result: undefined, onsuccess: null, onerror: null }; queueMicrotask(() => { stores.delete(key); req.onsuccess?.({ target: req }); tx.oncomplete?.(); }); return req; },
        }) };
      return tx;
    },
    close() {},
  };
  return { open: () => { const req = { result: db, onsuccess: null, onerror: null, onupgradeneeded: null }; queueMicrotask(() => { req.onupgradeneeded?.({ target: req }); req.onsuccess?.({ target: req }); }); return req; }, _stores: stores };
}
const DETECTOR_LS_KEY = 'local-model-info:detector:v1';
async function waitForSaved(key) {
  for (let i = 0; i < 100; i++) {
    if (harness.saved?.has(key)) return harness.saved.get(key);
    await flush();
  }
  return harness.saved?.get(key);
}
async function waitForStore(fake) {
  for (let i = 0; i < 100; i++) {
    if (fake._stores.size === 1) return;
    await flush();
  }
}

test('generated scorer bundle runs Dubias challenge generation and number parsing', () => {
  const scorer = require('../plugins/local-model-info/dubias-detector.cjs');
  const challenges = scorer.generateChallenges(3);
  assert.equal(challenges.length, 3);
  assert.equal(new Set(challenges.map(challenge => challenge.expected_count)).size, 3);
  assert.deepEqual(scorer.parseNumbers('1, 99 356 3'), [1, 99, 3]);
});

test('check pill snapshots the selected provider/model/variant, refreshes data and scores three isolated replies', async () => {
  const f = checkFixture(), h = harness(f);
  const pill = h.pills.find(p => p.id === 'check-model');
  assert.ok(pill, 'Check model pill is missing');
  const run = pill.show({ session: h.ctx.sessions.current(), screen: h.screen }).run();
  h.setChosen({ providerID: 'other', modelID: 'changed' });
  await run;
  assert.equal(h.generations.length, 3, nodes(h.root).find(n => n.attributes.role === 'status')?.textContent);
  for (const { input, request, location } of h.generations) {
    assert.deepEqual(JSON.parse(JSON.stringify(input.model)), { providerID: 'p', id: 'x', variant: 'high' });
    assert.equal(request.headers['x-opencode-directory'], encodeURIComponent('D:\\fixture'));
    assert.equal(location.directory, 'D:\\fixture', 'generation must run in the session location, not the server base config');
  }
  assert.equal(f.scored[0].outputs.length, 3);
  assert.ok(nodes(h.root).some(n => String(n.textContent).includes('Reference')));
  assert.ok(nodes(h.root).some(n => String(n.textContent).includes('75')));
  assert.equal(f.downloads[0].init.credentials, 'omit');
  assert.equal(f.downloads[0].init.cache, 'no-cache');
  assert.equal(f.downloads[0].url, 'https://mani-moh.github.io/dubias/data/bundle.json');
  assert.equal(f.downloads[1].url, `https://mani-moh.github.io${f.bundle.files.shared_detector_gzip.url}`);
  await pill.show({ session: h.ctx.sessions.current(), screen: h.screen }).run();
  assert.equal(f.downloads.filter(d => d.url.endsWith('bundle.json')).length, 2);
  h.setChosen(undefined);
  assert.equal(pill.show({ session: h.ctx.sessions.current(), screen: h.screen }), undefined);
});

test('check model shows the five highest-probability reference matches in descending order', async () => {
  const f = checkFixture();
  f.scorer.analyzeSharedOutputs = () => ({
    prediction_name: 'Third', probability: .82, used_outputs: 3,
    results: [
      { display_name: 'Third', probability: .82 },
      { display_name: 'First', probability: .99 },
      { display_name: 'Missing probability', probability: null },
      { display_name: 'Second', probability: .91 },
      { display_name: 'Fifth', probability: .41 },
      { display_name: 'Fourth', probability: .65 },
    ],
  });
  const h = harness(f), pill = h.pills.find(p => p.id === 'check-model');
  await pill.show({ session: h.ctx.sessions.current(), screen: h.screen }).run();
  const rendered = text(h.root);
  assert.ok(rendered.includes('Top reference matches'), rendered);
  assert.ok(rendered.includes('First · 99.00%'), rendered);
  assert.ok(rendered.includes('Second · 91.00%'), rendered);
  assert.ok(rendered.includes('Third · 82.00%'), rendered);
  assert.ok(rendered.includes('Fourth · 65.00%'), rendered);
  assert.ok(rendered.includes('Fifth · 41.00%'), rendered);
  assert.ok(!rendered.includes('Missing probability'), rendered);
  assert.ok(rendered.indexOf('First · 99.00%') < rendered.indexOf('Second · 91.00%'));
  assert.ok(rendered.indexOf('Second · 91.00%') < rendered.indexOf('Third · 82.00%'));
  assert.ok(rendered.indexOf('Third · 82.00%') < rendered.indexOf('Fourth · 65.00%'));
  assert.ok(rendered.indexOf('Fourth · 65.00%') < rendered.indexOf('Fifth · 41.00%'));
});

test('bad artifact length/hash and unsupported schema stop before any paid sampling', async () => {
  for (const kind of ['length', 'hash', 'schema', 'origin']) {
    harness.saved = new Map();
    const f = checkFixture();
    if (kind === 'length') f.bundle.files.shared_detector_gzip.bytes++;
    if (kind === 'hash') {
      f.bundle.files.shared_detector_gzip.sha256 = '0'.repeat(64);
      f.bundle.files.shared_detector_gzip.url = `/data/shared_detector.bin.${'0'.repeat(64)}.gz`;
    }
    if (kind === 'schema') f.bundle.detector_schema = 'future';
    if (kind === 'origin') f.bundle.files.shared_detector_gzip.url = 'https://other.invalid/file.gz';
    const h = harness(f), pill = h.pills.find(p => p.id === 'check-model');
    assert.ok(pill, 'Check model pill is missing');
    await pill.show({ session: h.ctx.sessions.current(), screen: h.screen }).run();
    assert.equal(h.generations.length, 0);
    assert.equal(f.scored.length, 0);
    assert.ok(nodes(h.root).some(n => String(n.textContent).includes('unavailable')));
  }
});

test('unscorable and sequence-rejected replies show clear unavailable/no-match states', async () => {
  for (const decision of ['unscorable', 'not_model']) {
    const f = checkFixture();
    f.scorer.analyzeSharedOutputs = () => ({ decision, results: [], used_outputs: 0 });
    const h = harness(f), pill = h.pills.find(p => p.id === 'check-model');
    assert.ok(pill, 'Check model pill is missing');
    await pill.show({ session: h.ctx.sessions.current(), screen: h.screen }).run();
    assert.ok(nodes(h.root).some(n => String(n.textContent).includes(decision === 'not_model' ? 'No match' : 'unavailable')));
  }
});

test('model-not-found reports the model is unavailable in this location without exposing raw errors', async () => {
  const f = checkFixture();
  f.generate = async () => { const error = new Error('credential-sentinel'); error._tag = 'ModelNotFoundError'; throw error; };
  const h = harness(f), pill = h.pills.find(p => p.id === 'check-model');
  await pill.show({ session: h.ctx.sessions.current(), screen: h.screen }).run();
  const status = nodes(h.root).find(n => n.attributes.role === 'status').textContent;
  assert.match(status, /not available in this location/i);
  assert.doesNotMatch(status, /credential-sentinel/);
  assert.equal(h.generations.length, 3, 'permanent model errors must not be retried');
  assert.equal(f.scored.length, 0);
});

test('transient provider and network failures retry once and then score the original selection', async () => {
  for (const kind of ['provider', 'network', 'wrapped-network']) {
    const f = checkFixture(), attempts = new Map();
    f.generate = async input => {
      const count = (attempts.get(input.prompt) ?? 0) + 1;
      attempts.set(input.prompt, count);
      if (count === 1) {
        if (kind === 'provider') { const error = new Error('provider-sentinel'); error.status = 503; throw error; }
        if (kind === 'wrapped-network') {
          const error = new Error('Transport: network-sentinel');
          error.name = 'ClientError';
          error.reason = 'Transport';
          error.cause = new TypeError('network-sentinel');
          throw error;
        }
        throw new TypeError('network-sentinel');
      }
      return { text: '1, 2, 3' };
    };
    const h = harness(f), pill = h.pills.find(p => p.id === 'check-model');
    await pill.show({ session: h.ctx.sessions.current(), screen: h.screen }).run();
    assert.equal(h.generations.length, 6, `${kind} failure should get one retry per challenge`);
    assert.equal(f.scored.length, 1);
    assert.ok(nodes(h.root).some(n => String(n.textContent).includes('Reference')));
    assert.ok(nodes(h.root).every(n => !String(n.textContent).includes(`${kind}-sentinel`)));
  }
});

test('exhausted transient failures stop after one retry and remain unavailable', async () => {
  const f = checkFixture();
  f.generate = async () => { const error = new Error('transient-secret'); error.status = 503; throw error; };
  const h = harness(f), pill = h.pills.find(p => p.id === 'check-model');
  await pill.show({ session: h.ctx.sessions.current(), screen: h.screen }).run();
  const status = nodes(h.root).find(n => n.attributes.role === 'status').textContent;
  assert.ok(h.generations.length >= 7 && h.generations.length <= 9, `expected 7-9 attempts with sibling abort, got ${h.generations.length}`);
  assert.match(status, /selected provider or model could not complete/i);
  assert.doesNotMatch(status, /transient-secret/);
  assert.equal(f.scored.length, 0);
});

test('authentication failures do not retry or reveal provider error details', async () => {
  const f = checkFixture();
  f.generate = async () => { const error = new Error('api-key-sentinel'); error.status = 401; throw error; };
  const h = harness(f), pill = h.pills.find(p => p.id === 'check-model');
  await pill.show({ session: h.ctx.sessions.current(), screen: h.screen }).run();
  const status = nodes(h.root).find(n => n.attributes.role === 'status').textContent;
  assert.equal(h.generations.length, 3);
  assert.match(status, /authentication/i);
  assert.doesNotMatch(status, /api-key-sentinel/);
  assert.equal(f.scored.length, 0);
});

test('detector bundle and artifact transient failures retry before sampling', async () => {
  for (const stage of ['bundle', 'artifact']) {
    const f = checkFixture();
    let calls = 0;
    const realFetch = f.fetch;
    f.fetch = async (url, init) => {
      const isTarget = stage === 'bundle' ? String(url).endsWith('bundle.json') : String(url).endsWith('.gz');
      if (isTarget && ++calls <= 2) return new Response('busy', { status: 503 });
      return realFetch(url, init);
    };
    const h = harness(f), pill = h.pills.find(p => p.id === 'check-model');
    await pill.show({ session: h.ctx.sessions.current(), screen: h.screen }).run();
    assert.equal(calls, 3, `${stage} should be attempted three times`);
    assert.equal(h.generations.length, 3);
    assert.equal(f.scored.length, 1);
  }
});

test('same-route model retries twice on transient and wrapped provider failures', async () => {
  for (const kind of ['status', 'wrapped-provider']) {
    const f = checkFixture(), attempts = new Map();
    f.generate = async input => {
      const count = (attempts.get(input.prompt) ?? 0) + 1;
      attempts.set(input.prompt, count);
      if (count < 3) {
        if (kind === 'status') { const error = new Error('busy-sentinel'); error.status = 503; throw error; }
        const error = new Error('provider-transport-sentinel');
        error.name = 'ClientError'; error.reason = 'provider';
        throw error;
      }
      return { text: '1, 2, 3' };
    };
    const h = harness(f), pill = h.pills.find(p => p.id === 'check-model');
    await pill.show({ session: h.ctx.sessions.current(), screen: h.screen }).run();
    assert.equal(h.generations.length, 9, `${kind} should use three attempts per challenge`);
    assert.equal(f.scored.length, 1);
    assert.ok(h.generations.every(({ input }) => input.model.providerID === 'p' && input.model.id === 'x' && input.model.variant === 'high'), 'retries must keep the selected route');
    assert.ok(nodes(h.root).every(n => !String(n.textContent).includes('sentinel')));
  }
});

test('verified detector persists to localStorage and scores offline; corrupt cache is rejected', async () => {
  harness.saved = new Map();
  const f1 = checkFixture(), h1 = harness(f1), pill1 = h1.pills.find(p => p.id === 'check-model');
  await pill1.show({ session: h1.ctx.sessions.current(), screen: h1.screen }).run();
  assert.equal(f1.scored.length, 1);
  assert.ok(await waitForSaved(DETECTOR_LS_KEY), 'verified detector should be persisted');

  const f2 = checkFixture();
  f2.fetch = async () => { throw new TypeError('offline'); };
  const h2 = harness(f2), pill2 = h2.pills.find(p => p.id === 'check-model');
  await pill2.show({ session: h2.ctx.sessions.current(), screen: h2.screen }).run();
  assert.equal(h2.generations.length, 3, 'offline check should sample with the cached detector');
  assert.equal(f2.scored.length, 1);

  const record = JSON.parse(harness.saved.get(DETECTOR_LS_KEY));
  record.sha256 = '0'.repeat(64);
  harness.saved.set(DETECTOR_LS_KEY, JSON.stringify(record));
  const f3 = checkFixture();
  f3.fetch = async () => { throw new TypeError('offline'); };
  const h3 = harness(f3), pill3 = h3.pills.find(p => p.id === 'check-model');
  await pill3.show({ session: h3.ctx.sessions.current(), screen: h3.screen }).run();
  assert.equal(h3.generations.length, 0, 'corrupt cache must not start paid sampling');
  assert.equal(f3.scored.length, 0);
  const status = nodes(h3.root).find(n => n.attributes.role === 'status').textContent;
  assert.match(status, /detector/i);
  harness.saved = new Map();
});

test('verified detector persists to IndexedDB when available', async () => {
  harness.saved = new Map();
  const fake = fakeIndexedDB();
  const f1 = checkFixture(), h1 = harness({ ...f1, indexedDB: fake }), pill1 = h1.pills.find(p => p.id === 'check-model');
  await pill1.show({ session: h1.ctx.sessions.current(), screen: h1.screen }).run();
  assert.equal(f1.scored.length, 1);
  await waitForStore(fake);
  assert.equal(fake._stores.size, 1, 'detector should be written to IndexedDB');
  assert.ok(!harness.saved.has(DETECTOR_LS_KEY), 'localStorage fallback should stay unused');

  const f2 = checkFixture();
  f2.fetch = async () => { throw new TypeError('offline'); };
  const h2 = harness({ ...f2, indexedDB: fake }), pill2 = h2.pills.find(p => p.id === 'check-model');
  await pill2.show({ session: h2.ctx.sessions.current(), screen: h2.screen }).run();
  assert.equal(h2.generations.length, 3, 'offline check should sample with the IndexedDB detector');
  assert.equal(f2.scored.length, 1);
  harness.saved = new Map();
});

test('detector persistence failure does not block an online check', async () => {
  harness.saved = new Map();
  const f = checkFixture(), h = harness({ ...f, localStorageThrows: true }), pill = h.pills.find(p => p.id === 'check-model');
  await pill.show({ session: h.ctx.sessions.current(), screen: h.screen }).run();
  assert.equal(h.generations.length, 3);
  assert.equal(f.scored.length, 1);
  harness.saved = new Map();
});

test('hanging IndexedDB persistence does not block a verified online check', async () => {
  const fake = fakeIndexedDB({ hangPut: true });
  const f = checkFixture(), h = harness({ ...f, indexedDB: fake }), pill = h.pills.find(p => p.id === 'check-model');
  const run = pill.show({ session: h.ctx.sessions.current(), screen: h.screen }).run();
  const settled = await Promise.race([run.then(() => 'done'), new Promise(resolve => setTimeout(() => resolve('blocked'), 4000))]);
  assert.equal(settled, 'done', 'verified check must not wait on detector persistence');
  assert.equal(f.scored.length, 1);
});

test('corrupt IndexedDB detector falls back to valid localStorage copy without deleting it', async () => {
  harness.saved = new Map();
  const f1 = checkFixture(), h1 = harness(f1), pill1 = h1.pills.find(p => p.id === 'check-model');
  await pill1.show({ session: h1.ctx.sessions.current(), screen: h1.screen }).run();
  assert.ok(await waitForSaved(DETECTOR_LS_KEY));

  const fake = fakeIndexedDB();
  const f2 = checkFixture(), h2 = harness({ ...f2, indexedDB: fake }), pill2 = h2.pills.find(p => p.id === 'check-model');
  await pill2.show({ session: h2.ctx.sessions.current(), screen: h2.screen }).run();
  await waitForStore(fake);
  assert.equal(fake._stores.size, 1);

  for (const [key, value] of fake._stores) fake._stores.set(key, { ...value, sha256: '0'.repeat(64) });
  for (let attempt = 1; attempt <= 2; attempt++) {
    const f = checkFixture();
    f.fetch = async () => { throw new TypeError('offline'); };
    const h = harness({ ...f, indexedDB: fake }), pill = h.pills.find(p => p.id === 'check-model');
    await pill.show({ session: h.ctx.sessions.current(), screen: h.screen }).run();
    assert.equal(h.generations.length, 3, `offline attempt ${attempt} should sample from the surviving cache`);
    assert.equal(f.scored.length, 1);
  }
  assert.equal(fake._stores.size, 0, 'only the corrupt IndexedDB record should be deleted');
  harness.saved = new Map();
});

test('tampered cached detector metadata or bytes are rejected offline', async () => {
  harness.saved = new Map();
  const f1 = checkFixture(), h1 = harness(f1), pill1 = h1.pills.find(p => p.id === 'check-model');
  await pill1.show({ session: h1.ctx.sessions.current(), screen: h1.screen }).run();
  assert.equal(f1.scored.length, 1);
  const pristine = await waitForSaved(DETECTOR_LS_KEY);
  const tampers = [
    ['display_name', record => { record.models[0].display_name = 'Forged Model'; }],
    ['built_at', record => { record.built_at = '1999-01-01'; }],
    ['truncated data', record => { record.data = record.data.slice(0, -8); }],
  ];
  for (const [name, tamper] of tampers) {
    const record = JSON.parse(pristine);
    tamper(record);
    harness.saved.set(DETECTOR_LS_KEY, JSON.stringify(record));
    const f = checkFixture();
    f.fetch = async () => { throw new TypeError('offline'); };
    const h = harness(f), pill = h.pills.find(p => p.id === 'check-model');
    await pill.show({ session: h.ctx.sessions.current(), screen: h.screen }).run();
    assert.equal(h.generations.length, 0, `${name} tamper must not start sampling`);
    assert.equal(f.scored.length, 0);
  }
  harness.saved = new Map();
});

test('permanent model-not-found tags never retry even with transient-looking fields', async () => {
  for (const make of [
    () => Object.assign(new Error('x'), { _tag: 'ModelNotFoundError', status: 503 }),
    () => Object.assign(new Error('x'), { _tag: 'Generate.ProviderNotFoundError', name: 'ClientError', reason: 'provider' }),
  ]) {
    harness.saved = new Map();
    const f = checkFixture();
    f.generate = async () => { throw make(); };
    const h = harness(f), pill = h.pills.find(p => p.id === 'check-model');
    await pill.show({ session: h.ctx.sessions.current(), screen: h.screen }).run();
    assert.equal(h.generations.length, 3, 'permanent tag must not retry');
    assert.equal(f.scored.length, 0);
    const status = nodes(h.root).find(n => n.attributes.role === 'status').textContent;
    assert.match(status, /not available in this location/i);
  }
  harness.saved = new Map();
});

test('wrapped cause status 503 retries the same selection', async () => {
  harness.saved = new Map();
  const f = checkFixture(), attempts = new Map();
  f.generate = async input => {
    const count = (attempts.get(input.prompt) ?? 0) + 1;
    attempts.set(input.prompt, count);
    if (count < 3) {
      const error = new Error('wrapped');
      error.cause = Object.assign(new Error('downstream'), { status: 503 });
      throw error;
    }
    return { text: '1, 2, 3' };
  };
  const h = harness(f), pill = h.pills.find(p => p.id === 'check-model');
  await pill.show({ session: h.ctx.sessions.current(), screen: h.screen }).run();
  assert.equal(h.generations.length, 9);
  assert.equal(f.scored.length, 1);
  harness.saved = new Map();
});

test('deadline during retry backoff stops further attempts', async () => {
  const f = checkFixture();
  let expire;
  f.generate = async () => { const error = new Error('busy'); error.status = 503; throw error; };
  const h = harness({ ...f, setTimeout: (fn, ms) => ms === 90_000 ? (expire = fn, 1) : setTimeout(fn, ms), clearTimeout: id => { if (id !== 1) clearTimeout(id); } });
  const pill = h.pills.find(p => p.id === 'check-model');
  const run = pill.show({ session: h.ctx.sessions.current(), screen: h.screen }).run();
  while (h.generations.length < 3) await flush();
  expire();
  await run;
  const status = nodes(h.root).find(n => n.attributes.role === 'status').textContent;
  assert.match(status, /timed out/i);
  assert.equal(h.generations.length, 3, 'no retry may start after the deadline abort');
  assert.equal(f.scored.length, 0);
});

test('one 90-second deadline aborts detector loading and model generation', async () => {
  for (const stage of ['detector', 'generation']) {
    const f = checkFixture();
    let expire, observedSignal, started;
    const startedGenerating = new Promise(resolve => { started = resolve; });
    const h = harness({
      ...f,
      fetch: stage === 'detector' ? async (_url, init) => { observedSignal = init.signal; return new Promise(() => {}); } : f.fetch,
      generate: async (_input, request) => { observedSignal = request.signal; started(); return new Promise(() => {}); },
      setTimeout: (fn, ms) => { assert.equal(ms, 90_000); expire = fn; return 1; },
      clearTimeout: () => {},
    });
    const pill = h.pills.find(p => p.id === 'check-model');
    const run = pill.show({ session: h.ctx.sessions.current(), screen: h.screen }).run();
    if (stage === 'generation') await startedGenerating;
    assert.equal(typeof expire, 'function');
    expire();
    await run;
    const status = nodes(h.root).find(n => n.attributes.role === 'status').textContent;
    assert.match(status, /timed out/i);
    assert.ok(observedSignal.aborted);
    assert.equal(f.scored.length, 0);
    assert.equal(h.generations.length, stage === 'detector' ? 0 : 3);
  }
});

test('late completion after timeout cannot replace the timeout status', async () => {
  const f = checkFixture();
  let resolveGeneration, started;
  const generationStarted = new Promise(resolve => { started = resolve; });
  f.generate = async () => new Promise(resolve => { resolveGeneration = resolve; started(); });
  let expire;
  const h = harness({ ...f, setTimeout: (fn, ms) => { assert.equal(ms, 90_000); expire = fn; return 1; }, clearTimeout: () => {} });
  const pill = h.pills.find(p => p.id === 'check-model');
  const run = pill.show({ session: h.ctx.sessions.current(), screen: h.screen }).run();
  await generationStarted;
  assert.equal(typeof expire, 'function');
  expire();
  await run;
  const status = nodes(h.root).find(n => n.attributes.role === 'status');
  assert.match(status.textContent, /timed out/i);
  resolveGeneration({ text: '1, 2, 3' });
  await flush();
  assert.match(status.textContent, /timed out/i);
  assert.equal(f.scored.length, 0);
});

test('detector failures are distinct and never start model calls', async () => {
  harness.saved = new Map();
  const f = checkFixture(), h = harness({ ...f, fetch: async () => { throw new Error('detector-secret'); } });
  const pill = h.pills.find(p => p.id === 'check-model');
  await pill.show({ session: h.ctx.sessions.current(), screen: h.screen }).run();
  const status = nodes(h.root).find(n => n.attributes.role === 'status').textContent;
  assert.match(status, /detector/i);
  assert.doesNotMatch(status, /detector-secret/);
  assert.equal(h.generations.length, 0);
  assert.equal(f.scored.length, 0);
});

test('a failed parallel sample aborts siblings and skips scoring', async () => {
  const f = checkFixture();
  let call = 0;
  f.generate = async () => {
    if (++call === 1) { const error = new Error('provider-secret'); error._tag = 'ProviderNotFoundError'; throw error; }
    return new Promise(() => {});
  };
  const h = harness(f), pill = h.pills.find(p => p.id === 'check-model');
  await pill.show({ session: h.ctx.sessions.current(), screen: h.screen }).run();
  assert.equal(h.generations.length, 3);
  assert.ok(h.generations.every(({ request }) => request.signal.aborted));
  assert.equal(f.scored.length, 0);
  assert.doesNotMatch(nodes(h.root).find(n => n.attributes.role === 'status').textContent, /provider-secret/);
});

test('overlapping same-selection checks are deduplicated but can be retried afterward', async () => {
  const f = checkFixture(), h = harness(f), pill = h.pills.find(p => p.id === 'check-model');
  const first = pill.show({ session: h.ctx.sessions.current(), screen: h.screen }).run();
  const duplicate = pill.show({ session: h.ctx.sessions.current(), screen: h.screen }).run();
  assert.equal(duplicate, undefined);
  await first;
  assert.equal(h.generations.length, 3);
  await pill.show({ session: h.ctx.sessions.current(), screen: h.screen }).run();
  assert.equal(h.generations.length, 6);
});

test('late cleanup from a closed check does not release a newer duplicate-check guard', async () => {
  const f = checkFixture(), releases = [[], []];
  let call = 0;
  f.generate = async () => {
    const index = call++;
    if (index < 6) return new Promise(resolve => releases[Math.floor(index / 3)].push(resolve));
    return { text: '1, 2, 3' };
  };
  const h = harness(f), pill = h.pills.find(p => p.id === 'check-model');
  const first = pill.show({ session: h.ctx.sessions.current(), screen: h.screen }).run();
  while (releases[0].length < 3) await flush();
  h.close();
  const second = pill.show({ session: h.ctx.sessions.current(), screen: h.screen }).run();
  while (releases[1].length < 3) await flush();
  assert.equal(pill.show({ session: h.ctx.sessions.current(), screen: h.screen }).run(), undefined);
  releases[0].forEach(resolve => resolve({ text: '1, 2, 3' }));
  await first;
  assert.equal(pill.show({ session: h.ctx.sessions.current(), screen: h.screen }).run(), undefined);
  releases[1].forEach(resolve => resolve({ text: '1, 2, 3' }));
  await second;
  assert.equal(call, 6);
});

test('missing or non-text model replies are not scored or displayed', async () => {
  const f = checkFixture();
  f.generate = async () => ({ text: { reply: 'private-reply-sentinel' } });
  const h = harness(f), pill = h.pills.find(p => p.id === 'check-model');
  await pill.show({ session: h.ctx.sessions.current(), screen: h.screen }).run();
  const status = nodes(h.root).find(n => n.attributes.role === 'status').textContent;
  assert.match(status, /unreadable|empty/i);
  assert.doesNotMatch(status, /private-reply-sentinel/);
  assert.equal(f.scored.length, 0);
});

function studio(t, options = {}) {
  const h = createStudioHarness(options);
  t.after(() => { h.close(); h.assertRequests(); });
  return h;
}
const modelRows = h => elements(h.root).filter(n => n.localName === 'tr' && hasClass(n, 'ms-row'));
async function inspect(h, index = 0) {
  await click(modelRows(h)[index]);
  const drawer = byLabel(h.root, 'Model inspector');
  assert.ok(drawer, 'Selecting a row must open its inspector');
  return drawer;
}

// The unified Studio replaces imperative cards/details with a reactive table and inspector.
// Keep the former selection/filter/data guarantees through public actions; CSS sizing needs a browser.
test('native command and Studio pill route to the session, render text safely and select its effort', async t => {
  const h = studio(t);
  assert.equal(h.commands[0]().slash.name, 'models-info');
  const pill = h.pills.find(p => p.id === 'model-studio').show();
  assert.equal(pill.label, 'Model Studio');
  pill.run(); await flush();
  assert.equal(h.root.localName, 'dialog');
  assert.equal(h.root.open, true);
  assert.ok(h.root.textContent.includes('<script>model</script>'));
  assert.ok(!elements(h.root).some(n => n.localName === 'script'));
  assert.deepEqual(modelRows(h)[0].children.slice(1, 4).map(n => n.textContent), ['$0', '$2', '4k']);
  const drawer = await inspect(h);
  await input(field(drawer, 'Reasoning effort for <script>model</script>'), '1');
  await click(button(drawer, 'Use model'));
  await until(() => h.selections.length === 1);
  assert.deepEqual(h.selections, [{ providerID: 'p', modelID: 'x', variant: 'high' }]);
  assert.equal(h.calls.find(c => c.name === 'model.list').input.location.directory, 'D:\\fixture');
  assert.equal(h.document.body.children.length, 0, 'successful selection closes Studio');
});

test('search filters model rows and selection refuses a different routed session', async t => {
  const h = studio(t); await h.open();
  await input(field(h.root, 'Search models and providers'), 'missing');
  assert.equal(modelRows(h).length, 0);
  assert.match(h.root.textContent, /No models match/);
  await input(field(h.root, 'Search models and providers'), 'PROVIDER');
  assert.equal(modelRows(h).length, 1);
  h.changeSession();
  await click(button(modelRows(h)[0], 'Use'));
  assert.equal(h.selections.length, 0);
  assert.equal(h.toasts.at(-1).title, 'Session changed');
});

test('Default explicitly resets a previously selected effort through the inspector', async t => {
  const h = studio(t); await h.open();
  const drawer = await inspect(h), effort = field(drawer, 'Reasoning effort for <script>model</script>');
  assert.equal(effort.value, '1');
  await input(effort, '');
  await click(button(drawer, 'Use model'));
  await until(() => h.selections.length === 1);
  assert.deepEqual(h.selections[0], { providerID: 'p', modelID: 'x' });
  assert.deepEqual(h.variantSelections, [undefined]);
  assert.equal(h.chosen.variant, undefined);
});

test('changed native variant ordering preserves the requested effort by ID', async t => {
  const h = studio(t);
  const variants = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'fast', 'quality'];
  h.data.models[0].variants = variants;
  h.data.models[0].selectionKey = createHash('sha256').update(JSON.stringify(['p', 'x', variants])).digest('hex');
  h.client.model.list = async () => ({ data: [{ id: 'x', providerID: 'p', variants: [...variants.slice(0, 7), 'quality', 'fast'].map(id => ({ id })) }] });
  await h.open();
  const drawer = await inspect(h);
  await input(field(drawer, 'Reasoning effort for <script>model</script>'), '7');
  await click(button(drawer, 'Use model'));
  await until(() => h.selections.length === 1);
  assert.deepEqual(h.selections[0], { providerID: 'p', modelID: 'x', variant: 'fast' });
});

test('redacted display IDs resolve selection through the trusted native catalog', async t => {
  const h = studio(t); h.data.models[0].providerID = '[redacted]';
  await h.open();
  await click(button(modelRows(h)[0], 'Use'));
  await until(() => h.selections.length === 1);
  assert.deepEqual(h.selections[0], { providerID: 'p', modelID: 'x' });
});

test('provider metadata stays lazy and bounded behind the inspector raw metadata action', async t => {
  const h = studio(t);
  h.data.providers[0].limits = { remaining: 0, responseLimits: {} };
  h.data.providers[0].metadata = { large: Array(100).fill('X'.repeat(12000)) };
  await h.open();
  assert.equal(byLabel(h.root, 'Model inspector'), undefined);
  assert.ok(!elements(h.root).some(n => n.localName === 'pre'));
  const drawer = await inspect(h);
  assert.ok(!elements(drawer).some(n => n.localName === 'pre'));
  for (const label of ['Pricing & Workload', 'Limits & Capabilities', 'Not checked yet', 'X (high)', 'Provider API loaded']) assert.ok(drawer.textContent.includes(label), label);
  await click(elements(drawer).find(n => n.localName === 'button' && n.textContent.includes('Provider Status & Raw Metadata')));
  const raw = elements(drawer).find(n => n.localName === 'pre').textContent;
  assert.ok(raw.length <= 64000);
  assert.match(raw, /"remaining": 0/);
  assert.match(raw, /Additional metadata omitted/);
  await click(elements(drawer).find(n => n.localName === 'button' && n.textContent.includes('Provider Status & Raw Metadata')));
  assert.ok(!elements(drawer).some(n => n.localName === 'pre'));
});

test('reopening cancels an older shared catalog request and ignores its late results after close', async t => {
  const h = studio(t); let resolve;
  h.defer(new Promise(r => { resolve = r; }));
  await h.open();
  const firstSignal = h.calls.find(c => c.name === 'catalog').options.signal;
  await click(button(h.root, 'Close Model Studio'));
  const closed = h.root, closedText = closed.textContent;
  assert.equal(h.document.body.children.length, 0);
  h.defer(undefined);
  h.data.models[0].name = 'Current model';
  await h.open();
  assert.equal(firstSignal.aborted, true);
  resolve({ ...h.data, models: [{ ...h.data.models[0], name: 'Obsolete late model' }] });
  await flush(); await flush();
  assert.equal(closed.textContent, closedText, 'disposed GUI must not receive late rows');
  assert.match(modelRows(h)[0].textContent, /Current model/);
  assert.doesNotMatch(h.root.textContent, /Obsolete late model/);
});

test('price filters reset, favorites persist, and comparison estimates respond to workload inputs', async t => {
  const saved = new Map(), h = studio(t, { saved }); await h.open();
  await input(field(h.root, 'Max out $/1M'), '1');
  assert.equal(modelRows(h).length, 0);
  await click(button(h.root, 'Reset'));
  assert.equal(modelRows(h).length, 1);
  await click(button(modelRows(h)[0], 'Favorite <script>model</script>'));
  await click(button(h.root, '★ Favorites (1)'));
  assert.equal(modelRows(h).length, 1);
  await click(button(modelRows(h)[0], 'Compare <script>model</script>'));
  await input(field(h.root, 'Output tok'), '1000');
  await input(field(h.root, 'Tasks count'), '3');
  await click(button(h.root, 'Compare (1)'));
  const comparison = byLabel(h.root, 'Model comparison');
  const metric = label => elements(comparison).find(n => n.localName === 'tr' && n.firstChild?.textContent === label).children[1].textContent;
  assert.equal(metric('Est. task cost'), '$0.002');
  assert.equal(metric('Est. total cost'), '$0.006');
  await click(button(comparison, 'Clear all'));
  assert.equal(byLabel(h.root, 'Model comparison'), undefined);
  assert.ok(!elements(h.root).some(n => hasClass(n, 'ms-compare-tray')));
  h.close();
  const next = studio(t, { saved }); await next.open();
  assert.equal(button(modelRows(next)[0], 'Unfavorite <script>model</script>').getAttribute('aria-pressed'), 'true');
});

test('AA key connection in native Settings is masked, location scoped and cleared after connecting', async t => {
  const h = studio(t); h.renderSettings(); await flush();
  const key = field(h.root, 'Artificial Analysis API key');
  assert.equal(key.type, 'password');
  await input(key, 'aa_fixture_only');
  await click(button(h.root, 'Connect'));
  await until(() => key.value === '');
  assert.deepEqual(h.calls.find(c => c.name === 'connectAnalysis').input, { key: 'aa_fixture_only' });
  assert.ok(h.calls.some(c => c.name === 'analysis' && c.input.refresh));
  assert.equal(key.type, 'password');
  assert.doesNotMatch(h.root.textContent, /aa_fixture_only/);
});

test('comparison enforces four slots and recovers when compared models disappear during refresh', async t => {
  const h = studio(t);
  h.data.models = Array.from({ length: 5 }, (_, i) => ({ ...h.data.models[0], id: 'compared-' + i, name: 'Compared ' + i }));
  await h.open();
  for (let i = 0; i < 4; i++) await click(button(modelRows(h)[i], 'Compare Compared ' + i));
  await click(button(modelRows(h)[4], 'Compare Compared 4'));
  assert.equal(h.toasts.at(-1).title, 'Compare full');
  h.data.models = [{ ...h.data.models[0], id: 'new', name: 'New available model' }];
  await click(button(h.root, 'Refresh'));
  await until(() => modelRows(h).length === 1);
  await click(button(modelRows(h)[0], 'Compare New available model'));
  await click(button(h.root, 'Compare (1)'));
  assert.match(byLabel(h.root, 'Model comparison').textContent, /New available model/);
  assert.doesNotMatch(byLabel(h.root, 'Model comparison').textContent, /Compared [0-4]/);
});

test('Intelligence Index remains distinct from the selected benchmark in inspector and comparison', async t => {
  const h = studio(t); await h.open();
  await input(field(h.root, 'AA benchmark'), 'other_benchmark');
  const drawer = await inspect(h);
  const value = label => elements(drawer).find(n => hasClass(n, 'ms-kv') && n.firstChild.textContent === label).children[1].textContent;
  assert.equal(value('Intelligence Index'), '50');
  assert.match(value('Selected benchmark'), /^17/);
  await click(button(modelRows(h)[0], 'Compare <script>model</script>'));
  await click(button(h.root, 'Compare (1)'));
  const comparison = byLabel(h.root, 'Model comparison');
  const metric = label => elements(comparison).find(n => n.localName === 'tr' && n.firstChild?.textContent === label).children[1].textContent;
  assert.equal(metric('AA Intelligence Index'), '50');
  assert.equal(metric('Selected AA Score'), '17');
});

test('filter rail toggles and provider/capability filters update results without hiding the search', async t => {
  const h = studio(t);
  h.data.models.push({ ...h.data.models[0], id: 'tools', name: 'Tools model', providerID: 'q', provider: 'Other', metadata: { tool_call: true } });
  await h.open();
  await click(button(h.root, 'Hide filters'));
  assert.equal(byLabel(h.root, 'Model filters').getAttribute('data-collapsed'), 'true');
  await input(field(h.root, 'Search models and providers'), 'Tools');
  assert.equal(modelRows(h).length, 1);
  await click(button(h.root, 'Show filters'));
  await click(button(h.root, 'Clear search'));
  await input(field(h.root, 'Provider filter'), 'p');
  assert.equal(modelRows(h).length, 1);
  await click(button(h.root, 'Tools'));
  assert.equal(modelRows(h).length, 0);
  await click(button(h.root, 'Reset'));
  await click(button(h.root, 'Tools'));
  assert.equal(modelRows(h).length, 1);
  assert.match(modelRows(h)[0].textContent, /Tools model/);
});

test('row and keyboard actions lazily open and close the model inspector', async t => {
  const h = studio(t); await h.open();
  assert.equal(byLabel(h.root, 'Model inspector'), undefined);
  assert.ok(!modelRows(h)[0].textContent.includes('Raw Metadata'));
  await inspect(h);
  await click(button(h.root, 'Close inspector'));
  assert.equal(byLabel(h.root, 'Model inspector'), undefined);
  const layout = elements(h.root).find(n => hasClass(n, 'ms-models-layout'));
  await fire(layout, 'keydown', { key: 'Enter' });
  assert.ok(byLabel(h.root, 'Model inspector'));
  await fire(layout, 'keydown', { key: '/' });
  assert.equal(h.document.activeElement, field(h.root, 'Search models and providers'));
});

test('table headers sort numeric prices and announce the resulting order', async t => {
  const h = studio(t);
  h.data.models.push({ ...h.data.models[0], id: 'cheap', name: 'Z cheaper', price: { ...h.data.models[0].price, output: 1 } });
  await h.open();
  const output = button(h.root, 'Output');
  await click(output);
  assert.match(modelRows(h)[0].textContent, /Z cheaper/);
  assert.equal(output.parentNode.getAttribute('aria-sort'), 'ascending');
  await click(output);
  assert.match(modelRows(h)[0].textContent, /<script>model<\/script>/);
  assert.equal(output.parentNode.getAttribute('aria-sort'), 'descending');
  assert.ok(elements(h.root).some(n => n.getAttribute('role') === 'status' && /Sorted by output, descending, 2 models/.test(n.textContent)));
});

test('Studio section tabs support keyboard navigation and provider commands open the provider form', async t => {
  const h = studio(t); await h.open();
  const tabs = byLabel(h.root, 'Model Studio sections');
  await fire(tabs, 'keydown', { key: 'ArrowRight' });
  assert.equal(elements(tabs).find(n => n.getAttribute('aria-selected') === 'true').id, 'ms-tab-providers');
  assert.equal(elements(h.root).find(n => n.getAttribute('aria-labelledby') === 'ms-tab-providers').hidden, false);
  await click(button(h.root, '+ Add provider'));
  assert.ok(byLabel(h.root, 'Add provider'));
  await click(button(h.root, 'Close provider form'));
  assert.equal(byLabel(h.root, 'Add provider'), undefined);
  await fire(tabs, 'keydown', { key: 'Home' });
  assert.equal(elements(tabs).find(n => n.getAttribute('aria-selected') === 'true').id, 'ms-tab-models');
  await h.open('add-provider');
  assert.equal(elements(h.root).find(n => n.id === 'ms-tab-providers').getAttribute('aria-selected'), 'true');
});

test('unmatched models display an intelligence dash and obey the AA coverage filter', async t => {
  const h = studio(t, { analysisModels: [] }); await h.open();
  assert.equal(modelRows(h)[0].children[4].textContent, '—');
  await input(field(h.root, 'AA coverage'), 'yes');
  assert.equal(modelRows(h).length, 0);
  await input(field(h.root, 'AA coverage'), 'no');
  assert.equal(modelRows(h).length, 1);
  const drawer = await inspect(h);
  assert.match(drawer.textContent, /No unambiguous AA match/);
});

test('endpoint preference saves only the inspected model and refreshes metadata without detection calls', async t => {
  const h = studio(t); await h.open();
  const drawer = await inspect(h), endpoint = field(drawer, 'API endpoint for <script>model</script>');
  assert.equal(endpoint.value, 'auto');
  assert.equal(endpoint.disabled, false);
  assert.match(drawer.textContent, /Current: Chat Completions · Discovery metadata/);
  let release;
  const save = h.handlers.modelEndpointSet;
  h.handlers.modelEndpointSet = (...args) => new Promise(resolve => { release = async () => resolve(await save(...args)); });
  const before = h.calls.length;
  await input(endpoint, 'responses');
  assert.equal(endpoint.disabled, true);
  assert.match(drawer.textContent, /Saving endpoint/);
  assert.deepEqual(h.calls.slice(before).map(c => c.name), ['modelEndpointSet']);
  assert.deepEqual(h.calls.at(-1).input, { providerID: 'p', modelID: 'x', mode: 'responses' });
  await release();
  await until(() => !endpoint.disabled);
  assert.equal(endpoint.value, 'responses');
  assert.match(drawer.textContent, /Current: Responses · Your choice/);
  assert.deepEqual(h.calls.slice(before).map(c => c.name), ['modelEndpointSet', 'catalog']);
  assert.deepEqual(h.calls.at(-1).input, { refresh: false, catalogOnly: true });
  assert.equal(h.toasts.at(-1).title, 'Model endpoint saved');
  assert.equal(h.selections.length, 0, 'endpoint save must not select or generate with the model');
});

test('endpoint failure is visible and allows retry through provider default and automatic modes', async t => {
  const h = studio(t); await h.open();
  const drawer = await inspect(h), endpoint = field(drawer, 'API endpoint for <script>model</script>');
  const save = h.handlers.modelEndpointSet;
  h.handlers.modelEndpointSet = async () => ({ ok: false, message: 'Fixture preference write failed' });
  const before = h.calls.length;
  await input(endpoint, 'responses');
  assert.equal(endpoint.disabled, false);
  assert.match(elements(drawer).find(n => n.getAttribute('role') === 'alert').textContent, /Fixture preference write failed/);
  assert.match(drawer.textContent, /Current: Chat Completions · Discovery metadata/);
  assert.deepEqual(h.calls.slice(before).map(c => c.name), ['modelEndpointSet']);
  h.handlers.modelEndpointSet = save;
  for (const mode of ['chat-completions', 'provider-default', 'auto']) {
    await input(endpoint, mode);
    await until(() => !endpoint.disabled);
    assert.equal(endpoint.value, mode);
    assert.ok(!elements(drawer).some(n => n.getAttribute('role') === 'alert'));
    assert.deepEqual(h.calls.filter(c => c.name === 'modelEndpointSet').at(-1).input, { providerID: 'p', modelID: 'x', mode });
  }
  assert.match(drawer.textContent, /Current: Chat Completions · Discovery metadata/);
  assert.ok(!h.calls.some(c => ['generateText', 'providerTest', 'providerRefresh'].includes(c.name)));
});

test('providers that own their protocol expose a disabled endpoint preference', async t => {
  const h = studio(t);
  h.data.models[0].endpoint = { mode: 'provider-default', effective: null, detected: null, source: 'provider-default', editable: false };
  await h.open();
  const drawer = await inspect(h), endpoint = field(drawer, 'API endpoint for <script>model</script>');
  assert.equal(endpoint.disabled, true);
  assert.match(drawer.textContent, /This provider keeps its own protocol/);
  assert.ok(!h.calls.some(c => c.name === 'modelEndpointSet'));
});

test('Check model pill hydrates saved verification into its popover and opens the Verification tab', async t => {
  const h = studio(t); await h.open();
  const pill = h.pills.find(p => p.id === 'check-model');
  const current = { session: h.ctx.sessions.current(), screen: h.screen, close: h.close };
  assert.equal(pill.show(current).label, 'Check model');
  h.handlers.verificationList = async () => ({ records: {
    '["p","x"]': { ref: '["p","x"]', providerID: 'p', modelID: 'x', label: 'Reference', probability: 0.75, decision: 'match', mismatch: 'match', free: false, source: 'manual', attempts: 1, checkedAt: Date.now(), matches: [{ label: 'Reference', model: 'reference', probability: 0.75 }] },
  } });
  h.ctx.dialogs.open(() => pill.menu(current));
  await flush();
  assert.equal(pill.show(current).label, 'Reference 75%');
  assert.equal(pill.show(current).tone, 'success');
  assert.match(h.root.textContent, /Reference/);
  assert.match(h.root.textContent, /75%/);
  await click(button(h.root, 'Open Studio'));
  assert.equal(elements(h.root).find(n => n.id === 'ms-tab-verification').getAttribute('aria-selected'), 'true');
  assert.ok(!h.calls.some(c => c.name === 'generateText'));
});

const VERIFY_DB_KEY = 'local-model-info:verification-db:v1';

test('free models auto-verify into the database and paid models only on manual Check', async () => {
  harness.saved = new Map();
  const f = checkFixture();
  const h = harness({ ...f });
  h.data.models[0].price = { input: 0, output: 0, currency: 'USD', source: 'Provider API' };
  h.commands[0]().run(); await flush(); await flush();
  const saved = await waitForSaved(VERIFY_DB_KEY);
  assert.ok(saved, 'free model should be auto-verified into the database');
  const entry = JSON.parse(saved)[JSON.stringify(['p', 'x'])];
  assert.equal(entry?.label, 'Reference');
  assert.equal(entry?.probability, 0.75);
  assert.equal(entry?.free, true);
  assert.equal(h.generations.length, 3, 'exactly one sampled check for the free model');
  const card = nodes(h.root).find(node => node.attributes['data-ui-card'] === 'model');
  assert.ok(text(card).includes('✓ Real: Reference 75%'), 'badge should show the verified label');
});

test('manual Check button verifies a paid model, records it, and the entry persists across sessions', async () => {
  harness.saved = new Map();
  const f = checkFixture();
  const h = harness({ ...f });
  h.commands[0]().run(); await flush(); await flush();
  assert.equal(h.generations.length, 0, 'paid model must not auto-check');
  assert.ok(!harness.saved.has(VERIFY_DB_KEY));
  const checkButton = nodes(h.root).find(node => node.props?.children === 'Check');
  assert.ok(checkButton, 'row Check button missing');
  checkButton.onClick();
  const saved = await waitForSaved(VERIFY_DB_KEY);
  assert.ok(saved, 'manual check should record into the database');
  const entry = JSON.parse(saved)[JSON.stringify(['p', 'x'])];
  assert.equal(entry?.label, 'Reference');
  assert.equal(entry?.free, false);
  assert.equal(h.generations.length, 3);
  const card = nodes(h.root).find(node => node.attributes['data-ui-card'] === 'model');
  assert.ok(text(card).includes('✓ Real: Reference 75%'));
  const badge = nodes(card).find(node => String(node.textContent).startsWith('✓ Real:'));
  let badgeInModelCell = false, up = badge?.parentElement;
  while (up) { if (up.attributes?.['data-ui-cell'] === 'model') badgeInModelCell = true; up = up.parentElement; }
  assert.ok(badgeInModelCell, 'real-model badge must sit in the main model cell');
  h.close();
  const h2 = harness({ ...f });
  h2.commands[0]().run(); await flush(); await flush();
  assert.equal(h2.generations.length, 0, 'recorded paid model must not re-check on open');
  const card2 = nodes(h2.root).find(node => node.attributes['data-ui-card'] === 'model');
  assert.ok(text(card2).includes('✓ Real: Reference 75%'), 'badge must come from the persisted database');
});

test('verification database prunes oldest entries beyond the cap', async () => {
  harness.saved = new Map();
  const seeded = {};
  for (let i = 0; i < 500; i++) seeded[JSON.stringify([`p${i}`, 'x'])] = { label: 'Old', probability: 0.5, decision: 'match', free: true, checkedAt: i };
  harness.saved.set(VERIFY_DB_KEY, JSON.stringify(seeded));
  const f = checkFixture();
  const h = harness({ ...f });
  h.data.models[0].price = { input: 0, output: 0, currency: 'USD', source: 'Provider API' };
  h.commands[0]().run();
  let db;
  for (let i = 0; i < 100; i++) { await flush(); db = JSON.parse(harness.saved.get(VERIFY_DB_KEY) ?? '{}'); if (db[JSON.stringify(['p', 'x'])]) break; }
  assert.ok(db[JSON.stringify(['p', 'x'])], 'free model should be recorded');
  assert.ok(Object.keys(db).length <= 500, 'database must stay capped');
  assert.equal(db[JSON.stringify(['p0', 'x'])], undefined, 'oldest entry pruned');
});

test('failed checks are recorded with attempts and are not retried immediately', async () => {
  harness.saved = new Map();
  const f = checkFixture();
  const boom = async () => { throw Object.assign(new Error('nope'), { _tag: 'ProviderNotFoundError' }); };
  const h = harness({ ...f, generate: boom });
  h.data.models[0].price = { input: 0, output: 0, currency: 'USD', source: 'Provider API' };
  h.commands[0]().run();
  let db;
  for (let i = 0; i < 100; i++) { await flush(); db = JSON.parse(harness.saved.get(VERIFY_DB_KEY) ?? '{}'); if (db[JSON.stringify(['p', 'x'])]) break; }
  const entry = db[JSON.stringify(['p', 'x'])];
  assert.equal(entry?.decision, 'failed');
  assert.equal(entry?.attempts, 1);
  assert.equal(entry?.errorStage, 'model');
  assert.equal(h.generations.length, 3, 'one parallel round of three, no retries on permanent failure');
  h.close();
  const h2 = harness({ ...f, generate: boom });
  h2.commands[0]().run(); await flush(); await flush(); await flush();
  assert.equal(h2.generations.length, 0, 'failed free model must not re-check immediately on reopen');
});

test('free OpenRouter models are verified before other free models', async () => {
  harness.saved = new Map();
  const f = checkFixture();
  const h = harness({ ...f });
  h.data.models[0].price = { input: 0, output: 0, currency: 'USD', source: 'Provider API' };
  h.data.models.push({ ...h.data.models[0], providerID: 'openrouter', id: 'free-one', name: 'Free One', provider: 'OpenRouter', selectionKey: 'openrouter-free-key' });
  h.commands[0]().run();
  let db;
  for (let i = 0; i < 100; i++) {
    await flush();
    db = JSON.parse(harness.saved.get(VERIFY_DB_KEY) ?? '{}');
    if (db[JSON.stringify(['p', 'x'])] && db[JSON.stringify(['openrouter', 'free-one'])]) break;
  }
  assert.ok(db[JSON.stringify(['openrouter', 'free-one'])], 'OpenRouter free model should be recorded');
  assert.ok(db[JSON.stringify(['p', 'x'])], 'other free model should be recorded');
  const firstOpenRouter = h.generations.findIndex(g => g.input.model.providerID === 'openrouter');
  const firstOther = h.generations.findIndex(g => g.input.model.providerID === 'p');
  assert.ok(firstOpenRouter >= 0 && (firstOther === -1 || firstOpenRouter < firstOther), 'OpenRouter free models must be sampled first');
});
