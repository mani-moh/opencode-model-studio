import {
  BUNDLED_CCFP_DATASET,
  CCFP_DATASET_URL,
  scoreCcfpResponses,
  selectCcfpProbes,
  validateCcfpDataset,
  type CcfpDataset,
  type CcfpResult,
} from "../../shared/ccfingerprint.js";
import { StudioRpc } from "../../shared/rpc.js";
import type { CheckProgress } from "../../shared/types.js";
import { extractFailureReason, isVariantRejection } from "./detector.js";

const CCFP_TIMEOUT_MS = 90_000;
const CCFP_AUTO_TIMEOUT_MS = 50_000;
const CCFP_CACHE_KEY = "local-model-info:ccfp-dataset:v1";
const CCFP_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

let cachedDataset: { readonly dataset: CcfpDataset; readonly fetchedAt: number } | null = null;

async function loadCcfpDataset(signal?: AbortSignal): Promise<CcfpDataset> {
  const now = Date.now();
  if (cachedDataset && now - cachedDataset.fetchedAt < CCFP_CACHE_TTL_MS) {
    return cachedDataset.dataset;
  }
  try {
    const raw = localStorage.getItem(CCFP_CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      const valid = validateCcfpDataset(parsed?.dataset);
      if (valid && typeof parsed?.fetchedAt === "number" && now - parsed.fetchedAt < CCFP_CACHE_TTL_MS) {
        cachedDataset = { dataset: valid, fetchedAt: parsed.fetchedAt };
        return valid;
      }
    }
  } catch {
    // ignore cache errors
  }

  try {
    const res = await fetch(CCFP_DATASET_URL, { signal });
    if (res.ok) {
      const valid = validateCcfpDataset(await res.json());
      if (valid) {
        cachedDataset = { dataset: valid, fetchedAt: now };
        try {
          localStorage.setItem(CCFP_CACHE_KEY, JSON.stringify(cachedDataset));
        } catch {
          // ignore quota errors
        }
        return valid;
      }
    }
  } catch {
    // offline or blocked: fall back to bundled Dec 2026 dataset
  }

  cachedDataset = { dataset: BUNDLED_CCFP_DATASET, fetchedAt: now };
  return BUNDLED_CCFP_DATASET;
}

function isTransientStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener?.("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener?.("abort", onAbort, { once: true });
  });
}

export async function runCcfpCheck(options: {
  readonly session: { readonly directory: string; readonly server: { readonly client: any } };
  readonly model: { readonly providerID: string; readonly id: string; readonly name?: string; readonly variant?: string };
  readonly ref: string;
  readonly source: "auto" | "manual" | "pill";
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: CheckProgress) => void;
  readonly onClearProgress?: () => void;
}): Promise<CcfpResult> {
  const { session, model, ref, source } = options;
  const startedAt = Date.now();
  const timeoutController = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, timeoutController.signal]) : timeoutController.signal;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    timeoutController.abort();
  }, source === "auto" ? CCFP_AUTO_TIMEOUT_MS : CCFP_TIMEOUT_MS);

  const rpcClient = session.server.client.rpc(StudioRpc);
  let useMinimalVariant = !model.variant;
  let doneCount = 0;

  const callProbe = async (prompt: string): Promise<string> => {
    for (let attempt = 0; attempt <= 2; attempt++) {
      if (signal.aborted) throw Object.assign(new Error("Aborted"), { name: "AbortError" });
      const activeModel = useMinimalVariant
        ? { providerID: model.providerID, id: model.id, variant: "minimal" }
        : model;
      const res = await rpcClient.generateText(
        { prompt, model: activeModel },
        { location: { directory: session.directory }, signal },
      );
      if (res?.ok) {
        return typeof res.text === "string" ? res.text.trim() : "";
      }
      const err: any = new Error("CCFingerprint probe failed");
      if (res?.error?.tag) err._tag = res.error.tag;
      if (res?.error?.hint) err.hint = res.error.hint;
      if (res?.error?.detail) err.detail = res.error.detail;
      if (Number.isFinite(res?.error?.status)) err.status = res.error.status;
      if (Number.isFinite(res?.error?.causeStatus)) err.causeStatus = res.error.causeStatus;
      if (useMinimalVariant && isVariantRejection(err)) {
        useMinimalVariant = false;
        continue;
      }
      const status = Number(err.status ?? err.causeStatus ?? 0);
      if (attempt < 2 && isTransientStatus(status)) {
        await sleep(1200 * (attempt + 1), signal);
        continue;
      }
      throw err;
    }
    return "";
  };

  try {
    const dataset = await loadCcfpDataset(signal);
    const probes = selectCcfpProbes(dataset);
    options.onProgress?.({
      ref,
      method: "ccfp",
      stage: "sampling",
      samplesDone: 0,
      samplesTotal: probes.length,
      startedAt,
    });

    const responses: Record<string, string> = {};
    let firstError: string | undefined;
    const queue = [...probes];
    const concurrency = source === "auto" ? 1 : 3;

    await Promise.all(
      Array.from({ length: concurrency }, async () => {
        while (queue.length && !signal.aborted) {
          const probe = queue.shift()!;
          try {
            const text = await callProbe(probe.prompt);
            if (text) responses[probe.id] = text;
            else if (!firstError) firstError = "Model returned empty response";
          } catch (err: any) {
            if (!firstError) firstError = extractFailureReason(err, "model");
          } finally {
            doneCount++;
            options.onProgress?.({
              ref,
              method: "ccfp",
              stage: "sampling",
              samplesDone: doneCount,
              samplesTotal: probes.length,
              startedAt,
            });
          }
        }
      }),
    );

    if (timedOut) {
      throw Object.assign(new Error("CCFingerprint check timed out"), { checkTimeout: true, checkStage: "model" });
    }

    options.onProgress?.({
      ref,
      method: "ccfp",
      stage: "scoring",
      samplesDone: probes.length,
      samplesTotal: probes.length,
      startedAt,
    });

    return scoreCcfpResponses(model.id, dataset, probes, responses, {
      durationMs: Date.now() - startedAt,
      checkedAt: Date.now(),
      firstError,
    });
  } finally {
    clearTimeout(timer);
    options.onClearProgress?.();
  }
}
