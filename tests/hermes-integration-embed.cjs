const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const net = require('node:net');
const { EventEmitter, once } = require('node:events');

test('built embed preserves login, OAuth redirects and refresh, then releases windows, proxy and relay', { timeout: 10000 }, async t => {
  const views = [];
  const proxyCalls = [];
  const session = { async setProxy(value) { proxyCalls.push(value); } };
  class Contents extends EventEmitter {
    constructor() { super(); this.session = session; this.destroyed = false; this.urls = []; }
    setWindowOpenHandler(handler) { this.popup = handler; }
    isDestroyed() { return this.destroyed; }
    async loadURL(url) { this.urls.push(url); this.emit('loaded'); }
    focus() { this.focused = true; }
    close() { this.destroyed = true; this.emit('destroyed'); }
  }
  class WebContentsView {
    constructor(options) { this.options = options; this.webContents = new Contents(); views.push(this); }
  }
  const gui = { Plugin: { define: value => value }, Ipc: { define: value => value } };
  const exports = {};
  const source = fs.readFileSync(path.join(__dirname, '../plugins/hermes-tab/gui-experimental.cjs'), 'utf8');
  vm.runInNewContext(source, {
    exports, console, URL, Map, Set, Promise, setTimeout, clearTimeout,
    require(name) {
      if (name === '@opencode/plugin/gui') return gui;
      if (name === 'solid-js/web') return { template: () => () => undefined, delegateEvents() {} };
      if (name === 'solid-js') return {};
      if (name === 'effect') return { Schema: { String: {}, NullOr: value => value, Struct: value => value } };
      if (name === 'electron') return { WebContentsView };
      return require(name);
    },
  });
  const windows = new EventEmitter();
  const window1 = { id: 1, isDestroyed: () => false };
  const window2 = { id: 2, isDestroyed: () => false };
  const embedded = [];
  const logs = [];
  let ipc;
  let rendererClient;
  // OpenCode 2.5.1 keeps clients by token id across GUI reloads, including an earlier state-only spec.
  const clients = new Map([['hermes-tab.embed', { state() {} }]]);
  let cleanup;
  const context = {
    windows: { get: id => [window1, window2].find(win => win.id === id), list: () => [window1, window2], on(event, fn) { windows.on(event, fn); return () => windows.off(event, fn); } },
    provide(contract, implementation) {
      ipc = implementation;
      rendererClient = clients.get(contract.id);
      if (!rendererClient) {
        rendererClient = Object.fromEntries(Object.keys(contract.methods).map(name => [name, () => ipc[name](undefined, { window: 1 })]));
        clients.set(contract.id, rendererClient);
      }
      return { changed() {} };
    },
    log: { write(...args) { logs.push(args); } },
    embeds: { create(view) {
      const entry = { id: `embed-${embedded.length}`, show(value) { this.visible = value; }, dispose() { this.disposed = true; } };
      embedded.push(entry);
      return entry;
    } },
    onCleanup(fn) { cleanup = fn; },
  };
  exports.default.main(context);
  t.after(() => cleanup());
  assert.equal(typeof rendererClient.show, 'function', 'A legacy cached IPC client must not hide the current controls');
  assert.equal(typeof rendererClient.reload, 'function');
  await Promise.all(views.map(view => once(view.webContents, 'loaded')));
  assert.equal(views.length, 2);
  assert.equal(proxyCalls.length, 1, 'one relay/proxy serves the shared persistent partition');
  for (const view of views) {
    assert.deepEqual(JSON.parse(JSON.stringify(view.options)), { webPreferences: {
      partition: 'persist:hermes-tab', nodeIntegration: false, contextIsolation: true, sandbox: true,
    } });
    assert.equal(view.webContents.urls[0], 'https://hermes.mqj.cc.cd');
  }
  const contents = views[0].webContents;
  ipc.show({}, { window: 1 });
  assert.equal(contents.focused, true);
  const redirected = once(contents, 'loaded');
  assert.equal(contents.popup({ url: 'https://login.example.com/oauth?code=private-code' }).action, 'deny');
  await redirected;
  assert.equal(contents.urls.at(-1), 'https://login.example.com/oauth?code=private-code');
  await ipc.reload({}, { window: 1 });
  assert.equal(contents.urls.at(-1), 'https://hermes.mqj.cc.cd');
  const before = contents.urls.length;
  contents.popup({ url: 'file:///private/local-file' });
  contents.popup({ url: 'http://login.example.com/insecure' });
  assert.equal(contents.urls.length, before);
  for (const eventName of ['will-navigate', 'will-redirect']) {
    let prevented = false;
    contents.emit(eventName, { preventDefault() { prevented = true; } }, 'file:///private/local-file');
    assert.equal(prevented, true);
  }
  contents.emit('did-fail-load', {}, -105, 'URL with private-code', 'https://login.example.com/?code=private-code', true);
  assert.ok(!JSON.stringify(logs).includes('private-code'));
  contents.close();
  assert.equal(ipc.state(1).embedId, null);
  await ipc.reload({}, { window: 1 });
  assert.equal(views.length, 3, 'refresh recreates an embedded view that was destroyed');
  assert.equal(views[2].webContents.urls.at(-1), 'https://hermes.mqj.cc.cd');
  assert.notEqual(ipc.state(1).embedId, null);
  await assert.rejects(ipc.reload({}, { window: 999 }));
  windows.emit('close', window1);
  assert.equal(embedded[0].disposed, true);
  assert.equal(contents.isDestroyed(), true);
  assert.equal(ipc.state(1).embedId, null);
  assert.equal(contents.listenerCount('will-navigate') + contents.listenerCount('will-redirect') + contents.listenerCount('did-fail-load'), 0);
  const port = Number(/:(\d+)$/.exec(proxyCalls[0].proxyRules)[1]);
  await cleanup();
  assert.equal(embedded[1].disposed, true);
  assert.equal(proxyCalls.at(-1).mode, 'direct');
  assert.equal(windows.listenerCount('open') + windows.listenerCount('close'), 0);
  await assert.rejects(new Promise((resolve, reject) => {
    const client = net.connect({ host: '127.0.0.1', port }, () => { client.destroy(); resolve(); });
    client.once('error', reject);
  }), { code: 'ECONNREFUSED' });

  let resumeProxy;
  let configured;
  const configuring = new Promise(resolve => { configured = resolve; });
  session.setProxy = value => {
    proxyCalls.push(value);
    if (value.proxyRules) {
      configured();
      return new Promise(resolve => { resumeProxy = resolve; });
    }
    return Promise.resolve();
  };
  exports.default.main(context);
  await configuring;
  const heldPort = Number(/:(\d+)$/.exec(proxyCalls.at(-1).proxyRules)[1]);
  const unloading = cleanup();
  try {
    await new Promise(setImmediate);
    await assert.rejects(new Promise((resolve, reject) => {
      const client = net.connect({ host: '127.0.0.1', port: heldPort }, () => { client.destroy(); resolve(); });
      client.once('error', reject);
    }), { code: 'ECONNREFUSED' });
  } finally {
    resumeProxy();
    await unloading;
  }
});
