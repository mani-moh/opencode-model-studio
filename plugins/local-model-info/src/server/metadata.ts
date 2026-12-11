import { createHash } from "node:crypto";
import type { CatalogModel } from "../shared/types.js";

const sensitive =
  /api(?:key|token)|authorization|credential|secret|password|cookie|access(?:key|token)|refresh(?:key|token)|privatekey|headers|settings|^auth(?:entication|token|key)?$|^bearer$|^token$/i;
const currencies = new Set(Intl.supportedValuesOf("currency"));

export function sanitize<T>(
  value: T,
  secrets: readonly string[] = [],
  depth = 0,
  budget = { chars: 48000, nodes: 2000 },
): T {
  if (--budget.nodes < 0 || budget.chars <= 0) return "[Additional metadata omitted]" as T;
  if (depth > 6) return "[Additional nesting omitted]" as T;
  if (typeof value === "string") {
    let text: string = value;
    for (const secret of secrets) {
      if (!secret) continue;
      text = text.split(secret).join("[redacted]");
      text = text.split(encodeURIComponent(secret)).join("[redacted]");
    }
    text = text.replace(/\b(?:sk-|Bearer\s+)[A-Za-z0-9_.-]{8,}/gi, "[redacted]").slice(0, Math.min(12000, budget.chars));
    budget.chars -= text.length;
    return text as T;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 100).map((item) => sanitize(item, secrets, depth + 1, budget)) as T;
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .slice(0, 100)
        .filter(
          ([key, item]) =>
            (!sensitive.test(key.replace(/[^a-z0-9]/gi, "")) || (key.toLowerCase() === "token" && typeof item === "number")) &&
            !secrets.some((secret) => secret && key.includes(secret)),
        )
        .map(([key, item]) => [sanitize(key, secrets, depth + 1, budget), sanitize(item, secrets, depth + 1, budget)]),
    ) as T;
  }
  return (typeof value === "number" && !Number.isFinite(value) ? null : value) as T;
}

function number(value: unknown): number | null {
  if ((typeof value !== "number" && typeof value !== "string") || String(value).trim() === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

export interface RawModelLike {
  readonly id: string;
  readonly providerID: string;
  readonly name?: string;
  readonly package?: string;
  readonly settings?: Record<string, unknown>;
  readonly headers?: Record<string, unknown>;
  readonly cost?: ReadonlyArray<{ readonly input?: unknown; readonly output?: unknown } & Record<string, unknown>>;
  readonly limit?: { readonly context?: unknown; readonly output?: unknown };
  readonly variants?: ReadonlyArray<{ readonly id: string } & Record<string, unknown>>;
  readonly capabilities?: Record<string, unknown>;
  readonly enabled?: boolean;
}

export interface RawRemoteModel {
  readonly id: string;
  readonly pricing?: Record<string, unknown>;
  readonly billing_currency?: unknown;
  readonly context_length?: unknown;
  readonly context_window?: unknown;
  readonly context_window_tokens?: unknown;
  readonly max_completion_tokens?: unknown;
  readonly max_output_tokens?: unknown;
  readonly top_provider?: { readonly max_completion_tokens?: unknown };
  readonly [key: string]: unknown;
}

export function normalizeModel(
  model: RawModelLike,
  provider: { readonly name?: string },
  remote: RawRemoteModel | undefined,
  secrets: readonly string[] = [],
): CatalogModel {
  const pricing = remote?.pricing;
  let input: number | null = null;
  let output: number | null = null;
  let currency: string | null = null;
  let source = "Not reported";

  if (pricing && typeof pricing === "object") {
    const reported = [pricing.currency, pricing.billing_currency, remote.billing_currency].filter((value) => value != null);
    const codes = reported.map((value) =>
      typeof value === "string" && /^[a-z]{3}$/i.test(value) && currencies.has(value.toUpperCase())
        ? value.toUpperCase()
        : null,
    );
    currency = codes.length && codes.every((code) => code && code === codes[0]) ? codes[0] : null;
    if ("prompt" in pricing || "completion" in pricing) {
      // OpenRouter-compatible prompt/completion prices are per token.
      const prompt = number(pricing.prompt);
      const completion = number(pricing.completion);
      input = prompt === null ? null : prompt * 1_000_000;
      output = completion === null ? null : completion * 1_000_000;
      if (!reported.length) currency = "USD";
      source = "Provider API";
    } else if ("input_usd_per_1m" in pricing || "output_usd_per_1m" in pricing) {
      input = number(pricing.input_usd_per_1m);
      output = number(pricing.output_usd_per_1m);
      currency = "USD";
      source = "Provider API";
    } else {
      source = "Provider API (units not reported)";
    }
  } else if (model.cost?.length) {
    input = number(model.cost[0].input);
    output = number(model.cost[0].output);
    currency = "USD";
    source = "OpenCode catalog/config";
  }

  const context = number(remote?.context_length ?? remote?.context_window ?? remote?.context_window_tokens);
  const outputLimit = number(
    remote?.top_provider?.max_completion_tokens ?? remote?.max_completion_tokens ?? remote?.max_output_tokens,
  );
  const variantIds = (model.variants ?? []).map((variant) => variant.id);

  const row = sanitize(
    {
      id: model.id,
      providerID: model.providerID,
      name: model.name ?? model.id,
      provider: provider.name ?? model.providerID,
      price: { input, output, currency, source, unit: "per 1M tokens" },
      limit: {
        context: context ?? number(model.limit?.context),
        output: outputLimit ?? number(model.limit?.output),
        contextSource: context === null ? "OpenCode catalog/config (may include defaults)" : "Provider API",
        outputSource: outputLimit === null ? "OpenCode catalog/config (may include defaults)" : "Provider API",
      },
      variants: variantIds,
      capabilities: model.capabilities ?? {},
      catalogPrices: (model.cost ?? []) as Record<string, unknown>[],
      metadata: (remote ?? null) as Record<string, unknown> | null,
      selectionKey: "",
    },
    secrets,
  );

  // Bind selections to the displayed variant order; reject stale choices after refresh.
  row.selectionKey = createHash("sha256")
    .update(JSON.stringify([model.providerID, model.id, variantIds]))
    .digest("hex");
  return row;
}

export async function fetchMetadata(
  target: { readonly baseURL: string; readonly headers?: Record<string, string>; readonly apiKey?: string },
  signal?: AbortSignal,
): Promise<{
  readonly models: RawRemoteModel[];
  readonly headers: Record<string, string>;
  readonly extra: Record<string, unknown>;
}> {
  const endpoint = new URL(target.baseURL);
  if (
    !["https:", "http:"].includes(endpoint.protocol) ||
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash
  ) {
    throw new Error("Unsupported configured endpoint");
  }
  endpoint.pathname = endpoint.pathname.replace(/\/$/, "") + "/models";
  let response: Response | undefined;
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      response = await fetch(endpoint, {
        headers: {
          ...(target.headers ?? {}),
          ...(target.apiKey ? { Authorization: `Bearer ${target.apiKey}` } : {}),
        },
        redirect: "error",
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
      });
      if (response.ok || ![408, 429, 502, 503, 504].includes(response.status) || attempt === 1) break;
      await response.body?.cancel().catch(() => {});
    } catch (err) {
      if (signal?.aborted) throw err;
      lastErr = err;
      if (attempt === 1) throw err;
    }
    await new Promise((r) => setTimeout(r, 700));
  }
  if (!response) throw lastErr instanceof Error ? lastErr : new Error("Network error");
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`HTTP ${response.status}`);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Empty model response");
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 8 * 1024 * 1024) throw new Error("Model response exceeds 8 MiB");
      chunks.push(Buffer.from(value));
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  }
  const raw = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  const models = Array.isArray(raw)
    ? raw
    : (raw as { data?: unknown; models?: unknown })?.data ?? (raw as { models?: unknown })?.models;
  if (!Array.isArray(models)) throw new Error("Unrecognized model response");
  const extra = !Array.isArray(raw)
    ? Object.fromEntries(
        Object.entries(raw as Record<string, unknown>).filter(([key]) => !["data", "models"].includes(key)),
      )
    : {};
  const headers = Object.fromEntries(
    [...response.headers].filter(([key]) => /^(?:x-)?(?:rate-?limit|quota)|^retry-after$/i.test(key)),
  );
  return {
    models: models.slice(0, 15000).filter((model): model is RawRemoteModel => Boolean(model && typeof model.id === "string")),
    headers,
    extra,
  };
}
