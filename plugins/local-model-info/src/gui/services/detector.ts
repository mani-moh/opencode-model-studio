import { generateChallenges, decodeDetector, analyzeSharedOutputs, parseNumbers } from "../../../dubias-detector.cjs";
import { StudioRpc } from "../../shared/rpc.js";
import type { CheckProgress, VerificationMatch, VerificationMismatch, VerificationRecord } from "../../shared/types.js";
import { classifyVerificationMismatch } from "../../shared/verification.js";

const DUBIAS_ORIGIN = "https://mani-moh.github.io";
const DUBIAS_DATA_PATH = "/dubias/data";
const CHECK_TIMEOUT_MS = 150_000;
const AUTO_CHECK_TIMEOUT_MS = 90_000;
const INVALID_DUBIAS_LABELS = new Set(["暂不可评分", "不像语言模型回答"]);
const DETECTOR_CACHE_KEY = "shared-detector-v2";
const DETECTOR_IDB_DB = "local-model-info";
const DETECTOR_IDB_STORE = "detector";
const DETECTOR_LS_KEY = "local-model-info:detector:v1";
const DETECTOR_LS_LIMIT = 4_000_000;
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export interface DetectorBankModel {
  readonly id: string;
  readonly display_name: string;
  readonly family: string;
  readonly family_name: string;
  readonly response_count: number;
}

export interface VerifiedDetector {
  readonly sha256: string;
  readonly compressedBytes: number;
  readonly detector: ReturnType<typeof decodeDetector>;
  readonly bank: { readonly built_at: string; readonly models: DetectorBankModel[] };
  readonly stale?: boolean;
}

let verifiedDetector: VerifiedDetector | undefined;
const activeChecks = new Map<string, object>();

const timeoutError = () => Object.assign(new Error("Check timed out"), { checkTimeout: true });
const abortError = () => Object.assign(new Error("Aborted"), { name: "AbortError" });

async function readBytes(body: ReadableStream<Uint8Array> | null, limit: number): Promise<Uint8Array> {
  if (!body) throw new Error("Response body unavailable");
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new Error("Response too large");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function bytesToBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const hasB = i + 1 < bytes.length;
    const hasC = i + 2 < bytes.length;
    const b = hasB ? bytes[i + 1] : 0;
    const c = hasC ? bytes[i + 2] : 0;
    out +=
      B64[a >> 2] +
      B64[((a & 3) << 4) | (hasB ? b >> 4 : 0)] +
      (hasB ? B64[((b & 15) << 2) | (hasC ? c >> 6 : 0)] : "=") +
      (hasC ? B64[c & 63] : "=");
  }
  return out;
}

function base64ToBytes(text: unknown): Uint8Array {
  if (typeof text !== "string") throw new Error("Detector data unavailable: invalid cache");
  const bytes: number[] = [];
  const clean = text.replace(/=+$/, "");
  let buffer = 0;
  let bits = 0;
  for (const char of clean) {
    const value = B64.indexOf(char);
    if (value < 0) throw new Error("Detector data unavailable: invalid cache");
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 255);
      buffer &= (1 << bits) - 1;
    }
  }
  return Uint8Array.from(bytes);
}

function availableIndexedDB(): IDBFactory | null {
  try {
    return typeof indexedDB !== "undefined" && indexedDB ? indexedDB : null;
  } catch {
    return null;
  }
}

function idbOpen(idb: IDBFactory): Promise<IDBDatabase> {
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

async function idbGet(): Promise<any> {
  const idb = availableIndexedDB();
  if (!idb) return undefined;
  const db = await idbOpen(idb);
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(DETECTOR_IDB_STORE, "readonly");
      const request = tx.objectStore(DETECTOR_IDB_STORE).get(DETECTOR_CACHE_KEY);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    try {
      db.close?.();
    } catch {
      // ignore
    }
  }
}

async function idbWriteAll(method: "put" | "delete", value?: unknown): Promise<void> {
  const idb = availableIndexedDB();
  if (!idb) return;
  const db = await idbOpen(idb);
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(DETECTOR_IDB_STORE, "readwrite");
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      const store = tx.objectStore(DETECTOR_IDB_STORE);
      if (method === "put") store.put(value, DETECTOR_CACHE_KEY);
      else store.delete(DETECTOR_CACHE_KEY);
    });
  } finally {
    try {
      db.close?.();
    } catch {
      // ignore
    }
  }
}

function detectorModels(models: unknown): DetectorBankModel[] {
  if (!Array.isArray(models)) throw new Error("Detector data unavailable: invalid model list");
  return models.map((model: any) => {
    if (
      !model ||
      typeof model.id !== "string" ||
      typeof model.display_name !== "string" ||
      typeof model.family !== "string" ||
      typeof model.family_name !== "string" ||
      !Number.isSafeInteger(model.response_count) ||
      model.response_count < 1
    ) {
      throw new Error("Detector data unavailable: invalid model list");
    }
    return model as DetectorBankModel;
  });
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function detectorIntegrity(compressed: Uint8Array, meta: { built_at: string; models: DetectorBankModel[] }): Promise<string> {
  const payload = new TextEncoder().encode(JSON.stringify({ built_at: meta.built_at, models: meta.models }));
  const combined = new Uint8Array(compressed.byteLength + payload.byteLength);
  combined.set(compressed);
  combined.set(payload, compressed.byteLength);
  return sha256Hex(combined);
}

async function detectorFromCompressed(compressed: Uint8Array, meta: any): Promise<VerifiedDetector> {
  if (
    compressed.byteLength <= 0 ||
    compressed.byteLength > 16 * 1024 * 1024 ||
    compressed.byteLength !== meta.compressedBytes ||
    !/^[a-f0-9]{64}$/.test(meta.sha256) ||
    !/^[a-f0-9]{64}$/.test(meta.integrity ?? "")
  ) {
    throw new Error("Detector data unavailable: invalid cache");
  }
  if ((await detectorIntegrity(compressed, meta)) !== meta.integrity) {
    throw new Error("Detector data unavailable: integrity check failed");
  }
  const digest = await sha256Hex(compressed);
  if (digest !== meta.sha256) throw new Error("Detector data unavailable: integrity check failed");
  const copy = new Uint8Array(compressed.byteLength);
  copy.set(compressed);
  const decompressed = await readBytes(new Blob([copy]).stream().pipeThrough(new DecompressionStream("gzip")), 24 * 1024 * 1024);
  const detector = decodeDetector(decompressed);
  const models = detectorModels(meta.models);
  if (
    detector.schema !== "shared-detector-v2" ||
    detector.bank_built_at !== meta.built_at ||
    detector.model_ids?.length !== models.length ||
    models.some((model, index) => detector.model_ids[index] !== model.id || detector.response_counts[index] !== model.response_count)
  ) {
    throw new Error("Detector data unavailable: artifact does not match the reference list");
  }
  return { sha256: digest, compressedBytes: compressed.byteLength, detector, bank: { built_at: meta.built_at, models } };
}

async function persistDetector(entry: VerifiedDetector, compressed: Uint8Array): Promise<void> {
  const integrity = await detectorIntegrity(compressed, { built_at: entry.bank.built_at, models: entry.bank.models });
  const record = {
    key: DETECTOR_CACHE_KEY,
    sha256: entry.sha256,
    compressedBytes: entry.compressedBytes,
    integrity,
    built_at: entry.bank.built_at,
    models: entry.bank.models,
    compressed,
    savedAt: Date.now(),
  };
  if (availableIndexedDB()) {
    try {
      await idbWriteAll("put", record);
      return;
    } catch {
      // fall through to localStorage
    }
  }
  try {
    if (typeof localStorage === "undefined") return;
    const data = bytesToBase64(compressed);
    if (data.length > DETECTOR_LS_LIMIT) return;
    localStorage.setItem(
      DETECTOR_LS_KEY,
      JSON.stringify({
        v: 1,
        sha256: entry.sha256,
        compressedBytes: entry.compressedBytes,
        integrity,
        built_at: entry.bank.built_at,
        models: entry.bank.models,
        savedAt: record.savedAt,
        data,
      }),
    );
  } catch {
    // persistence is best-effort
  }
}

async function removePersistedCandidate(source: "idb" | "ls"): Promise<void> {
  if (source === "idb") {
    try {
      await idbWriteAll("delete");
    } catch {
      // ignore
    }
    return;
  }
  try {
    if (typeof localStorage !== "undefined") localStorage.removeItem?.(DETECTOR_LS_KEY);
  } catch {
    // ignore
  }
}

async function readPersistedDetector(): Promise<VerifiedDetector | null> {
  const candidates: Array<{ source: "idb" | "ls"; record: any }> = [];
  try {
    const record = await idbGet();
    if (record) candidates.push({ source: "idb", record });
  } catch {
    // ignore
  }
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem?.(DETECTOR_LS_KEY) : null;
    if (typeof raw === "string" && raw) {
      try {
        const parsed = JSON.parse(raw);
        candidates.push({ source: "ls", record: { ...parsed, compressed: base64ToBytes(parsed.data) } });
      } catch {
        try {
          localStorage.removeItem?.(DETECTOR_LS_KEY);
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // ignore
  }
  for (const { source, record } of candidates) {
    try {
      const compressed = record.compressed instanceof Uint8Array ? record.compressed : new Uint8Array(record.compressed);
      return await detectorFromCompressed(compressed, record);
    } catch {
      await removePersistedCandidate(source);
    }
  }
  return null;
}

function errorStatus(error: any): number {
  return Number(error?.status ?? error?.statusCode ?? error?.response?.status);
}

function isTransient(error: any, signal?: AbortSignal): boolean {
  if (signal?.aborted) return false;
  const tag = String(error?._tag ?? "");
  if (tag.endsWith("ModelNotFoundError") || tag.endsWith("ProviderNotFoundError")) return false;
  const status = errorStatus(error);
  if (status === 401 || status === 403) return false;
  if (status === 408 || status === 429 || status >= 500) return true;
  const causeStatus = Number(error?.causeStatus ?? error?.cause?.status ?? error?.cause?.statusCode);
  if (causeStatus === 408 || causeStatus === 429 || causeStatus >= 500) return true;
  if (error?.name === "TypeError" || error?.cause?.name === "TypeError") return true;
  if (!status && error?.name === "ClientError" && (error?.reason === "Transport" || error?.reason === "provider")) return true;
  return false;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const cleanup = () => signal?.removeEventListener?.("abort", onAbort);
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      reject(abortError());
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    signal?.addEventListener?.("abort", onAbort, { once: true });
  });
}

async function withRetry<T>(operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (attempt >= 2 || !isTransient(error, signal)) throw error;
      await sleep(Math.min(2000, 300 * 2 ** attempt) + Math.random() * 250, signal);
    }
  }
}

async function loadFreshDetector(signal?: AbortSignal): Promise<VerifiedDetector> {
  const bundle = await withRetry(async () => {
    const response = await fetch(`${DUBIAS_ORIGIN}${DUBIAS_DATA_PATH}/bundle.json`, {
      cache: "no-cache",
      credentials: "omit",
      redirect: "error",
      signal,
    });
    if (!response.ok) throw Object.assign(new Error("Detector data unavailable"), { status: response.status });
    return JSON.parse(new TextDecoder().decode(await readBytes(response.body, 1024 * 1024)));
  }, signal);

  const file = bundle.files?.shared_detector_gzip;
  if (
    bundle.schema !== "lmfpd-data-v1" ||
    bundle.detector_schema !== "shared-detector-v2" ||
    typeof bundle.built_at !== "string" ||
    !Array.isArray(bundle.models) ||
    !Number.isSafeInteger(file?.bytes) ||
    file.bytes <= 0 ||
    file.bytes > 16 * 1024 * 1024 ||
    !/^[a-f0-9]{64}$/.test(file.sha256)
  ) {
    throw new Error("Detector data unavailable: unsupported or invalid bundle");
  }
  const artifactURL = new URL(file.url, DUBIAS_ORIGIN);
  if (
    artifactURL.origin !== DUBIAS_ORIGIN ||
    artifactURL.pathname !== `${DUBIAS_DATA_PATH}/shared_detector.bin.${file.sha256}.gz` ||
    artifactURL.search ||
    artifactURL.hash
  ) {
    throw new Error("Detector data unavailable: invalid download URL");
  }
  const models = detectorModels(bundle.models);
  const cached = verifiedDetector;
  if (cached && cached.sha256 === file.sha256) {
    if (
      cached.compressedBytes !== file.bytes ||
      cached.bank.built_at !== bundle.built_at ||
      cached.bank.models.length !== models.length ||
      models.some(
        (model, index) =>
          model.id !== cached.bank.models[index].id ||
          model.response_count !== cached.bank.models[index].response_count,
      )
    ) {
      throw new Error("Detector data unavailable: bundle does not match the verified artifact");
    }
    return cached;
  }

  const compressed = await withRetry(async () => {
    const artifactResponse = await fetch(artifactURL.href, {
      cache: "no-cache",
      credentials: "omit",
      redirect: "error",
      signal,
    });
    if (!artifactResponse.ok) throw Object.assign(new Error("Detector data unavailable"), { status: artifactResponse.status });
    return readBytes(artifactResponse.body, Math.min(file.bytes, 16 * 1024 * 1024));
  }, signal);

  if (compressed.byteLength !== file.bytes) throw new Error("Detector data unavailable: size check failed");
  const digest = await sha256Hex(compressed);
  if (digest !== file.sha256) throw new Error("Detector data unavailable: integrity check failed");
  const copy = new Uint8Array(compressed.byteLength);
  copy.set(compressed);
  const decompressed = await readBytes(
    new Blob([copy]).stream().pipeThrough(new DecompressionStream("gzip")),
    24 * 1024 * 1024,
  );
  const detector = decodeDetector(decompressed);
  const bank = { built_at: bundle.built_at as string, models };
  if (
    detector.schema !== bundle.detector_schema ||
    detector.bank_built_at !== bundle.built_at ||
    detector.model_ids?.length !== models.length ||
    models.some((model, index) => detector.model_ids[index] !== model.id || detector.response_counts[index] !== model.response_count)
  ) {
    throw new Error("Detector data unavailable: artifact does not match the reference list");
  }
  verifiedDetector = { sha256: digest, compressedBytes: compressed.byteLength, detector, bank };
  void persistDetector(verifiedDetector, compressed).catch(() => {});
  return verifiedDetector;
}

export async function loadCurrentDetector(signal?: AbortSignal): Promise<VerifiedDetector> {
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

const HINT_LABELS: Record<string, string> = {
  responses_api_required: "Endpoint requires /v1/responses API (not /v1/chat/completions)",
  reasoning_unsupported: "Provider rejected minimal reasoning effort",
  instructions_required: "Endpoint requires system instructions",
  stream_required: "Endpoint requires streaming responses (non-streaming generateText rejected)",
  tools_required: "Model requires tool definitions (not a plain chat model)",
  billing_required: "Provider billing / quota exhausted",
  rate_limited: "Upstream rate limit (HTTP 429)",
  timeout: "Request timed out",
  auth_failed: "Provider authentication failed",
  not_found: "Model not found on provider",
  server_error: "Upstream provider server error",
};

export function shortFailureReason(errorMessage?: string | null, errorStage?: string | null): string {
  const text = (errorMessage ?? "").trim();
  if (!text) return errorStage ? `${errorStage} error` : "failed";
  if (/\/v1\/responses/i.test(text)) return "needs /v1/responses";
  if (/streaming/i.test(text)) return "needs stream";
  if (/instructions/i.test(text)) return "needs instructions";
  if (/timed out|timeout/i.test(text)) return "timeout";
  if (/429|rate[- ]?limit/i.test(text)) return "HTTP 429";
  if (/billing|quota|402/i.test(text)) return "billing/quota";
  if (/auth|401|403/i.test(text)) return "auth failed";
  if (/not found|404/i.test(text)) return "not found";
  if (/tools/i.test(text)) return "needs tools";
  if (/unscorable|too few/i.test(text)) return "unscorable";
  if (/5\d\d|server error/i.test(text)) return "upstream 5xx";
  const http = /HTTP\s+(\d{3})/i.exec(text);
  if (http) return `HTTP ${http[1]}`;
  return text.length > 28 ? `${text.slice(0, 27)}…` : text;
}

export function isVariantRejection(error: any): boolean {
  if (error?.hint === "reasoning_unsupported") return true;
  const status = errorStatus(error) || Number(error?.causeStatus ?? 0);
  if (
    status === 400 &&
    error?.hint !== "tools_required" &&
    error?.hint !== "responses_api_required" &&
    error?.hint !== "instructions_required" &&
    error?.hint !== "stream_required" &&
    error?.hint !== "billing_required"
  ) {
    return true;
  }
  return false;
}

export function extractFailureReason(error: any, stage: string): string {
  const status = errorStatus(error) || Number(error?.causeStatus ?? 0);
  const hintLabel = typeof error?.hint === "string" ? HINT_LABELS[error.hint] : undefined;
  const detail = typeof error?.detail === "string" ? error.detail.trim() : "";
  if (error?.checkTimeout) return "Timed out waiting for model response";
  if (hintLabel) return status ? `${hintLabel} (HTTP ${status})` : hintLabel;
  if (detail) return status ? `HTTP ${status}: ${detail}` : detail;
  if (status) return `Provider returned HTTP ${status} at ${stage} stage`;
  return checkFailureMessage(error, stage);
}

export function checkFailureMessage(error: any, stage: string): string {
  const status = errorStatus(error) || Number(error?.causeStatus ?? 0);
  const hintLabel = typeof error?.hint === "string" ? HINT_LABELS[error.hint] : undefined;
  if (error?.checkTimeout) return "Check timed out. Try again when the detector and selected provider are available.";
  if (stage === "detector") return "Detector data unavailable. Try again when the public detector service is available.";
  if (stage === "response") return "Check unavailable: the selected model returned an empty or unreadable response.";
  const tag = String(error?._tag ?? "");
  if (tag.endsWith("ModelNotFoundError") || tag.endsWith("ProviderNotFoundError") || error?.hint === "not_found") {
    return "Check unavailable: the selected model is not available in this location. Refresh models and try again.";
  }
  if (status === 401 || status === 403 || error?.hint === "auth_failed") {
    return "Check unavailable: selected provider authentication failed. Verify its local credentials.";
  }
  if (status === 429 || error?.hint === "rate_limited") {
    return "Check rate-limited (HTTP 429). Wait a moment and retry.";
  }
  if (stage === "model") {
    return hintLabel
      ? `Check failed${status ? ` (HTTP ${status})` : ""}: ${hintLabel}.`
      : status
        ? `Check failed: provider returned HTTP ${status}.`
        : "Check unavailable: the selected provider or model could not complete the request. Try again later.";
  }
  return "Check unavailable: the detector or selected model responses could not be loaded and verified.";
}

export interface SampleModelResult {
  readonly decision: string | null;
  readonly matches: VerificationMatch[];
  readonly prediction: string | null;
  readonly probability: number | null;
  readonly stale: boolean;
}

export async function sampleModel(
  session: { readonly directory: string; readonly server: { readonly client: any } },
  model: { readonly providerID: string; readonly id: string; readonly variant?: string },
  signal: AbortSignal,
  onProgress?: (progress: Omit<CheckProgress, "ref" | "startedAt">) => void,
  options?: { readonly sequential?: boolean },
): Promise<SampleModelResult> {
  let stage: "detector" | "model" | "response" = "detector";
  try {
    onProgress?.({ method: "dubias", stage: "detector", samplesDone: 0, samplesTotal: 3 });
    const current = await loadCurrentDetector(signal);
    if (signal.aborted) throw abortError();

    stage = "model";
    let doneCount = 0;
    onProgress?.({ method: "dubias", stage: "sampling", samplesDone: 0, samplesTotal: 3, staleDetector: Boolean(current.stale) });

    const rpcClient = session.server.client.rpc(StudioRpc);
    // Use minimal reasoning effort by default so thinking models don't spend 60s+ reasoning about random integers.
    let useMinimalVariant = !model.variant;
    const callRpc = async (prompt: string, targetModel: { readonly providerID: string; readonly id: string; readonly variant?: string }) => {
      const result = await rpcClient.generateText(
        { prompt, model: targetModel },
        { location: { directory: session.directory }, signal },
      );
      if (result?.ok) {
        return { text: result.text as string | null };
      }
      const failure: any = new Error("Model generation failed");
      if (result?.error?.tag) failure._tag = result.error.tag;
      if (result?.error?.name) failure.name = result.error.name;
      if (result?.error?.reason) failure.reason = result.error.reason;
      if (result?.error?.hint) failure.hint = result.error.hint;
      if (result?.error?.detail) failure.detail = result.error.detail;
      if (result?.error?.causeName) {
        failure.cause = Object.assign(new Error(result.error.causeName), { name: result.error.causeName });
      }
      if (Number.isFinite(result?.error?.causeStatus)) failure.causeStatus = result.error.causeStatus;
      if (Number.isFinite(result?.error?.status)) failure.status = result.error.status;
      throw failure;
    };

    const generate = async (prompt: string, countProgress = true) => {
      const activeModel = useMinimalVariant
        ? { providerID: model.providerID, id: model.id, variant: "minimal" }
        : model;
      try {
        const res = await callRpc(prompt, activeModel);
        if (countProgress) {
          doneCount = Math.min(3, doneCount + 1);
          onProgress?.({ method: "dubias", stage: "sampling", samplesDone: doneCount, samplesTotal: 3, staleDetector: Boolean(current.stale) });
        }
        return res;
      } catch (err) {
        if (useMinimalVariant && isVariantRejection(err)) {
          useMinimalVariant = false;
          const res = await callRpc(prompt, { providerID: model.providerID, id: model.id });
          if (countProgress) {
            doneCount = Math.min(3, doneCount + 1);
            onProgress?.({ method: "dubias", stage: "sampling", samplesDone: doneCount, samplesTotal: 3, staleDetector: Boolean(current.stale) });
          }
          return res;
        }
        throw err;
      }
    };

    const challenges = generateChallenges(3);
    const usedCounts = challenges.map((c) => c.expected_count);
    const siblingController = new AbortController();
    const combined = AbortSignal.any([signal, siblingController.signal]);
    const runChallenge = async (challenge: (typeof challenges)[number]) => {
      try {
        const res = await withRetry(
          async () => {
            if (combined.aborted) throw abortError();
            return generate(challenge.prompt, true);
          },
          combined,
        );
        const text = typeof res?.text === "string" ? res.text : "";
        const minNeeded = Math.max(80, Math.ceil((challenge.expected_count || 0) * 0.55));
        const parsed = parseNumbers(text).length;
        // If a sample returned too few integers (e.g. non-English confusion or truncation), retry once.
        if (parsed < minNeeded && !combined.aborted) {
          const [retryCh] = generateChallenges(1, usedCounts);
          usedCounts.push(retryCh.expected_count);
          const retryRes = await generate(retryCh.prompt, false).catch(() => null);
          const retryText = typeof retryRes?.text === "string" ? retryRes.text : "";
          if (parseNumbers(retryText).length > parsed) {
            return { text: retryText, expected_count: retryCh.expected_count };
          }
        }
        return { text, expected_count: challenge.expected_count };
      } catch (err) {
        siblingController.abort();
        throw err;
      }
    };

    const outputs: Array<{ text: string; expected_count: number }> = [];
    const concurrency = options?.sequential ? 1 : 2;
    if (concurrency === 1) {
      for (const challenge of challenges) {
        outputs.push(await runChallenge(challenge));
      }
    } else {
      const queue = challenges.map((c, idx) => ({ c, idx }));
      const slots: Array<{ text: string; expected_count: number }> = new Array(challenges.length);
      await Promise.all(
        Array.from({ length: concurrency }, async () => {
          while (queue.length && !combined.aborted) {
            const item = queue.shift()!;
            slots[item.idx] = await runChallenge(item.c);
          }
        }),
      );
      outputs.push(...slots);
    }
    if (signal.aborted) throw abortError();

    stage = "response";
    onProgress?.({ method: "dubias", stage: "scoring", samplesDone: 3, samplesTotal: 3, staleDetector: Boolean(current.stale) });
    if (outputs.some((o) => typeof o?.text !== "string")) throw new Error("Model response unavailable");

    let result = analyzeSharedOutputs(outputs, current.bank, current.detector);
    if (result.decision === "unscorable" && (result.used_outputs ?? 0) > 0) {
      result = analyzeSharedOutputs(outputs, current.bank, current.detector, { allowPartial: true });
    }
    const matches: VerificationMatch[] = (result.results ?? [])
      .map((candidate, index) => ({ candidate, index }))
      .filter(({ candidate }) => candidate && !INVALID_DUBIAS_LABELS.has(candidate.display_name ?? candidate.model ?? ""))
      .sort(
        (left, right) =>
          (right.candidate.probability ?? right.candidate.score ?? -Infinity) -
            (left.candidate.probability ?? left.candidate.score ?? -Infinity) ||
          left.index - right.index,
      )
      .slice(0, 5)
      .map(({ candidate }) => ({
        label: candidate.display_name ?? candidate.model,
        model: candidate.model,
        ...(candidate.family ? { family: candidate.family } : {}),
        probability: candidate.probability != null && Number.isFinite(candidate.probability) ? candidate.probability : null,
      }));

    const rawPred = result.prediction_name ?? null;
    const cleanPred = rawPred && !INVALID_DUBIAS_LABELS.has(rawPred) ? rawPred : null;
    return {
      decision: result.decision ?? null,
      matches,
      prediction: cleanPred,
      probability: result.probability != null && Number.isFinite(result.probability) ? result.probability : null,
      stale: Boolean(current.stale),
    };
  } catch (error: any) {
    error.checkStage = stage;
    throw error;
  }
}

export async function runVerificationCheck(options: {
  readonly session: { readonly key: string; readonly directory: string; readonly server: { readonly client: any } };
  readonly model: { readonly providerID: string; readonly id: string; readonly name?: string; readonly variant?: string; readonly metadata?: Record<string, unknown> | null };
  readonly ref: string;
  readonly free: boolean;
  readonly source: "auto" | "manual" | "pill";
  readonly prevAttempts?: number;
  readonly prevLabel?: string | null;
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: CheckProgress) => void;
  readonly onClearProgress?: () => void;
}): Promise<VerificationRecord> {
  const { session, model, ref, free, source } = options;
  const dedupKey = `${session.directory}\0${ref}`;
  if (activeChecks.has(dedupKey)) {
    throw Object.assign(new Error("Verification already running"), { alreadyRunning: true });
  }
  const token = {};
  activeChecks.set(dedupKey, token);

  const startedAt = Date.now();
  const timeoutController = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, timeoutController.signal]) : timeoutController.signal;
  let timedOut = false;
  const timeoutMs = source === "auto" ? AUTO_CHECK_TIMEOUT_MS : CHECK_TIMEOUT_MS;
  const timer = setTimeout(() => {
    timedOut = true;
    timeoutController.abort();
  }, timeoutMs);

  try {
    const result = await sampleModel(
      session,
      { providerID: model.providerID, id: model.id, ...(model.variant ? { variant: model.variant } : {}) },
      signal,
      (p) => options.onProgress?.({ ...p, ref, startedAt }),
      { sequential: source === "auto" },
    );
    if (timedOut) throw timeoutError();
    const top = result.matches[0] ?? null;
    const rawLabel =
      top?.label ?? (result.decision === "not_model" || result.decision === "unscorable" ? null : result.prediction);
    const label = rawLabel && !INVALID_DUBIAS_LABELS.has(rawLabel) ? rawLabel : null;
    const probability = top?.probability ?? result.probability;
    const mismatch: VerificationMismatch = classifyVerificationMismatch(model, top, result.decision);
    const unscorableReason =
      result.decision === "unscorable"
        ? "Model returned too few valid numbers for Dubias RNG scoring."
        : undefined;
    return {
      ref,
      providerID: model.providerID,
      modelID: model.id,
      ...(model.variant ? { variant: model.variant } : {}),
      label,
      probability,
      decision: result.decision,
      matches: result.matches,
      mismatch,
      free,
      source,
      ...(result.stale ? { staleDetector: true } : {}),
      ...(unscorableReason ? { errorMessage: unscorableReason } : {}),
      attempts: (options.prevAttempts ?? 0) + 1,
      checkedAt: Date.now(),
    };
  } catch (error: any) {
    if (timedOut && !error?.checkTimeout) throw timeoutError();
    throw error;
  } finally {
    clearTimeout(timer);
    if (activeChecks.get(dedupKey) === token) activeChecks.delete(dedupKey);
    options.onClearProgress?.();
  }
}
