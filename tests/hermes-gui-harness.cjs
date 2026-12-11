const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { pathToFileURL } = require('node:url');
const { webcrypto } = require('node:crypto');
const { createDocument } = require('./model-studio-harness.cjs');

const pluginDir = path.resolve(__dirname, '../plugins/local-model-info');
const pluginRequire = createRequire(path.join(pluginDir, 'package.json'));
const plain = value => JSON.parse(JSON.stringify(value));
const flush = () => new Promise(setImmediate);
let compiled;

async function compile() {
  assert.ok(fs.existsSync(path.join(pluginDir, 'src/hermes/plugin.ts')), 'Native Hermes adapter entry is missing');
  const { build } = await import(pathToFileURL(pluginRequire.resolve('vite')).href);
  const solid = pluginRequire('vite-plugin-solid');
  const source = file => JSON.stringify(path.join(pluginDir, 'src', file).replaceAll('\\', '/'));
  const result = await build({
    configFile: false, root: pluginDir, logLevel: 'error',
    plugins: [solid.default ? solid.default() : solid(), {
      name: 'studio-rpc-contract',
      resolveId(id) { if (id === '@opencode/plugin/rpc') return '\0studio-rpc'; if (id.endsWith('studio-test-entry')) return '\0studio-test-entry'; },
      load(id) {
        if (id === '\0studio-rpc') return 'export const Rpc = { define: value => value };';
        if (id === '\0studio-test-entry') return `export * from ${source('hermes/plugin.ts')}; export {default} from ${source('hermes/plugin.ts')};
          export {getStudioStore} from ${source('gui/services/studioStore.ts')}; export {BUNDLED_CCFP_DATASET} from ${source('shared/ccfingerprint-data.ts')};`;
      },
    }],
    build: { write: false, minify: false, target: 'esnext',
      lib: { entry: 'studio-test-entry', formats: ['cjs'], fileName: () => 'hermes.cjs' },
      rollupOptions: { external: ['react', '@hermes/plugin-sdk', 'solid-js', 'solid-js/store', 'solid-js/web'] },
    },
  });
  return (Array.isArray(result) ? result : [result]).flatMap(item => item.output).find(item => item.type === 'chunk' && item.isEntry).code;
}

function atom(value) {
  const listeners = new Set();
  return { get: () => value, listen(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    set(next) { value = next; for (const fn of [...listeners]) fn(next); }, get listenerCount() { return listeners.size; } };
}

async function createHermesHarness(options = {}) {
  const code = await (compiled ??= compile());
  const document = createDocument();
  document.head = document.createElement('head');
  document.appendChild(document.head);
  const registrations = new Map(), settingsPages = new Map(), cleanups = [], calls = [], notices = [], events = new Map(), timers = new Set();
  const clock = {
    setTimeout(fn, ms) { const timer = (options.setTimeout ?? setTimeout)(() => { timers.delete(timer); fn(); }, ms); timers.add(timer); return timer; },
    clearTimeout(timer) { (options.clearTimeout ?? clearTimeout)(timer); timers.delete(timer); },
  };
  const route = { connectionId: 'aws', mode: 'remote', profile: 'work', targetProfile: 'remote-work' };
  const state = {
    activeSessionId: atom('s1'), focusedSessionId: atom('s1'), focusedStoredSessionId: atom('stored-1'),
    focusedSessionOwner: atom({ connectionId: 'aws', profile: 'work' }),
    connectionId: atom('aws'), profile: atom('work'), cwd: atom('/srv/project'), gateway: atom('open'), model: atom('x'),
  };
  const variants = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
  let model = { provider: 'p', model: 'x', variant: 'high' }, disposed = false;
  const data = { models: [{ id: 'x', name: 'Fixture X', providerID: 'p', provider: 'Fixture provider', selectionKey: 'fixture', variants,
    price: { input: 0, output: 2, currency: 'USD', source: 'Provider API' }, limit: { context: 4000, output: null }, metadata: {},
    endpoint: { mode: 'auto', effective: 'chat-completions', source: 'metadata', editable: true } }],
    providers: [{ id: 'p', status: 'Loaded', limits: null }], updatedAt: '2026-12-11T00:00:00.000Z', usage: null };
  const settings = { aaUsePro: false, universalReasoningEfforts: true, defaultProviderScope: 'global', displayStyle: 'slug', providerDiscoverOverrides: {} };
  const records = {};
  const handlers = {
    catalog: async () => plain(data), analysis: async () => ({ status: 'Loaded', models: [] }), providersList: async () => ({ providers: [] }),
    settingsGet: async () => plain(settings), settingsUpdate: async input => Object.assign(settings, input),
    preferencesGet: async () => ({ favorites: [] }), preferencesUpdate: async input => ({ favorites: input.favorites }),
    verificationList: async () => ({ records: plain(records) }), styleBankList: async () => ({ templates: [] }),
    verificationBegin: async () => ({ ok: true, provenance: { host: 'hermes', route: 'a'.repeat(64), endpoint: 'chat-completions' } }),
    verificationClear: async () => { for (const ref of Object.keys(records)) delete records[ref]; return { ok: true }; },
    verificationSave: async ({ ref, entry }) => { records[ref] = plain(entry); return { ok: true }; },
    modelEndpointSet: async ({ mode }) => { data.models[0].endpoint.mode = mode; return { ok: true }; },
    generateText: async () => assert.fail('Native GUI development must never call a live model'),
    ...options.rpc,
  };
  const native = {
    state, profileRoutes: async () => [plain(route)],
    request: () => assert.fail('Native Studio must not use ambient gateway RPC'),
    requestProfile: async (captured, method, params, timeoutMs) => {
      calls.push({ route: plain(captured), method, params: plain(params), timeoutMs });
      if (method === 'plugin.model-studio.cancel') return { ok: true };
      if (method === 'plugin.model-studio.call') {
        assert.ok(handlers[params.method], `Unexpected Studio RPC: ${params.method}`);
        return handlers[params.method](params.input, params);
      }
      if (method === 'model.options') return { provider: model.provider, model: model.model,
        providers: [{ slug: 'p', name: 'Fixture provider', models: ['x'], capabilities: { x: { reasoning_efforts: variants } } }] };
      if (method === 'config.get' && params.key === 'reasoning') return { value: model.variant };
      if (method === 'config.set') {
        if (options.switchModel) return options.switchModel(params);
        if (params.key === 'reasoning') { model.variant = params.value; return { value: params.value }; }
        model = { ...model, model: params.value.split(' --provider ')[0], provider: params.value.split(' --provider ')[1]?.split(' ')[0] };
        return { value: model.model, model: model.model, provider: model.provider };
      }
      assert.fail(`Unexpected native RPC: ${method}`);
    },
    notify: input => notices.push(plain(input)), notifyError: (err, message) => notices.push({ kind: 'error', message }),
    navigate: to => calls.push({ method: 'navigate', to }),
    openWorkspace: (id, input) => { registrations.set(`workspace:${id}`, input); return () => registrations.delete(`workspace:${id}`); },
  };
  const ctx = {
    source: 'plugin:model-studio', storage: { get: (_key, fallback) => fallback, set() {}, remove() {} },
    register: contribution => { registrations.set(`${contribution.area}:${contribution.id}`, contribution); return () => registrations.delete(`${contribution.area}:${contribution.id}`); },
    registerSettingsPage: page => { settingsPages.set(page.id, page); return () => settingsPages.delete(page.id); },
    onDispose: fn => cleanups.push(fn),
    onEvent: (type, fn) => { const set = events.get(type) ?? new Set(); set.add(fn); events.set(type, set); return () => set.delete(fn); },
    rest: () => assert.fail('Pinned RPC must not silently fall back to ambient REST'),
    os: { writeClipboard: async () => true },
    setInterval: (fn, ms) => { const timer = setInterval(fn, ms); timers.add(timer); return () => { clearInterval(timer); timers.delete(timer); }; },
    setTimeout: (fn, ms) => { const timer = clock.setTimeout(fn, ms); return () => clock.clearTimeout(timer); },
  };
  const confirms = [];
  const sdk = { host: native, TITLEBAR_AREAS: { right: 'titleBar.right' }, PANES_AREA: 'panes',
    COMPOSER_AREAS: { top: 'composer.top', actions: 'composer.actions', middleware: 'composer.middleware' },
    PALETTE_AREA: 'palette', KEYBINDS_AREA: 'keybinds', MODEL_MENU_ROW_AREA: 'modelMenu.row',
    useComposerSession: () => ({ sessionId: 's1', storedSessionId: 'stored-1' }),
    pluginSettingsHref: () => '/settings?section=plugins&plugin=model-studio',
    writeClipboardText: async text => calls.push({ method: 'clipboard', text }),
    surfaceModelSwitchConfirm: async input => { confirms.push(input); return options.confirm ? options.confirm(input) : false; },
  };
  let reactEffects;
  const react = { createElement: (type, props, ...children) => ({ type, props: { ...props, ...(children.length ? { children } : {}) } }),
    useRef: value => ({ current: value }), useEffect: effect => { reactEffects.push(effect); } };
  const saved = new Map();
  const sandbox = vm.createContext({ document, window: { document }, console, AbortController, AbortSignal, crypto: webcrypto,
    TextEncoder, TextDecoder, Response, Blob, URL, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, setInterval, clearInterval, queueMicrotask,
    fetch: options.fetch ?? (() => assert.fail('Hermes GUI tests must not download or call providers')),
    localStorage: { getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, String(value)), removeItem: key => saved.delete(key) } });
  const modules = new Map([['react', react], ['@hermes/plugin-sdk', sdk]]);
  function load(id) {
    if (modules.has(id)) return modules.get(id);
    const files = { 'solid-js': 'solid-js/dist/solid.cjs', 'solid-js/store': 'solid-js/store/dist/store.cjs', 'solid-js/web': 'solid-js/web/dist/web.cjs' };
    assert.ok(files[id] || id === 'studio', `Unexpected native GUI import: ${id}`);
    const filename = id === 'studio' ? 'hermes-compiled.cjs' : pluginRequire.resolve(files[id]);
    const source = id === 'studio' ? code : fs.readFileSync(filename, 'utf8');
    const module = { exports: {} };
    modules.set(id, module.exports);
    vm.runInContext(`(function(require,module,exports){\n${source}\n})`, sandbox, { filename })(load, module, module.exports);
    modules.set(id, module.exports);
    return module.exports;
  }
  const exports = load('studio');
  const mounts = new Set();
  function mountReact(element) {
    const effects = [];
    reactEffects = effects;
    let rendered = element;
    while (typeof rendered.type === 'function') rendered = rendered.type(rendered.props);
    const node = document.createElement(rendered.type);
    document.body.append(node);
    rendered.props.ref.current = node;
    const disposers = effects.map(fn => fn());
    const dispose = () => { if (!mounts.delete(dispose)) return; for (const fn of disposers) fn?.(); node.remove(); };
    mounts.add(dispose);
    return { node, dispose };
  }
  return { exports, ctx, native, sdk, state, calls, notices, registrations, settingsPages, confirms, data, settings, records, handlers, document, timers, saved,
    flush, plain, mountReact,
    mount(area, id) { const contribution = registrations.get(`${area}:${id}`); assert.ok(contribution, `Missing contribution: ${area}:${id}`); return mountReact(contribution.render()); },
    emit(event) { for (const fn of events.get('*') ?? []) fn(event); for (const fn of events.get(event.type) ?? []) fn(event); },
    changeSession(id = 's2') { state.focusedSessionId.set(id); state.activeSessionId.set(id); state.focusedStoredSessionId.set(`stored-${id}`); },
    dispose() { if (disposed) return; disposed = true; for (const fn of cleanups.splice(0).reverse()) fn(); for (const fn of [...mounts]) fn();
      for (const timer of [...timers]) { clearInterval(timer); clock.clearTimeout(timer); } timers.clear(); },
    get listeners() { return Object.values(state).reduce((sum, item) => sum + item.listenerCount, 0); },
  };
}

module.exports = { createHermesHarness, plain, flush };
