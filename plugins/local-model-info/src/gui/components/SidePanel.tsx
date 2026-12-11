import { For, Show, createSignal, onMount } from "solid-js";
import type { Context, MountedSession, SessionScreen } from "@opencode/plugin/gui";
import { metrics, modelRef } from "../../shared/explorer.js";
import { selectModelInComposer } from "../services/selection.js";
import { formatCount, formatPrice, getStudioStore } from "../services/studioStore.js";
import { VerificationBadge } from "./VerificationBadge.js";

export function SidePanel(props: {
  readonly ctx: Context;
  readonly session: MountedSession;
  readonly screen: SessionScreen;
  readonly onExpandStudio: (tab?: "models" | "providers" | "verification") => void;
}) {
  const [subTab, setSubTab] = createSignal<"models" | "providers" | "verify">("models");
  const [query, setQuery] = createSignal("");
  const store = getStudioStore(props.session);

  onMount(() => {
    void store.loadCatalog(false);
    void store.loadAnalysis(false);
    void store.loadProviders();
    void store.loadVerifications();
  });

  const miniModels = () => {
    const q = query().toLowerCase().trim();
    const list = store.rankedModels();
    const matched = q
      ? list.filter((m) => `${m.name} ${m.id} ${m.providerID} ${m.provider}`.toLowerCase().includes(q))
      : list;
    return matched.slice(0, 60);
  };

  const active = () => props.screen.composer.model();
  const activeRef = () => (active() ? JSON.stringify([active()!.providerID, active()!.modelID]) : null);
  const themeMode = () => props.ctx.appearance?.mode?.();

  return (
    <div class="ms-root ms-side" data-theme={themeMode()}>
      <div class="ms-side-head">
        <div class="ms-tablist" role="tablist" aria-label="Side panel sections">
          {(
            [
              ["models", "Models"],
              ["providers", "Providers"],
              ["verify", "Verify"],
            ] as const
          ).map(([id, label]) => (
            <button
              type="button"
              role="tab"
              class="ms-tab"
              style={{ padding: "7px 8px", "font-size": "12px" }}
              aria-selected={subTab() === id}
              onClick={() => setSubTab(id)}
            >
              {label}
            </button>
          ))}
        </div>
        <button
          type="button"
          class="ms-btn ms-btn-sm"
          onClick={() => {
            const tab = subTab();
            props.onExpandStudio(tab === "verify" ? "verification" : tab);
          }}
        >
          Full screen
        </button>
      </div>

      <Show when={subTab() === "models"}>
        <div style={{ padding: "8px", "border-bottom": "1px solid var(--ms-border)" }}>
          <input
            type="search"
            class="ms-input"
            style={{ width: "100%" }}
            placeholder="Quick search models…"
            value={query()}
            onInput={(e) => setQuery(e.currentTarget.value)}
          />
        </div>
        <div class="ms-side-list">
          <For each={miniModels()}>
            {(m) => {
              const ref = modelRef(m);
              const intel = metrics(m).score;
              return (
                <div class="ms-side-card">
                  <div style={{ display: "flex", "justify-content": "space-between", gap: "8px", "align-items": "center" }}>
                    <strong style={{ "font-size": "12.5px", overflow: "hidden", "text-overflow": "ellipsis", "white-space": "nowrap" }}>
                      {m.name}
                    </strong>
                    <button
                      type="button"
                      class="ms-btn ms-btn-sm ms-btn-primary"
                      onClick={() =>
                        void selectModelInComposer({
                          ctx: props.ctx,
                          session: props.session,
                          screen: props.screen,
                          model: m,
                        })
                      }
                    >
                      Use
                    </button>
                  </div>
                  <div style={{ display: "flex", "flex-wrap": "wrap", gap: "6px", "align-items": "center", "font-size": "11px", color: "var(--ms-muted)" }}>
                    <span style={{ "font-family": "var(--ms-font-mono)" }}>{m.providerID}</span>
                    <span>
                      {formatPrice(m.price.input, m.price.currency)} / {formatPrice(m.price.output, m.price.currency)}
                    </span>
                    <Show when={intel != null}>
                      <span>AA {formatCount(intel)}</span>
                    </Show>
                    <VerificationBadge record={store.verifications[ref]} progress={store.activeChecks[ref]} compact />
                  </div>
                </div>
              );
            }}
          </For>
        </div>
      </Show>

      <Show when={subTab() === "providers"}>
        <div class="ms-side-list">
          <For each={store.providersData()?.providers ?? []}>
            {(p) => (
              <div class="ms-side-card">
                <div style={{ display: "flex", "justify-content": "space-between", "align-items": "center" }}>
                  <strong>{p.name}</strong>
                  <span class="ms-badge">{p.modelCount} models</span>
                </div>
                <div style={{ "font-size": "11px", color: p.lastError ? "var(--ms-danger-fg)" : "var(--ms-muted)" }}>
                  {p.lastError ?? p.status}
                </div>
              </div>
            )}
          </For>
        </div>
      </Show>

      <Show when={subTab() === "verify"}>
        <div class="ms-side-list">
          <Show when={active()} fallback={<div style={{ color: "var(--ms-muted)" }}>No model active in composer.</div>}>
            {(cur) => (
              <div class="ms-side-card">
                <strong>
                  {cur().providerID}/{cur().modelID}
                </strong>
                <Show when={activeRef()}>
                  {(ref) => (
                    <>
                      <VerificationBadge record={store.verifications[ref()]} progress={store.activeChecks[ref()]} />
                      <button
                        type="button"
                        class="ms-btn ms-btn-sm ms-btn-primary"
                        disabled={Boolean(store.activeChecks[ref()])}
                        onClick={() => {
                          const cat = store.catalog()?.models.find((m) => modelRef(m) === ref());
                          void store
                            .verifyModel(
                              cat ?? {
                                providerID: cur().providerID,
                                id: cur().modelID,
                                name: cur().modelID,
                                price: { input: null, output: null, currency: null, source: "Catalog", unit: "per 1M tokens" },
                                metadata: null,
                                ...(cur().variant ? { variant: cur().variant } : {}),
                              },
                              "manual",
                            )
                            .catch(() => {});
                        }}
                      >
                        {store.activeChecks[ref()] ? "Checking…" : "Run Dubias check"}
                      </button>
                    </>
                  )}
                </Show>
              </div>
            )}
          </Show>
        </div>
      </Show>
    </div>
  );
}
