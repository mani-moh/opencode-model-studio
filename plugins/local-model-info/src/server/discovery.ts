import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { RawRemoteModel } from "./metadata.js";
import { detectEndpoint, type EndpointProtocol } from "../shared/endpoints.js";
export { detectEndpoint } from "../shared/endpoints.js";
import { CancelledError, SafeError, containsSecret } from "./secure.js";

const MODELS_DEV_URL = "https://models.dev/api.json";
const CACHE_TTL = 6 * 60 * 60 * 1000;
const ENDPOINT_TIMEOUT = 20_000;
const CATALOG_TIMEOUT = 15_000;
const MAX_REDIRECTS = 3;
const MAX_BODY = 8 * 1024 * 1024;
const REASONING_EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

function isTransientHttpStatus(status: number): boolean {
  return status === 408 || status === 429 || status === 502 || status === 503 || status === 504;
}

function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new CancelledError());
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new CancelledError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

const STATUS_TEXT: Record<number, string> = {
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  405: "Method Not Allowed",
  408: "Request Timeout",
  429: "Too Many Requests",
  500: "Internal Server Error",
  502: "Bad Gateway",
  503: "Service Unavailable",
  504: "Gateway Timeout",
};

function cacheRoot(): string {
  return process.env.XDG_CACHE_HOME || path.join(os.homedir() || os.tmpdir(), ".cache");
}

function cacheFile(): string {
  return path.join(cacheRoot(), "opencode-model-studio", "models-dev.json");
}

function legacyCacheFile(): string {
  return path.join(cacheRoot(), "opencode-dynamic-providers-v2", "models-dev.json");
}

interface ModelsDevEntry {
  readonly id?: string;
  readonly name?: string;
  readonly reasoning?: boolean;
  readonly temperature?: boolean;
  readonly tool_call?: boolean;
  readonly attachment?: boolean;
  readonly family?: string;
  readonly release_date?: string;
  readonly status?: string;
  readonly limit?: { readonly context?: number; readonly input?: number; readonly output?: number };
  readonly modalities?: { readonly input?: string[]; readonly output?: string[] };
  readonly cost?: { readonly input?: number; readonly output?: number; readonly cache_read?: number; readonly cache_write?: number };
}

let lookup: Promise<Map<string, ModelsDevEntry>> | null = null;

export function clearModelsDevCache(): void {
  lookup = null;
  for (const file of [cacheFile(), legacyCacheFile()]) {
    try {
      fs.rmSync(file, { force: true });
    } catch {
      // ignore
    }
  }
}

export function normalizeModelId(id: string): string {
  let normalized = id.toLowerCase();
  if (normalized.startsWith("models/")) normalized = normalized.slice(7);
  const slash = normalized.lastIndexOf("/");
  if (slash !== -1) normalized = normalized.slice(slash + 1);
  return normalized.replaceAll(":", "-");
}

export function sanitizeModelId(id: string): string {
  return id.trim().replaceAll(/[^a-zA-Z0-9/_\-:.]/g, "_");
}

function readCacheFile(file: string): { timestamp: number; data: Record<string, { models?: Record<string, ModelsDevEntry> }> } | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as {
      timestamp: number;
      data: Record<string, { models?: Record<string, ModelsDevEntry> }>;
    };
  } catch {
    return null;
  }
}

function writeCache(data: unknown): void {
  try {
    const file = cacheFile();
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, JSON.stringify({ timestamp: Date.now(), data }), { mode: 0o600 });
  } catch {
    // ignore
  }
}

async function loadCatalog(signal?: AbortSignal): Promise<Record<string, { models?: Record<string, ModelsDevEntry> }>> {
  const entry = readCacheFile(cacheFile()) ?? readCacheFile(legacyCacheFile());
  if (entry && Date.now() - entry.timestamp <= CACHE_TTL) return entry.data;
  try {
    const timeout = AbortSignal.timeout(CATALOG_TIMEOUT);
    const res = await fetch(MODELS_DEV_URL, {
      headers: { "User-Agent": "opencode-local-model-info" },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (res.ok) {
      const data = (await res.json()) as Record<string, { models?: Record<string, ModelsDevEntry> }>;
      writeCache(data);
      return data;
    }
  } catch {
    // fall back to stale cache
  }
  return entry?.data ?? {};
}

function getLookup(signal?: AbortSignal): Promise<Map<string, ModelsDevEntry>> {
  if (!lookup) {
    const pending = loadCatalog(signal).then((catalog) => {
      const map = new Map<string, ModelsDevEntry>();
      for (const provider of Object.values(catalog)) {
        for (const model of Object.values(provider?.models ?? {})) {
          if (typeof model?.id !== "string") continue;
          const key = normalizeModelId(model.id);
          if (!map.has(key)) map.set(key, model);
        }
      }
      return map;
    });
    lookup = pending;
    pending.then(
      (map) => {
        // Never pin an empty lookup map forever after a transient offline/network failure.
        if (map.size === 0 && lookup === pending) lookup = null;
      },
      () => {
        if (lookup === pending) lookup = null;
      },
    );
  }
  return lookup;
}

export function modelsURL(baseURL: string): URL {
  const url = new URL(baseURL);
  const target = new URL(url.href);
  target.username = "";
  target.password = "";
  target.hash = "";
  const clean = url.pathname.replace(/\/+$/, "");
  target.pathname = clean.endsWith("/models") ? clean : `${clean}/models`;
  if (target.origin !== url.origin) throw new SafeError("models URL does not match the base URL origin", "invalid");
  return target;
}

function networkMessage(error: unknown): string {
  const err = error as { cause?: { code?: string }; code?: string };
  const code = typeof err?.cause?.code === "string" ? err.cause.code : typeof err?.code === "string" ? err.code : "";
  if (code === "ECONNREFUSED") return "connection refused";
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return "host not found";
  if (code === "ECONNRESET" || code === "UND_ERR_SOCKET") return "connection reset";
  if (code.startsWith("ERR_TLS") || code.includes("CERT")) return "TLS error";
  return "network error";
}

export interface EndpointModelsResponse {
  readonly items: RawRemoteModel[];
  readonly headers: Record<string, string>;
  readonly extra: Record<string, unknown>;
  readonly latencyMs: number;
}

/**
 * Single-fetch `<baseURL>/models`. Same-origin redirects up to 3 hops; cross-origin
 * redirects are rejected without forwarding credentials. Captures both model
 * inventory and rate-limit/quota metadata in one HTTP request.
 */
export async function fetchEndpointModelsAndMeta(
  baseURL: string,
  options: { readonly apiKey?: string; readonly headers?: Record<string, string>; readonly signal?: AbortSignal } = {},
): Promise<EndpointModelsResponse> {
  const maxAttempts = 3;
  let lastError: unknown;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      return await fetchEndpointModelsAndMetaOnce(baseURL, options);
    } catch (error) {
      if (error instanceof CancelledError || options.signal?.aborted) throw error;
      lastError = error;
      const retryable =
        error instanceof SafeError &&
        (error.code === "timeout" ||
          error.code === "network" ||
          (error.code === "http" && /\b(?:408|429|502|503|504)\b/.test(error.message)));
      if (!retryable || attempt + 1 >= maxAttempts) throw error;
      await sleepWithSignal(800 * (attempt + 1), options.signal);
    }
  }
  throw lastError;
}

async function fetchEndpointModelsAndMetaOnce(
  baseURL: string,
  options: { readonly apiKey?: string; readonly headers?: Record<string, string>; readonly signal?: AbortSignal } = {},
): Promise<EndpointModelsResponse> {
  const startedAt = Date.now();
  const start = modelsURL(baseURL);
  const timeout = AbortSignal.timeout(ENDPOINT_TIMEOUT);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const headers: Record<string, string> = { Accept: "application/json", ...(options.headers ?? {}) };
  if (options.apiKey) headers.Authorization = `Bearer ${options.apiKey}`;

  let target = start;
  let res: Response;
  for (let hop = 0; ; hop++) {
    if (options.signal?.aborted) throw new CancelledError();
    try {
      res = await fetch(target, { headers, signal, redirect: "manual" });
    } catch (error) {
      if (options.signal?.aborted) throw new CancelledError();
      if (timeout.aborted) throw new SafeError("request timed out", "timeout");
      throw new SafeError(networkMessage(error), "network");
    }
    if (res.status < 300 || res.status >= 400 || res.status === 304) break;
    await res.body?.cancel().catch(() => undefined);
    const location = res.headers.get("location");
    if (!location) throw new SafeError(`HTTP ${res.status} redirect without a location`, "redirect");
    let next: URL;
    try {
      next = new URL(location, target);
    } catch {
      throw new SafeError(`HTTP ${res.status} redirect to an invalid location`, "redirect");
    }
    if (next.origin !== start.origin) {
      throw new SafeError(
        `HTTP ${res.status} redirect to a different origin was not followed (credentials are only sent to ${start.origin}).`,
        "redirect",
      );
    }
    if (hop + 1 >= MAX_REDIRECTS) throw new SafeError("too many redirects", "redirect");
    target = next;
  }

  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    const phrase = STATUS_TEXT[res.status];
    throw new SafeError(`HTTP ${res.status}${phrase ? ` ${phrase}` : ""}`, "http");
  }

  let raw: unknown;
  try {
    const reader = res.body?.getReader();
    if (!reader) throw new SafeError("empty response from /models", "format");
    const chunks: Buffer[] = [];
    let size = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_BODY) throw new SafeError("response too large", "format");
        chunks.push(Buffer.from(value));
      }
    } catch (error) {
      await reader.cancel().catch(() => {});
      throw error;
    }
    raw = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch (error) {
    if (error instanceof SafeError) throw error;
    if (options.signal?.aborted) throw new CancelledError();
    if (timeout.aborted) throw new SafeError("request timed out", "timeout");
    throw new SafeError("endpoint did not return valid JSON", "format");
  }

  const data = Array.isArray(raw)
    ? raw
    : Array.isArray((raw as { data?: unknown })?.data)
      ? (raw as { data: unknown[] }).data
      : Array.isArray((raw as { models?: unknown })?.models)
        ? (raw as { models: unknown[] }).models
        : null;
  if (!data) throw new SafeError("unexpected response format from /models", "format");

  const extra = !Array.isArray(raw)
    ? Object.fromEntries(
        Object.entries(raw as Record<string, unknown>).filter(([key]) => !["data", "models"].includes(key)),
      )
    : {};
  const respHeaders = Object.fromEntries(
    [...res.headers].filter(([key]) => /^(?:x-)?(?:rate-?limit|quota)|^retry-after$/i.test(key)),
  );
  const items = data
    .slice(0, 15_000)
    .filter((item): item is RawRemoteModel => Boolean(item && typeof (item as { id?: unknown }).id === "string"));

  return { items, headers: respHeaders, extra, latencyMs: Date.now() - startedAt };
}

function remoteCapabilities(item: RawRemoteModel) {
  let toolCall = false;
  let reasoning = false;
  let temperature = false;
  const caps = item.capabilities as Record<string, unknown> | undefined;
  if (caps && typeof caps === "object") {
    if (caps.function_calling || caps.tool_choice || caps.tools) toolCall = true;
    if (caps.reasoning) reasoning = true;
    if (caps.temperature) temperature = true;
  }
  if (Array.isArray(item.supported_parameters)) {
    if (item.supported_parameters.includes("tools") || item.supported_parameters.includes("tool_choice")) toolCall = true;
    if (item.supported_parameters.includes("reasoning")) reasoning = true;
    if (item.supported_parameters.includes("temperature")) temperature = true;
  }
  if (item.tool_call === true) toolCall = true;
  if (item.reasoning === true) reasoning = true;
  return { toolCall, reasoning, temperature };
}

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export interface NativeModelSpec {
  readonly endpoint?: EndpointProtocol;
  readonly id: string;
  readonly name: string;
  readonly family?: string;
  readonly capabilities: {
    readonly tools: boolean;
    readonly input: readonly string[];
    readonly output: readonly string[];
  };
  readonly limit: {
    readonly context: number;
    readonly input?: number;
    readonly output: number;
  };
  readonly cost: ReadonlyArray<{
    readonly input: number;
    readonly output: number;
    readonly cache: { readonly read: number; readonly write: number };
  }>;
  readonly released: number;
  readonly status: "alpha" | "beta" | "deprecated" | "active";
}

const STATUSES = new Set(["alpha", "beta", "deprecated", "active"] as const);
const DEFAULT_CONTEXT = 128_000;
const DEFAULT_OUTPUT = 4096;

function positiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 1 ? Math.floor(value) : undefined;
}

function finiteNonNegative(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function normalizeModalities(value: unknown, fallback: readonly string[]): string[] {
  if (!Array.isArray(value)) return [...fallback];
  const result = [...new Set(value.filter((item): item is string => typeof item === "string" && item.length > 0))];
  return result.length > 0 ? result : [...fallback];
}

export interface DiscoveryOutput {
  readonly nativeModels: NativeModelSpec[];
  readonly rawById: Map<string, RawRemoteModel>;
  readonly headers: Record<string, string>;
  readonly extra: Record<string, unknown>;
  readonly latencyMs: number;
  readonly fetchedAt: number;
}

export async function discoverAndEnrich(
  baseURL: string,
  options: {
    readonly apiKey?: string;
    readonly headers?: Record<string, string>;
    readonly signal?: AbortSignal;
    readonly displayStyle?: "slug" | "name";
    readonly secrets?: readonly string[];
  } = {},
): Promise<DiscoveryOutput> {
  const { items, headers, extra, latencyMs } = await fetchEndpointModelsAndMeta(baseURL, options);
  if (options.signal?.aborted) throw new CancelledError();
  const table = await getLookup(options.signal);
  if (options.signal?.aborted) throw new CancelledError();

  const secrets = [options.apiKey, ...(options.secrets ?? [])].filter((value): value is string => Boolean(value));
  const nativeModels: NativeModelSpec[] = [];
  const rawById = new Map<string, RawRemoteModel>();
  const seen = new Set<string>();

  for (const item of items) {
    const id = sanitizeModelId(item.id);
    if (!id || id.includes("#") || id.trim() !== id) continue;
    if (seen.has(id)) continue;
    if (secrets.length > 0 && (containsSecret(item.id, secrets) || containsSecret(id, secrets))) continue;
    seen.add(id);

    rawById.set(id, item);
    if (item.id !== id) rawById.set(item.id, item);

    const meta = table.get(normalizeModelId(id));
    const caps = remoteCapabilities(item);
    const remoteName =
      typeof item.name === "string" && item.name !== item.id && !containsSecret(item.name, secrets)
        ? item.name
        : undefined;

    const context =
      positiveInt(item.context_window ?? item.max_model_len ?? item.context_length) ??
      positiveInt(meta?.limit?.context) ??
      DEFAULT_CONTEXT;
    const limitInput = positiveInt(meta?.limit?.input);
    const output =
      positiveInt(item.top_provider?.max_completion_tokens ?? item.max_completion_tokens ?? item.max_output_tokens) ??
      positiveInt(meta?.limit?.output) ??
      DEFAULT_OUTPUT;

    const cost: Array<{ input: number; output: number; cache: { read: number; write: number } }> = [];
    if (meta?.cost) {
      const ci = finiteNonNegative(meta.cost.input);
      const co = finiteNonNegative(meta.cost.output);
      if (ci !== undefined && co !== undefined) {
        cost.push({
          input: ci,
          output: co,
          cache: {
            read: finiteNonNegative(meta.cost.cache_read) ?? 0,
            write: finiteNonNegative(meta.cost.cache_write) ?? 0,
          },
        });
      }
    } else if (typeof item.input_cost === "number" || typeof item.output_cost === "number") {
      cost.push({
        input: finiteNonNegative(num(item.input_cost)) ?? 0,
        output: finiteNonNegative(num(item.output_cost)) ?? 0,
        cache: { read: 0, write: 0 },
      });
    }

    const released = meta?.release_date ? Date.parse(meta.release_date) : Number.NaN;
    const rawStatus = meta?.status;
    const status = typeof rawStatus === "string" && STATUSES.has(rawStatus as "active") ? (rawStatus as "active") : "active";

    nativeModels.push({
      id,
      ...(detectEndpoint(item) ? { endpoint: detectEndpoint(item) } : {}),
      name: options.displayStyle === "name" ? remoteName ?? meta?.name ?? id : id,
      ...(typeof meta?.family === "string" && meta.family.length > 0 ? { family: meta.family } : {}),
      capabilities: {
        tools: caps.toolCall || meta?.tool_call === true,
        input: normalizeModalities(meta?.modalities?.input, ["text"]),
        output: normalizeModalities(meta?.modalities?.output, ["text"]),
      },
      limit: {
        context,
        ...(limitInput !== undefined ? { input: limitInput } : {}),
        output,
      },
      cost,
      released: Number.isFinite(released) ? released : 0,
      status,
    });
  }

  return { nativeModels, rawById, headers, extra, latencyMs, fetchedAt: Date.now() };
}

export function applyNativeModel(draft: Record<string, unknown>, model: NativeModelSpec): void {
  draft.modelID = model.id;
  draft.name = model.name;
  if (model.family === undefined) delete draft.family;
  else draft.family = model.family;
  draft.capabilities = {
    tools: model.capabilities.tools,
    input: [...model.capabilities.input],
    output: [...model.capabilities.output],
  };
  draft.limit = {
    context: model.limit.context,
    ...(model.limit.input !== undefined ? { input: model.limit.input } : {}),
    output: model.limit.output,
  };
  draft.cost = model.cost.map((cost) => ({
    input: cost.input,
    output: cost.output,
    cache: { read: cost.cache.read, write: cost.cache.write },
  }));
  draft.time = { released: model.released };
  draft.status = model.status;
  draft.enabled = true;
}

export function applyUniversalVariants(
  draft: {
    package?: string;
    variants?: Array<{ id: string; settings?: Record<string, unknown> }>;
  },
  providerPackage: string | undefined,
): void {
  const existing = draft.variants ?? [];
  const openrouter = (draft.package ?? providerPackage) === "@opencode/ai/providers/openrouter";
  draft.variants = REASONING_EFFORTS.map(
    (id) =>
      existing.find((variant) => variant.id === id) ?? {
        id,
        settings: openrouter ? { reasoning: { effort: id } } : { reasoningEffort: id },
      },
  ).concat(existing.filter((variant) => !REASONING_EFFORTS.includes(variant.id as (typeof REASONING_EFFORTS)[number])));
}
