import { For, Show, onMount } from "solid-js";
import type { Context, MountedSession, SessionScreen } from "@opencode/plugin/gui";
import { modelRef } from "../../shared/explorer.js";
import { formatRelativeTime, getStudioStore } from "../services/studioStore.js";
import type { VerificationMethod } from "../../shared/types.js";
import type { StudioTabId } from "./StudioDialog.js";
import { CcfpBadge, StyleBadge, VerificationBadge } from "./VerificationBadge.js";

export function CheckModelPopover(props: {
  readonly ctx: Context;
  readonly session: MountedSession;
  readonly screen: SessionScreen;
  readonly close: () => void;
  readonly onOpenStudio: (tab?: StudioTabId) => void;
}) {
  const store = getStudioStore(props.session);

  onMount(() => {
    void store.loadVerifications();
    if (!store.catalog()) {
      void store.loadCatalog(false);
    }
  });

  const active = () => props.screen.composer.model();
  const activeRef = () => {
    const cur = active();
    return cur ? JSON.stringify([cur.providerID, cur.modelID]) : null;
  };
  const record = () => {
    const ref = activeRef();
    return ref ? store.verifications[ref] : undefined;
  };
  const progress = () => {
    const ref = activeRef();
    return ref ? store.activeChecks[ref] : undefined;
  };

  function runCheck(method: VerificationMethod = "both") {
    const cur = active();
    const ref = activeRef();
    if (!cur || !ref) return;
    const cat = store.catalog()?.models.find((m) => modelRef(m) === ref);
    void store
      .verifyModel(
        {
          ...(cat ?? {
            providerID: cur.providerID,
            id: cur.modelID,
            name: cur.modelID,
            price: { input: null, output: null, currency: null, source: "Catalog", unit: "per 1M tokens" },
            metadata: null,
          }),
          ...(cur.variant ? { variant: cur.variant } : {}),
        },
        "pill",
        method,
      )
      .catch((err: any) => {
        props.ctx.toast.show({
          variant: "error",
          title: "Verification failed",
          description: err?.message ?? "Could not complete model check.",
        });
      });
  }

  const themeMode = () => props.ctx.appearance?.mode?.();

  return (
    <div class="ms-root ms-popover" data-theme={themeMode()}>
      <Show
        when={active()}
        fallback={<div style={{ "font-size": "12px", color: "var(--ms-muted)" }}>Select a model in the composer to verify.</div>}
      >
        {(cur) => (
          <>
            <div style={{ display: "flex", "flex-direction": "column", gap: "4px" }}>
              <div style={{ display: "flex", "align-items": "center", "justify-content": "space-between", gap: "8px" }}>
                <strong
                  style={{
                    "font-size": "12.5px",
                    overflow: "hidden",
                    "text-overflow": "ellipsis",
                    "white-space": "nowrap",
                  }}
                  title={`${cur().providerID}/${cur().modelID}`}
                >
                  {cur().modelID}
                </strong>
                <VerificationBadge record={record()} progress={progress()} compact />
              </div>
              <div style={{ "font-size": "11px", color: "var(--ms-muted)", "font-family": "var(--ms-font-mono)" }}>
                {cur().providerID}
                <Show when={cur().variant}>
                  <span> · {cur().variant}</span>
                </Show>
              </div>
            </div>

            <Show when={progress()}>
              {(p) => (
                <div class="ms-card" role="status" aria-live="polite">
                  <div class="ms-kv">
                    <span class="ms-kv-k">
                      {p().stage === "detector"
                        ? "Loading detector…"
                        : p().stage === "scoring"
                          ? "Scoring fingerprint…"
                          : `Sampling prompts (${p().samplesDone}/${p().samplesTotal})`}
                    </span>
                    <span class="ms-kv-v">
                      {p().samplesTotal > 0 ? `${Math.round((p().samplesDone / p().samplesTotal) * 100)}%` : "…"}
                    </span>
                  </div>
                  <div class="ms-prob-track">
                    <div
                      class="ms-prob-fill"
                      style={{
                        width: `${
                          p().stage === "scoring"
                            ? 92
                            : p().samplesTotal > 0
                              ? Math.max(8, Math.round((p().samplesDone / p().samplesTotal) * 100))
                              : 12
                        }%`,
                      }}
                    />
                  </div>
                </div>
              )}
            </Show>

            <Show when={record()}>
              {(rec) => (
                <>
                  <Show when={rec().mismatch === "mismatch"}>
                    <div class="ms-alert ms-alert-danger">
                      Advertised <strong>{cur().modelID}</strong>, but fingerprint matches{" "}
                      <strong>{rec().label ?? "another model"}</strong>.
                    </div>
                  </Show>
                  <Show when={rec().errorStage || rec().errorMessage}>
                    <div class={rec().decision === "failed" ? "ms-alert ms-alert-danger" : "ms-alert ms-alert-warn"}>
                      <strong>{rec().decision === "failed" ? "Check failed: " : "Note: "}</strong>
                      {rec().errorMessage || `Last check errored during ${rec().errorStage}.`}
                    </div>
                  </Show>
                  <Show when={rec().ccfp}>
                    {(cf) => (
                      <div style={{ display: "flex", "flex-direction": "column", gap: "3px" }}>
                        <div style={{ display: "flex", "justify-content": "space-between", "align-items": "center", gap: "6px" }}>
                          <span style={{ "font-size": "11px", color: "var(--ms-muted)" }}>CCFingerprint</span>
                          <CcfpBadge ccfp={cf()} compact />
                        </div>
                        <Show when={cf().errorMessage}>
                          <div class="ms-alert ms-alert-danger" style={{ "font-size": "11px", padding: "4px 6px" }}>
                            {cf().errorMessage}
                          </div>
                        </Show>
                        <Show when={!cf().errorMessage && cf().reasons.length > 0}>
                          <div style={{ "font-size": "11px", color: "var(--ms-faint)" }}>{cf().reasons.join(" · ")}</div>
                        </Show>
                      </div>
                    )}
                  </Show>
                  <Show when={rec().style}>
                    {(st) => (
                      <div style={{ display: "flex", "justify-content": "space-between", "align-items": "center", gap: "6px" }}>
                        <span style={{ "font-size": "11px", color: "var(--ms-muted)" }}>Style classifier</span>
                        <StyleBadge style={st()} compact />
                      </div>
                    )}
                  </Show>
                  <Show when={rec().matches.length > 0}>
                    <div class="ms-prob-list">
                      <For each={rec().matches.slice(0, 5)}>
                        {(m, i) => {
                          const pct = m.probability != null ? Math.round(m.probability * 100) : 0;
                          const isTop = i() === 0;
                          return (
                            <div class="ms-prob-row">
                              <div class="ms-prob-label">
                                <span style={{ overflow: "hidden", "text-overflow": "ellipsis", "white-space": "nowrap" }}>
                                  {m.label}
                                </span>
                                <span style={{ "font-family": "var(--ms-font-mono)", color: "var(--ms-muted)" }}>
                                  {m.probability != null ? `${pct}%` : "—"}
                                </span>
                              </div>
                              <div class="ms-prob-track">
                                <div
                                  class="ms-prob-fill"
                                  data-top={isTop && rec().mismatch !== "mismatch" ? "true" : undefined}
                                  data-mismatch={isTop && rec().mismatch === "mismatch" ? "true" : undefined}
                                  style={{ width: `${Math.max(2, pct)}%` }}
                                />
                              </div>
                            </div>
                          );
                        }}
                      </For>
                    </div>
                  </Show>
                  <div style={{ "font-size": "11px", color: "var(--ms-faint)" }}>
                    Checked {formatRelativeTime(rec().checkedAt)} · {rec().attempts} run{rec().attempts === 1 ? "" : "s"}
                  </div>
                </>
              )}
            </Show>

            <div style={{ display: "flex", gap: "6px", "justify-content": "space-between", "padding-top": "2px", "flex-wrap": "wrap" }}>
              <button
                type="button"
                class="ms-btn ms-btn-sm ms-btn-primary"
                disabled={Boolean(progress())}
                onClick={() => runCheck("both")}
              >
                {progress() ? "Checking…" : record() ? "Re-check both" : "Run both"}
              </button>
              <button
                type="button"
                class="ms-btn ms-btn-sm"
                disabled={Boolean(progress())}
                onClick={() => runCheck("ccfp")}
              >
                CCFP
              </button>
              <button
                type="button"
                class="ms-btn ms-btn-sm"
                onClick={() => {
                  props.close();
                  props.onOpenStudio("verification");
                }}
              >
                Open Studio
              </button>
            </div>
          </>
        )}
      </Show>
    </div>
  );
}
