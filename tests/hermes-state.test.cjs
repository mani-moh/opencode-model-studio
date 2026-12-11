const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createStudioHarness, byLabel, click, until } = require('./model-studio-harness.cjs');

test('native favorites hydrate from the host and edits survive a new browser surface', async () => {
  let favorites = [JSON.stringify(['p', 'x'])];
  const writes = [];
  const nativePreferences = {
    async get() { return { favorites: [...favorites] }; },
    async set(input) { favorites = [...input.favorites]; writes.push([...favorites]); },
  };
  const first = createStudioHarness();
  first.client.studioPreferences = nativePreferences;
  await first.open();
  await until(() => byLabel(first.root, 'Unfavorite <script>model</script>'), 'native favorites were not hydrated');
  await click(byLabel(first.root, 'Unfavorite <script>model</script>'));
  await until(() => writes.length === 1);
  assert.deepEqual(writes, [[]]);
  first.close();
  const second = createStudioHarness();
  second.client.studioPreferences = nativePreferences;
  await second.open();
  await until(() => byLabel(second.root, 'Favorite <script>model</script>'));
  await click(byLabel(second.root, 'Favorite <script>model</script>'));
  await until(() => writes.length === 2);
  assert.deepEqual(writes[1], ['["p","x"]']);
  second.close();
});

test('archived verification displays its source while retaining the original result', async () => {
  const archivedRef = '["opencode","[\\"p\\",\\"x\\"]"]';
  const h = createStudioHarness({ rpc: { verificationList: async () => ({ records: { [archivedRef]: {
    ref: archivedRef, providerID: 'p', modelID: 'x', label: 'GPT Test', probability: 0.98,
    mismatch: 'match', decision: 'match', matches: [], free: false, source: 'manual', attempts: 1,
    checkedAt: 1000, provenance: { host: 'opencode' },
  } } }) } });
  await h.open('verify-model');
  await until(() => h.root.textContent.includes('GPT Test'));
  assert.match(h.root.textContent, /OpenCode history/);
  assert.match(h.root.textContent, /GPT Test/);
  const pill = h.pills.find(p => p.id === 'check-model').show({ session: h.ctx.sessions.current(), screen: h.screen });
  assert.equal(pill.label, 'Check model', 'archive must not badge a native model route');
  h.close();
});
