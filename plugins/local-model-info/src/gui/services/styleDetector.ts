import { StudioRpc } from "../../shared/rpc.js";
import {
  STYLE_PROBES,
  classifyStyleResponses,
  type StyleClassificationResult,
  type StyleProbeResponses,
  type StyleTemplate,
} from "../../shared/style-classifier.js";
import type { CheckProgress } from "../../shared/types.js";
import { extractFailureReason, isVariantRejection } from "./detector.js";

const STYLE_TIMEOUT_MS = 120_000;
const STYLE_AUTO_TIMEOUT_MS = 60_000;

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

export async function runStyleCheck(options: {
  readonly session: { readonly directory: string; readonly server: { readonly client: any } };
  readonly model: { readonly providerID: string; readonly id: string; readonly name?: string; readonly variant?: string };
  readonly ref: string;
  readonly bank: readonly StyleTemplate[];
  readonly source: "auto" | "manual" | "pill";
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: CheckProgress) => void;
  readonly onClearProgress?: () => void;
}): Promise<StyleClassificationResult> {
  const { session, model, ref, bank, source } = options;
  const startedAt = Date.now();
  const timeoutController = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, timeoutController.signal]) : timeoutController.signal;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    timeoutController.abort();
  }, source === "auto" ? STYLE_AUTO_TIMEOUT_MS : STYLE_TIMEOUT_MS);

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
      const err: any = new Error("Style probe failed");
      if (Number.isFinite(res?.error?.status)) err.status = res.error.status;
      if (Number.isFinite(res?.error?.causeStatus)) err.causeStatus = res.error.causeStatus;
      if (res?.error?.hint) err.hint = res.error.hint;
      if (res?.error?.detail) err.detail = res.error.detail;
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
    options.onProgress?.({
      ref,
      method: "style",
      stage: "sampling",
      samplesDone: 0,
      samplesTotal: STYLE_PROBES.length,
      startedAt,
    });

    const responses: StyleProbeResponses = {};
    const errors: string[] = [];
    const queue = [...STYLE_PROBES];
    const concurrency = source === "auto" ? 1 : 2;

    await Promise.all(
      Array.from({ length: concurrency }, async () => {
        while (queue.length && !signal.aborted) {
          const probe = queue.shift()!;
          try {
            const text = await callProbe(probe.prompt);
            if (text) responses[probe.id] = text;
            else errors.push(`${probe.id}: empty`);
          } catch (err: any) {
            errors.push(`${probe.id}: ${extractFailureReason(err, "model")}`);
          } finally {
            doneCount++;
            options.onProgress?.({
              ref,
              method: "style",
              stage: "sampling",
              samplesDone: doneCount,
              samplesTotal: STYLE_PROBES.length,
              startedAt,
            });
          }
        }
      }),
    );

    if (timedOut) {
      throw Object.assign(new Error("Style check timed out"), { checkTimeout: true, checkStage: "model" });
    }

    options.onProgress?.({
      ref,
      method: "style",
      stage: "scoring",
      samplesDone: STYLE_PROBES.length,
      samplesTotal: STYLE_PROBES.length,
      startedAt,
    });

    const result = classifyStyleResponses(model, responses, bank, {
      durationMs: Date.now() - startedAt,
      checkedAt: Date.now(),
    });
    if (result.decision === "failed" && errors.length) {
      return { ...result, errorMessage: `${result.errorMessage ?? ""} (${errors[0]})`.trim().slice(0, 220) };
    }
    return result;
  } finally {
    clearTimeout(timer);
    options.onClearProgress?.();
  }
}
