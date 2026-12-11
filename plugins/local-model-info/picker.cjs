const { Command, ComposerPill, Plugin } = require('@opencode/plugin/gui');
const { createComponent, createSignal, createRoot, getOwner, runWithOwner, onCleanup } = require('solid-js');
const { insert } = require('solid-js/web');
const { DEFAULT_BENCHMARK, matchAnalysis, metrics, rankModels, filterModels, toCSV, modelRef } = require('./explorer.cjs');
const { generateChallenges, decodeDetector, analyzeSharedOutputs } = require('./dubias-detector.cjs');

const DUBIAS_ORIGIN = 'https://mani-moh.github.io';
const DUBIAS_DATA_PATH = '/dubias/data';
let verifiedDetector;
const activeChecks = new Map();
const CHECK_TIMEOUT_MS = 90_000;
const timeoutError = () => Object.assign(new Error('Check timed out'), { checkTimeout: true });

const rpc = {
  id: 'local-model-info',
  methods: Object.fromEntries(['catalog', 'analysis', 'connectAnalysis', 'generateText'].map(name => [name, { input: { type: 'object' }, output: { type: 'object' } }])),
  events: {},
};
const count = value => value == null ? 'Not reported' : Number(value).toLocaleString();
const price = (value, currency) => value == null ? 'Not reported' : `${typeof currency === 'string' ? currency : 'Currency not reported'} ${Number(value).toLocaleString(undefined, { maximumFractionDigits: 8 })}`;
async function selectionKey(model) {
  const bytes = new TextEncoder().encode(JSON.stringify([model.providerID, model.id, (model.variants ?? []).map(variant => variant.id)]));
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

async function readBytes(body, limit) {
  if (!body) throw new Error('Response body unavailable');
  const reader = body.getReader(), chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) { await reader.cancel(); throw new Error('Response too large'); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

const DETECTOR_CACHE_KEY = 'shared-detector-v2';
const DETECTOR_IDB_DB = 'local-model-info';
const DETECTOR_IDB_STORE = 'detector';
const DETECTOR_LS_KEY = 'local-model-info:detector:v1';
const DETECTOR_LS_LIMIT = 4_000_000;
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function bytesToBase64(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i], hasB = i + 1 < bytes.length, hasC = i + 2 < bytes.length;
    const b = hasB ? bytes[i + 1] : 0, c = hasC ? bytes[i + 2] : 0;
    out += B64[a >> 2] + B64[((a & 3) << 4) | (hasB ? b >> 4 : 0)] + (hasB ? B64[((b & 15) << 2) | (hasC ? c >> 6 : 0)] : '=') + (hasC ? B64[c & 63] : '=');
  }
  return out;
}

function base64ToBytes(text) {
  if (typeof text !== 'string') throw new Error('Detector data unavailable: invalid cache');
  const bytes = [], clean = text.replace(/=+$/, '');
  let buffer = 0, bits = 0;
  for (const char of clean) {
    const value = B64.indexOf(char);
    if (value < 0) throw new Error('Detector data unavailable: invalid cache');
    buffer = (buffer << 6) | value; bits += 6;
    if (bits >= 8) { bits -= 8; bytes.push((buffer >> bits) & 255); buffer &= (1 << bits) - 1; }
  }
  return Uint8Array.from(bytes);
}

function availableIndexedDB() {
  try { return typeof indexedDB !== 'undefined' && indexedDB ? indexedDB : null; } catch { return null; }
}

function idbOpen(idb) {
  return new Promise((resolve, reject) => {
    const request = idb.open(DETECTOR_IDB_DB, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(DETECTOR_IDB_STORE)) db.createObjectStore(DETECTOR_IDB_STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function idbGet() {
  const idb = availableIndexedDB();
  if (!idb) return undefined;
  const db = await idbOpen(idb);
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(DETECTOR_IDB_STORE, 'readonly');
      const request = tx.objectStore(DETECTOR_IDB_STORE).get(DETECTOR_CACHE_KEY);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      tx.onerror = () => reject(tx.error);
    });
  } finally { try { db.close?.(); } catch {} }
}

async function idbWriteAll(method, value) {
  const idb = availableIndexedDB();
  if (!idb) return;
  const db = await idbOpen(idb);
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(DETECTOR_IDB_STORE, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      const store = tx.objectStore(DETECTOR_IDB_STORE);
      if (method === 'put') store.put(value, DETECTOR_CACHE_KEY);
      else store.delete(DETECTOR_CACHE_KEY);
    });
  } finally { try { db.close?.(); } catch {} }
}

function detectorModels(models) {
  if (!Array.isArray(models)) throw new Error('Detector data unavailable: invalid model list');
  return models.map(model => {
    if (!model || typeof model.id !== 'string' || typeof model.display_name !== 'string' ||
        typeof model.family !== 'string' || typeof model.family_name !== 'string' ||
        !Number.isSafeInteger(model.response_count) || model.response_count < 1) throw new Error('Detector data unavailable: invalid model list');
    return model;
  });
}

async function detectorIntegrity(compressed, meta) {
  const payload = new TextEncoder().encode(JSON.stringify({ built_at: meta.built_at, models: meta.models }));
  const combined = new Uint8Array(compressed.byteLength + payload.byteLength);
  combined.set(compressed);
  combined.set(payload, compressed.byteLength);
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', combined))]
    .map(byte => byte.toString(16).padStart(2, '0')).join('');
}

async function detectorFromCompressed(compressed, meta) {
  if (compressed.byteLength <= 0 || compressed.byteLength > 16 * 1024 * 1024 ||
      compressed.byteLength !== meta.compressedBytes || !/^[a-f0-9]{64}$/.test(meta.sha256) ||
      !/^[a-f0-9]{64}$/.test(meta.integrity ?? '')) {
    throw new Error('Detector data unavailable: invalid cache');
  }
  if (await detectorIntegrity(compressed, meta) !== meta.integrity) {
    throw new Error('Detector data unavailable: integrity check failed');
  }
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', compressed))]
    .map(byte => byte.toString(16).padStart(2, '0')).join('');
  if (digest !== meta.sha256) throw new Error('Detector data unavailable: integrity check failed');
  const decompressed = await readBytes(new Blob([compressed]).stream().pipeThrough(new DecompressionStream('gzip')), 24 * 1024 * 1024);
  const detector = decodeDetector(decompressed);
  const models = detectorModels(meta.models);
  if (detector.schema !== 'shared-detector-v2' || detector.bank_built_at !== meta.built_at ||
      detector.model_ids?.length !== models.length || models.some((model, index) => detector.model_ids[index] !== model.id || detector.response_counts[index] !== model.response_count)) {
    throw new Error('Detector data unavailable: artifact does not match the reference list');
  }
  return { sha256: digest, compressedBytes: compressed.byteLength, detector, bank: { built_at: meta.built_at, models } };
}

async function persistDetector(entry, compressed) {
  const integrity = await detectorIntegrity(compressed, { built_at: entry.bank.built_at, models: entry.bank.models });
  const record = {
    key: DETECTOR_CACHE_KEY, sha256: entry.sha256, compressedBytes: entry.compressedBytes, integrity,
    built_at: entry.bank.built_at, models: entry.bank.models, compressed, savedAt: Date.now(),
  };
  if (availableIndexedDB()) {
    try { await idbWriteAll('put', record); return; } catch { /* fall through to localStorage */ }
  }
  try {
    if (typeof localStorage === 'undefined') return;
    const data = bytesToBase64(compressed);
    if (data.length > DETECTOR_LS_LIMIT) return;
    localStorage.setItem(DETECTOR_LS_KEY, JSON.stringify({
      v: 1, sha256: entry.sha256, compressedBytes: entry.compressedBytes, integrity,
      built_at: entry.bank.built_at, models: entry.bank.models, savedAt: record.savedAt, data,
    }));
  } catch { /* persistence is best-effort */ }
}

async function removePersistedCandidate(source) {
  if (source === 'idb') { try { await idbWriteAll('delete'); } catch {} return; }
  try { if (typeof localStorage !== 'undefined') localStorage.removeItem?.(DETECTOR_LS_KEY); } catch {}
}

async function readPersistedDetector() {
  const candidates = [];
  try {
    const record = await idbGet();
    if (record) candidates.push({ source: 'idb', record });
  } catch {}
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem?.(DETECTOR_LS_KEY) : null;
    if (typeof raw === 'string' && raw) {
      try {
        const parsed = JSON.parse(raw);
        candidates.push({ source: 'ls', record: { ...parsed, compressed: base64ToBytes(parsed.data) } });
      } catch { try { localStorage.removeItem?.(DETECTOR_LS_KEY); } catch {} }
    }
  } catch {}
  for (const { source, record } of candidates) {
    try {
      const compressed = record.compressed instanceof Uint8Array ? record.compressed : new Uint8Array(record.compressed);
      return await detectorFromCompressed(compressed, record);
    } catch { await removePersistedCandidate(source); }
  }
  return null;
}

async function loadCurrentDetector(signal) {
  try {
    return await loadFreshDetector(signal);
  } catch (error) {
    if (signal?.aborted) throw error;
    if (verifiedDetector) return { ...verifiedDetector, stale: true };
    const cached = await readPersistedDetector().catch(() => null);
    if (cached) return { ...cached, stale: true };
    throw error;
  }
}

const VERIFY_DB_KEY = 'local-model-info:verification-db:v1';
const VERIFY_DB_LIMIT = 500;
const VERIFY_STALE_MS = 30 * 24 * 60 * 60 * 1000;

function loadVerificationDb() {
  try {
    const raw = JSON.parse(localStorage.getItem(VERIFY_DB_KEY));
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch { return {}; }
}

function recordVerification(db, ref, entry) {
  db[ref] = { ...entry, checkedAt: Date.now() };
  const refs = Object.keys(db);
  if (refs.length > VERIFY_DB_LIMIT) {
    refs.sort((a, b) => (db[a]?.checkedAt ?? 0) - (db[b]?.checkedAt ?? 0));
    for (const stale of refs.slice(0, refs.length - VERIFY_DB_LIMIT)) delete db[stale];
  }
  try { localStorage.setItem(VERIFY_DB_KEY, JSON.stringify(db)); } catch {}
  return db;
}

function isFreeModel(model) { return model.price?.input === 0 && model.price?.output === 0; }

function verificationCardBadge(entry) {
  if (!entry) return null;
  const when = entry.checkedAt ? new Date(entry.checkedAt).toLocaleDateString() : 'unknown date';
  if (entry.label && Number.isFinite(entry.probability)) return { text: `✓ Real: ${entry.label} ${Math.round(entry.probability * 100)}%`, title: `Dubias detector match ${Math.round(entry.probability * 100)}% · checked ${when} · closed-set estimate, not proof of identity` };
  if (entry.decision === 'not_model') return { text: '✗ No match', title: `Dubias detector found no reference match · checked ${when}` };
  return null;
}

// Verification state is module-scope so checks survive the picker dialog closing.
let verificationDbCache = null;
const activeVerifications = new Map();

function getVerificationDb() {
  if (!verificationDbCache) verificationDbCache = loadVerificationDb();
  return verificationDbCache;
}

function isVerifying(session, model) {
  return activeVerifications.has(`${session.directory}\0${modelRef(model)}`);
}

async function verifyModelCore(session, model) {
  const ref = modelRef(model);
  const key = `${session.directory}\0${ref}`;
  if (activeVerifications.has(key)) return activeVerifications.get(key);
  const task = (async () => {
    const check = new AbortController();
    const timer = setTimeout(() => check.abort(), CHECK_TIMEOUT_MS);
    try {
      const result = await sampleModel(session, { providerID: model.providerID, id: model.id }, check.signal);
      const top = result.matches[0] ?? null;
      return recordVerification(getVerificationDb(), ref, {
        label: top?.label ?? (result.decision === 'not_model' ? null : result.prediction),
        probability: top?.probability ?? result.probability,
        decision: result.decision,
        free: isFreeModel(model),
        attempts: (getVerificationDb()[ref]?.attempts ?? 0) + 1,
      });
    } catch (error) {
      const prev = getVerificationDb()[ref];
      const attempts = (prev?.attempts ?? 0) + 1;
      recordVerification(getVerificationDb(), ref, prev?.label
        ? { ...prev, attempts, lastErrorStage: error?.checkStage ?? 'model' }
        : { label: null, probability: null, decision: 'failed', free: isFreeModel(model), attempts, errorStage: error?.checkStage ?? 'model' });
      throw error;
    } finally {
      clearTimeout(timer);
      activeVerifications.delete(key);
    }
  })();
  activeVerifications.set(key, task);
  return task;
}

function scheduleFreeChecks(session, models, onDone) {
  const due = model => {
    if (!isFreeModel(model)) return false;
    const entry = getVerificationDb()[modelRef(model)];
    if (!entry || entry.free !== true) return true;
    const age = Date.now() - (entry.checkedAt ?? 0);
    if (age > VERIFY_STALE_MS) return true;
    return entry.decision === 'failed' && (entry.attempts ?? 0) < 3 && age > 60 * 60 * 1000;
  };
  const queue = models.filter(due).sort((a, b) => (b.providerID === 'openrouter') - (a.providerID === 'openrouter'));
  const workers = [0, 1].map(async () => {
    while (queue.length) {
      const model = queue.shift();
      try { await verifyModelCore(session, model); } catch {} finally { onDone?.(model); }
    }
  });
  return Promise.all(workers);
}

async function loadFreshDetector(signal) {
  const bundle = await withRetry(async () => {
    const response = await fetch(`${DUBIAS_ORIGIN}${DUBIAS_DATA_PATH}/bundle.json`, {
      cache: 'no-cache', credentials: 'omit', redirect: 'error', signal,
    });
    if (!response.ok) throw Object.assign(new Error('Detector data unavailable'), { status: response.status });
    return JSON.parse(new TextDecoder().decode(await readBytes(response.body, 1024 * 1024)));
  }, signal);
  const file = bundle.files?.shared_detector_gzip;
  if (bundle.schema !== 'lmfpd-data-v1' || bundle.detector_schema !== 'shared-detector-v2' ||
      typeof bundle.built_at !== 'string' || !Array.isArray(bundle.models) ||
      !Number.isSafeInteger(file?.bytes) || file.bytes <= 0 || file.bytes > 16 * 1024 * 1024 ||
      !/^[a-f0-9]{64}$/.test(file.sha256)) throw new Error('Detector data unavailable: unsupported or invalid bundle');
  const artifactURL = new URL(file.url, DUBIAS_ORIGIN);
  if (artifactURL.origin !== DUBIAS_ORIGIN || artifactURL.pathname !== `${DUBIAS_DATA_PATH}/shared_detector.bin.${file.sha256}.gz` || artifactURL.search || artifactURL.hash) {
    throw new Error('Detector data unavailable: invalid download URL');
  }
  const models = detectorModels(bundle.models);
  if (verifiedDetector?.sha256 === file.sha256) {
    if (verifiedDetector.compressedBytes !== file.bytes || verifiedDetector.bank.built_at !== bundle.built_at ||
        verifiedDetector.bank.models.length !== models.length ||
        models.some((model, index) => model.id !== verifiedDetector.bank.models[index].id || model.response_count !== verifiedDetector.bank.models[index].response_count)) {
      throw new Error('Detector data unavailable: bundle does not match the verified artifact');
    }
    return verifiedDetector;
  }
  const compressed = await withRetry(async () => {
    const artifactResponse = await fetch(artifactURL.href, {
      cache: 'no-cache', credentials: 'omit', redirect: 'error', signal,
    });
    if (!artifactResponse.ok) throw Object.assign(new Error('Detector data unavailable'), { status: artifactResponse.status });
    return readBytes(artifactResponse.body, Math.min(file.bytes, 16 * 1024 * 1024));
  }, signal);
  if (compressed.byteLength !== file.bytes) throw new Error('Detector data unavailable: size check failed');
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', compressed))]
    .map(byte => byte.toString(16).padStart(2, '0')).join('');
  if (digest !== file.sha256) throw new Error('Detector data unavailable: integrity check failed');
  const decompressed = await readBytes(new Blob([compressed]).stream().pipeThrough(new DecompressionStream('gzip')), 24 * 1024 * 1024);
  const detector = decodeDetector(decompressed);
  const bank = { built_at: bundle.built_at, models };
  if (detector.schema !== bundle.detector_schema || detector.bank_built_at !== bundle.built_at ||
      detector.model_ids?.length !== models.length || models.some((model, index) => detector.model_ids[index] !== model.id || detector.response_counts[index] !== model.response_count)) {
    throw new Error('Detector data unavailable: artifact does not match the reference list');
  }
  verifiedDetector = { sha256: digest, compressedBytes: compressed.byteLength, detector, bank };
  // Persistence must never block or fail a verified online check.
  void persistDetector(verifiedDetector, compressed).catch(() => {});
  return verifiedDetector;
}

function errorStatus(error) {
  return Number(error?.status ?? error?.statusCode ?? error?.response?.status);
}

function isTransient(error, signal) {
  if (signal?.aborted) return false;
  const tag = String(error?._tag ?? '');
  if (tag.endsWith('ModelNotFoundError') || tag.endsWith('ProviderNotFoundError')) return false;
  const status = errorStatus(error);
  if (status === 401 || status === 403) return false;
  if (status === 408 || status === 429 || status >= 500) return true;
  const causeStatus = Number(error?.causeStatus ?? error?.cause?.status ?? error?.cause?.statusCode);
  if (causeStatus === 408 || causeStatus === 429 || causeStatus >= 500) return true;
  if (error?.name === 'TypeError' || error?.cause?.name === 'TypeError') return true;
  if (!status && error?.name === 'ClientError' && (error?.reason === 'Transport' || error?.reason === 'provider')) return true;
  return false;
}

const abortError = () => Object.assign(new Error('Aborted'), { name: 'AbortError' });

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(abortError()); return; }
    let timer;
    const cleanup = () => signal?.removeEventListener?.('abort', onAbort);
    const onAbort = () => { clearTimeout(timer); cleanup(); reject(abortError()); };
    timer = setTimeout(() => { cleanup(); resolve(); }, ms);
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

async function withRetry(operation, signal) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (attempt >= 2 || !isTransient(error, signal)) throw error;
      await sleep(Math.min(2000, 300 * 2 ** attempt) + Math.random() * 250, signal);
    }
  }
}

async function generateWithRetry(generate, input, request, signal) {
  return withRetry(() => generate(input, request), signal);
}

function checkFailureMessage(error, stage) {
  if (error?.checkTimeout) return 'Check timed out. Try again when the detector and selected provider are available.';
  if (stage === 'detector') return 'Detector data unavailable. Try again when the public detector service is available.';
  if (stage === 'response') return 'Check unavailable: the selected model returned an empty or unreadable response.';
  const tag = String(error?._tag ?? '');
  if (tag.endsWith('ModelNotFoundError') || tag.endsWith('ProviderNotFoundError')) {
    return 'Check unavailable: the selected model is not available in this location. Refresh models and try again, or choose an available model.';
  }
  const status = errorStatus(error);
  if (status === 401 || status === 403) return 'Check unavailable: selected provider authentication failed. Verify its local credentials.';
  if (stage === 'model') return 'Check unavailable: the selected provider or model could not complete the request. Try again later.';
  return 'Check unavailable: the detector or selected model responses could not be loaded and verified.';
}

function makeGenerate(session) {
  const rpcClient = session.server.client.rpc(rpc);
  return async (input, request) => {
    const result = await rpcClient.generateText(
      { prompt: input.prompt, model: input.model },
      { location: { directory: session.directory }, signal: request.signal },
    );
    if (result?.ok) return { text: result.text };
    const failure = new Error('Model generation failed');
    if (result?.error?.tag) failure._tag = result.error.tag;
    if (result?.error?.name) failure.name = result.error.name;
    if (result?.error?.reason) failure.reason = result.error.reason;
    if (result?.error?.causeName) failure.cause = Object.assign(new Error(result.error.causeName), { name: result.error.causeName });
    if (Number.isFinite(result?.error?.causeStatus)) failure.causeStatus = result.error.causeStatus;
    if (Number.isFinite(result?.error?.status)) failure.status = result.error.status;
    throw failure;
  };
}

async function sampleModel(session, model, signal, onStage) {
  let stage = 'detector';
  try {
    onStage?.('detector');
    const current = await loadCurrentDetector(signal);
    if (signal?.aborted) throw abortError();
    stage = 'model';
    onStage?.('model', current);
    const generate = makeGenerate(session);
    const challenges = generateChallenges(3);
    const generated = await Promise.all(challenges.map(challenge =>
      generateWithRetry(generate, { prompt: challenge.prompt, model }, { signal }, signal)));
    if (signal?.aborted) throw abortError();
    stage = 'response';
    const outputs = generated.map((result, index) => {
      if (typeof result?.text !== 'string') throw new Error('Model response unavailable');
      return { text: result.text, expected_count: challenges[index].expected_count };
    });
    const result = analyzeSharedOutputs(outputs, current.bank, current.detector);
    const matches = (result.results ?? [])
      .map((candidate, index) => ({ candidate, index }))
      .filter(({ candidate }) => Number.isFinite(candidate?.probability))
      .sort((left, right) => right.candidate.probability - left.candidate.probability || left.index - right.index)
      .slice(0, 5)
      .map(({ candidate }) => ({ label: candidate.display_name ?? candidate.model, probability: candidate.probability }));
    return {
      decision: result.decision ?? null,
      matches,
      prediction: result.prediction_name ?? null,
      probability: Number.isFinite(result.probability) ? result.probability : null,
      stale: Boolean(current.stale),
    };
  } catch (error) { error.checkStage = stage; throw error; }
}

function checkModel(ctx, session, screen) {
  if (!session || !screen) return;
  const selected = screen.composer.model();
  if (typeof selected?.providerID !== 'string' || !selected.providerID ||
      typeof selected?.modelID !== 'string' || !selected.modelID) return;
  const model = { providerID: selected.providerID, id: selected.modelID, ...(typeof selected.variant === 'string' ? { variant: selected.variant } : {}) };
  const checkKey = [session.key, model.providerID, model.id, model.variant ?? ''].join('\0');
  if (activeChecks.has(checkKey)) return;
  const token = {};
  activeChecks.set(checkKey, token);
  let task;
  try { ctx.dialogs.open(() => {
    let closed = false;
    const controller = new AbortController();
    const body = document.createElement('div');
    body.style.cssText = 'display:flex;flex-direction:column;gap:12px;padding:4px 20px 20px;';
    const status = document.createElement('p');
    status.setAttribute('role', 'status');
    status.textContent = 'Refreshing Dubias detector data…';
    body.append(status);
    const owner = getOwner();
    let timedOut = false, timer;
    onCleanup(() => {
      closed = true;
      controller.abort();
      if (activeChecks.get(checkKey) === token) activeChecks.delete(checkKey);
    });
    // Generation goes through this plugin's server RPC, which runs in the session's
    // location: the HTTP experimental generate route has no location parameter and
    // cannot see project-local or runtime-injected (dynamic provider) models.
    // Generation and scoring run through sampleModel (see makeGenerate).
    task = (async () => {
      const work = (async () => {
        const result = await sampleModel(session, model, controller.signal, (stageName, current) => {
          if (stageName === 'model' && !closed) {
            status.textContent = current?.stale
              ? 'Sampling the selected model with three independent challenges (using cached detector data)…'
              : 'Sampling the selected model with three independent challenges…';
          }
        });
        if (closed || controller.signal.aborted) return;
        const staleNote = result.stale ? ' Detector data was cached (offline fallback).' : '';
        if (result.decision === 'not_model') status.textContent = `No match: these answers do not resemble model-generated numerical sequences.${staleNote}`;
        else if (result.decision === 'unscorable' || (!result.matches.length && !result.prediction)) status.textContent = `Check unavailable: the three responses could not be scored.${staleNote}`;
        else if (!result.matches.length) {
          const probability = result.probability != null ? ` · ${(result.probability * 100).toFixed(2)}% relative within the reference library` : ' · confidence unavailable';
          status.textContent = `Closest reference: ${result.prediction}${probability}. This is a closed-set match, not proof of model identity.${staleNote}`;
        } else {
          status.textContent = `Top reference matches (up to five), sorted by relative probability:${staleNote}`;
          const list = document.createElement('ol');
          list.setAttribute('aria-label', 'Top reference matches');
          for (const { label, probability } of result.matches) {
            const item = document.createElement('li');
            item.textContent = `${label} · ${(probability * 100).toFixed(2)}%`;
            list.append(item);
          }
          const note = document.createElement('p');
          note.textContent = 'These are closed-set comparisons within the reference library, not proof of model identity.';
          body.append(list, note);
        }
      })();
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => { timedOut = true; controller.abort(); reject(timeoutError()); }, CHECK_TIMEOUT_MS);
      });
      try {
        await Promise.race([work, deadline]);
      } catch (error) {
        if (!closed && (!controller.signal.aborted || timedOut)) {
          const stage = error?.checkStage ?? 'model';
          if (stage === 'model' && !error?.checkTimeout) controller.abort();
          status.textContent = checkFailureMessage(error, stage);
        }
      } finally {
        clearTimeout(timer);
        if (activeChecks.get(checkKey) === token) activeChecks.delete(checkKey);
      }
    })();
    return createComponent(ctx.ui.Dialog, { title: 'Check model', children: body });
  }); } catch (error) { activeChecks.delete(checkKey); throw error; }
  return task;
}

function openPicker(ctx, session = ctx.sessions.current(), screen = ctx.screen.current()) {
  if (!session || !screen) return;
  const stillCurrent = () => ctx.sessions.current()?.key === session.key && ctx.sessions.current()?.visit === session.visit;
  ctx.dialogs.open(dialog => {
    let closed = false, controller, request = 0, page = 0, data, disposeRows, analysis, aaRequest = 0, aaController;
    const savedKey = `local-model-info:favorites:${session.server.id ?? ''}:${session.directory}`;
    let favorites = [], compared = [], matches = [], allModels = [];
    try { const saved = JSON.parse(localStorage.getItem(savedKey)); if (Array.isArray(saved)) favorites = saved.filter(ref => typeof ref === 'string').slice(0, 2000); } catch {}
    let filters = { currency: 'USD', benchmark: DEFAULT_BENCHMARK }, workload = { input: 1000, output: 500, tasks: 1 };
    const fields = new Map();
    const owner = getOwner();
    const dialogController = new AbortController();
    const [query, setQuery] = createSignal('');
    const body = document.createElement('div');
    body.style.cssText = 'box-sizing:border-box;display:flex;flex-direction:column;gap:10px;height:100%;min-height:0;width:100%;padding:10px 16px 14px;overflow:hidden;';
    const COLUMNS = 'minmax(160px,2fr) minmax(64px,.7fr) minmax(64px,.7fr) minmax(110px,.9fr) minmax(130px,1.1fr) minmax(200px,520px)';
    const responsive = document.createElement('style');
    responsive.textContent = '@media(max-width:1200px){[data-ui-density="compact"] [data-ui-role="card-summary"],[data-ui-role="table-header"]{grid-template-columns:repeat(3,minmax(0,1fr))!important}}@media(max-width:820px){[data-ui-layout="dashboard"]{grid-template-columns:minmax(0,1fr)!important}[data-ui-section]{padding:7px 0!important}[data-ui-density="compact"] [data-ui-role="card-summary"],[data-ui-role="table-header"]{grid-template-columns:minmax(0,1fr)!important}}[data-ui-card="model"]:hover{background:color-mix(in srgb,var(--text-base,#fff) 5%,transparent)}';
    const dashboard = document.createElement('div');
    dashboard.setAttribute('data-ui-layout', 'dashboard');
    dashboard.style.cssText = 'display:grid;grid-template-columns:minmax(260px,300px) minmax(0,1fr);align-items:stretch;gap:14px;min-width:0;flex:1;min-height:0;';
    const controlsColumn = document.createElement('aside');
    controlsColumn.setAttribute('data-ui-column', 'controls');
    controlsColumn.style.cssText = 'display:flex;flex-direction:column;gap:10px;min-width:0;overflow-y:auto;min-height:0;padding-right:12px;height:100%;border-right:1px solid var(--border-base,#7775);';
    const resultsColumn = document.createElement('main');
    resultsColumn.setAttribute('data-ui-column', 'results');
    resultsColumn.style.cssText = 'min-width:0;display:flex;flex-direction:column;min-height:0;height:100%;';
    body.append(responsive, dashboard);
    // Host x-large dialogs cap at 980x600; widen the inserted ancestors so the picker can fill the screen.
    const widenDialog = () => { try { let el = body.parentElement, depth = 0; while (el && depth++ < 8 && el !== document.body) { el.style.width = 'min(97vw,1920px)'; el.style.maxWidth = 'none'; el.style.height = 'min(92vh,1200px)'; el.style.maxHeight = 'calc(100vh - 200px)'; el = el.parentElement; } } catch {} };
    try { setTimeout(widenDialog, 0); setTimeout(widenDialog, 250); } catch {}
    const section = (name, title, description) => {
      const element = document.createElement('section');
      element.setAttribute('data-ui-section', name);
      element.setAttribute('aria-label', title);
      element.style.cssText = 'box-sizing:border-box;display:flex;flex-direction:column;gap:8px;min-width:0;padding:8px 0;border-bottom:1px solid var(--border-base,#7775);';
      const heading = document.createElement('div');
      heading.style.cssText = 'display:flex;flex-wrap:wrap;align-items:baseline;gap:8px;';
      const label = document.createElement('strong');
      label.textContent = title;
      label.style.fontSize = '14px';
      const help = document.createElement('span');
      help.textContent = description;
      help.style.cssText = 'font-size:12px;opacity:.68;';
      heading.append(label, help);
      element.append(heading);
      return element;
    };
    const browse = section('browse', 'Browse models', 'Provider scope, status, and view reset.');
    const refine = section('refine', 'Refine results', 'Filters stay available, grouped by the question they answer.');
    const dataSection = section('data', 'Data sources', 'Provider metadata, Artificial Analysis data, and methodology.');
    const results = section('results', 'Models', '');
    const status = document.createElement('p');
    status.setAttribute('role', 'status');
    status.style.cssText = 'font-size:12px;opacity:.75;';
    const rows = document.createElement('div');
    rows.setAttribute('data-ui-role', 'model-list');
    rows.style.cssText = 'overflow:auto;flex:1;min-height:0;display:flex;flex-direction:column;gap:0;padding-top:0;';
    const pager = document.createElement('div');
    pager.style.cssText = 'display:flex;gap:12px;align-items:center;';
    const loader = document.createElement('div');
    loader.style.display = 'none';
    insert(loader, createComponent(ctx.ui.Loader, { size: 'small' }));
    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex;flex-wrap:wrap;gap:12px;align-items:center;';
    const button = (parent, label, run, options = {}) => {
      const control = createComponent(ctx.ui.Button, { variant: options.variant ?? 'secondary', onClick: run, children: label });
      for (const [key, value] of Object.entries(options)) if (key !== 'variant') control?.setAttribute?.(key, value);
      insert(parent, control);
      return control;
    };
    const search = createComponent(ctx.ui.TextInput, {
      label: 'Search models and providers', placeholder: 'Name, model ID or provider', autofocus: true,
      get value() { return query(); },
      onInput: value => { setQuery(value); page = 0; render(); },
    });
    const resultsHeading = results.children[0];
    const resultsTitle = resultsHeading.children[0];
    if (resultsTitle?.style) resultsTitle.style.fontSize = '20px';
    const refreshButton = button(resultsHeading, 'Refresh API metadata', () => load(true));
    if (refreshButton?.style) refreshButton.style.cssText = 'margin-left:auto;';
    button(resultsHeading, 'Export results CSV', () => exportCSV(matches));
    button(actions, 'Reset filters', () => { filters = { currency: 'USD', benchmark: DEFAULT_BENCHMARK }; setQuery(''); page = 0; syncFields(); render(); });
    actions.append(loader);
    browse.append(actions);
    const viewTabs = document.createElement('div');
    viewTabs.setAttribute('data-ui-role', 'view-tabs');
    viewTabs.style.cssText = 'display:flex;flex-wrap:wrap;gap:2px;border-bottom:1px solid var(--border-base,#7775);margin-bottom:8px;';
    const browseFields = document.createElement('div');
    browseFields.setAttribute('data-ui-group', 'browse-sort');
    browseFields.style.cssText = 'display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,130px),1fr));gap:8px;';
    browse.append(browseFields);
    const advanced = document.createElement('details');
    advanced.open = true;
    const advancedTitle = document.createElement('summary'); advancedTitle.textContent = 'Filters, ranking and workload cost'; advancedTitle.style.cssText = 'cursor:pointer;font-weight:600;'; advanced.append(advancedTitle);
    const toolbar = document.createElement('div');
    toolbar.style.cssText = 'display:flex;flex-direction:column;gap:10px;margin-top:12px;';
    advanced.append(toolbar);
    const filterGroup = (key, title, description) => {
      const group = document.createElement('div');
      group.setAttribute('data-ui-group', key);
      group.style.cssText = 'box-sizing:border-box;display:grid;grid-template-columns:minmax(0,1fr);gap:7px;align-items:start;padding:8px 0;border-top:1px solid var(--border-base,#7774);';
      const groupHeading = document.createElement('div');
      const groupTitle = document.createElement('strong');
      groupTitle.textContent = title;
      groupTitle.style.cssText = 'display:block;font-size:12px;';
      const groupHelp = document.createElement('span');
      groupHelp.textContent = description;
      groupHelp.style.cssText = 'display:block;font-size:11px;opacity:.62;margin-top:3px;';
      groupHeading.append(groupTitle, groupHelp);
      const controls = document.createElement('div');
      controls.style.cssText = 'display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,150px),1fr));gap:8px;min-width:0;';
      group.append(groupHeading, controls);
      toolbar.append(group);
      return controls;
    };
    const groups = {
      match: filterGroup('match', 'Match & sort', 'Find the right provider or leaderboard.'),
      pricing: filterGroup('pricing', 'Price & limits', 'Keep cost and context requirements together.'),
      performance: filterGroup('performance', 'Performance', 'Filter benchmark and response measurements.'),
      capabilities: filterGroup('capabilities', 'Capabilities', 'Limit results to reported features.'),
      workload: filterGroup('workload', 'Workload estimate', 'Change the assumptions used for cost estimates.'),
    };
    browse.append(status);
    const active = document.createElement('p'); active.style.cssText = 'font-size:12px;margin:0 0 4px;padding:0 0 8px;border-bottom:1px solid var(--border-base,#7775);font-weight:500;';
    active.setAttribute('data-ui-role', 'result-count');
    const aaPanel = document.createElement('details');
    const aaTitle = document.createElement('summary'); aaTitle.textContent = 'Artificial Analysis connection and data'; aaPanel.append(aaTitle);
    const aaStatus = document.createElement('p'); aaStatus.setAttribute('role', 'status');
    const attribution = document.createElement('a'); attribution.href = 'https://artificialanalysis.ai/'; attribution.target = '_blank'; attribution.rel = 'noopener noreferrer'; attribution.textContent = 'Benchmarks and reference performance by Artificial Analysis';
    const aaHelp = document.createElement('p'); aaHelp.textContent = 'AA reference measurements may use different reasoning settings and providers. Free supplies headline and capability indices; additional fields require Pro. Unknown or ambiguous aliases stay unmatched.';
    aaHelp.style.fontSize = '12px';
    const keyLabel = document.createElement('label'); keyLabel.textContent = 'AA API key ';
    const keyInput = document.createElement('input'); keyInput.type = 'password'; keyInput.autocomplete = 'off'; keyInput.maxLength = 1024; keyInput.setAttribute('aria-label', 'Artificial Analysis API key'); keyLabel.append(keyInput);
    const aaActions = document.createElement('div'); aaActions.style.cssText = actions.style.cssText;
    const proLabel = document.createElement('label'); proLabel.textContent = 'Use Pro endpoint (requires Pro subscription) ';
    const pro = document.createElement('input'); pro.type = 'checkbox'; proLabel.append(pro);
    pro.addEventListener('change', () => { analysis = undefined; void loadAnalysis(false); render(); });
    button(aaActions, 'Connect AA', async () => {
      const key = keyInput.value; keyInput.value = '';
      if (!key || closed) return;
      aaStatus.textContent = 'Saving AA connection…';
      try {
        const result = await session.server.client.rpc(rpc).connectAnalysis({ key }, { location: { directory: session.directory }, signal: dialogController.signal });
        if (closed) return;
        if (result.connected) void loadAnalysis(true);
        else aaStatus.textContent = result.status || 'Could not save AA key.';
      } catch { if (!closed) aaStatus.textContent = 'Could not save AA key.'; }
    });
    button(aaActions, 'Refresh AA data', () => loadAnalysis(true));
    const getKey = document.createElement('a'); getKey.href = 'https://artificialanalysis.ai/api-key-management-redirect'; getKey.target = '_blank'; getKey.rel = 'noopener noreferrer'; getKey.textContent = 'Get an AA key';
    aaPanel.style.cssText = 'padding-top:2px;';
    aaPanel.append(aaStatus, attribution, aaHelp, keyLabel, proLabel, aaActions, getKey);
    const comparison = document.createElement('div'); comparison.style.overflowX = 'auto';
    refine.append(advanced);
    dataSection.append(aaPanel);
    results.style.cssText += 'display:flex;flex-direction:column;flex:1;min-height:0;';
    const viewToolbar = document.createElement('div');
    viewToolbar.setAttribute('data-ui-role', 'toolbar');
    viewToolbar.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;align-items:end;margin:10px 0 8px;';
    if (search?.style) search.style.cssText = 'flex:1;min-width:180px;';
    const favToggle = document.createElement('button');
    favToggle.setAttribute('data-ui-role', 'favorites-toggle');
    favToggle.style.cssText = 'background:none;border:1px solid var(--border-base,#7775);border-radius:6px;color:inherit;font:inherit;font-size:12px;padding:6px 12px;cursor:pointer;';
    favToggle.textContent = '☆ Favorites';
    favToggle.addEventListener('click', () => { filters.favorites = !filters.favorites; page = 0; syncFields(); render(); });
    viewToolbar.append(search);
    const tableHeader = document.createElement('div');
    tableHeader.setAttribute('data-ui-role', 'table-header');
    tableHeader.style.cssText = `display:grid;grid-template-columns:${COLUMNS};gap:3px 8px;align-items:center;min-width:0;font-size:11px;opacity:.75;padding:6px 8px 4px;border-bottom:1px solid var(--border-base,#7775);`;
    for (const [label, numeric] of [['Model', false], ['Input', true], ['Output', true], ['Context', true], ['Intelligence', false], ['', false]]) {
      const cell = document.createElement('span');
      cell.textContent = label;
      cell.style.cssText = `${numeric ? 'text-align:right;' : ''}min-width:0;overflow:hidden;white-space:nowrap;`;
      tableHeader.append(cell);
    }
    results.append(viewToolbar, viewTabs, active, comparison, tableHeader, rows, pager);
    controlsColumn.append(browse, refine, dataSection);
    resultsColumn.append(results);
    dashboard.append(controlsColumn, resultsColumn);
    field('provider', 'Provider', []);
    field('currency', 'Currency', [['USD', 'USD']]);
    field('sort', 'Sort by', [['name', 'Name'], ['provider', 'Provider'], ['input', 'Input price ↑'], ['output', 'Output price ↑'], ['context', 'Context ↓'], ['score', 'AA score ↓ (grouped by version)'], ['speed', 'AA reference speed ↓'], ['latency', 'AA reference latency ↑'], ['release', 'Release date ↓'], ['aaCost', 'AA benchmark cost/task ↑'], ['taskCost', 'Estimated task cost ↑'], ['costPerPoint', 'Estimated cost/index point ↑']]);
    for (const key of ['sort', 'currency']) { const labeled = fields.get(key)?.label; if (labeled?.style) labeled.style.cssText = 'display:flex;align-items:center;gap:6px;font-size:12px;white-space:nowrap;'; }
    field('benchmark', 'AA benchmark', [[DEFAULT_BENCHMARK, 'Intelligence Index']]);
    field('scoreOrder', 'AA score order', [['high', 'Higher first'], ['low', 'Lower first (e.g. refusal/error rate)']]);
    field('version', 'AA index version', [['', 'All versions (separate ranks)']]);
    field('matched', 'AA coverage', [['', 'All models'], ['yes', 'AA matched'], ['no', 'AA unmatched']]);
    for (const [key, label] of [['maxInput', 'Maximum input price per 1M'], ['maxOutput', 'Maximum output price per 1M'], ['minContext', 'Minimum context tokens'], ['minScore', 'Minimum AA score'], ['minSpeed', 'Minimum AA reference tokens/s'], ['maxLatency', 'Maximum AA reference TTFT seconds']]) field(key, label, 'number');
    for (const [key, label] of [['tools', 'Tool support reported'], ['image', 'Image input reported'], ['reasoning', 'Reasoning reported'], ['open', 'Open weights (AA)'], ['apiPrices', 'Provider API prices only'], ['favorites', 'Favorites only'], ['compareOnly', 'Compared models only']]) field(key, label, 'checkbox');
    for (const [key, label] of [['input', 'Input tokens per task'], ['output', 'Output tokens per task (including reasoning)'], ['tasks', 'Number of tasks']]) field(key, label, 'number', true);
    const assumptions = document.createElement('p'); assumptions.style.fontSize = '12px';
    assumptions.textContent = 'Estimates use uncached input + output tokens at this provider’s listed rates; exclude tools, images, taxes, discounts and retries. Catalog prices may be discovery defaults. Cost/intelligence point divides the estimate by the Intelligence Index, a workload heuristic. Raw benchmark scales and score directions differ; choose higher or lower first. AA cost/task measures its Intelligence Index benchmark. Ranks cover unique matched AA models, separated by index version and restricted-access group. AA measurements do not change with your effort choice.';
    advanced.append(assumptions);
    viewToolbar.append(favToggle);
    let activeView = 'All';
    const tabButtons = new Map();
    const paintTabs = () => { for (const [name, btn] of tabButtons) { const on = name === activeView; btn.style.cssText = `background:none;border:none;border-bottom:2px solid ${on ? 'currentColor' : 'transparent'};color:inherit;font:inherit;font-size:12px;padding:6px 10px;cursor:pointer;opacity:${on ? '1' : '.72'};font-weight:${on ? '600' : '400'};`; } };
    const tab = (name, run) => { const btn = document.createElement('button'); btn.textContent = name; btn.addEventListener('click', () => { activeView = name; run(); paintTabs(); }); viewTabs.append(btn); tabButtons.set(name, btn); };
    tab('All', () => { filters = { currency: filters.currency, benchmark: DEFAULT_BENCHMARK }; setQuery(''); page = 0; syncFields(); render(); });
    for (const [label, values] of [['Lowest task cost', { sort: 'taskCost', apiPrices: true }], ['Highest intelligence', { sort: 'score', matched: 'yes', benchmark: DEFAULT_BENCHMARK }], ['Fast reference models', { sort: 'speed', matched: 'yes' }], ['Large context', { sort: 'context', minContext: 128000 }]]) tab(label, () => { filters = { currency: filters.currency, benchmark: DEFAULT_BENCHMARK, ...values }; syncFields(); page = 0; render(); });
    paintTabs();
    onCleanup(() => { closed = true; controller?.abort(); aaController?.abort(); keyInput.value = ''; dialogController.abort(); disposeRows?.(); });

    function field(key, title, kind, isWorkload = false) {
      const label = document.createElement('label'); label.textContent = title + ' ';
      label.style.cssText = 'display:flex;flex-direction:column;gap:4px;font-size:12px;';
      const input = document.createElement(Array.isArray(kind) ? 'select' : 'input');
      input.setAttribute('aria-label', title);
      input.style.cssText = 'color:inherit;background:var(--background-base,#222);border:1px solid var(--border-base,#777);border-radius:4px;padding:5px;min-width:0;';
      if (Array.isArray(kind)) options(input, kind);
      else { input.type = kind; if (kind === 'number') { input.min = key === 'minScore' ? '' : '0'; input.step = 'any'; } }
      const change = () => {
        const target = isWorkload ? workload : filters;
        target[key] = kind === 'checkbox' ? input.checked : isWorkload ? (input.value === '' ? NaN : Number(input.value)) : input.value;
        page = 0; render();
      };
      input.addEventListener(Array.isArray(kind) || kind === 'checkbox' ? 'change' : 'input', change);
      fields.set(key, { input, label, isWorkload, kind, title }); label.append(input);
      const destination = isWorkload ? groups.workload :
        key === 'provider' ? browseFields :
        ['sort', 'currency'].includes(key) ? viewToolbar :
        ['benchmark', 'scoreOrder', 'version', 'matched'].includes(key) ? groups.match :
        ['maxInput', 'maxOutput', 'minContext'].includes(key) ? groups.pricing :
        ['minScore', 'minSpeed', 'maxLatency'].includes(key) ? groups.performance : groups.capabilities;
      destination.append(label);
      syncFields();
    }
    function options(input, entries) {
      input.replaceChildren();
      for (const [value, name] of entries) { const option = document.createElement('option'); option.value = value; option.textContent = name; input.append(option); }
    }
    function syncFields() {
      for (const [key, item] of fields) {
        const value = (item.isWorkload ? workload : filters)[key];
        if (item.kind === 'checkbox') item.input.checked = Boolean(value);
        else item.input.value = value ?? (Array.isArray(item.kind) ? item.kind[0]?.[0] ?? '' : '');
      }
    }
    function exportCSV(models) {
      const url = URL.createObjectURL(new Blob([toCSV(models, { ...workload, currency: filters.currency }, filters.benchmark)], { type: 'text/csv;charset=utf-8' }));
      const link = document.createElement('a'); link.href = url; link.download = 'models-and-benchmarks.csv'; body.append(link); link.click(); link.remove(); URL.revokeObjectURL(url);
    }
    function renderComparison() {
      comparison.replaceChildren();
      const selected = allModels.filter(model => compared.includes(modelRef(model)));
      if (!selected.length) return;
      const title = document.createElement('strong');
      title.textContent = `Comparison · ${selected.length}/4 models`;
      title.style.cssText = 'display:block;margin-bottom:8px;font-size:13px;';
      comparison.append(title);
      const table = document.createElement('table'); table.style.cssText = 'width:100%;border-collapse:collapse;font-size:12px;';
      const values = [
        ['Model', m => `${m.name} · ${m.provider}`], ['Input / 1M', m => price(m.price.input, m.price.currency)], ['Output / 1M', m => price(m.price.output, m.price.currency)], ['Context tokens', m => count(m.limit.context)],
        ['AA configuration / index version', m => m.analysis ? `${m.analysis.name} / ${m.analysis.version ?? 'unknown'}${m.analysis.trustedAccess ? ' / restricted access' : ''}` : 'Unmatched'], ['AA Intelligence Index', m => count(metrics(m).score)], ['Selected AA score', m => count(metrics(m, workload, filters.benchmark).score)],
        ['AA reference tokens/s', m => count(m.analysis?.speed)], ['AA reference TTFT seconds', m => count(m.analysis?.latency)], ['AA benchmark cost/task', m => price(m.analysis?.costPerTask, 'USD')],
        ['Estimated task cost', m => price(metrics(m, { ...workload, currency: filters.currency }, filters.benchmark).taskCost, filters.currency)], ['Estimated total cost', m => price(metrics(m, { ...workload, currency: filters.currency }, filters.benchmark).totalCost, filters.currency)], ['Estimated cost/intelligence point', m => price(metrics(m, { ...workload, currency: filters.currency }, filters.benchmark).costPerPoint, filters.currency)],
      ];
      for (const [label, value] of values) {
        const tr = document.createElement('tr'), th = document.createElement('th'); th.textContent = label; th.scope = 'row'; th.style.textAlign = 'left'; tr.append(th);
        for (const model of selected) { const td = document.createElement('td'); td.textContent = value(model); td.style.padding = '6px'; tr.append(td); } table.append(tr);
      }
      comparison.append(table);
      button(comparison, 'Clear comparison', () => { compared = []; render(); });
      button(comparison, 'Export comparison CSV', () => exportCSV(selected));
    }

    function detail(parent, title, value, onVerify) {
      const details = document.createElement('details');
      details.style.cssText = 'flex:0 0 auto;';
      const summary = document.createElement('summary');
      summary.style.cssText = 'font-size:11px;opacity:.85;';
      summary.textContent = title;
      details.append(summary);
      let populated = false;
      details.addEventListener('toggle', () => {
        details.style.flex = details.open ? '1 1 100%' : '0 0 auto';
        if (!details.open || populated) return;
        populated = true;
        const data = value();
        const box = document.createElement('div');
        const section = name => { const h = document.createElement('div'); h.style.cssText = 'font-size:11px;font-weight:600;opacity:.85;margin:10px 0 4px;'; h.textContent = name; box.append(h); };
        const kv = (label, val) => {
          const row = document.createElement('div');
          row.style.cssText = 'display:flex;justify-content:space-between;gap:16px;font-size:12px;padding:2px 0;';
          const l = document.createElement('span'); l.style.cssText = 'opacity:.65;white-space:nowrap;'; l.textContent = label;
          const v = document.createElement('span'); v.style.cssText = 'text-align:right;overflow-wrap:anywhere;'; v.textContent = val ?? '—';
          row.append(l, v); box.append(row);
        };
        const fmtCap = v => v === true ? 'Yes' : v === false ? 'No' : Array.isArray(v) ? v.join(', ') || '—' : v == null ? '—' : String(v);
        section('Pricing');
        kv('Input per 1M', price(data.effectivePricing?.inputPer1M, data.effectivePricing?.currency));
        kv('Output per 1M', price(data.effectivePricing?.outputPer1M, data.effectivePricing?.currency));
        kv('Price source', data.effectivePricing?.source);
        if (data.priceSourceCaveat) kv('Note', data.priceSourceCaveat);
        section('Limits & capabilities');
        kv('Context tokens', count(data.tokenLimits?.context));
        kv('Max output tokens', count(data.tokenLimits?.output));
        for (const [k, v] of Object.entries(data.capabilities ?? {})) kv(k[0].toUpperCase() + k.slice(1), fmtCap(v));
        const bench = data.benchmarkSummary;
        if (bench && typeof bench === 'object') {
          section('Benchmark');
          kv('Configuration', bench.name);
          kv('Intelligence Index', count(bench.intelligenceIndex));
          kv('Selected score', count(bench.selectedScore));
          kv('Rank', bench.rank);
          kv('Reference speed', bench.referenceTokensPerSecond != null ? `${count(bench.referenceTokensPerSecond)} tok/s` : '—');
          kv('Reference TTFT', bench.referenceTTFTSeconds != null ? `${count(bench.referenceTTFTSeconds)}s` : '—');
          kv('Benchmark cost/task', price(bench.benchmarkCostPerTaskUSD, 'USD'));
          kv('Index version', bench.indexVersion);
          kv('Restricted access', bench.restrictedAccess ? 'Yes' : 'No');
          kv('Match method', data.aaMatchMethod);
          kv('Match confidence', data.aaMatchConfidence);
        } else {
          section('Benchmark');
          kv('Status', bench ?? 'No AA match');
        }
        section('Workload estimate');
        kv('Estimated task cost', price(data.workloadEstimate?.taskCost, data.workloadEstimate?.currency));
        kv('Estimated total cost', price(data.workloadEstimate?.totalCost, data.workloadEstimate?.currency));
        kv('Cost per Intelligence point', price(data.workloadEstimate?.costPerIntelligencePoint, data.workloadEstimate?.currency));
        section('Verification');
        const entry = data.verification;
        if (!entry) {
          kv('Status', 'Not checked yet');
        } else if (entry.label) {
          kv('Likely real model', `${entry.label}${entry.probability != null ? ` (${Math.round(entry.probability * 100)}%)` : ''}`);
          kv('Checked', entry.checkedAt ? new Date(entry.checkedAt).toLocaleString() : '—');
          kv('Listed free at check', entry.free ? 'Yes' : 'No');
          if ((entry.attempts ?? 1) > 1) kv('Attempts', String(entry.attempts));
          if (entry.lastErrorStage) kv('Last re-check failed at', entry.lastErrorStage);
        } else if (entry.decision === 'failed') {
          kv('Status', `Check failed (${entry.errorStage ?? 'unknown stage'})`);
          kv('Attempts', String(entry.attempts ?? 1));
          kv('Last attempt', entry.checkedAt ? new Date(entry.checkedAt).toLocaleString() : '—');
        } else {
          kv('Likely real model', entry.decision === 'not_model' ? 'No reference match' : 'Checked, no match');
          kv('Checked', entry.checkedAt ? new Date(entry.checkedAt).toLocaleString() : '—');
        }
        if (onVerify) {
          const btn = document.createElement('button');
          btn.style.cssText = 'background:none;border:1px solid var(--border-base,#7775);border-radius:4px;color:inherit;font:inherit;font-size:11px;padding:3px 10px;cursor:pointer;margin-top:4px;';
          btn.textContent = entry ? 'Re-check this model' : 'Check this model';
          btn.addEventListener('click', () => onVerify());
          box.append(btn);
        }
        section('Provider');
        kv('Provider status', data.providerStatus);
        kv('Metadata updated', data.metadataUpdatedAt ? String(data.metadataUpdatedAt) : '—');
        const rawDetails = document.createElement('details');
        const rawSummary = document.createElement('summary');
        rawSummary.style.cssText = 'font-size:11px;opacity:.85;margin-top:10px;';
        rawSummary.textContent = 'Raw metadata (JSON)';
        const text = document.createElement('pre');
        text.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px;margin:8px 0;max-height:280px;overflow:auto;';
        const raw = JSON.stringify(data, null, 2);
        text.textContent = raw.length > 63900 ? raw.slice(0, 63900) + '\n[Additional metadata omitted]' : raw;
        rawDetails.append(rawSummary, text);
        box.append(rawDetails);
        details.append(box);
      });
      parent.append(details);
    }

    function render() {
      if (closed || !data) return;
      disposeRows?.();
      runWithOwner(owner, () => createRoot(dispose => {
        disposeRows = dispose;
        renderRows();
      }));
    }

    function renderRows() {
      widenDialog();
      const enriched = data.models.map(model => {
        const match = matchAnalysis(model, analysis?.models ?? []);
        return { ...model, analysis: match?.record, matchMethod: match?.method, matchConfidence: match?.confidence };
      });
      allModels = rankModels(enriched, filters.benchmark, filters.scoreOrder);
      const available = new Set(allModels.map(modelRef));
      compared = compared.filter(ref => available.has(ref));
      matches = filterModels(allModels, { ...filters, query: query(), compared }, favorites, workload);
      options(fields.get('provider').input, [['', 'All providers'], ...[...new Map(data.models.map(m => [m.providerID, m.provider])).entries()].sort((a, b) => a[1].localeCompare(b[1]))]);
      options(fields.get('currency').input, [...new Set(['USD', ...data.models.map(m => m.price.currency).filter(Boolean)])].sort().map(c => [c, c]));
      const benchmarks = [...new Set([DEFAULT_BENCHMARK, ...(analysis?.models ?? []).flatMap(m => Object.entries(m.evaluations ?? {}).filter(([, v]) => typeof v === 'number' && Number.isFinite(v)).map(([key]) => key))])];
      options(fields.get('benchmark').input, benchmarks.map(key => [key, key.replace(/^artificial_analysis_|^aa_/, '').replaceAll('_', ' ')]));
      options(fields.get('version').input, [['', 'All versions (separate ranks)'], ...[...new Set((analysis?.models ?? []).map(m => m.version).filter(Boolean))].sort().map(v => [v, v])]);
      syncFields();
      const constraints = Object.entries(filters).filter(([key, value]) => !['currency', 'benchmark', 'sort'].includes(key) && value !== '' && value !== false && value != null);
      active.textContent = `${matches.length.toLocaleString()} / ${data.models.length.toLocaleString()} models · ${enriched.filter(m => m.analysis).length.toLocaleString()} AA matched · ${compared.length}/4 compared · ${favorites.length} favorites · ${constraints.length ? constraints.map(([key, value]) => `${fields.get(key)?.title ?? key}: ${value === true ? 'yes' : value}`).join(' · ') : 'No filters'}${query() ? ' · Search: ' + query() : ''}`;
      favToggle.textContent = filters.favorites ? '★ Favorites' : '☆ Favorites';
      renderComparison();
      const pageCount = Math.max(1, Math.ceil(matches.length / 40));
      page = Math.min(page, pageCount - 1);
      const providerByID = new Map(data.providers.map(p => [p.id, p]));
      rows.replaceChildren();
      pager.replaceChildren();
      for (const model of matches.slice(page * 40, (page + 1) * 40)) {
        const provider = providerByID.get(model.providerID);
        const card = document.createElement('article');
        card.setAttribute('data-ui-card', 'model');
        card.setAttribute('data-ui-density', 'compact');
        card.style.cssText = 'border-bottom:1px solid var(--border-base,#7775);padding:6px 8px;display:flex;flex-direction:column;gap:2px;min-width:0;';
        const summary = document.createElement('div');
        summary.setAttribute('data-ui-role', 'card-summary');
        summary.style.cssText = `display:grid;grid-template-columns:${COLUMNS};gap:3px 8px;align-items:center;min-width:0;`;
        const modelCell = document.createElement('div');
        modelCell.setAttribute('data-ui-cell', 'model');
        modelCell.style.cssText = 'display:flex;align-items:center;gap:8px;min-width:0;overflow:hidden;';
        const avatar = document.createElement('span');
        avatar.setAttribute('data-ui-role', 'provider-avatar');
        avatar.style.cssText = 'flex:0 0 auto;width:20px;height:20px;border-radius:50%;border:1px solid var(--border-base,#7775);display:flex;align-items:center;justify-content:center;font-size:9px;font-weight:700;opacity:.85;';
        avatar.textContent = model.provider.split(/\s+/).filter(Boolean).slice(0, 2).map(word => word[0]).join('').toUpperCase() || '?';
        const nameBox = document.createElement('div');
        nameBox.style.cssText = 'display:flex;align-items:baseline;gap:6px;min-width:0;overflow:hidden;';
        const heading = document.createElement('strong');
        heading.textContent = `${model.name} · ${model.provider}`;
        heading.title = heading.textContent;
        heading.style.cssText = 'font-size:13px;font-weight:400;line-height:1.25;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:1 1 auto;';
        const id = document.createElement('span');
        id.style.cssText = 'font-size:10px;opacity:.55;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:0 1 35%;';
        id.textContent = `${model.providerID}/${model.id}`;
        const badgeInfo = verificationCardBadge(getVerificationDb()[modelRef(model)]);
        if (badgeInfo) {
          const badgeEl = document.createElement('span');
          badgeEl.textContent = badgeInfo.text;
          badgeEl.title = badgeInfo.title;
          badgeEl.style.cssText = 'font-size:10px;opacity:.8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;flex:0 1 auto;';
          nameBox.append(heading, id, badgeEl);
        } else nameBox.append(heading, id);
        modelCell.append(avatar, nameBox);
        const numericCell = (cell, value) => { const el = document.createElement('div'); el.setAttribute('data-ui-cell', cell); el.style.cssText = 'font-size:11px;text-align:right;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;opacity:.8;'; el.textContent = value; return el; };
        const inputCell = numericCell('input', price(model.price.input, model.price.currency));
        const outputCell = numericCell('output', price(model.price.output, model.price.currency));
        const limits = document.createElement('div');
        limits.setAttribute('data-ui-cell', 'context');
        limits.style.cssText = 'font-size:11px;text-align:right;overflow:hidden;min-width:0;';
        const contextSpan = document.createElement('span'); contextSpan.style.cssText = 'display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;opacity:.85;'; contextSpan.textContent = `Context ${count(model.limit.context)}`;
        limits.append(contextSpan);
        const priceCaveat = model.price.source === 'OpenCode catalog/config'
          ? 'Catalog price may be a discovery default; zero does not guarantee free access.' : '';
        const caveat = document.createElement('div');
        caveat.style.cssText = 'font-size:10px;opacity:.68;grid-column:1/-1;';
        caveat.textContent = priceCaveat;
        caveat.hidden = !priceCaveat;
        const intelligence = document.createElement('strong');
        intelligence.style.cssText = `font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;${model.analysis ? 'font-weight:400;opacity:.9;' : 'font-weight:400;opacity:.55;'}`;
        const score = metrics(model).score;
        intelligence.textContent = `Intelligence Index: ${score == null ? '—' : count(score)}${model.analysis ? ` · ${count(model.analysis.speed)} tok/s · ${count(model.analysis.latency)}s TTFT` : ''}`;
        const controls = document.createElement('div');
        controls.style.cssText = 'display:flex;flex-wrap:wrap;gap:4px;align-items:center;min-width:0;';
        const label = document.createElement('label');
        label.textContent = 'Effort ';
        const effort = document.createElement('select');
        effort.setAttribute('aria-label', `Reasoning effort for ${model.name}`);
        effort.style.cssText = 'color:inherit;background:var(--background-base,#222);border:1px solid var(--border-base,#777);border-radius:3px;padding:2px;font-size:11px;max-width:110px;';
        const current = screen.composer.model();
        for (const [index, value] of ['', ...model.variants].entries()) {
          const option = document.createElement('option');
          option.value = index === 0 ? '' : String(index - 1);
          option.textContent = value || 'Default';
          effort.append(option);
        }
        const currentIndex = model.variants.indexOf(current?.variant);
        effort.value = current?.providerID === model.providerID && current?.modelID === model.id && currentIndex >= 0 ? String(currentIndex) : '';
        label.append(effort);
        controls.append(label);
        const ref = modelRef(model);
        button(controls, isVerifying(session, model) ? 'Checking…' : (getVerificationDb()[ref] ? 'Re-check' : 'Check'), () => { void verifyModel(model, true); }, { 'data-ui-role': 'verify-action' });
        button(controls, favorites.includes(ref) ? 'Unfavorite' : 'Favorite', () => {
          favorites = favorites.includes(ref) ? favorites.filter(item => item !== ref) : [...favorites, ref];
          try { localStorage.setItem(savedKey, JSON.stringify(favorites)); } catch { ctx.toast.show({ variant: 'error', title: 'Favorite kept for this dialog', description: 'Local storage is unavailable.' }); }
          render();
        });
        button(controls, compared.includes(ref) ? 'Remove comparison' : 'Compare', () => {
          if (compared.includes(ref)) compared = compared.filter(item => item !== ref);
          else if (compared.length < 4) compared = [...compared, ref];
          else ctx.toast.show({ variant: 'error', title: 'Comparison is full', description: 'Remove a model before adding another (maximum four).' });
          render();
        });
        button(controls, 'Use model', async () => {
          if (closed || !stillCurrent()) {
            ctx.toast.show({ variant: 'error', title: 'Session changed', description: 'Open Models & prices again in the session you want to change.' });
            return;
          }
          try {
            const { data: native } = await session.server.client.model.list({ location: { directory: session.directory } }, { signal: dialogController.signal });
            const refs = await Promise.all(native.map(async item => ({ key: await selectionKey(item), id: item.id, providerID: item.providerID, variants: item.variants })));
            if (closed || !stillCurrent()) return;
            const trusted = refs.find(item => item.key === model.selectionKey);
            if (!trusted) throw new Error('Model unavailable');
            const variant = effort.value === '' ? undefined : trusted.variants?.[Number(effort.value)]?.id;
            if (effort.value !== '' && variant === undefined) throw new Error('Variant unavailable');
            const selected = screen.composer.setModel({ providerID: trusted.providerID, modelID: trusted.id, ...(variant === undefined ? {} : { variant }) });
            if (!selected || (variant === undefined && !screen.composer.setVariant(undefined))) throw new Error('Model unavailable');
            dialog.close();
          } catch {
            if (!closed) ctx.toast.show({ variant: 'error', title: 'Model unavailable', description: 'Refresh models and try again.' });
          }
        }, { 'data-ui-role': 'primary-action' });
        const value = metrics(model, { ...workload, currency: filters.currency }, filters.benchmark);
        summary.append(modelCell, inputCell, outputCell, limits, intelligence, ...(priceCaveat ? [caveat] : []), controls);
        card.append(summary);
        detail(nameBox, 'Model details', () => ({
          effectivePricing: { inputPer1M: model.price.input, outputPer1M: model.price.output, currency: model.price.currency, source: model.price.source },
          priceSourceCaveat: priceCaveat || null,
          providerStatus: provider?.status ?? 'API metadata not reported',
          tokenLimits: model.limit, capabilities: model.capabilities, catalogPrices: model.catalogPrices,
          benchmarkSummary: model.analysis ? {
            name: model.analysis.name, indexVersion: model.analysis.version ?? 'unknown', restrictedAccess: Boolean(model.analysis.trustedAccess),
            intelligenceIndex: metrics(model).score, selectedBenchmark: filters.benchmark.replace(/^artificial_analysis_|^aa_/, '').replaceAll('_', ' '),
            selectedScore: value.score, rank: model.rank == null ? 'Not reported' : `${model.rank}/${model.rankTotal} matched configurations`,
            referenceTokensPerSecond: model.analysis.speed, referenceTTFTSeconds: model.analysis.latency,
            referenceFirstAnswerSeconds: model.analysis.firstAnswer, performanceSource: model.analysis.performanceSource ?? 'reference measurement',
            benchmarkCostPerTaskUSD: model.analysis.costPerTask,
          } : 'No unambiguous match or AA data not loaded.',
          aaRecord: model.analysis ?? 'Not reported',
          aaMatchMethod: model.matchMethod ?? 'Not matched', aaMatchConfidence: model.matchConfidence ?? 'Not reported', aaSource: analysis?.source ?? 'https://artificialanalysis.ai/',
          aaFetchedAt: analysis?.updatedAt ?? 'Not loaded', aaStale: analysis?.stale ?? false,
          workloadEstimate: { taskCost: value.taskCost, totalCost: value.totalCost, costPerIntelligencePoint: value.costPerPoint, currency: filters.currency },
          workloadAssumptions: { inputTokensPerTask: workload.input, outputTokensPerTaskIncludingReasoning: workload.output, taskCount: workload.tasks },
          workloadMethodology: 'Uses uncached input and output tokens at the listed provider rates; excludes tools, images, taxes, discounts, and retries. Cost per Intelligence Index point is a workload heuristic.',
          metadataUpdatedAt: provider?.updatedAt ?? 'Not loaded',
          verification: getVerificationDb()[modelRef(model)] ?? null,
          modelAPI: model.metadata ?? 'Not reported', providerAPI: provider?.limits ?? 'Not reported',
          providerMetadata: provider?.metadata ?? 'Not reported',
          ...(model.providerID === 'opencode' ? { consoleAndGoUsage: data.usage ?? 'Not reported' } : {}),
        }), () => { void verifyModel(model, true); });
        rows.append(card);
      }
      if (!matches.length) {
        const empty = document.createElement('p');
        empty.textContent = 'No matching models.';
        rows.append(empty);
      }
      if (page > 0) button(pager, 'Previous', () => { page--; render(); });
      const position = document.createElement('span');
      position.textContent = `${matches.length.toLocaleString()} models · Page ${page + 1} of ${pageCount}`;
      pager.append(position);
      if (page + 1 < pageCount) button(pager, 'Next', () => { page++; render(); });
      rows.scrollTop = 0;
    }

    async function load(refresh) {
      controller?.abort();
      controller = new AbortController();
      const signal = controller.signal;
      const generation = ++request;
      loader.style.display = '';
      status.textContent = 'Loading provider API metadata… Catalog models remain selectable.';
      try {
        const client = session.server.client.rpc(rpc);
        const options = { location: { directory: session.directory }, signal };
        if (!data) {
          const initial = await client.catalog({ catalogOnly: true }, options);
          if (closed || signal.aborted || generation !== request) return;
          data = initial;
          render();
        }
        const updated = await client.catalog({ refresh }, options);
        if (closed || signal.aborted || generation !== request) return;
        data = updated;
        render();
        void scheduleFreeChecks(session, data.models, () => { if (!closed) render(); });
        status.textContent = `Updated ${new Date(data.updatedAt).toLocaleString()}. Prices are per 1M tokens; limits and billing details are reported by each API.`;
      } catch {
        if (!closed && !signal.aborted && generation === request) status.textContent = 'Could not load API metadata. Catalog models remain selectable; try Refresh.';
      } finally {
        if (!closed && generation === request) loader.style.display = 'none';
      }
    }
    async function loadAnalysis(refresh) {
      aaController?.abort(); aaController = new AbortController();
      const signal = aaController.signal, generation = ++aaRequest;
      aaStatus.textContent = 'Loading Artificial Analysis…';
      try {
        const result = await session.server.client.rpc(rpc).analysis({ refresh, pro: pro.checked === true }, { location: { directory: session.directory }, signal });
        if (closed || signal.aborted || generation !== aaRequest) return;
        analysis = result;
        aaStatus.textContent = `${result.status} · ${result.models?.length ?? 0} AA configurations${result.tier ? ' · ' + result.tier : ''}${result.stale ? ' · stale cache' : ''}${result.updatedAt ? ' · fetched ' + new Date(result.updatedAt).toLocaleString() : ''}${result.quota?.remaining != null ? ' · requests remaining ' + result.quota.remaining : ''}${result.retryAt ? ' · retry after ' + new Date(result.retryAt).toLocaleString() : ''}`;
        render();
      } catch { if (!closed && !signal.aborted && generation === aaRequest) aaStatus.textContent = 'AA unavailable. Provider models remain selectable.'; }
    }
    async function verifyModel(model, manual = false) {
      if (isVerifying(session, model)) return;
      if (manual) render();
      try {
        await verifyModelCore(session, model);
        if (manual && !closed) {
          const entry = getVerificationDb()[modelRef(model)];
          ctx.toast.show({ variant: 'success', title: 'Model checked', description: entry?.label && entry.probability != null ? `${model.providerID}/${model.id} matches ${entry.label} (${Math.round(entry.probability * 100)}%, closed-set, not proof of identity).` : `${model.providerID}/${model.id} was checked; no reference match.` });
        }
      } catch (error) {
        if (manual && !closed) ctx.toast.show({ variant: 'error', title: 'Check unavailable', description: checkFailureMessage(error, error?.checkStage ?? 'model') });
      } finally {
        if (!closed) render();
      }
    }
    void load(false);
    void loadAnalysis(false);
    return createComponent(ctx.ui.Dialog, { title: 'Models & prices', size: 'x-large', children: body });
  });
}

exports.default = Plugin.define({
  setup(ctx) {
    ctx.add(Command, () => ({
      id: 'models-info', title: 'Models & prices', description: 'Choose a model with pricing, token limits and provider API details',
      section: 'model', slash: { name: 'models-info' }, enabled: Boolean(ctx.sessions.current()),
      run: () => openPicker(ctx),
    }));
    ctx.add(ComposerPill, {
      id: 'models-info',
      show: ({ session, screen }) => ({ label: 'Models & prices', run: () => openPicker(ctx, session, screen) }),
    });
    ctx.add(ComposerPill, {
      id: 'check-model',
      show: ({ session, screen }) => {
        const selected = screen?.composer.model();
        return selected?.providerID && selected?.modelID
          ? { label: 'Check model', run: () => checkModel(ctx, session, screen) }
          : undefined;
      },
    });
  },
});
