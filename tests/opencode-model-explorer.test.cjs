const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const file = require('node:path').join(__dirname, '../plugins/local-model-info/explorer.cjs');
const load = () => fs.existsSync(file) ? require(file) : {};
const model = (id, input = 2, output = 6) => ({ id, name: id, providerID: 'p', provider: 'Provider', price: { input, output, currency: 'USD', source: 'Provider API' }, limit: { context: 32000 }, capabilities: { tools: true, input: { image: true } } });
const analysis = (id, score = 50, version = '5.0') => ({ id, slug: id, name: id, version, evaluations: { artificial_analysis_intelligence_index: score }, speed: 100, latency: 2, costPerTask: 3 });

test('AA matching preserves versions and configurations and rejects ambiguous aliases', () => {
  const { matchAnalysis } = load(); assert.equal(typeof matchAnalysis, 'function');
  const records = [analysis('gpt-5.1'), analysis('gpt-51'), analysis('gpt-5.1-high')];
  assert.equal(matchAnalysis(model('openai/gpt-5.1'), records).record.id, 'gpt-5.1');
  assert.equal(matchAnalysis(model('gpt-5.1-preview'), records), null);
  assert.equal(matchAnalysis(model('gpt-5.1'), [...records, { ...records[0], id: 'duplicate' }]), null);
  assert.equal(matchAnalysis({ ...model('unknown'), metadata: { artificial_analysis_id: 'gpt-5.1-high' } }, records).record.id, 'gpt-5.1-high');
});

test('workload costs and per-index-point heuristic handle zero, missing prices and currencies', () => {
  const { metrics } = load(); assert.equal(typeof metrics, 'function');
  const row = { ...model('a'), analysis: analysis('a') };
  const workload = { input: 1000, output: 500, tasks: 20, currency: 'USD' };
  assert.equal(metrics(row, workload).taskCost, 0.005);
  assert.equal(metrics(row, workload).totalCost, 0.1);
  assert.equal(metrics(row, workload).costPerPoint, 0.0001);
  assert.equal(metrics({ ...row, price: { ...row.price, currency: 'EUR' } }, workload).taskCost, null);
  assert.equal(metrics({ ...row, price: { ...row.price, output: null } }, workload).taskCost, null);
  assert.equal(metrics({ ...row, analysis: analysis('a', 0) }, workload).costPerPoint, null);
  assert.equal(metrics({ ...row, price: { ...row.price, input: 0, output: 0 } }, workload).taskCost, 0);
});

test('filters combine capabilities, provider, price and AA constraints, unknowns sort last', () => {
  const { filterModels } = load(); assert.equal(typeof filterModels, 'function');
  const rows = [model('unknown', null), { ...model('best'), analysis: analysis('best', 80) }, { ...model('cheap', 0), analysis: analysis('cheap', 40) }];
  assert.deepEqual(filterModels(rows, { currency: 'USD', maxInput: 1 }).map(m => m.id), ['cheap']);
  assert.deepEqual(filterModels(rows, { provider: 'p', tools: true, image: true, minScore: 60 }).map(m => m.id), ['best']);
  assert.deepEqual(filterModels(rows, { sort: 'score' }).map(m => m.id), ['best', 'cheap', 'unknown']);
  assert.deepEqual(filterModels(rows, { matched: 'no' }).map(m => m.id), ['unknown']);
  assert.equal(filterModels(rows, { currency: 'EUR', maxInput: 10 }).length, 0);
});

test('score comparison requires an index version and ranks unique AA models within it', () => {
  const { rankModels, filterModels } = load(); assert.equal(typeof rankModels, 'function');
  const rows = [{ ...model('a'), analysis: analysis('aa', 80) }, { ...model('b'), analysis: analysis('bb', 50) }, { ...model('a-other'), analysis: analysis('aa', 80) }, { ...model('v4'), analysis: analysis('old', 99, '4.0') }];
  const ranked = rankModels(rows);
  assert.equal(ranked[0].rank, 1); assert.equal(ranked[2].rank, 1); assert.equal(ranked[1].rank, 2);
  assert.equal(ranked[0].rankTotal, 2);
  assert.deepEqual(filterModels(ranked, { version: '5.0', sort: 'score' }).map(m => m.id), ['a', 'a-other', 'b']);
});

test('CSV neutralizes spreadsheet formulas and exports provenance and estimates', () => {
  const { toCSV } = load(); assert.equal(typeof toCSV, 'function');
  const csv = toCSV([{ ...model('=HYPERLINK("bad")'), analysis: analysis('a') }], { input: 1000, output: 500, tasks: 1, currency: 'USD' });
  assert.ok(csv.includes("'=HYPERLINK"));
  assert.ok(csv.includes('AA benchmark cost/task USD'));
  assert.ok(csv.includes('Estimated task cost'));
});

test('reported native capability arrays work without borrowing gateway support from AA', () => {
  const { filterModels } = load();
  const image = { ...model('image'), capabilities: { input: ['text', 'image'], tools: true } };
  const text = { ...model('text'), capabilities: { input: ['text'] }, analysis: { ...analysis('text'), modalities: { input: { image: true } } } };
  assert.deepEqual(filterModels([image, text], { image: true }).map(m => m.id), ['image']);
});

test('restricted-access benchmark models have separate ranks and lower scores can rank first', () => {
  const { rankModels, filterModels } = load();
  const rows = [{ ...model('a'), analysis: analysis('a', 50) }, { ...model('b'), analysis: { ...analysis('b', 80), trustedAccess: true } }, { ...model('c'), analysis: analysis('c', 20) }];
  const ranked = rankModels(rows, undefined, 'low');
  assert.deepEqual(ranked.map(m => [m.rank, m.rankTotal]), [[2, 2], [1, 1], [1, 2]]);
  assert.deepEqual(filterModels(ranked.filter(m => !m.analysis.trustedAccess), { sort: 'score', scoreOrder: 'low' }).map(m => m.id), ['c', 'a']);
});

test('model identity wins over generic display names and dotted versions keep numeric boundaries', () => {
  const { matchAnalysis } = load();
  const records = [analysis('gpt-5-1'), analysis('gpt-51')];
  assert.equal(matchAnalysis(model('gpt-5.1'), records)?.record.id, 'gpt-5-1');
  assert.equal(matchAnalysis({ ...model('gpt-5.1-high'), name: 'gpt-5.1' }, records), null);
  assert.equal(matchAnalysis({ ...model('vendor/unknown-v2'), name: 'gpt-5.1' }, records), null);
});

test('per-intelligence-point estimate retains its denominator when another benchmark is selected', () => {
  const { metrics } = load();
  const row = { ...model('a'), analysis: { ...analysis('a'), evaluations: { artificial_analysis_intelligence_index: 50, other: 0.25 } } };
  const value = metrics(row, { input: 1000, output: 500, tasks: 1, currency: 'USD' }, 'other');
  assert.equal(value.score, 0.25);
  assert.equal(value.costPerPoint, 0.0001);
});

test('canonical aliases cannot erase effort or version from provider identities', () => {
  const { matchAnalysis } = load();
  const record = { ...analysis('gpt-5-1'), name: 'GPT-5.1 (high)' };
  assert.equal(matchAnalysis({ ...model('gpt-5.1-low'), metadata: { canonical_slug: 'gpt-5.1' } }, [record]), null);
  assert.equal(matchAnalysis({ ...model('gpt-5.2'), metadata: { canonical_slug: 'gpt-5.1' } }, [record]), null);
});

test('malformed optional capability metadata cannot disable native model rows', () => {
  const { filterModels } = load();
  const rows = [
    { ...model('parameters'), metadata: { supported_parameters: { includes: 1 } } },
    { ...model('modalities'), metadata: { architecture: { input_modalities: { includes: 1 } } } },
  ];
  assert.equal(filterModels(rows).length, 2);
});

test('missing sort metrics stay last across index versions and access groups', () => {
  const { filterModels } = load();
  const rows = [{ ...model('missing'), analysis: analysis('missing', null, '6') }, { ...model('measured'), analysis: analysis('measured', 80, '5') }];
  for (const sort of ['score', 'costPerPoint']) assert.deepEqual(filterModels(rows, { sort }).map(m => m.id), ['measured', 'missing']);
});

test('CSV exports the Intelligence Index separately from a selected benchmark', () => {
  const { toCSV } = load();
  const csv = toCSV([{ ...model('a'), analysis: analysis('a', 57) }], {}, 'other_benchmark');
  assert.ok(csv.split('\r\n')[0].includes('"AA Intelligence Index"'));
  assert.ok(csv.split('\r\n')[1].endsWith(',"57"'));
});
