const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { createHash, webcrypto } = require('node:crypto');
const { gzipSync } = require('node:zlib');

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
function harness(options = {}) {
  const file = path.join(__dirname, '../plugins/local-model-info/', options.scorer ? 'picker.cjs' : 'gui-experimental.cjs');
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

test('native command and pill route to the session, render text safely and select its effort', async () => {
  const h = harness();
  const command = h.commands[0]();
  assert.equal(command.slash.name, 'models-info');
  assert.equal(h.pills[0].show({ session: h.ctx.sessions.current(), screen: h.screen }).label, 'Models & prices');
  command.run(); await flush();
  assert.equal(h.rpcInput.options.location.directory, 'D:\\fixture');
  const rendered = nodes(h.root);
  assert.ok(!rendered.some(n => n.tag === 'script'));
  assert.ok(rendered.some(n => String(n.textContent).includes('USD 0')));
  const effort = rendered.find(n => n.attributes['aria-label']?.startsWith('Reasoning effort for'));
  effort.value = '1';
  await rendered.find(n => n.props?.children === 'Use model').onClick();
  assert.equal(JSON.stringify(h.selections[0]), JSON.stringify({ providerID: 'p', modelID: 'x', variant: 'high' }));
});

test('search filters models and selection refuses a different routed session', async () => {
  const h = harness(); h.commands[0]().run(); await flush();
  const input = nodes(h.root).find(n => n.props?.label === 'Search models and providers');
  input.props.onInput('missing');
  assert.ok(!nodes(h.root).some(n => n.props?.children === 'Use model'));
  input.props.onInput('Provider');
  h.changeSession();
  await nodes(h.root).find(n => n.props?.children === 'Use model').onClick();
  assert.equal(h.selections.length, 0);
});

test('Default explicitly resets a previously selected effort', async () => {
  const h = harness(); h.commands[0]().run(); await flush();
  nodes(h.root).find(n => n.attributes['aria-label']?.startsWith('Reasoning effort for')).value = '';
  await nodes(h.root).find(n => n.props?.children === 'Use model').onClick();
  assert.equal(h.chosen.variant, undefined);
});

test('changed variant ordering requires refresh instead of selecting a different effort', async () => {
  const h = harness();
  const variants = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'fast', 'quality'];
  h.data.models[0].variants = variants;
  h.data.models[0].selectionKey = createHash('sha256').update(JSON.stringify(['p', 'x', variants])).digest('hex');
  h.client.model.list = async () => ({ data: [{ id: 'x', providerID: 'p', variants: [...variants.slice(0, 7), 'quality', 'fast'].map(id => ({ id })) }] });
  h.commands[0]().run(); await flush();
  nodes(h.root).find(n => n.attributes['aria-label']?.startsWith('Reasoning effort for')).value = '7';
  await nodes(h.root).find(n => n.props?.children === 'Use model').onClick();
  assert.equal(h.selections.length, 0, 'stale fast choice must never become quality');
});

test('redacted display IDs still resolve selection through the trusted native catalog', async () => {
  const h = harness(); h.data.models[0].providerID = '[redacted]';
  h.commands[0]().run(); await flush();
  await nodes(h.root).find(n => n.props?.children === 'Use model').onClick();
  assert.equal(h.selections[0].providerID, 'p');
});

test('provider metadata and full workload details stay lazy and bounded', async () => {
  const h = harness();
  h.data.providers[0].limits = { remaining: 0, responseLimits: {} };
  h.data.providers[0].metadata = { large: Array(100).fill('X'.repeat(12000)) };
  h.commands[0]().run(); await flush();
  assert.ok(!nodes(h.root).some(n => n.tag === 'pre'), 'collapsed details must not build text');
  const details = nodes(h.root).find(n => n.tag === 'details' && nodes(n).some(child => child.textContent === 'Model details'));
  details.open = true; details.ontoggle();
  const text = nodes(details).find(n => n.tag === 'pre').textContent;
  assert.ok(text.length <= 64000, 'one model detail must stay bounded');
  assert.match(text, /"remaining": 0/);
  assert.match(text, /"effectivePricing"/);
   assert.match(text, /"workloadEstimate"/);
   assert.match(text, /"aaMatchConfidence": 1/);
   assert.match(text, /"providerStatus": "Provider API loaded"/);
   const structured = nodes(details).map(node => String(node.textContent)).join(' ');
   for (const label of ['Input per 1M', 'Output per 1M', 'Limits & capabilities', 'Workload estimate', 'Verification', 'Not checked yet', 'Raw metadata']) assert.ok(structured.includes(label), `structured details missing ${label}`);
   assert.ok(nodes(details).some(n => n.tag === 'button' && n.textContent === 'Check this model'), 'details must offer a manual check');
 });

test('closing the dialog aborts its request and late results cannot add rows', async () => {
  const h = harness(); let resolve;
  h.defer(new Promise(r => { resolve = r; }));
  h.commands[0]().run(); await flush();
  const signal = h.rpcInput.options.signal;
  h.close();
  assert.ok(signal.aborted);
  resolve(h.data); await flush();
  assert.ok(!nodes(h.root).some(n => n.props?.children === 'Use model'));
});

test('explorer combines price filters, reset, persistent favorites and comparison costs', async () => {
  harness.saved = new Map();
  const h = harness(); h.commands[0]().run(); await flush();
  const find = label => nodes(h.root).find(n => n.attributes['aria-label'] === label);
  assert.ok(find('Maximum output price per 1M'));
  find('Maximum output price per 1M').value = '1'; find('Maximum output price per 1M').oninput();
  assert.ok(!nodes(h.root).some(n => n.props?.children === 'Use model'));
  await nodes(h.root).find(n => n.props?.children === 'Reset filters').onClick();
  await nodes(h.root).find(n => n.props?.children === 'Favorite').onClick();
  await nodes(h.root).find(n => n.props?.children === 'Compare').onClick();
  assert.ok(nodes(h.root).some(n => n.tag === 'table'));
  assert.ok(nodes(h.root).some(n => String(n.textContent).includes('Estimated task cost')));
  assert.ok(nodes(h.root).some(n => String(n.textContent).includes('AA benchmark cost/task')));
  h.close();
  const next = harness(); next.commands[0]().run(); await flush();
  assert.ok(nodes(next.root).some(n => n.props?.children === 'Unfavorite'));
  harness.saved = new Map();
});

test('AA connection is masked and displays source configuration and workload assumptions', async () => {
  const h = harness(); h.commands[0]().run(); await flush();
  assert.ok(nodes(h.root).some(n => n.tag === 'input' && n.type === 'password'));
  const details = nodes(h.root).find(n => n.tag === 'details' && nodes(n).some(child => child.textContent === 'Model details'));
  details.open = true; details.ontoggle();
  assert.ok(text(details).includes('X (high)'));
  assert.ok(nodes(h.root).some(n => n.tag === 'a' && n.href === 'https://artificialanalysis.ai/'));
  assert.ok(nodes(h.root).some(n => String(n.textContent).includes('including reasoning')));
});

test('comparison slots recover after compared models disappear during refresh', async () => {
  const h = harness();
  h.data.models = Array.from({ length: 4 }, (_, i) => ({ ...h.data.models[0], id: 'compared-' + i, name: 'Compared ' + i }));
  h.commands[0]().run(); await flush();
  for (let i = 0; i < 4; i++) await nodes(h.root).find(n => n.props?.children === 'Compare').onClick();
  h.data.models = [{ ...h.data.models[0], id: 'new', name: 'New available model' }];
  await nodes(h.root).find(n => n.props?.children === 'Refresh API metadata').onClick();
  await nodes(h.root).find(n => n.props?.children === 'Compare').onClick();
  assert.ok(nodes(h.root).some(n => n.tag === 'table'));
  assert.ok(nodes(h.root).some(n => String(n.textContent).includes('1/4 compared')));
});

test('Intelligence Index stays explicit on cards and comparisons with another benchmark selected', async () => {
  const h = harness(); h.commands[0]().run(); await flush();
  const benchmark = nodes(h.root).find(n => n.attributes['aria-label'] === 'AA benchmark');
  benchmark.value = 'other_benchmark'; benchmark.onchange();
  const card = nodes(h.root).find(n => n.tag === 'article');
  assert.ok(nodes(card).some(n => String(n.textContent).includes('Intelligence Index: 50')));
  await nodes(h.root).find(n => n.props?.children === 'Compare').onClick();
  const table = nodes(h.root).find(n => n.tag === 'table');
  assert.ok(nodes(table).some(n => n.tag === 'th' && n.textContent === 'AA Intelligence Index'));
});

test('picker uses clear browse, refinement, data and results sections without hiding controls', async () => {
  const h = harness(); h.commands[0]().run(); await flush();
  const sections = nodes(h.root).filter(node => node.attributes['data-ui-section']);
  assert.deepEqual(sections.map(node => node.attributes['data-ui-section']), ['browse', 'refine', 'data', 'results']);
  assert.ok(nodes(h.root).some(node => node.attributes['data-ui-layout'] === 'dashboard'));
  assert.ok(nodes(h.root).some(node => node.attributes['data-ui-column'] === 'controls'));
  assert.ok(nodes(h.root).some(node => node.attributes['data-ui-column'] === 'results'));
  const browse = sections.find(node => node.attributes['data-ui-section'] === 'browse');
  const refine = sections.find(node => node.attributes['data-ui-section'] === 'refine');
  assert.ok(nodes(browse).some(node => node.attributes['data-ui-group'] === 'browse-sort'));
  assert.ok(nodes(refine).some(node => node.attributes['data-ui-group'] === 'match'));
  assert.ok(nodes(h.root).some(node => node.attributes['data-ui-group'] === 'pricing'));
  assert.ok(nodes(h.root).some(node => node.attributes['data-ui-group'] === 'capabilities'));
  assert.ok(nodes(h.root).some(node => node.attributes['data-ui-group'] === 'workload'));
  assert.ok(nodes(h.root).some(node => node.attributes['data-ui-card'] === 'model'));
  assert.ok(nodes(h.root).some(node => node.attributes['data-ui-role'] === 'result-count'));
  assert.ok(nodes(h.root).some(node => node.attributes['data-ui-role'] === 'primary-action'));
});

test('model cards lead with a compact summary and keep extended information expandable', async () => {
  const h = harness(); h.commands[0]().run(); await flush();
  const card = nodes(h.root).find(node => node.attributes['data-ui-card'] === 'model');
  const summary = nodes(card).find(node => node.attributes['data-ui-role'] === 'card-summary');
  assert.ok(summary, 'card summary is missing');
  assert.ok(text(summary).includes('Intelligence Index: 50'));
  assert.ok(!text(summary).includes('Provider usage limits'));
  assert.ok(!text(summary).includes('Price source:'));
  assert.ok(nodes(card).some(node => node.tag === 'summary' && node.textContent === 'Model details'));
  assert.ok(text(summary).includes('USD 0'));
  assert.ok(text(summary).includes('Context 4,000'));
   assert.ok(!text(summary).includes('Max output'), 'max output belongs in details, not the clean row');
   assert.ok(nodes(summary).some(node => node.textContent === 'Context 4,000'));
   const headingEl = nodes(summary).find(node => node.tag === 'strong' && String(node.textContent).includes('<script>model</script>'));
   assert.match(headingEl.style.cssText, /flex:1 1 auto/, 'name must win width over the id');
   assert.equal(headingEl.title, '<script>model</script> · Provider', 'truncated name must expose its full text as a tooltip');
   const idEl = nodes(summary).find(node => node.textContent === 'p/x');
   assert.match(idEl.style.cssText, /flex:0 1 35%/, 'id must shrink before the name');
   const detailsEl = nodes(card).find(node => node.tag === 'details');
   let inModelCell = false, up = detailsEl?.parentElement;
   while (up) { if (up.attributes?.['data-ui-cell'] === 'model') inModelCell = true; up = up.parentElement; }
   assert.ok(inModelCell, 'details toggle must sit inline in the model cell');
   assert.ok(nodes(summary).some(node => node.props?.children === 'Use model'));
   const effortLabel = nodes(summary).find(node => node.tag === 'label' && node.children.some(child => String(child.attributes?.['aria-label'] ?? '').startsWith('Reasoning effort for')));
   assert.equal(effortLabel?.textContent.trim(), 'Effort', 'effort label must be short enough for one-line actions');
   assert.equal(card.attributes['data-ui-density'], 'compact');
   assert.match(card.style.cssText, /padding:6px 8px/);
   assert.match(card.style.cssText, /border-bottom/);
   assert.doesNotMatch(card.style.cssText, /border-radius/, 'rows must be clean hairline rows, not boxed cards');
   assert.ok(nodes(summary).some(node => String(node.textContent).includes('p/x')), 'model id stays visible inline');
   const intel = nodes(summary).find(node => String(node.textContent).startsWith('Intelligence Index:'));
   assert.match(intel.style.cssText, /font-weight:400/, 'intelligence must be a quiet numeric column, not bold');
   assert.match(summary.style.cssText, /display:grid/);
   assert.match(summary.style.cssText, /grid-template-columns/);
   assert.equal(h.root.props.size, 'x-large');
   assert.match(h.root.props.children.style.cssText, /width:100%/);
   assert.doesNotMatch(h.root.props.children.style.cssText, /width:min\(97vw/);
   assert.doesNotMatch(h.root.props.children.style.cssText, /max-width:100%/);
   const list = nodes(h.root).find(node => node.attributes['data-ui-role'] === 'model-list');
   assert.match(list.style.cssText, /flex:1/);
   assert.match(list.style.cssText, /min-height:0/);
   assert.match(list.style.cssText, /gap:0/, 'rows stack with hairlines, no card gaps');
   assert.doesNotMatch(list.style.cssText, /max-height:78vh/);
 });

test('picker fills the screen and rows use an OpenRouter-style table', async () => {
  const h = harness(); h.commands[0]().run(); await flush();
  await new Promise(resolve => setTimeout(resolve, 20));
  const body = h.root.props.children;
  let ancestor = body.parentElement, widened = false, bounded = false;
  while (ancestor) { if (String(ancestor.style.width ?? '').includes('97vw') && ancestor.style.maxWidth === 'none') widened = true; if (String(ancestor.style.height ?? '').includes('92vh') && String(ancestor.style.maxHeight ?? '').includes('100vh - 200px')) bounded = true; ancestor = ancestor.parentElement; }
  assert.ok(widened, 'host dialog ancestors are widened past the 980px x-large cap');
  assert.ok(bounded, 'host dialog ancestors are height-bounded so the bottom stays on screen below the host top offset');
  const header = nodes(h.root).find(node => node.attributes['data-ui-role'] === 'table-header');
  assert.ok(header, 'table header row is missing');
  for (const label of ['Model', 'Input', 'Output', 'Context', 'Intelligence']) assert.ok(text(header).includes(label), `header missing ${label}`);
  const card = nodes(h.root).find(node => node.attributes['data-ui-card'] === 'model');
  const avatar = nodes(card).find(node => node.attributes['data-ui-role'] === 'provider-avatar');
  assert.equal(avatar?.textContent, 'P');
  for (const cell of ['input', 'output', 'context']) {
    const el = nodes(card).find(node => node.attributes['data-ui-cell'] === cell);
    assert.ok(el, `${cell} cell missing`);
    assert.match(el.style.cssText, /text-align:right/);
  }
});

test('picker layout matches the OpenRouter models page structure', async () => {
  const h = harness(); h.commands[0]().run(); await flush();
  const results = nodes(h.root).find(node => node.attributes['data-ui-section'] === 'results');
  const toolbar = nodes(results).find(node => node.attributes['data-ui-role'] === 'toolbar');
  assert.ok(toolbar, 'toolbar missing from results');
  assert.ok(nodes(toolbar).some(node => node.props?.label === 'Search models and providers'), 'search not in toolbar');
  assert.ok(nodes(toolbar).some(node => node.attributes['aria-label'] === 'Sort by'), 'sort not in toolbar');
  assert.ok(nodes(toolbar).some(node => node.attributes['aria-label'] === 'Currency'), 'currency not in toolbar');
  const header = nodes(results).find(node => node.attributes['data-ui-role'] === 'table-header');
  assert.match(header.style.cssText, /minmax\(200px,520px\)/, 'header actions track must match row actions track');
  const advanced = nodes(h.root).find(node => node.tag === 'details' && node.children.some(child => child.textContent === 'Filters, ranking and workload cost'));
  assert.equal(advanced?.open, true, 'filter groups must start expanded like the OpenRouter sidebar');
  const sortLabel = nodes(h.root).find(node => node.tag === 'label' && node.children.some(child => child.attributes?.['aria-label'] === 'Sort by'));
  assert.ok(sortLabel, 'sort label missing');
  assert.match(sortLabel.style.cssText, /align-items:center/, 'sort label must sit inline with its select');
  const controls = nodes(h.root).find(node => node.attributes['data-ui-column'] === 'controls');
  assert.match(controls.style.cssText, /border-right/, 'sidebar must run the full height');
  const layout = nodes(h.root).find(node => node.attributes['data-ui-layout'] === 'dashboard');
  assert.match(layout.style.cssText, /align-items:stretch/, 'dashboard columns must stretch full height');
  const heading = results.children[0];
  assert.ok(nodes(heading).some(node => node.props?.children === 'Refresh API metadata'), 'refresh not in title row');
  assert.ok(nodes(heading).some(node => node.props?.children === 'Export results CSV'), 'export not in title row');
  const tabs = nodes(results).find(node => node.attributes['data-ui-role'] === 'view-tabs');
  assert.ok(tabs, 'view tabs missing');
  for (const label of ['All', 'Lowest task cost', 'Highest intelligence', 'Fast reference models', 'Large context']) assert.ok(nodes(tabs).some(node => node.tag === 'button' && node.textContent === label), `tab ${label} missing`);
  const fav = nodes(toolbar).find(node => node.tag === 'button' && String(node.textContent).startsWith('☆'));
  assert.ok(fav, 'favorites toggle missing');
  fav.onclick();
  await flush();
  assert.ok(text(h.root).includes('★ Favorites'), 'favorites toggle did not paint active');
  assert.ok(text(h.root).includes('Favorites only: yes'), 'favorites filter not applied');
});

test('unmatched models show a muted intelligence dash instead of bold Not reported', async () => {
  const h = harness({ analysisModels: [] }); h.commands[0]().run(); await flush(); await flush();
  const card = nodes(h.root).find(node => node.attributes['data-ui-card'] === 'model');
  assert.ok(text(card).includes('Intelligence Index: —'));
  assert.ok(!text(card).includes('Intelligence Index: Not reported'));
  const intel = nodes(card).find(node => String(node.textContent).startsWith('Intelligence Index:'));
  assert.match(intel.style.cssText, /font-weight:400/);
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
