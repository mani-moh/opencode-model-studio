import { For, Show, createMemo, createSignal } from "solid-js";
import type { Context, MountedSession, SessionScreen } from "@opencode/plugin/gui";
import { modelRef } from "../../shared/explorer.js";
import type { VerificationMethod, VerificationRecord } from "../../shared/types.js";
import { formatRelativeTime, type StudioClientState } from "../services/studioStore.js";
import { CcfpBadge, StyleBadge, VerificationBadge } from "./VerificationBadge.js";

export function VerificationTab(props: {
  readonly ctx: Context;
  readonly session: MountedSession;
  readonly screen: SessionScreen;
  readonly store: StudioClientState;
}) {
  const [query, setQuery] = createSignal("");
  const [statusFilter, setStatusFilter] = createSignal<"all" | "matched" | "mismatch" | "not_model" | "failed">("all");
  const [selectedRef, setSelectedRef] = createSignal<string | null>(null);
  const [confirmClear, setConfirmClear] = createSignal(false);

  const records = createMemo(() =>
    Object.values(props.store.verifications).sort((a, b) => (b.checkedAt ?? 0) - (a.checkedAt ?? 0)),
  );

  const summary = createMemo(() => {
    const list = records();
    return {
      total: list.length,
      matched: list.filter((r) => r.label && r.mismatch === "match").length,
      mismatch: list.filter((r) => r.mismatch === "mismatch").length,
      notModel: list.filter((r) => r.decision === "not_model").length,
      failed: list.filter((r) => r.decision === "failed").length,
    };
  });

  const filtered = createMemo(() => {
    const q = query().toLowerCase().trim();
    const f = statusFilter();
    return records().filter((r) => {
      if (q && !`${r.providerID} ${r.modelID} ${r.label ?? ""}`.toLowerCase().includes(q)) return false;
      if (f === "matched" && !(r.label && r.mismatch !== "mismatch")) return false;
      if (f === "mismatch" && r.mismatch !== "mismatch") return false;
      if (f === "not_model" && r.decision !== "not_model") return false;
      if (f === "failed" && r.decision !== "failed") return false;
      return true;
    });
  });

  const selectedRecord = createMemo<VerificationRecord | null>(() => {
    const ref = selectedRef();
    return ref ? props.store.verifications[ref] ?? null : null;
  });

  async function verifyActiveModel(method: VerificationMethod = "both") {
    const active = props.screen.composer.model();
    if (!active) {
      props.ctx.toast.show({ variant: "error", title: "No active model", description: "Select a model first." });
      return;
    }
    const catModel = props.store
      .catalog()
      ?.models.find((m) => m.providerID === active.providerID && m.id === active.modelID);
    try {
      const rec = await props.store.verifyModel(
        {
          providerID: active.providerID,
          id: active.modelID,
          name: catModel?.name ?? active.modelID,
          price: catModel?.price ?? { input: null, output: null, currency: null, source: "Not reported", unit: "per 1M tokens" },
          metadata: catModel?.metadata ?? null,
          ...(active.variant ? { variant: active.variant } : {}),
        },
        "manual",
        method,
      );
      if (rec) setSelectedRef(rec.ref);
    } catch (error: any) {
      props.ctx.toast.show({ variant: "error", title: "Check failed", description: error?.message ?? "Could not verify model." });
    }
  }

  async function enrollRecord(rec: VerificationRecord) {
    const catModel = props.store.catalog()?.models.find((m) => modelRef(m) === rec.ref);
    try {
      const tpl = await props.store.enrollStyleReference(
        catModel ?? {
          providerID: rec.providerID,
          id: rec.modelID,
          name: rec.modelID,
          price: { input: rec.free ? 0 : null, output: rec.free ? 0 : null, currency: null, source: "Catalog", unit: "per 1M tokens" },
          metadata: null,
        },
        rec.style,
      );
      if (tpl) {
        props.ctx.toast.show({
          variant: "success",
          title: "Saved to Style Bank",
          description: `${tpl.displayName} enrolled (${tpl.sampleCount} sample${tpl.sampleCount === 1 ? "" : "s"}, source: ${tpl.providerSource}).`,
        });
      }
    } catch (err: any) {
      props.ctx.toast.show({ variant: "error", title: "Enrollment failed", description: err?.message ?? "Could not enroll reference." });
    }
  }

  function exportJson() {
    const json = JSON.stringify(records(), null, 2);
    const url = URL.createObjectURL(new Blob([json], { type: "application/json;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "dubias-verification-results.json";
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  return (
    <div class="ms-models-layout">
      <div class="ms-pane-pad">
        <div class="ms-stats-row">
          <div class="ms-stat-box">
            <span class="ms-stat-val">{summary().total}</span>
            <span class="ms-stat-lbl">Total verified</span>
          </div>
          <div class="ms-stat-box">
            <span class="ms-stat-val" style={{ color: "var(--ms-success-fg)" }}>{summary().matched}</span>
            <span class="ms-stat-lbl">Identity matched</span>
          </div>
          <div class="ms-stat-box">
            <span class="ms-stat-val" style={{ color: summary().mismatch > 0 ? "var(--ms-danger-fg)" : "var(--ms-muted)" }}>
              {summary().mismatch}
            </span>
            <span class="ms-stat-lbl">Suspected mismatches</span>
          </div>
          <div class="ms-stat-box">
            <span class="ms-stat-val" style={{ color: "var(--ms-warn-fg)" }}>{summary().notModel}</span>
            <span class="ms-stat-lbl">No reference match</span>
          </div>
          <div class="ms-stat-box">
            <span class="ms-stat-val" style={{ color: "var(--ms-muted)" }}>{summary().failed}</span>
            <span class="ms-stat-lbl">Failed checks</span>
          </div>
          <div class="ms-stat-box">
            <span class="ms-stat-val" style={{ color: "var(--ms-info-fg, #5ea1ff)" }}>{props.store.styleBank().length}</span>
            <span class="ms-stat-lbl">Style bank refs</span>
          </div>
        </div>

        <div class="ms-toolbar">
          <div class="ms-search-wrap">
            <input
              type="search"
              class="ms-input"
              aria-label="Filter verification results"
              placeholder="Search provider, model ID, or detected match…"
              value={query()}
              onInput={(e) => setQuery(e.currentTarget.value)}
            />
          </div>
          <div class="ms-chip-wrap">
            {(
              [
                ["all", "All"],
                ["matched", "✓ Matched"],
                ["mismatch", "⚠ Mismatches"],
                ["not_model", "✗ No match"],
                ["failed", "Failed"],
              ] as const
            ).map(([id, label]) => (
              <button
                type="button"
                class="ms-chip-btn"
                aria-pressed={statusFilter() === id}
                onClick={() => setStatusFilter(id)}
              >
                {label}
              </button>
            ))}
          </div>
          <button type="button" class="ms-btn ms-btn-sm ms-btn-primary" onClick={() => void verifyActiveModel("both")}>
            Check active (Dubias + CCFP)
          </button>
          <button type="button" class="ms-btn ms-btn-sm" onClick={() => void verifyActiveModel("ccfp")}>
            CCFP only
          </button>
          <Show
            when={props.store.autoQueueRunning()}
            fallback={
              <button type="button" class="ms-btn ms-btn-sm" onClick={() => props.store.verifyMissingFreeModels()}>
                Verify free models
              </button>
            }
          >
            <button type="button" class="ms-btn ms-btn-sm" onClick={() => props.store.pauseAutoQueue()}>
              Pause queue ({props.store.autoQueueRemaining()})
            </button>
          </Show>
          <button type="button" class="ms-btn ms-btn-sm" onClick={exportJson}>
            Export JSON
          </button>
          <Show
            when={confirmClear()}
            fallback={
              <button type="button" class="ms-btn ms-btn-ghost ms-btn-sm" onClick={() => setConfirmClear(true)}>
                Clear DB
              </button>
            }
          >
            <button
              type="button"
              class="ms-btn ms-btn-danger ms-btn-sm"
              onClick={() => {
                void props.store.clearVerifications();
                setConfirmClear(false);
                setSelectedRef(null);
              }}
            >
              Confirm clear
            </button>
            <button type="button" class="ms-btn ms-btn-ghost ms-btn-sm" onClick={() => setConfirmClear(false)}>
              Cancel
            </button>
          </Show>
        </div>

        <div class="ms-table-wrap" tabindex="0" role="region" aria-label="Dubias verification results">
          <table class="ms-table ms-table-verification">
            <thead>
              <tr>
                <th scope="col" style={{ width: "26%" }}>Advertised Model</th>
                <th scope="col" style={{ width: "24%" }}>Dubias (83-model RNG)</th>
                <th scope="col" style={{ width: "22%" }}>CCFingerprint (Cap / Cutoff)</th>
                <th scope="col" style={{ width: "8%" }}>Tier</th>
                <th scope="col" style={{ width: "10%" }}>Checked</th>
                <th scope="col" style={{ width: "10%", "text-align": "right" }}>Action</th>
              </tr>
            </thead>
            <tbody>
              <Show
                when={filtered().length > 0}
                fallback={
                  <tr>
                    <td colSpan={6} style={{ padding: "32px", "text-align": "center", color: "var(--ms-muted)" }}>
                      No verification records yet. Click “Check active model” or “Verify free models”.
                    </td>
                  </tr>
                }
              >
                <For each={filtered()}>
                  {(rec) => {
                    const prog = () => props.store.activeChecks[rec.ref];
                    return (
                      <tr
                        class="ms-row"
                        data-selected={selectedRef() === rec.ref}
                        onClick={() => setSelectedRef(rec.ref)}
                      >
                        <td>
                          <div style={{ display: "flex", "flex-direction": "column" }}>
                            <strong style={{ "font-weight": 500 }}>{rec.modelID}</strong>
                            <span style={{ "font-size": "11px", color: "var(--ms-faint)", "font-family": "var(--ms-font-mono)" }}>
                              {rec.providerID}
                            </span>
                          </div>
                        </td>
                        <td>
                          <div style={{ display: "flex", "flex-direction": "column", gap: "3px" }}>
                            <VerificationBadge record={rec} progress={prog()} />
                            <Show when={rec.errorMessage && (rec.decision === "failed" || rec.decision === "unscorable" || rec.errorStage)}>
                              <span
                                style={{
                                  "font-size": "11px",
                                  color: rec.decision === "failed" ? "var(--ms-danger-fg)" : "var(--ms-warn-fg)",
                                  "line-height": "1.3",
                                }}
                              >
                                {rec.errorMessage}
                              </span>
                            </Show>
                          </div>
                        </td>
                        <td>
                          <div style={{ display: "flex", "flex-direction": "column", gap: "3px" }}>
                            <Show when={rec.ccfp} fallback={<span style={{ color: "var(--ms-faint)", "font-size": "11.5px" }}>—</span>}>
                              {(cf) => (
                                <>
                                  <CcfpBadge ccfp={cf()} compact />
                                  <Show when={cf().errorMessage}>
                                    <span style={{ "font-size": "11px", color: "var(--ms-danger-fg)", "line-height": "1.3" }}>
                                      {cf().errorMessage}
                                    </span>
                                  </Show>
                                </>
                              )}
                            </Show>
                          </div>
                        </td>
                        <td>
                          <span class="ms-badge">{rec.free ? "Free" : "Paid"}</span>
                        </td>
                        <td style={{ "font-size": "11.5px", color: "var(--ms-muted)" }}>
                          {formatRelativeTime(rec.checkedAt)}
                        </td>
                        <td style={{ "text-align": "right" }} onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            class="ms-btn ms-btn-sm"
                            disabled={Boolean(prog())}
                            onClick={() => {
                              const catModel = props.store
                                .catalog()
                                ?.models.find((m) => modelRef(m) === rec.ref);
                              void props.store
                                .verifyModel(
                                  catModel ?? {
                                    providerID: rec.providerID,
                                    id: rec.modelID,
                                    name: rec.modelID,
                                    price: { input: rec.free ? 0 : null, output: rec.free ? 0 : null, currency: null, source: "Catalog", unit: "per 1M tokens" },
                                    metadata: null,
                                  },
                                  "manual",
                                  "both",
                                )
                                .catch(() => {});
                            }}
                          >
                            {prog() ? "…" : "Re-check"}
                          </button>
                        </td>
                      </tr>
                    );
                  }}
                </For>
              </Show>
            </tbody>
          </table>
        </div>
      </div>

      <Show when={selectedRecord()}>
        {(rec) => (
          <aside class="ms-drawer" aria-label="Verification detail">
            <div class="ms-drawer-head">
              <div>
                <div style={{ "font-weight": 600 }}>{rec().modelID}</div>
                <div style={{ "font-size": "11px", color: "var(--ms-muted)", "font-family": "var(--ms-font-mono)" }}>
                  {rec().providerID}
                </div>
              </div>
              <button type="button" class="ms-btn ms-btn-ghost ms-btn-icon" onClick={() => setSelectedRef(null)}>
                ✕
              </button>
            </div>
            <div class="ms-drawer-body">
              <Show when={rec().errorMessage || rec().errorStage}>
                <div class={rec().decision === "failed" ? "ms-alert ms-alert-danger" : "ms-alert ms-alert-warn"}>
                  <strong>{rec().decision === "failed" ? "Check failed: " : "Note: "}</strong>
                  {rec().errorMessage || `Failed during ${rec().errorStage} stage.`}
                </div>
              </Show>
              <div class="ms-card">
                <div class="ms-card-title">
                  <span>CCFingerprint (Capability &amp; Cutoff)</span>
                  <CcfpBadge ccfp={rec().ccfp} compact />
                </div>
                <Show
                  when={rec().ccfp}
                  fallback={
                    <div style={{ color: "var(--ms-muted)", "font-size": "12px" }}>
                      Not run yet. Click “Re-check” to run CCFingerprint (47-model Dec 2026 database) + Dubias.
                    </div>
                  }
                >
                  {(cf) => (
                    <>
                      <Show when={cf().errorMessage}>
                        <div class="ms-alert ms-alert-danger">{cf().errorMessage}</div>
                      </Show>
                      <div class="ms-kv" style={{ "font-size": "11.5px" }}>
                        <span class="ms-kv-k">Database</span>
                        <span class="ms-kv-v">v{cf().datasetVersion} ({cf().datasetUpdated})</span>
                      </div>
                      <div class="ms-kv" style={{ "font-size": "11.5px" }}>
                        <span class="ms-kv-k">Capability (Tier 1–3)</span>
                        <span class="ms-kv-v">
                          {cf().capabilityScore != null ? `${Math.round(cf().capabilityScore! * 100)}%` : "—"} ({cf().capabilityPassed}/{cf().capabilityTotal})
                        </span>
                      </div>
                      <div class="ms-kv" style={{ "font-size": "11.5px" }}>
                        <span class="ms-kv-k">Knowledge cutoff</span>
                        <span class="ms-kv-v">
                          {cf().estimatedCutoff ? `≥ ${cf().estimatedCutoff}` : `${cf().knowledgePassed}/${cf().knowledgeTotal} dated`}
                        </span>
                      </div>
                      <Show when={cf().declaredIdentity}>
                        <div class="ms-kv" style={{ "font-size": "11.5px" }}>
                          <span class="ms-kv-k">Self-declared</span>
                          <span class="ms-kv-v">{cf().declaredIdentity}</span>
                        </div>
                      </Show>
                      <Show when={cf().reasons.length > 0}>
                        <div style={{ "font-size": "11.5px", color: "var(--ms-muted)", "padding-top": "2px" }}>
                          {cf().reasons.join(" · ")}
                        </div>
                      </Show>
                    </>
                  )}
                </Show>
              </div>
              <div class="ms-card">
                <div class="ms-card-title">
                  <span>Style / Behavioural Classifier (Optional)</span>
                  <StyleBadge style={rec().style} compact />
                </div>
                <Show
                  when={rec().style}
                  fallback={<div style={{ color: "var(--ms-muted)", "font-size": "12px" }}>Not run yet. Click “Re-check” to run both Dubias and Style Classifier side-by-side.</div>}
                >
                  {(st) => (
                    <>
                      <Show when={st().errorMessage}>
                        <div class="ms-alert ms-alert-warn">{st().errorMessage}</div>
                      </Show>
                      <div class="ms-kv" style={{ "font-size": "11.5px" }}>
                        <span class="ms-kv-k">Probes / Duration</span>
                        <span class="ms-kv-v">
                          {st().probesAnswered}/{st().probesTotal}
                          {st().durationMs != null ? ` · ${(st().durationMs! / 1000).toFixed(1)}s` : ""}
                        </span>
                      </div>
                      <Show when={st().claimedSimilarity != null}>
                        <div class="ms-kv" style={{ "font-size": "11.5px" }}>
                          <span class="ms-kv-k">Claimed template similarity</span>
                          <span class="ms-kv-v">{(st().claimedSimilarity! * 100).toFixed(1)}%</span>
                        </div>
                      </Show>
                      <Show when={st().matches.length > 0}>
                        <div class="ms-prob-list">
                          <For each={st().matches}>
                            {(m, idx) => {
                              const pct = Math.max(0, Math.min(100, m.similarity * 100));
                              return (
                                <div class="ms-prob-row">
                                  <div class="ms-prob-label">
                                    <span>{m.displayName}</span>
                                    <strong>{pct.toFixed(1)}%</strong>
                                  </div>
                                  <div class="ms-prob-track">
                                    <div
                                      class="ms-prob-fill"
                                      data-top={idx() === 0 && st().decision !== "mismatch" ? "true" : undefined}
                                      data-mismatch={idx() === 0 && st().decision === "mismatch" ? "true" : undefined}
                                      style={{ width: `${Math.max(2, pct)}%` }}
                                    />
                                  </div>
                                </div>
                              );
                            }}
                          </For>
                        </div>
                      </Show>
                    </>
                  )}
                </Show>
                <div style={{ display: "flex", gap: "6px", "margin-top": "6px" }}>
                  <button type="button" class="ms-btn ms-btn-sm" onClick={() => void enrollRecord(rec())}>
                    Save as Style reference
                  </button>
                </div>
              </div>
              <div class="ms-card">
                <div class="ms-card-title">Dubias Top-5 Reference Matches</div>
                <Show when={rec().matches.length > 0} fallback={<div style={{ color: "var(--ms-muted)", "font-size": "12px" }}>No match scores recorded ({rec().decision}).</div>}>
                  <div class="ms-prob-list">
                    <For each={rec().matches}>
                      {(m, idx) => {
                        const pct = m.probability != null ? m.probability * 100 : 0;
                        return (
                          <div class="ms-prob-row">
                            <div class="ms-prob-label">
                              <span>{m.label}</span>
                              <strong>{pct.toFixed(1)}%</strong>
                            </div>
                            <div class="ms-prob-track">
                              <div
                                class="ms-prob-fill"
                                data-top={idx() === 0 && rec().mismatch !== "mismatch" ? "true" : undefined}
                                data-mismatch={idx() === 0 && rec().mismatch === "mismatch" ? "true" : undefined}
                                style={{ width: `${Math.max(2, Math.min(100, pct))}%` }}
                              />
                            </div>
                          </div>
                        );
                      }}
                    </For>
                  </div>
                </Show>
              </div>
              <Show when={rec().history?.length}>
                <div class="ms-card">
                  <div class="ms-card-title">Recent History</div>
                  <For each={rec().history}>
                    {(h) => (
                      <div class="ms-kv" style={{ "font-size": "11.5px" }}>
                        <span class="ms-kv-k">{new Date(h.checkedAt).toLocaleString()}</span>
                        <span class="ms-kv-v">
                          {h.label ? `${h.label} (${Math.round((h.probability ?? 0) * 100)}%)` : h.decision ?? "—"}
                        </span>
                      </div>
                    )}
                  </For>
                </div>
              </Show>
            </div>
          </aside>
        )}
      </Show>
    </div>
  );
}
