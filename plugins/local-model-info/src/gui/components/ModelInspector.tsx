import { For, Show, createEffect, createSignal } from "solid-js";
import type { Context, MountedSession, SessionScreen } from "@opencode/plugin/gui";
import { DEFAULT_BENCHMARK, capabilities, metrics, modelRef } from "../../shared/explorer.js";
import type { EnrichedModel, VerificationMethod } from "../../shared/types.js";
import type { ModelEndpointMode } from "../../shared/endpoints.js";
import { isConfigZeroUnverified } from "../../shared/verification.js";
import { selectModelInComposer } from "../services/selection.js";
import { formatCount, formatPrice, formatRelativeTime, type StudioClientState } from "../services/studioStore.js";
import { CcfpBadge, StyleBadge, VerificationBadge } from "./VerificationBadge.js";

export function ModelInspector(props: {
  readonly ctx: Context;
  readonly session: MountedSession;
  readonly screen: SessionScreen;
  readonly store: StudioClientState;
  readonly model: EnrichedModel;
  readonly onClose: () => void;
  readonly onUsed: () => void;
}) {
  const [effortIndex, setEffortIndex] = createSignal<string>("");
  const [rawOpen, setRawOpen] = createSignal(false);
  const [selecting, setSelecting] = createSignal(false);
  const [savingEndpoint, setSavingEndpoint] = createSignal(false);
  const [endpointError, setEndpointError] = createSignal("");
  const endpoint = () => props.store.enrichedModels().find(m => m.providerID === props.model.providerID && m.id === props.model.id)?.endpoint ?? props.model.endpoint;
  const endpointName = (protocol: string | null | undefined) => protocol === "responses" ? "Responses" : protocol === "chat-completions" ? "Chat Completions" : "Unknown";

  const ref = () => modelRef(props.model);
  const verification = () => props.store.verifications[ref()];
  const progress = () => props.store.activeChecks[ref()];
  const isFav = () => props.store.favorites().includes(ref());
  const isCompared = () => props.store.compared().includes(ref());

  createEffect(() => {
    const active = props.screen.composer.model();
    const m = props.model;
    if (active?.providerID === m.providerID && active?.modelID === m.id && active.variant) {
      const idx = m.variants.indexOf(active.variant);
      setEffortIndex(idx >= 0 ? String(idx) : "");
    } else {
      setEffortIndex("");
    }
    setRawOpen(false);
  });

  const filters = () => props.store.filters();
  const workload = () => props.store.workload();
  const currency = () => filters().currency || "USD";
  const benchmark = () => filters().benchmark || DEFAULT_BENCHMARK;
  const val = () => metrics(props.model, { ...workload(), currency: currency() }, benchmark());
  const intel = () => metrics(props.model);
  const caps = () => capabilities(props.model);
  const providerMeta = () => props.store.catalog()?.providers.find((p) => p.id === props.model.providerID);

  async function handleUseModel() {
    setSelecting(true);
    try {
      await selectModelInComposer({
        ctx: props.ctx,
        session: props.session,
        screen: props.screen,
        model: props.model,
        variantIndex: effortIndex() === "" ? "" : Number(effortIndex()),
        onSelected: props.onUsed,
      });
    } finally {
      setSelecting(false);
    }
  }

  async function handleEndpointChange(mode: ModelEndpointMode) {
    setSavingEndpoint(true);
    setEndpointError("");
    try {
      await props.store.setModelEndpoint(props.model, mode);
      props.ctx.toast.show({ variant: "success", title: "Model endpoint saved", description: "Applies to this model's future requests. No detection requests were sent." });
    } catch (error: any) {
      setEndpointError(error?.message || "Could not save the endpoint preference.");
    } finally { setSavingEndpoint(false); }
  }

  async function handleVerify(method: VerificationMethod = "both") {
    try {
      const rec = await props.store.verifyModel(
        {
          ...props.model,
          ...(effortIndex() !== "" ? { variant: props.model.variants[Number(effortIndex())] } : {}),
        },
        "manual",
        method,
      );
      if (rec) {
        const isMismatch = rec.mismatch === "mismatch" || rec.style?.decision === "mismatch";
        props.ctx.toast.show({
          variant: isMismatch ? "error" : "success",
          title: isMismatch ? "Possible model mismatch" : "Model check finished",
          description:
            rec.label && rec.probability != null
              ? `Dubias: ${rec.label} (${Math.round(rec.probability * 100)}%)${rec.style?.topDisplayName ? ` · Style: ${rec.style.topDisplayName} (${Math.round((rec.style.topSimilarity ?? 0) * 100)}%)` : ""}`
              : rec.style?.topDisplayName
                ? `Style: ${rec.style.topDisplayName} (${Math.round((rec.style.topSimilarity ?? 0) * 100)}%, ${rec.style.decision})`
                : `${props.model.providerID}/${props.model.id} checked (${rec.decision ?? "done"}).`,
        });
      }
    } catch (error: any) {
      props.ctx.toast.show({
        variant: "error",
        title: "Verification unavailable",
        description: error?.message ?? "Check failed.",
      });
    }
  }

  async function handleEnrollStyle() {
    try {
      const tpl = await props.store.enrollStyleReference(props.model, verification()?.style);
      if (tpl) {
        props.ctx.toast.show({
          variant: "success",
          title: "Saved to Style Bank",
          description: `${tpl.displayName} enrolled as a trusted style reference (${tpl.sampleCount} sample${tpl.sampleCount === 1 ? "" : "s"}).`,
        });
      }
    } catch (error: any) {
      props.ctx.toast.show({ variant: "error", title: "Enrollment failed", description: error?.message ?? "Could not enroll." });
    }
  }

  const rawJson = () => {
    const payload = {
      model: props.model,
      provider: providerMeta() ?? null,
      verification: verification() ?? null,
    };
    const text = JSON.stringify(payload, null, 2);
    return text.length > 63900 ? `${text.slice(0, 63900)}\n[Additional metadata omitted]` : text;
  };

  return (
    <aside class="ms-drawer" aria-label="Model inspector">
      <div class="ms-drawer-head">
        <div style={{ "min-width": 0, flex: "1" }}>
          <div style={{ "font-weight": 600, "font-size": "13.5px", "overflow-wrap": "anywhere" }}>
            {props.model.name}
          </div>
          <div
            style={{
              "font-family": "var(--ms-font-mono)",
              "font-size": "11px",
              color: "var(--ms-muted)",
              "overflow-wrap": "anywhere",
              "margin-top": "2px",
            }}
          >
            {props.model.providerID}/{props.model.id}
          </div>
        </div>
        <button type="button" class="ms-btn ms-btn-ghost ms-btn-icon" aria-label="Close inspector" onClick={props.onClose}>
          ✕
        </button>
      </div>

      <div class="ms-drawer-body">
        {/* Action Bar */}
        <div class="ms-card">
          <div style={{ display: "flex", gap: "8px", "align-items": "center" }}>
            <label class="ms-field-label" style={{ flex: "1" }}>
              <span>Reasoning effort</span>
              <select
                class="ms-select"
                aria-label={`Reasoning effort for ${props.model.name}`}
                value={effortIndex()}
                onChange={(e) => setEffortIndex(e.currentTarget.value)}
              >
                <option value="">Default</option>
                <For each={props.model.variants}>
                  {(variant, idx) => <option value={String(idx())}>{variant}</option>}
                </For>
              </select>
            </label>
            <button
              type="button"
              class="ms-btn ms-btn-primary"
              style={{ "align-self": "flex-end" }}
              disabled={selecting()}
              onClick={() => void handleUseModel()}
            >
              {selecting() ? "Applying…" : "Use model"}
            </button>
          </div>
          <div style={{ display: "flex", gap: "6px", "flex-wrap": "wrap" }}>
            <button type="button" class="ms-btn ms-btn-sm" onClick={() => props.store.toggleFavorite(ref())}>
              {isFav() ? "★ Favorited" : "☆ Favorite"}
            </button>
            <button
              type="button"
              class="ms-btn ms-btn-sm"
              onClick={() => {
                const res = props.store.toggleCompare(ref());
                if (!res.ok) {
                  props.ctx.toast.show({ variant: "error", title: "Compare full", description: res.reason });
                }
              }}
            >
              {isCompared() ? "✓ Comparing" : "⇄ Compare"}
            </button>
            <button
              type="button"
              class="ms-btn ms-btn-sm"
              onClick={() => void props.ctx.system.copy(`${props.model.providerID}/${props.model.id}`)}
            >
              Copy ID
            </button>
          </div>
        </div>

        <div class="ms-card">
          <div class="ms-card-title">API endpoint</div>
          <label class="ms-field-label">
            <span>Protocol for this model</span>
            <select
              class="ms-select"
              aria-label={`API endpoint for ${props.model.name}`}
              disabled={savingEndpoint() || !endpoint()?.editable}
              value={endpoint()?.mode ?? "auto"}
              onChange={(e) => void handleEndpointChange(e.currentTarget.value as ModelEndpointMode)}
              title="Changes only this model. Automatic detection reads existing discovery metadata and sends no extra requests."
            >
              <option value="auto">Automatic (metadata only)</option>
              <option value="responses">Responses (/responses)</option>
              <option value="chat-completions">Chat Completions (/chat/completions)</option>
              <option value="provider-default">Provider default</option>
            </select>
          </label>
          <div class="ms-muted" role="status" aria-live="polite">
            {savingEndpoint() ? "Saving endpoint…" : `Current: ${endpointName(endpoint()?.effective)} · ${endpoint()?.source === "manual" ? "Your choice" : endpoint()?.source === "configured" ? "Model configuration" : endpoint()?.source === "metadata" ? "Discovery metadata" : "Provider default"}`}
          </div>
          <div class="ms-muted">
            {endpoint()?.editable
              ? endpoint()?.detected
                ? `Metadata reports ${endpointName(endpoint()?.detected)}. No extra requests or generated tokens for detection.`
                : "Protocol unknown in discovery metadata. Automatic preserves your configuration. No extra requests or generated tokens for detection."
              : "Endpoint switching is available for OpenAI-compatible text providers. This provider keeps its own protocol."}
          </div>
          <Show when={endpointError()}><div class="ms-alert ms-alert-danger" role="alert">{endpointError()}</div></Show>
        </div>

        {/* Identity Verification Card (Dubias + CCFingerprint) */}
        <div class="ms-card">
          <div class="ms-card-title">
            <span>Identity Check (Dubias + CCFP)</span>
            <VerificationBadge record={verification()} progress={progress()} compact />
          </div>

          <Show when={verification()?.errorMessage || verification()?.errorStage}>
            <div class={verification()?.decision === "failed" ? "ms-alert ms-alert-danger" : "ms-alert ms-alert-warn"}>
              <strong>{verification()?.decision === "failed" ? "Check failed: " : "Note: "}</strong>
              {verification()!.errorMessage || `Failed during ${verification()!.errorStage} stage.`}
            </div>
          </Show>

          <Show when={verification()?.mismatch === "mismatch"}>
            <div class="ms-alert ms-alert-danger">
              Advertised as <strong>{props.model.id}</strong>, but Dubias sampled outputs match{" "}
              <strong>{verification()!.label}</strong> ({Math.round((verification()!.probability ?? 0) * 100)}%).
            </div>
          </Show>

          <Show when={verification()?.ccfp}>
            {(cf) => (
              <div style={{ display: "flex", "flex-direction": "column", gap: "4px", "padding-bottom": "4px" }}>
                <div style={{ display: "flex", "justify-content": "space-between", "align-items": "center", gap: "6px" }}>
                  <span style={{ "font-size": "11.5px", color: "var(--ms-muted)" }}>CCFingerprint</span>
                  <CcfpBadge ccfp={cf()} compact />
                </div>
                <Show when={cf().errorMessage}>
                  <div style={{ "font-size": "11px", color: "var(--ms-danger-fg)" }}>{cf().errorMessage}</div>
                </Show>
                <Show when={!cf().errorMessage && cf().reasons.length > 0}>
                  <div style={{ "font-size": "11px", color: "var(--ms-faint)" }}>{cf().reasons.join(" · ")}</div>
                </Show>
              </div>
            )}
          </Show>

          <Show when={verification()?.style}>
            {(st) => (
              <div style={{ display: "flex", "flex-direction": "column", gap: "4px", "padding-bottom": "4px" }}>
                <div style={{ display: "flex", "justify-content": "space-between", "align-items": "center", gap: "6px" }}>
                  <span style={{ "font-size": "11.5px", color: "var(--ms-muted)" }}>Style classifier</span>
                  <StyleBadge style={st()} compact />
                </div>
                <Show when={st().errorMessage}>
                  <div style={{ "font-size": "11px", color: "var(--ms-warn-fg)" }}>{st().errorMessage}</div>
                </Show>
              </div>
            )}
          </Show>

          <Show when={progress()}>
            {(prog) => (
              <div style={{ "font-size": "12px", color: "var(--ms-muted)" }}>
                {prog().stage === "detector"
                  ? "Verifying Dubias detector bundle…"
                  : prog().stage === "sampling"
                    ? `Sampling model statelessly (${prog().samplesDone}/${prog().samplesTotal} challenges)…`
                    : "Scoring response fingerprint locally…"}
                {prog().staleDetector ? " (using cached offline detector)" : ""}
              </div>
            )}
          </Show>

          <Show when={verification()?.matches?.length}>
            <div class="ms-prob-list">
              <For each={verification()!.matches}>
                {(m, idx) => {
                  const pct = m.probability != null ? m.probability * 100 : 0;
                  const isMismatchTop = idx() === 0 && verification()?.mismatch === "mismatch";
                  return (
                    <div class="ms-prob-row">
                      <div class="ms-prob-label">
                        <span>{m.label}</span>
                        <span style={{ "font-weight": 600 }}>{pct.toFixed(1)}%</span>
                      </div>
                      <div class="ms-prob-track">
                        <div
                          class="ms-prob-fill"
                          data-top={idx() === 0 && !isMismatchTop ? "true" : undefined}
                          data-mismatch={isMismatchTop ? "true" : undefined}
                          style={{ width: `${Math.max(2, Math.min(100, pct))}%` }}
                        />
                      </div>
                    </div>
                  );
                }}
              </For>
            </div>
          </Show>

          <Show when={!verification() && !progress()}>
            <div style={{ "font-size": "12px", color: "var(--ms-muted)" }}>
              Not checked yet. Runs 3 stateless numeric probes without altering your chat.
            </div>
          </Show>

          <div style={{ display: "flex", "justify-content": "space-between", "align-items": "center", gap: "6px", "flex-wrap": "wrap" }}>
            <span style={{ "font-size": "11px", color: "var(--ms-faint)" }}>
              {verification() ? `Checked ${formatRelativeTime(verification()!.checkedAt)}` : "Dubias (83) + CCFP (47)"}
            </span>
            <div style={{ display: "flex", gap: "4px", "flex-wrap": "wrap" }}>
              <button
                type="button"
                class="ms-btn ms-btn-sm"
                disabled={Boolean(progress())}
                onClick={() => void handleVerify("ccfp")}
              >
                CCFP
              </button>
              <button
                type="button"
                class="ms-btn ms-btn-sm"
                disabled={Boolean(progress())}
                onClick={() => void handleVerify("both")}
              >
                {progress() ? "Checking…" : verification() ? "Re-check" : "Verify"}
              </button>
              <button
                type="button"
                class="ms-btn ms-btn-sm ms-btn-ghost"
                disabled={Boolean(progress())}
                onClick={() => void handleEnrollStyle()}
                title="Save this trusted endpoint's style fingerprint to your open-set reference bank"
              >
                Save ref
              </button>
            </div>
          </div>
        </div>

        {/* Pricing & Workload */}
        <div class="ms-card">
          <div class="ms-card-title">
            <span>Pricing &amp; Workload</span>
            <span style={{ "font-weight": 400, "text-transform": "none" }}>{props.model.price.source}</span>
          </div>
          <div class="ms-kv">
            <span class="ms-kv-k">Input / 1M tokens</span>
            <span class="ms-kv-v">{formatPrice(props.model.price.input, props.model.price.currency)}</span>
          </div>
          <div class="ms-kv">
            <span class="ms-kv-k">Output / 1M tokens</span>
            <span class="ms-kv-v">{formatPrice(props.model.price.output, props.model.price.currency)}</span>
          </div>
          <div class="ms-kv">
            <span class="ms-kv-k">Est. task cost</span>
            <span class="ms-kv-v">{formatPrice(val().taskCost, currency())}</span>
          </div>
          <div class="ms-kv">
            <span class="ms-kv-k">Est. total ({workload().tasks ?? 1}×)</span>
            <span class="ms-kv-v">{formatPrice(val().totalCost, currency())}</span>
          </div>
          <div class="ms-kv">
            <span class="ms-kv-k">Cost / Intelligence pt</span>
            <span class="ms-kv-v">{formatPrice(val().costPerPoint, currency())}</span>
          </div>
          <Show when={isConfigZeroUnverified(props.model)}>
            <div class="ms-alert ms-alert-warn">
              Catalog/config shows $0 default without API pricing — may not be free upstream.
            </div>
          </Show>
        </div>

        {/* Limits & Capabilities */}
        <div class="ms-card">
          <div class="ms-card-title">Limits &amp; Capabilities</div>
          <div class="ms-kv">
            <span class="ms-kv-k">Context window</span>
            <span class="ms-kv-v">{formatCount(props.model.limit.context)}</span>
          </div>
          <div class="ms-kv">
            <span class="ms-kv-k">Max output tokens</span>
            <span class="ms-kv-v">{formatCount(props.model.limit.output)}</span>
          </div>
          <div class="ms-kv">
            <span class="ms-kv-k">Capabilities</span>
            <span class="ms-kv-v">
              {[caps().tools && "Tools", caps().image && "Vision", caps().reasoning && "Reasoning", caps().open && "Open weights"]
                .filter(Boolean)
                .join(" · ") || "Text"}
            </span>
          </div>
        </div>

        {/* Artificial Analysis */}
        <div class="ms-card">
          <div class="ms-card-title">
            <span>Artificial Analysis</span>
            <Show when={props.model.analysis?.version}>
              <span>v{props.model.analysis!.version}</span>
            </Show>
          </div>
          <Show
            when={props.model.analysis}
            fallback={<div style={{ "font-size": "12px", color: "var(--ms-muted)" }}>No unambiguous AA match.</div>}
          >
            {(aa) => (
              <>
                <div class="ms-kv">
                  <span class="ms-kv-k">Matched config</span>
                  <span class="ms-kv-v">{aa().name}</span>
                </div>
                <div class="ms-kv">
                  <span class="ms-kv-k">Intelligence Index</span>
                  <span class="ms-kv-v">{formatCount(intel().score)}</span>
                </div>
                <div class="ms-kv">
                  <span class="ms-kv-k">Selected benchmark</span>
                  <span class="ms-kv-v">
                    {formatCount(val().score)}
                    {props.model.rank != null ? ` (#${props.model.rank}/${props.model.rankTotal})` : ""}
                  </span>
                </div>
                <div class="ms-kv">
                  <span class="ms-kv-k">Speed / TTFT</span>
                  <span class="ms-kv-v">
                    {aa().speed != null ? `${formatCount(aa().speed)} tok/s` : "—"} ·{" "}
                    {aa().latency != null ? `${formatCount(aa().latency)}s` : "—"}
                  </span>
                </div>
                <div class="ms-kv">
                  <span class="ms-kv-k">AA cost / task</span>
                  <span class="ms-kv-v">{formatPrice(aa().costPerTask, "USD")}</span>
                </div>
                <div class="ms-kv">
                  <span class="ms-kv-k">Match confidence</span>
                  <span class="ms-kv-v">{props.model.matchMethod ?? "—"}</span>
                </div>
              </>
            )}
          </Show>
        </div>

        {/* Raw JSON (lazy) */}
        <div class="ms-card">
          <button
            type="button"
            class="ms-btn ms-btn-sm ms-btn-ghost"
            style={{ "justify-content": "space-between", padding: "0 2px" }}
            onClick={() => setRawOpen((v) => !v)}
          >
            <span>Provider Status &amp; Raw Metadata</span>
            <span>{rawOpen() ? "▲" : "▼"}</span>
          </button>
          <div style={{ "font-size": "11.5px", color: "var(--ms-muted)" }}>
            {providerMeta()?.status ?? "Catalog data"}
          </div>
          <Show when={rawOpen()}>
            <pre class="ms-raw-json">{rawJson()}</pre>
          </Show>
        </div>
      </div>
    </aside>
  );
}
