import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const file = new URL('../plugins/local-model-info/dist/hermes/core.js', import.meta.url);
const core = existsSync(file) ? await import(file) : {};
const ref = JSON.stringify(['example', 'gpt-test']);
async function run(job) {
  assert.equal(typeof core.runStudioCore, 'function', 'native Hermes core must be built');
  return core.runStudioCore(job);
}

test('Hermes core persists settings while preserving unrelated state and rejects invalid RPC input', async () => {
  let result = await run({ method: 'settingsUpdate', input: { aaUsePro: true, displayStyle: 'name' }, state: { unrelated: { keep: true }, 'studio:settings:v1': { autoVerifyFree: true } } });
  assert.equal(result.result.displayStyle, 'name');
  assert.deepEqual(result.state.unrelated, { keep: true });
  result = await run({ method: 'settingsGet', input: {}, state: result.state });
  assert.equal('autoVerifyFree' in result.result, false);
  for (const job of [
    { method: 'settingsUpdate', input: { autoVerifyFree: true } },
    { method: 'settingsUpdate', input: { apiKey: 'must-not-be-accepted' } },
    { method: 'verificationClear', input: { ref: 1 } },
    { method: 'not-a-method', input: {} },
  ]) await assert.rejects(() => run(job), error => error.code === 'invalid_input');
});

test('Hermes endpoint choices use explicit metadata, restore configured defaults and issue zero requests', async (t) => {
  const oldFetch = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('endpoint changes cannot call the network'); };
  t.after(() => { globalThis.fetch = oldFetch; });
  let state = {};
  const resolve = async (input) => (await run({ method: 'endpointResolve', input: { providerID: 'example', modelID: 'gpt-test', providerProtocol: 'chat-completions', ...input }, state })).result;
  assert.equal((await resolve({ metadata: { supported_endpoints: ['/v1/responses'] } })).effective, 'responses');
  assert.equal((await resolve({ metadata: { id: 'gpt-responses-only' } })).effective, 'chat-completions');
  assert.equal((await resolve({ configuredProtocol: 'chat-completions', metadata: { api_type: 'responses' } })).effective, 'chat-completions');
  ({ state } = await run({ method: 'modelEndpointSet', input: { providerID: 'example', modelID: 'gpt-test', mode: 'responses' }, state }));
  assert.equal((await resolve({})).effective, 'responses');
  ({ state } = await run({ method: 'modelEndpointSet', input: { providerID: 'example', modelID: 'gpt-test', mode: 'provider-default' }, state }));
  assert.equal((await resolve({ configuredProtocol: 'responses', metadata: { api_type: 'responses' } })).effective, 'chat-completions');
  ({ state } = await run({ method: 'modelEndpointSet', input: { providerID: 'example', modelID: 'gpt-test', mode: 'auto' }, state }));
  assert.equal((await resolve({ configuredProtocol: 'responses' })).source, 'configured');
  const native = await run({ method: 'modelEndpointSet', input: { providerID: 'custom:example', modelID: 'gpt-test', mode: 'responses' } });
  assert.equal(native.state['studio:model-endpoints:v1']['["custom:example","gpt-test"]'], 'responses');
});

test('Hermes catalog keeps native ids, costs and variants and redacts credentials from remote metadata', async () => {
  const { result } = await run({ method: 'catalog', input: { catalogOnly: true }, secrets: ['private-header-value'],
    models: [{ id: 'gpt-test', providerID: 'example', name: 'Example', variants: [{ id: 'custom' }],
      limit: { context: 64000 }, metadata: { id: 'gpt-test', supported_endpoint_types: ['openai-response'], pricing: { prompt: '0.000002', completion: '0.000006' }, description: 'private-header-value' } }],
    providers: [{ id: 'example', name: 'Example host', protocol: 'chat-completions', baseURL: 'https://fixture.invalid/v1' }] });
  assert.equal(result.models[0].id, 'gpt-test');
  assert.equal(result.models[0].price.input, 2);
  assert.deepEqual(result.models[0].variants, ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'custom']);
  assert.equal(result.models[0].endpoint.effective, 'responses');
  assert.equal(result.models[0].selectionKey.length, 64);
  assert.equal(result.models[0].limit.context, 64000);
  assert.equal(JSON.stringify(result).includes('private-header-value'), false);
});

test('OpenCode history remains available without marking the untested Hermes route verified', async () => {
  const incoming = { ref, providerID: 'example', modelID: 'gpt-test', label: 'GPT Test', probability: 0.98, decision: 'match', mismatch: 'match', checkedAt: 100, history: [{ checkedAt: 99, label: 'GPT Test', probability: 0.95, mismatch: 'match', decision: 'match' }] };
  const { state } = await run({ method: 'verificationImport', input: { records: { [ref]: incoming } } });
  const { result } = await run({ method: 'verificationList', input: {}, state });
  assert.equal(result.records[ref], undefined, 'imported evidence must not badge the native route');
  const archived = Object.values(result.records)[0];
  assert.equal(archived.label, incoming.label);
  assert.equal(archived.history[0].checkedAt, 99);
  assert.equal(archived.provenance.host, 'opencode');
  const saved = await run({ method: 'verificationSave', input: { ref, entry: { ...incoming, checkedAt: 200, provenance: { host: 'hermes', route: 'profile-a:example', endpoint: 'responses' } } }, state });
  const restored = await run({ method: 'verificationList', input: {}, state: saved.state });
  assert.equal(restored.result.records[ref].provenance.route, 'profile-a:example');
  assert.equal(restored.result.records[ref].history[0].provenance.host, 'hermes');
  assert.equal(Object.keys(restored.result.records).length, 2);
});

test('Hermes core uses the shared style bank and rejects malformed enrollment vectors', async () => {
  const bank = await run({ method: 'styleBankList', input: {} });
  assert.ok(bank.result.templates.length > 0);
  const dimension = bank.result.templates[0].vector.length;
  const enrolled = await run({ method: 'styleBankEnroll', input: { id: 'fixture-model', providerSource: 'example', vector: Array(dimension).fill(0.5) } });
  assert.equal(enrolled.result.template.id, 'fixture-model');
  assert.equal((await run({ method: 'styleBankList', input: {}, state: enrolled.state })).result.templates.some(t => t.id === 'fixture-model'), true);
  await assert.rejects(() => run({ method: 'styleBankEnroll', input: { id: 'fixture-model', providerSource: 'example', vector: [1] } }));
});

test('discovery preserves custom auth headers without disclosing them to the public metadata service', async (t) => {
  const oldFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, init) => {
    requests.push({ url: String(url), init });
    if (String(url) === 'https://fixture.invalid/v1/models') {
      assert.equal(init.headers['X-Provider-Auth'], 'private-header-value');
      return Response.json({ data: [{ id: 'gpt-test', api_type: 'responses' }] });
    }
    assert.equal(String(url), 'https://models.dev/api.json');
    assert.equal(JSON.stringify(init).includes('private-header-value'), false);
    return Response.json({});
  };
  t.after(() => { globalThis.fetch = oldFetch; });
  const { result } = await run({ method: 'discover', input: { baseURL: 'https://fixture.invalid/v1', headers: { 'X-Provider-Auth': 'private-header-value' } }, secrets: ['private-header-value'] });
  assert.equal(result.nativeModels[0].endpoint, 'responses');
  assert.equal(result.rawById['gpt-test'].api_type, 'responses');
  assert.equal(requests.filter(r => r.url.endsWith('/models')).length, 1);
  assert.equal(JSON.stringify(result).includes('private-header-value'), false);
});

test('standalone core runs without installed dependencies and never echoes malformed private input', () => {
  const helper = fileURLToPath(new URL('../plugins/hermes-model-studio/dist/core.mjs', import.meta.url));
  const output = JSON.parse(execFileSync(process.execPath, [helper], { input: JSON.stringify({ method: 'settingsGet', input: {} }), encoding: 'utf8' }));
  assert.equal('autoVerifyFree' in output.result, false);
  try {
    execFileSync(process.execPath, [helper], { input: '{"private":"provider-secret","method":"unknown","input":{}}', encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
    assert.fail('invalid method must fail');
  } catch (error) {
    assert.equal(error.status, 1);
    assert.equal(JSON.parse(error.stdout).error.code, 'invalid_input');
    assert.equal(String(error.stdout).includes('provider-secret'), false);
    assert.equal(String(error.stderr).includes('provider-secret'), false);
  }
});
