const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { createHash, webcrypto } = require('node:crypto');

const pluginDir = path.join(__dirname, '../plugins/local-model-info');
const pluginRequire = createRequire(path.join(pluginDir, 'package.json'));
const { parseFragment } = pluginRequire('parse5');
const flush = () => new Promise(setImmediate);
const plain = value => JSON.parse(JSON.stringify(value));

// shortcut: this DOM adapter covers rendering/events, not layout or browser focus; use a browser for those checks.
function createDocument() {
  let document;
  class Node {
    constructor(name, type = 1, data = '') {
      this.nodeName = type === 1 ? name.toUpperCase() : name;
      this.tagName = this.nodeName;
      this.localName = name;
      this.nodeType = type;
      this.data = data;
      this.childNodes = [];
      this.parentNode = null;
      this.ownerDocument = document;
      this.attributes = {};
      this.listeners = new Map();
      this.style = { setProperty(k, v) { this[k] = String(v); }, removeProperty(k) { delete this[k]; } };
      this.value = '';
      this.disabled = false;
      this.hidden = false;
      if (name === 'template') this.content = new Node('#document-fragment', 11);
    }
    get firstChild() { return this.childNodes[0] ?? null; }
    get nextSibling() { return this.parentNode?.childNodes[this.parentNode.childNodes.indexOf(this) + 1] ?? null; }
    get parentElement() { return this.parentNode?.nodeType === 1 ? this.parentNode : null; }
    get children() { return this.childNodes.filter(n => n.nodeType === 1); }
    get textContent() { return this.nodeType === 3 ? this.data : this.nodeType === 8 ? '' : this.childNodes.map(n => n.textContent).join(''); }
    set textContent(value) {
      if (this.nodeType === 3) { this.data = String(value); return; }
      this.replaceChildren(...(value === '' ? [] : [document.createTextNode(String(value))]));
    }
    get className() { return this.getAttribute('class') ?? ''; }
    set className(value) { this.setAttribute('class', value); }
    set innerHTML(html) {
      const convert = parsed => {
        const node = new Node(parsed.tagName ?? parsed.nodeName, parsed.nodeName === '#text' ? 3 : parsed.nodeName === '#comment' ? 8 : parsed.tagName ? 1 : 11, parsed.value ?? parsed.data ?? '');
        for (const attr of parsed.attrs ?? []) node.setAttribute(attr.name, attr.value);
        for (const child of parsed.childNodes ?? []) node.appendChild(convert(child));
        return node;
      };
      (this.content ?? this).replaceChildren(...parseFragment(html).childNodes.map(convert));
    }
    appendChild(node) { return this.insertBefore(node, null); }
    append(...nodes) { for (const node of nodes) this.appendChild(typeof node === 'string' ? document.createTextNode(node) : node); }
    insertBefore(node, anchor) {
      if (node === anchor) return node;
      if (node.nodeType === 11) { for (const child of [...node.childNodes]) this.insertBefore(child, anchor); return node; }
      node.remove();
      const index = anchor == null ? this.childNodes.length : this.childNodes.indexOf(anchor);
      assert.ok(index >= 0, 'DOM insertion anchor must belong to its parent');
      this.childNodes.splice(index, 0, node);
      node.parentNode = this;
      return node;
    }
    removeChild(node) {
      const index = this.childNodes.indexOf(node);
      assert.ok(index >= 0, 'DOM removal must target a child');
      this.childNodes.splice(index, 1);
      node.parentNode = null;
      return node;
    }
    replaceChild(node, previous) { this.insertBefore(node, previous); this.removeChild(previous); return previous; }
    replaceChildren(...nodes) { for (const child of [...this.childNodes]) this.removeChild(child); this.append(...nodes); }
    remove() { this.parentNode?.removeChild(this); }
    cloneNode(deep) {
      const copy = new Node(this.localName, this.nodeType, this.data);
      for (const [name, value] of Object.entries(this.attributes)) copy.setAttribute(name, value);
      if (deep) for (const child of this.childNodes) copy.appendChild(child.cloneNode(true));
      return copy;
    }
    setAttribute(name, value) {
      this.attributes[name] = String(value);
      if (['disabled', 'hidden', 'open'].includes(name)) this[name] = true;
      if (['value', 'type', 'title', 'id'].includes(name)) this[name] = String(value);
    }
    getAttribute(name) { return this.attributes[name] ?? null; }
    removeAttribute(name) { delete this.attributes[name]; if (['disabled', 'hidden', 'open'].includes(name)) this[name] = false; }
    addEventListener(type, handler) { const list = this.listeners.get(type) ?? []; list.push(handler); this.listeners.set(type, list); }
    removeEventListener(type, handler) { this.listeners.set(type, (this.listeners.get(type) ?? []).filter(fn => fn !== handler)); }
    dispatchEvent(event) {
      event.target = this;
      for (let current = this; current; current = event.bubbles && !event.cancelBubble ? current.parentNode : null) {
        Object.defineProperty(event, 'currentTarget', { value: current, configurable: true });
        for (const handler of current.listeners.get(event.type) ?? []) handler.call(current, event);
        current['on' + event.type]?.call(current, event);
      }
      return !event.defaultPrevented;
    }
    focus() { document.activeElement = this; }
    showModal() { this.open = true; }
    close() { if (!this.open) return; this.open = false; this.dispatchEvent(event('close', { bubbles: false })); }
  }
  document = new Node('#document', 9);
  document.createElement = name => new Node(name);
  document.createElementNS = (_ns, name) => new Node(name);
  document.createTextNode = value => new Node('#text', 3, String(value));
  document.importNode = (node, deep) => node.cloneNode(deep);
  document.body = document.createElement('body');
  document.appendChild(document.body);
  return document;
}

function event(type, init = {}) {
  return { type, bubbles: true, cancelBubble: false, defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.cancelBubble = true; }, ...init };
}
function elements(root) { return root ? [root, ...root.childNodes.flatMap(elements)].filter(n => n.nodeType === 1) : []; }
function hasClass(node, name) { return node.className.split(/\s+/).includes(name); }
function byLabel(root, label) { return elements(root).find(n => n.getAttribute('aria-label') === label); }
function button(root, label) { const node = elements(root).find(n => n.localName === 'button' && (n.getAttribute('aria-label') === label || n.textContent.trim() === label)); assert.ok(node, `Missing button: ${label}`); return node; }
function field(root, label) {
  const labelled = byLabel(root, label);
  const wrapper = elements(root).find(n => n.localName === 'label' && n.children.some(child => child.localName === 'span' && child.textContent === label));
  const node = labelled ?? elements(wrapper).find(n => ['input', 'select'].includes(n.localName));
  assert.ok(node, `Missing field: ${label}`);
  return node;
}
async function fire(node, type, init) { assert.ok(node, `Missing event target: ${type}`); node.dispatchEvent(event(type, init)); await flush(); }
async function click(node) { assert.ok(!node.disabled, `Cannot click disabled button: ${node.textContent}`); await fire(node, 'click'); }
async function input(node, value, type = node.localName === 'select' ? 'change' : 'input') { assert.ok(!node.disabled, 'Cannot edit disabled input'); node.value = value; await fire(node, type); }
async function until(predicate, message = 'GUI did not settle') { for (let i = 0; i < 100; i++) { if (predicate()) return; await flush(); } assert.ok(predicate(), message); }

function createStudioHarness(options = {}) {
  const document = createDocument();
  const saved = options.saved ?? new Map();
  const commands = [], pills = [], calls = [], selections = [], variantSelections = [], toasts = [], downloads = [], registrations = new Map();
  let chosen = { providerID: 'p', modelID: 'x', variant: 'high' }, root, disposeDialog, pending;
  const variants = ['none', 'high'];
  const selectionKey = createHash('sha256').update(JSON.stringify(['p', 'x', variants])).digest('hex');
  const row = { selectionKey, id: 'x', name: '<script>model</script>', providerID: 'p', provider: 'Provider', price: { input: 0, output: 2, currency: 'USD', source: 'Provider API' }, limit: { context: 4000, output: null }, variants, metadata: { description: '<script>unsafe</script>' }, endpoint: { mode: 'auto', effective: 'chat-completions', detected: 'chat-completions', source: 'metadata', editable: true } };
  const data = { models: [row], providers: [{ id: 'p', status: 'Provider API loaded', limits: null }], updatedAt: '2026-12-08T00:00:00.000Z', usage: null };
  const settings = { aaUsePro: false, autoVerifyFree: false, autoVerifyConcurrency: 1, autoVerifyStaleDays: 30, autoVerifyAllowConfigZero: false, universalReasoningEfforts: true, defaultProviderScope: 'global', displayStyle: 'slug', providerDiscoverOverrides: {} };
  const handlers = {
    catalog: async () => plain(pending ? await pending : data),
    analysis: async () => ({ status: 'Loaded', models: plain(options.analysisModels ?? [{ id: 'aa-x', slug: 'x', name: 'X (high)', version: '5', evaluations: { artificial_analysis_intelligence_index: 50, other_benchmark: 17 }, speed: 100, latency: 1, costPerTask: 2 }]) }),
    providersList: async () => ({ providers: [] }),
    settingsGet: async () => settings,
    verificationList: async () => ({ records: {} }),
    styleBankList: async () => ({ templates: [] }),
    connectAnalysis: async () => ({ connected: true }),
    modelEndpointSet: async ({ providerID, modelID, mode }) => {
      const model = data.models.find(m => m.providerID === providerID && m.id === modelID);
      model.endpoint = { ...model.endpoint, mode, effective: mode === 'auto' ? model.endpoint.detected : mode === 'provider-default' ? 'chat-completions' : mode, source: mode === 'auto' ? 'metadata' : 'manual' };
      return { ok: true };
    },
    ...options.rpc,
  };
  const rpc = new Proxy({}, { get: (_target, name) => name === 'events' ? undefined : async (input, callOptions) => {
    calls.push({ name, input: plain(input), options: callOptions });
    assert.equal(callOptions?.location?.directory, 'D:\\fixture', `${String(name)} must use the session location`);
    assert.ok(handlers[name], `Unexpected RPC: ${String(name)}`);
    return handlers[name](input, callOptions);
  } });
  const client = { session: { prompt: () => assert.fail('GUI must not alter conversation history') }, rpc: () => rpc,
    model: { list: async input => { calls.push({ name: 'model.list', input: plain(input) }); return { data: [{ id: 'x', providerID: 'p', variants: variants.map(id => ({ id })) }] }; } } };
  let current = { key: 'sidecar\ns', visit: {}, directory: 'D:\\fixture', server: { id: 'sidecar', client } };
  const screen = { composer: { model: () => chosen, setModel: model => { selections.push(plain(model)); chosen = { ...chosen, ...model }; return true; }, setVariant: variant => { variantSelections.push(variant); chosen.variant = variant; return true; } } };
  const gui = { Plugin: { define: plugin => plugin } };
  for (const kind of ['Command', 'ComposerPill', 'Style', 'Panel', 'MenuItem', 'SettingsPage']) gui[kind] = kind;
  const sandbox = vm.createContext({ document, window: { document }, console, AbortController, AbortSignal, crypto: webcrypto, TextEncoder, TextDecoder, Response, Blob, URL,
    setTimeout, clearTimeout, queueMicrotask, fetch: url => { downloads.push(String(url)); assert.fail('Studio tests must not download or call live models'); },
    localStorage: { getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, String(value)), removeItem: key => saved.delete(key) } });
  const modules = new Map([['@opencode/plugin/gui', gui], ['@opencode/plugin/rpc', { Rpc: { define: definition => definition } }]]);
  const files = { 'solid-js': 'solid-js/dist/solid.cjs', 'solid-js/store': 'solid-js/store/dist/store.cjs', 'solid-js/web': 'solid-js/web/dist/web.cjs', studio: path.join(pluginDir, 'gui-experimental.cjs') };
  function load(id) {
    if (modules.has(id)) return modules.get(id);
    assert.ok(files[id], `Unexpected VM import: ${id}`);
    const filename = id === 'studio' ? files[id] : pluginRequire.resolve(files[id]);
    const module = { exports: {} };
    modules.set(id, module.exports);
    vm.runInContext(`(function(require,module,exports){\n${fs.readFileSync(filename, 'utf8')}\n})`, sandbox, { filename })(load, module, module.exports);
    modules.set(id, module.exports);
    return module.exports;
  }
  const solid = load('solid-js'), web = load('solid-js/web');
  const host = tag => props => {
    assert.ok(solid.getOwner(), 'Host components require a Solid owner');
    const node = document.createElement(tag);
    if (props.title) node.append(props.title);
    web.spread(node, props);
    if (props.footer) web.insert(node, () => props.footer);
    return node;
  };
  const ctx = { id: 'local-model-info', sessions: { current: () => current }, screen: { current: () => screen },
    add: (kind, value) => { if (kind === gui.Command) commands.push(value); else if (kind === gui.ComposerPill) pills.push(value); else registrations.set(kind, value); },
    toast: { show: toast => toasts.push(plain(toast)) },
    layout: { open() {}, settings() {} },
    ui: { Button: host('button'), SettingsLayout: host('section'), SettingsSection: host('section'), SettingsRow: host('div'), Switch: host('input'), Select: host('select'),
      TextInput: props => host('input')(solid.mergeProps(props, { 'aria-label': props.label, onInput: e => props.onInput(e.currentTarget.value) })) },
    dialogs: { open: render => {
      disposeDialog?.();
      const mount = document.createElement('div');
      document.body.append(mount);
      let dispose;
      const handle = { close: () => { dispose?.(); dispose = undefined; mount.remove(); } };
      dispose = web.render(() => render(handle), mount);
      root = mount.firstChild;
      disposeDialog = handle.close;
      return handle;
    } } };
  load('studio').default.setup(ctx);
  return { commands, pills, calls, selections, variantSelections, toasts, registrations, handlers, data, client, ctx, screen, document, saved,
    get root() { return root; }, get chosen() { return chosen; },
    open: async (id = 'models-info') => { const command = commands.map(fn => fn()).find(cmd => cmd.id === id); assert.ok(command, `Missing command: ${id}`); command.run(); await flush(); },
    close: () => disposeDialog?.(),
    assertRequests: () => {
      assert.deepEqual(downloads, [], 'Studio must not download or call live models');
      for (const call of calls) {
        if (call.name === 'model.list') continue;
        assert.ok(handlers[call.name], `Unexpected RPC: ${String(call.name)}`);
        assert.equal(call.options?.location?.directory, 'D:\\fixture', `${String(call.name)} must use the session location`);
      }
    },
    changeSession: () => { current = { ...current, key: 'sidecar\nother', visit: {} }; },
    defer: promise => { pending = promise; },
    renderSettings: () => { ctx.dialogs.open(() => registrations.get(gui.SettingsPage).render({})); },
  };
}

module.exports = { createStudioHarness, elements, hasClass, byLabel, button, field, fire, click, input, until };
