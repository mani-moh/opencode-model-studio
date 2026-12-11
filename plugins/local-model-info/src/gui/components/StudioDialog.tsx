import { For, Show, createSignal, createUniqueId, onCleanup, onMount } from "solid-js";
import type { Context, DialogHandle, MountedSession, SessionScreen } from "@opencode/plugin/gui";
import { getStudioStore } from "../services/studioStore.js";
import { ModelsTab } from "./ModelsTab.js";
import { ProvidersTab } from "./ProvidersTab.js";
import { VerificationTab } from "./VerificationTab.js";
import { version } from "../../../package.json";

export type StudioTabId = "models" | "providers" | "verification";

export function StudioDialog(props: {
  readonly ctx: Context;
  readonly hostDialog: DialogHandle;
  readonly session: MountedSession;
  readonly screen: SessionScreen;
  readonly initialTab?: StudioTabId;
}) {
  const titleId = createUniqueId();
  const [activeTab, setActiveTab] = createSignal<StudioTabId>(props.initialTab ?? "models");
  const store = getStudioStore(props.session);

  let dialogEl: HTMLDialogElement | undefined;
  let closed = false;

  onMount(() => {
    void store.loadCatalog(false);
    void store.loadAnalysis(false);
    void store.loadProviders();
    void store.loadVerifications();

    if (dialogEl && typeof dialogEl.showModal === "function" && !dialogEl.open) {
      dialogEl.showModal();
    }

    // Fallback light-dismiss when closedby="any" is unsupported (modern-web-guidance dialog guide)
    if (dialogEl && typeof HTMLDialogElement !== "undefined" && !("closedBy" in HTMLDialogElement.prototype)) {
      const outside = (e: PointerEvent) => {
        const r = dialogEl!.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      let pressedOutside = false;
      const onDown = (e: PointerEvent) => {
        pressedOutside = outside(e);
      };
      const onUp = (e: PointerEvent) => {
        if (pressedOutside && outside(e)) dialogEl!.close();
      };
      dialogEl.addEventListener("pointerdown", onDown);
      dialogEl.addEventListener("pointerup", onUp);
      onCleanup(() => {
        dialogEl?.removeEventListener("pointerdown", onDown);
        dialogEl?.removeEventListener("pointerup", onUp);
      });
    }
  });

  onCleanup(() => {
    closed = true;
    if (dialogEl?.open && typeof dialogEl.close === "function") {
      dialogEl.close();
    }
  });

  function closeStudio() {
    if (closed) return;
    closed = true;
    if (dialogEl?.open && typeof dialogEl.close === "function") {
      dialogEl.close();
    }
    props.hostDialog.close();
  }

  function handleNativeClose() {
    if (dialogEl) dialogEl.returnValue = "";
    if (!closed) {
      closed = true;
      props.hostDialog.close();
    }
  }

  function handleTabKeyDown(e: KeyboardEvent) {
    const order: StudioTabId[] = ["models", "providers", "verification"];
    const idx = order.indexOf(activeTab());
    if (e.key === "ArrowRight") {
      e.preventDefault();
      setActiveTab(order[(idx + 1) % order.length]);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      setActiveTab(order[(idx - 1 + order.length) % order.length]);
    } else if (e.key === "Home") {
      e.preventDefault();
      setActiveTab(order[0]);
    } else if (e.key === "End") {
      e.preventDefault();
      setActiveTab(order[order.length - 1]);
    }
  }

  const activeComposerModel = () => props.screen.composer.model();
  const themeMode = () => props.ctx.appearance?.mode?.();

  const tabs: ReadonlyArray<{ readonly id: StudioTabId; readonly label: string; readonly count: () => number | null }> = [
    { id: "models", label: "Models", count: () => store.filteredModels().length },
    { id: "providers", label: "Providers", count: () => store.providersData()?.providers.length ?? null },
    { id: "verification", label: "Verification", count: () => Object.keys(store.verifications).length },
  ];

  return (
    <dialog
      ref={dialogEl}
      class="ms-studio-dialog"
      data-theme={themeMode()}
      aria-labelledby={titleId}
      {...({ closedby: "any" } as any)}
      onClose={handleNativeClose}
    >
      <header class="ms-header">
        <div class="ms-header-left">
          <h1 id={titleId} class="ms-title">
            Model Studio <span style={{ "font-size": "11px", "font-weight": 400, color: "var(--ms-muted)" }}>v{version}</span>
          </h1>
          <div class="ms-tablist" role="tablist" aria-label="Model Studio sections" onKeyDown={handleTabKeyDown}>
            <For each={tabs}>
              {(tab) => {
                const selected = () => activeTab() === tab.id;
                return (
                  <button
                    type="button"
                    role="tab"
                    id={`ms-tab-${tab.id}`}
                    class="ms-tab"
                    aria-selected={selected()}
                    tabindex={selected() ? 0 : -1}
                    onClick={() => setActiveTab(tab.id)}
                  >
                    <span>{tab.label}</span>
                    <Show when={tab.count() != null}>
                      <span class="ms-tab-count">{tab.count()!.toLocaleString()}</span>
                    </Show>
                  </button>
                );
              }}
            </For>
          </div>
        </div>

        <div class="ms-header-right">
          <Show when={activeComposerModel()}>
            {(active) => (
              <span class="ms-active-pill" title={`${active().providerID}/${active().modelID}`}>
                Active: <strong>{active().modelID}</strong>
                <Show when={active().variant}>
                  <span>({active().variant})</span>
                </Show>
              </span>
            )}
          </Show>
          <button
            type="button"
            class="ms-btn ms-btn-sm"
            disabled={store.catalogLoading()}
            onClick={() => {
              void store.loadCatalog(true);
              void store.loadAnalysis(true);
              void store.loadProviders();
            }}
          >
            {store.catalogLoading() ? "Refreshing…" : "Refresh"}
          </button>
          <button
            type="button"
            class="ms-btn ms-btn-sm"
            onClick={() => {
              closeStudio();
              props.ctx.layout.open(`${props.ctx.id}:studio`, props.session);
            }}
          >
            Dock side
          </button>
          <button
            type="button"
            class="ms-btn ms-btn-sm"
            onClick={() => {
              closeStudio();
              props.ctx.layout.settings(props.ctx.id);
            }}
          >
            Settings
          </button>
          <button
            type="button"
            class="ms-btn ms-btn-ghost ms-btn-icon"
            aria-label="Close Model Studio"
            onClick={closeStudio}
          >
            ✕
          </button>
        </div>
      </header>

      <div class="ms-body">
        <div
          role="tabpanel"
          class="ms-tabpanel"
          aria-labelledby="ms-tab-models"
          hidden={activeTab() !== "models"}
        >
          <ModelsTab ctx={props.ctx} session={props.session} screen={props.screen} store={store} onUsed={closeStudio} />
        </div>
        <div
          role="tabpanel"
          class="ms-tabpanel"
          aria-labelledby="ms-tab-providers"
          hidden={activeTab() !== "providers"}
        >
          <Show when={activeTab() === "providers"}>
            <ProvidersTab ctx={props.ctx} store={store} />
          </Show>
        </div>
        <div
          role="tabpanel"
          class="ms-tabpanel"
          aria-labelledby="ms-tab-verification"
          hidden={activeTab() !== "verification"}
        >
          <Show when={activeTab() === "verification"}>
            <VerificationTab ctx={props.ctx} session={props.session} screen={props.screen} store={store} />
          </Show>
        </div>
      </div>
    </dialog>
  );
}
