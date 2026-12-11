const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createHermesHarness, plain, flush } = require('./hermes-gui-harness.cjs');
const { elements, button, field, click, input, until, hasClass } = require('./model-studio-harness.cjs');

test('Hermes RPC and cancellation retain the captured source, profile, chat and request id', async t => {
  let finish;
  const h = await createHermesHarness({ rpc: { catalog: () => new Promise(resolve => { finish = resolve; }) } });
  t.after(() => h.dispose());
  const bridge = h.exports.createHermesHost(h.ctx);
  await until(() => bridge.current());
  const target = bridge.current();
  const controller = new AbortController();
  const pending = target.call('catalog', {}, { signal: controller.signal });
  const rejected = assert.rejects(pending, { name: 'AbortError' });
  await until(() => finish);
  h.changeSession();
  controller.abort();
  await rejected;
  const call = h.calls.find(item => item.params?.method === 'catalog');
  const cancel = h.calls.find(item => item.method === 'plugin.model-studio.cancel' && item.params.request_id === call.params.request_id);
  assert.deepEqual(call.route, { connectionId: 'aws', mode: 'remote', profile: 'work', targetProfile: 'remote-work' });
  assert.equal(call.params.session_id, 's1');
  assert.equal(call.params.workspace, '/srv/project');
  assert.ok(cancel, 'Cancellation must reach the backend owning the pending request');
  assert.deepEqual(cancel.route, call.route);
  finish(h.data);
  await assert.rejects(target.call('providerRemove', { providerID: 'p' }), /session|changed|active/i);
});

test('model switching awaits native confirmation, preserves deferred picks, and scopes every reasoning level to the chat', async t => {
  let confirmRequest;
  const h = await createHermesHarness({
    switchModel: async params => params.confirm_expensive_model ? { deferred: true } : { confirm_required: true, confirm_message: 'Expensive model' },
    confirm: async options => { confirmRequest = options; if (options.isStale()) return false; const result = await options.requestConfirmed(); options.finish?.(result); return true; },
  });
  t.after(() => h.dispose());
  const bridge = h.exports.createHermesHost(h.ctx);
  await until(() => bridge.current()?.screen.composer.model());
  const target = bridge.current();
  const selected = await target.screen.composer.setModel({ providerID: 'p', modelID: 'x', variant: 'max' });
  assert.equal(selected, true);
  assert.equal(h.confirms.length, 1);
  assert.equal(target.screen.composer.model().variant, 'max');
  assert.ok(h.notices.some(item => /next turn|queued/i.test(item.message)), 'Deferred selection must remain visibly queued');
  const switches = h.calls.filter(call => call.method === 'config.set' && call.params.key === 'model');
  assert.equal(switches.length, 2);
  assert.equal(switches[0].params.session_id, 's1');
  assert.match(switches[0].params.value, /^x --provider p --session(?: --reasoning max)?$/);
  assert.equal(switches[1].params.confirm_expensive_model, true);
  h.native.requestProfile = async (route, method, params) => { h.calls.push({ route: plain(route), method, params: plain(params) }); return { value: params.value }; };
  for (const variant of ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']) {
    assert.equal(await target.screen.composer.setVariant(variant), true);
    const call = h.calls.at(-1);
    assert.equal(call.params.key, 'reasoning');
    assert.equal(call.params.value, variant);
    assert.equal(call.params.session_id, 's1');
    assert.equal(call.params.scope, 'session');
  }
  h.changeSession();
  assert.equal(confirmRequest.isStale(), true);
  await assert.rejects(confirmRequest.requestConfirmed(), /session|changed|active/i);
});

test('native registrations mount the existing dialog, inspector, settings, side panel and composer popover', async t => {
  const h = await createHermesHarness();
  t.after(() => h.dispose());
  h.exports.default.register(h.ctx);
  const shell = h.mount('titleBar.right', 'studio');
  await until(() => h.calls.some(call => call.method === 'model.options'));
  await flush();
  h.registrations.get('palette:models-info').data.run();
  await until(() => elements(shell.node).some(node => hasClass(node, 'ms-studio-dialog')));
  const dialog = elements(shell.node).find(node => hasClass(node, 'ms-studio-dialog'));
  await until(() => dialog.textContent.includes('Fixture X'));
  assert.equal(elements(dialog).filter(node => node.getAttribute('role') === 'tab').length, 3);
  await click(button(dialog, 'Favorite Fixture X'));
  await until(() => h.calls.some(call => call.params?.method === 'preferencesUpdate'));
  assert.deepEqual(h.calls.find(call => call.params?.method === 'preferencesUpdate').params.input, { favorites: ['["p","x"]'] });
  await click(elements(dialog).find(node => hasClass(node, 'ms-row')));
  assert.ok(dialog.textContent.includes('API endpoint'));
  await click(button(dialog, 'Close inspector'));
  await click(elements(dialog).find(node => node.id === 'ms-tab-providers'));
  assert.ok(dialog.textContent.includes('Add provider'));
  await click(elements(dialog).find(node => node.id === 'ms-tab-verification'));
  assert.ok(dialog.textContent.includes('Style'));
  assert.doesNotMatch(dialog.textContent, /Verify free models|Pause queue/);
  await click(button(dialog, 'Dock side'));
  const workspace = [...h.registrations.entries()].find(([key]) => key.startsWith('workspace:'))?.[1];
  assert.ok(workspace, 'Dock must open a native Hermes tool panel');
  const side = h.mountReact(workspace.render());
  await until(() => side.node.textContent.includes('Fixture X'));
  const settings = h.mountReact(h.settingsPages.get('model-studio').render());
  await until(() => elements(settings.node).some(node => node.getAttribute('aria-label') === 'Universal reasoning efforts'));
  assert.doesNotMatch(settings.node.textContent, /Auto-verify|Background check concurrency|Verification expiry window|Treat unverified/);
  await input(field(settings.node, 'Default provider config scope'), 'project');
  assert.equal(h.settings.defaultProviderScope, 'project');
  assert.equal(field(settings.node, 'Artificial Analysis API key').type, 'password');
  const composer = h.mount('composer.top', 'studio');
  await until(() => composer.node.textContent.includes('Check model'));
  await click(button(composer.node, 'Check model'));
  assert.ok(elements(composer.node).some(node => hasClass(node, 'ms-popover')));
  assert.ok(composer.node.textContent.includes('Run both'));
  assert.equal(elements(h.document).filter(node => node.localName === 'iframe').length, 0);
  assert.equal(h.calls.filter(call => call.params?.method === 'generateText').length, 0);
});

test('slash equivalents consume only exact Studio commands and retain attached or ordinary drafts', async t => {
  const h = await createHermesHarness();
  t.after(() => h.dispose());
  h.exports.default.register(h.ctx);
  h.mount('titleBar.right', 'studio');
  await until(() => h.calls.some(call => call.method === 'model.options'));
  await flush();
  const { handler } = h.registrations.get('composer.middleware:commands').data;
  for (const text of ['/models-info', '/add-provider', '/remove-provider', '/verify-model']) assert.equal(await handler({ text }), null);
  for (const draft of [{ text: 'hello' }, { text: '/models-info extra' }, { text: '/models-info', attachments: [{}] }]) assert.equal(await handler(draft), draft);
});

test('disabling native Studio disposes roots, host subscriptions and pending backend work', async () => {
  const h = await createHermesHarness();
  h.exports.default.register(h.ctx);
  const shell = h.mount('titleBar.right', 'studio');
  await until(() => h.calls.some(call => call.method === 'model.options'));
  await flush();
  h.registrations.get('palette:models-info').data.run();
  await until(() => shell.node.textContent.includes('Fixture X'));
  assert.ok(h.listeners > 0);
  h.dispose();
  assert.equal(h.listeners, 0);
  assert.equal(h.timers.size, 0);
  assert.equal(shell.node.childNodes.length, 0);
});

test('native preferences persist through the pinned owner without widening the public Studio RPC contract', async t => {
  const h = await createHermesHarness();
  t.after(() => h.dispose());
  const bridge = h.exports.createHermesHost(h.ctx);
  await until(() => bridge.current());
  const { client } = bridge.current().session.server;
  assert.deepEqual(plain(await client.studioPreferences.get()), { favorites: [] });
  await client.studioPreferences.set({ favorites: ['["p","x"]'] });
  const call = h.calls.find(item => item.params?.method === 'preferencesUpdate');
  assert.deepEqual(call.params.input, { favorites: ['["p","x"]'] });
  assert.equal(call.route.targetProfile, 'remote-work');
  assert.equal(client.rpc().preferencesUpdate, undefined);
});

test('refused model changes leave the shared Studio dialog open until a later accepted native result', async t => {
  let answer;
  const h = await createHermesHarness({ switchModel: () => new Promise(resolve => { answer = resolve; }) });
  t.after(() => h.dispose());
  h.exports.default.register(h.ctx);
  const shell = h.mount('titleBar.right', 'studio');
  await until(() => h.calls.some(call => call.method === 'model.options'));
  await flush();
  h.registrations.get('palette:models-info').data.run();
  await until(() => shell.node.textContent.includes('Fixture X'));
  await click(button(shell.node, 'Use'));
  await until(() => answer);
  assert.ok(shell.node.textContent.includes('Fixture X'), 'Async switch must not close the picker optimistically');
  answer({ ok: false, message: 'Model refused' });
  await flush();
  assert.ok(shell.node.textContent.includes('Fixture X'), 'Refused switch must leave the picker open');
  assert.ok(h.notices.some(item => item.kind === 'error'));
});

test('declining Hermes expensive-model confirmation keeps the picker open without a second rejection toast', async t => {
  const h = await createHermesHarness({ switchModel: async () => ({ confirm_required: true, confirm_message: 'Expensive' }) });
  t.after(() => h.dispose());
  h.exports.default.register(h.ctx);
  const shell = h.mount('titleBar.right', 'studio');
  await until(() => h.calls.some(call => call.method === 'model.options'));
  await flush();
  h.registrations.get('palette:models-info').data.run();
  await until(() => shell.node.textContent.includes('Fixture X'));
  await click(button(shell.node, 'Use'));
  await until(() => h.confirms.length === 1);
  await flush();
  assert.ok(shell.node.textContent.includes('Fixture X'));
  assert.equal(h.notices.filter(item => item.kind === 'error').length, 0);
  assert.equal(h.calls.filter(item => item.method === 'config.set').length, 1);
});

test('deferred selection survives old metadata and unqualified events until its own route confirms the selected model', async t => {
  const h = await createHermesHarness({ switchModel: async () => ({ deferred: true }) });
  t.after(() => h.dispose());
  const bridge = h.exports.createHermesHost(h.ctx);
  await until(() => bridge.current()?.screen.composer.model());
  const target = bridge.current();
  await target.screen.composer.setModel({ providerID: 'p', modelID: 'queued', variant: 'low' });
  h.emit({ type: 'session.info', session_id: 's1', data: { model: 'x', provider: 'p' } });
  await flush();
  assert.equal(target.screen.composer.model().modelID, 'queued');
  assert.equal(target.screen.composer.model().variant, 'low');
  await target.screen.composer.setModel({ providerID: 'p', modelID: 'x', variant: 'max' });
  h.emit({ type: 'session.info', session_id: 's1', data: { model: 'x', provider: 'p', reasoning_effort: 'high' } });
  await flush();
  assert.equal(target.screen.composer.model().variant, 'max', 'Old effort metadata must not overwrite a deferred same-model pick');
});

test('visit guards reject old handles when a chat is left and reopened and ambiguous owners fail closed', async t => {
  const h = await createHermesHarness();
  t.after(() => h.dispose());
  const bridge = h.exports.createHermesHost(h.ctx);
  await until(() => bridge.current());
  const old = bridge.current();
  h.changeSession('s2');
  await until(() => bridge.current()?.sessionID === 's2');
  h.changeSession('s1');
  await until(() => bridge.current()?.sessionID === 's1');
  await assert.rejects(old.screen.composer.setModel({ providerID: 'p', modelID: 'x' }), /session|changed|active/i);
  h.state.focusedSessionOwner.set(null);
  assert.equal(bridge.current(), undefined);
  assert.equal(h.calls.filter(call => call.method === 'config.set').length, 0);
});

test('composer and native row badges update from exact Hermes evidence and ignore archived OpenCode history', async t => {
  const h = await createHermesHarness();
  t.after(() => h.dispose());
  const ref = '["p","x"]';
  const record = { ref, providerID: 'p', modelID: 'x', label: 'Reference X', probability: .8, mismatch: 'match',
    decision: 'match', matches: [], free: false, source: 'manual', attempts: 1, checkedAt: Date.now(), provenance: { host: 'hermes' } };
  h.records[JSON.stringify(['opencode', ref])] = { ...record, provenance: { host: 'opencode' } };
  h.exports.default.register(h.ctx);
  h.mount('titleBar.right', 'studio');
  await until(() => h.calls.some(call => call.method === 'model.options'));
  await flush();
  const composer = h.mount('composer.top', 'studio');
  await until(() => composer.node.textContent.includes('Check model'));
  let decoration = h.registrations.get('modelMenu.row:verification').data.decorate({ provider: 'p', model: 'x' });
  assert.ok(!decoration?.badge, 'Imported evidence must not badge an unverified native model');
  h.records[ref] = record;
  h.emit({ type: 'plugin.model-studio.verificationUpdated', connectionId: 'aws', profile: 'remote-work', payload: { ref } });
  await until(() => composer.node.textContent.includes('Reference X'));
  decoration = h.registrations.get('modelMenu.row:verification').data.decorate({ provider: 'p', model: 'x' });
  assert.match(decoration.badge, /Reference X/);
});

test('disable cancels pending generation and abort listeners are removed without dispatching later work', async () => {
  let finish;
  const h = await createHermesHarness({ rpc: { generateText: () => new Promise(resolve => { finish = resolve; }) } });
  const bridge = h.exports.createHermesHost(h.ctx);
  await until(() => bridge.current());
  const target = bridge.current();
  const signal = target.session.server.client.studioSignal;
  const pending = target.call('generateText', { prompt: 'synthetic fixture', model: { providerID: 'p', id: 'x', variant: 'high' } }, { signal });
  const rejected = assert.rejects(pending, { name: 'AbortError' });
  await until(() => finish);
  h.dispose();
  await rejected;
  assert.equal(signal.aborted, true, 'Disable must abort detector downloads and backoff through the shared signal');
  const request = h.calls.find(item => item.params?.method === 'generateText');
  assert.ok(h.calls.some(item => item.method === 'plugin.model-studio.cancel' && item.params.request_id === request.params.request_id));
  finish({ ok: true, text: 'fixture' });
  await flush();
  await assert.rejects(target.call('verificationSave', {}), /session|changed|active/i);
  assert.equal(h.listeners, 0);
});

test('Webapp REST fallback is captured to the exact ambient owner and cancellation stays on that owner', async t => {
  const h = await createHermesHarness();
  t.after(() => h.dispose());
  h.native.profileRoutes = async () => { throw new Error('No Desktop registry in Webapp'); };
  h.native.request = async (method, params) => method === 'model.options' ? { provider: 'p', model: 'x' } : { value: 'high' };
  let finish;
  const restCalls = [];
  h.ctx.rest = async (path, options) => {
    restCalls.push({ path, ...plain(options) });
    if (path === '/cancel') return { ok: true };
    return new Promise(resolve => { finish = resolve; });
  };
  const bridge = h.exports.createHermesHost(h.ctx);
  await until(() => bridge.current());
  const target = bridge.current();
  const pending = target.call('catalog', { catalogOnly: true });
  const rejected = assert.rejects(pending, { name: 'AbortError' });
  await until(() => finish);
  h.changeSession();
  await rejected;
  assert.equal(restCalls[0].path, '/rpc');
  assert.equal(restCalls[0].method, 'POST');
  assert.equal(restCalls[0].body.session_id, 's1');
  assert.equal(restCalls[0].body.workspace, '/srv/project');
  assert.equal(restCalls[1].path, '/cancel');
  assert.equal(restCalls[1].body.request_id, restCalls[0].body.request_id);
  finish(h.data);
  h.state.connectionId.set('different');
  await assert.rejects(target.call('settingsUpdate', { aaUsePro: false }), /session|changed|active/i);
});

test('a pinned RPC failure cannot retry on ambient REST and duplicate profile routes cannot acquire a target', async t => {
  const h = await createHermesHarness();
  t.after(() => h.dispose());
  const bridge = h.exports.createHermesHost(h.ctx);
  await until(() => bridge.current());
  const target = bridge.current();
  h.native.requestProfile = async () => { throw new Error('Pinned backend unavailable'); };
  await assert.rejects(target.call('catalog', {}), /Pinned backend unavailable/);
  h.native.profileRoutes = async () => [
    { connectionId: 'aws', mode: 'remote', profile: 'work', targetProfile: 'a' },
    { connectionId: 'aws', mode: 'remote', profile: 'work', targetProfile: 'b' },
  ];
  h.changeSession();
  await flush();
  assert.equal(bridge.current(), undefined);
});

test('a focused remote tile never forwards the ambient machine workspace to its backend', async t => {
  const h = await createHermesHarness({ rpc: { providerSave: async () => ({ ok: true }) } });
  t.after(() => h.dispose());
  h.state.connectionId.set('local');
  h.state.profile.set('default');
  h.state.activeSessionId.set('primary');
  h.state.cwd.set('C:\\Users\\fixture\\local-project');
  const bridge = h.exports.createHermesHost(h.ctx);
  await until(() => bridge.current());
  await bridge.current().call('providerSave', { providerID: 'p', baseURL: 'https://fixture.invalid', scope: 'project' });
  const call = h.calls.find(item => item.params?.method === 'providerSave');
  assert.equal(call.route.connectionId, 'aws');
  assert.equal(call.params.session_id, 's1');
  assert.equal(call.params.workspace, undefined, 'Backend must derive a secondary tile workspace from its own session');
});

test('composer contributions show controls only for their own live chat', async t => {
  const h = await createHermesHarness();
  t.after(() => h.dispose());
  h.exports.default.register(h.ctx);
  await until(() => h.calls.some(call => call.method === 'model.options'));
  await flush();
  h.sdk.useComposerSession = () => ({ sessionId: null, storedSessionId: null });
  const draft = h.mount('composer.top', 'studio');
  assert.equal(draft.node.textContent.includes('Check model'), false, 'Fresh drafts cannot target a different focused chat');
  h.sdk.useComposerSession = () => ({ sessionId: 'other', storedSessionId: 'other-stored' });
  const other = h.mount('composer.top', 'studio');
  assert.equal(other.node.textContent.includes('Check model'), false);
});

test('native Settings confirms history removal and cancellation preserves saved evidence', async t => {
  const h = await createHermesHarness();
  t.after(() => h.dispose());
  h.records['["p","x"]'] = { ref: '["p","x"]', providerID: 'p', modelID: 'x', label: null, probability: null,
    decision: 'failed', matches: [], free: false, source: 'manual', attempts: 1, checkedAt: Date.now() };
  h.exports.default.register(h.ctx);
  const shell = h.mount('titleBar.right', 'studio');
  await until(() => h.calls.some(call => call.method === 'model.options'));
  await flush();
  const settings = h.mountReact(h.settingsPages.get('model-studio').render());
  await until(() => !button(settings.node, 'Clear history').disabled);
  await click(button(settings.node, 'Clear history'));
  await until(() => shell.node.textContent.includes('Clear verification history?'));
  await click(button(shell.node, 'Cancel'));
  assert.equal(Object.keys(h.records).length, 1);
  assert.equal(h.calls.filter(call => call.params?.method === 'verificationClear').length, 0);
  await click(button(settings.node, 'Clear history'));
  await click(button(shell.node, 'Clear all'));
  await until(() => Object.keys(h.records).length === 0);
  assert.equal(h.calls.filter(call => call.params?.method === 'verificationClear').length, 1);
});
