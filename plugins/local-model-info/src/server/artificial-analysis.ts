import { createHash } from "node:crypto";
import type { AAModelRecord, AAResponse } from "../shared/types.js";
import { sanitize } from "./metadata.js";

export const analysisIntegration = "local-model-info-artificial-analysis";

const numeric = (value: unknown, signed = false): number | null =>
  typeof value === "number" && Number.isFinite(value) && (signed || value >= 0) ? value : null;

export function normalizeAA(body: unknown): AAModelRecord[] {
  const payload = body as {
    readonly data?: unknown;
    readonly intelligence_index_version?: unknown;
  };
  if (!Array.isArray(payload?.data)) throw new Error("Invalid AA response");
  return payload.data
    .filter(
      (model): model is Record<string, unknown> =>
        Boolean(model && typeof model === "object" && typeof (model as { id?: unknown }).id === "string" && typeof (model as { slug?: unknown }).slug === "string"),
    )
    .map((model) => {
      const v3 = model.performance_v3 as Record<string, unknown> | undefined;
      const legacy = model.performance as Record<string, unknown> | undefined;
      const creator = model.model_creator as { name?: string } | undefined;
      const licensing = model.licensing as { is_open_weights?: boolean } | undefined;
      const costBlock = model.artificial_analysis_intelligence_index_cost as
        | { cost_per_task?: { total_cost?: unknown } } & Record<string, unknown>
        | undefined;
      return {
        id: model.id as string,
        slug: model.slug as string,
        name: typeof model.name === "string" ? model.name : (model.slug as string),
        creator: creator?.name ?? null,
        version: payload.intelligence_index_version == null ? null : String(payload.intelligence_index_version),
        evaluations: Object.fromEntries(
          Object.entries((model.evaluations as Record<string, unknown> | undefined) ?? {})
            .slice(0, 150)
            .map(([key, value]) => [key, numeric(value, true)]),
        ),
        costPerTask: numeric(costBlock?.cost_per_task?.total_cost),
        benchmarkCosts: (costBlock ?? null) as Record<string, unknown> | null,
        pricing: (model.pricing as Record<string, unknown> | undefined) ?? null,
        speed: numeric(v3 ? v3.mean_output_tokens_per_second : legacy?.median_output_tokens_per_second),
        latency: numeric(v3 ? v3.mean_time_to_first_token_seconds : legacy?.median_time_to_first_token_seconds),
        firstAnswer: numeric(
          v3 ? v3.mean_time_to_first_answer_token_seconds : legacy?.median_time_to_first_answer_token_seconds,
        ),
        performanceSource: v3 ? "Performance v3 mean" : "Legacy median",
        performance: (v3 ?? legacy ?? null) as Record<string, unknown> | null,
        releaseDate: typeof model.release_date === "string" ? model.release_date : null,
        reasoning: model.reasoning_model === true,
        openWeights: licensing?.is_open_weights === true,
        trustedAccess: model.trusted_access === true,
        modalities: (model.modalities as Record<string, unknown> | undefined) ?? null,
        context: numeric(model.context_window_tokens),
        openrouterID: typeof model.openrouter_api_id === "string" ? model.openrouter_api_id : null,
      };
    });
}

export interface AnalysisContextLike {
  readonly integration?: {
    readonly connection?: {
      readonly active: (id: string) => Promise<unknown>;
      readonly resolve: (conn: never) => Promise<{ readonly type?: string; readonly key?: string } | undefined>;
    };
    readonly connect?: {
      readonly key: (input: { readonly integrationID: string; readonly key: string }) => Promise<void>;
    };
  };
}

export function createAnalysis(ctx: AnalysisContextLike) {
  let cached: { readonly identity: string; readonly time: number; readonly result: AAResponse } | undefined;
  let retryAt = 0;
  let queue: Promise<unknown> = Promise.resolve();

  async function credential(): Promise<string | undefined> {
    const connection = await ctx.integration?.connection?.active(analysisIntegration);
    const value = connection ? await ctx.integration?.connection?.resolve(connection as never) : undefined;
    return value?.type === "key" ? value.key : process.env.ARTIFICIAL_ANALYSIS_API_KEY || process.env.AA_API_KEY;
  }

  function get(input: { readonly refresh?: boolean; readonly pro?: boolean; readonly catalogOnly?: boolean } = {}, signal?: AbortSignal): Promise<AAResponse> {
    const run = () => load(input, signal);
    const result = queue.then(run, run);
    queue = result.catch(() => {});
    return result;
  }

  async function load(
    input: { readonly refresh?: boolean; readonly pro?: boolean; readonly catalogOnly?: boolean },
    signal?: AbortSignal,
  ): Promise<AAResponse> {
    signal?.throwIfAborted();
    let key: string | undefined;
    try {
      key = await credential();
    } catch {
      return { status: "Could not resolve AA authentication", models: [] };
    }
    signal?.throwIfAborted();
    if (!key) return { status: "Not connected", models: [], source: "https://artificialanalysis.ai/" };
    const identity = createHash("sha256").update(JSON.stringify([key, Boolean(input.pro)])).digest("hex");
    if (cached?.identity !== identity) {
      cached = undefined;
      retryAt = 0;
    }
    if (cached && ((!input.refresh && Date.now() - cached.time < 21_600_000) || Date.now() < retryAt || input.catalogOnly)) {
      return { ...cached.result, stale: Date.now() - cached.time >= 21_600_000 };
    }
    if (input.catalogOnly) return { status: "Not loaded", models: [] };
    try {
      const result = await fetchAll(key, input.pro === true, signal);
      cached = { identity, time: Date.now(), result };
      return result;
    } catch (error) {
      if (signal?.aborted) throw error;
      retryAt = Math.max(retryAt, Date.now() + 60_000);
      const message = error instanceof Error ? error.message : "";
      const result: AAResponse = {
        ...(cached?.result ?? {}),
        status: /^Artificial Analysis HTTP \d+$/.test(message) ? message : "Artificial Analysis unavailable",
        models: cached?.result.models ?? [],
        stale: true,
        retryAt: new Date(retryAt).toISOString(),
      };
      cached = { identity, time: 0, result };
      return result;
    }
  }

  async function fetchAll(key: string, pro: boolean, signal?: AbortSignal): Promise<AAResponse> {
    const models: AAModelRecord[] = [];
    let tier: unknown;
    let version: unknown;
    let quota: AAResponse["quota"] = null;
    let complete = false;

    for (let page = 1; page <= 20; page++) {
      const response = await fetch(
        `https://artificialanalysis.ai/api/v2/language/models${pro ? "" : "/free"}?page=${page}`,
        {
          headers: { "x-api-key": key },
          redirect: "error",
          signal: AbortSignal.any([signal ?? new AbortController().signal, AbortSignal.timeout(10_000)]),
        },
      );
      quota = sanitize(
        {
          limit: response.headers.get("x-ratelimit-limit"),
          remaining: response.headers.get("x-ratelimit-remaining"),
          reset: response.headers.get("x-ratelimit-reset"),
        },
        [key],
      );
      if (!response.ok) {
        await response.body?.cancel();
        if (response.status === 429) {
          retryAt =
            Date.now() +
            Math.min(86_400_000, Math.max(60_000, Number(response.headers.get("retry-after")) * 1000 || 60_000));
        }
        throw new Error(`Artificial Analysis HTTP ${response.status}`);
      }
      const reader = response.body?.getReader();
      if (!reader) throw new Error("Empty AA response");
      const chunks: Buffer[] = [];
      let bytes = 0;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          bytes += value.byteLength;
          if (bytes > 8 * 1024 * 1024) throw new Error("AA response too large");
          chunks.push(Buffer.from(value));
        }
      } finally {
        await reader.cancel().catch(() => {});
      }
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
        readonly tier?: unknown;
        readonly intelligence_index_version?: unknown;
        readonly pagination?: { readonly has_more?: unknown };
      };
      tier = body.tier;
      version = body.intelligence_index_version;
      for (const record of normalizeAA(body)) {
        models.push(sanitize(record, [key]));
      }
      if (body.pagination?.has_more !== true) {
        complete = true;
        break;
      }
    }
    if (!complete) throw new Error("AA pagination limit reached");
    return {
      status: "Loaded",
      models,
      tier: typeof tier === "string" ? sanitize(tier, [key]) : null,
      version: version == null ? null : sanitize(String(version), [key]),
      quota,
      updatedAt: new Date().toISOString(),
      source: "https://artificialanalysis.ai/",
      stale: false,
    };
  }

  return {
    get,
    async connect(key: string): Promise<{ readonly connected: boolean; readonly status?: string }> {
      if (typeof key !== "string" || key.trim().length < 4 || key.length > 1024 || /[\r\n\x00]/.test(key)) {
        throw new Error("Invalid AA key");
      }
      await ctx.integration?.connect?.key({ integrationID: analysisIntegration, key: key.trim() });
      cached = undefined;
      retryAt = 0;
      return { connected: true };
    },
  };
}
