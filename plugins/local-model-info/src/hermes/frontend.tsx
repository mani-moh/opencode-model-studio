import { Show, createEffect, createRoot, createSignal, onCleanup, onMount, untrack } from "solid-js";
import { render } from "solid-js/web";
import type { Context } from "@opencode/plugin/gui";
import { host, pluginSettingsHref, writeClipboardText, type PluginContext } from "@hermes/plugin-sdk";
import { CheckModelPopover } from "../gui/components/CheckModelPopover.js";
import { SettingsPageView } from "../gui/components/SettingsPage.js";
import { SidePanel } from "../gui/components/SidePanel.js";
import { StudioDialog, type StudioTabId } from "../gui/components/StudioDialog.js";
import { shortFailureReason } from "../gui/services/detector.js";
import { getStudioStore, type StudioClientState } from "../gui/services/studioStore.js";
import { createHermesHost, type HermesStudioTarget } from "./host.js";
import { hermesWidgets } from "./widgets.js";
import studioCss from "../gui/styles/studio.css?inline";

type ConfirmRequest = { title: string; description: string; confirm?: string; settle: (accepted: boolean) => void };

export function createHermesStudio(plugin: PluginContext) {
  return createRoot(disposeRoot => {
    const bridge = createHermesHost(plugin);
    const [dialog, setDialog] = createSignal<{ target: HermesStudioTarget; tab: StudioTabId }>();
    const [confirmation, setConfirmation] = createSignal<ConfirmRequest>();
    const stores = new Map<HermesStudioTarget, StudioClientState>();
    const mounts = new Set<() => void>();
    const subscribers = new Set<() => void>();
    let disposed = false;
    let dock: (() => void) | undefined;
    let renderDock: (() => any) | undefined;

    function store(target: HermesStudioTarget) {
      let state = stores.get(target);
      if (!state) {
        state = getStudioStore(target.session);
        stores.set(target, state);
      }
      return state;
    }
    function changed() { for (const listener of subscribers) listener(); }
    function open(tab: StudioTabId = "models", expectedSessionID?: string) {
      const target = bridge.current();
      if (!target || (expectedSessionID && target.sessionID !== expectedSessionID)) {
        host.notify({ kind: "info", message: "Open and focus a live Hermes chat before using Model Studio." });
        return;
      }
      store(target);
      setDialog({ target, tab });
    }
    function openDock() {
      if (!bridge.current()) { open(); return; }
      if (!renderDock) return;
      dock?.();
      dock = host.openWorkspace("model-studio:studio", { title: "Model Studio", render: renderDock, surface: "tool-panel" });
    }
    function context(target: HermesStudioTarget): Context {
      // Only the host doors actually used by the shared Solid views are implemented here.
      return {
        id: "model-studio",
        sessions: { current: () => bridge.current()?.session, list: () => bridge.current() ? [bridge.current()!.session] : [] },
        screen: { current: () => bridge.current()?.screen },
        ui: hermesWidgets,
        system: { copy: writeClipboardText },
        layout: { open: openDock, settings: () => host.navigate(pluginSettingsHref("model-studio")) },
        toast: { show: (toast: { variant?: string; title: string; description?: string }) => {
          if (bridge.current() !== target || disposed) return;
          if (target.confirmationHandled() && toast.title === "Could not select model") return;
          host.notify({ kind: toast.variant === "error" ? "error" : toast.variant === "success" ? "success" : "info",
            message: [toast.title, toast.description].filter(Boolean).join(" — ") });
        } },
        dialogs: { confirm: (input: { title: string; description: string; confirm?: string }) => new Promise<boolean>(resolve => {
          confirmation()?.settle(false);
          const request: ConfirmRequest = { ...input, settle: accepted => { resolve(accepted); if (confirmation() === request) setConfirmation(undefined); } };
          setConfirmation(request);
        }) },
      } as unknown as Context;
    }
    function track(dispose: () => void) {
      if (disposed) { dispose(); return () => {}; }
      const cleanup = () => { if (mounts.delete(cleanup)) dispose(); };
      mounts.add(cleanup);
      return cleanup;
    }

    createEffect(() => {
      const target = bridge.current();
      untrack(() => {
        setDialog(previous => previous?.target === target ? previous : undefined);
        confirmation()?.settle(false);
        for (const [previous, state] of stores) {
          if (previous === target) continue;
          previous.cancelChecks();
          state.dispose();
          stores.delete(previous);
        }
        if (target) store(target);
        changed();
      });
    });

    createEffect(() => {
      const target = bridge.current();
      if (!target) return;
      const state = store(target);
      // The native model menu re-runs pure row decorators only when their registration changes.
      JSON.stringify(state.verifications);
      JSON.stringify(state.activeChecks);
      changed();
    });

    const dispose = () => {
      if (disposed) return;
      disposed = true;
      confirmation()?.settle(false);
      dock?.();
      for (const fn of [...mounts]) fn();
      for (const state of stores.values()) state.dispose();
      stores.clear();
      subscribers.clear();
      bridge.dispose();
      disposeRoot();
    };
    plugin.onDispose(dispose);

    return { bridge, current: bridge.current, store, context, dialog, confirmation, open, openDock,
      close: () => setDialog(undefined), setDockRenderer: (render: () => any) => { renderDock = render; },
      subscribe: (listener: () => void) => { subscribers.add(listener); return () => subscribers.delete(listener); },
      track, dispose,
    };
  });
}

export type HermesStudio = ReturnType<typeof createHermesStudio>;

export function mountHermesShell(element: HTMLElement, studio: HermesStudio) {
  return studio.track(render(() => <>
    <style>{studioCss}{`
      .ms-root, dialog.ms-studio-dialog {
        --ms-bg: var(--ui-bg-primary, light-dark(#fff, #141619));
        --ms-bg-elevated: var(--ui-bg-secondary, light-dark(#f7f8fa, #1b1e23));
        --ms-bg-layer: var(--ui-bg-tertiary, light-dark(#eef0f4, #242830));
        --ms-border: var(--ui-stroke-tertiary, light-dark(#d4d4d8, #3f3f46));
        --ms-border-strong: var(--ui-stroke-secondary, light-dark(#a1a1aa, #52525b));
        --ms-text: var(--ui-text-primary, light-dark(#111827, #f3f4f6));
        --ms-muted: var(--ui-text-tertiary, light-dark(#4b5563, #9ca3af));
        --ms-faint: var(--ui-text-quaternary, light-dark(#6b7280, #a1a1aa));
      }
      .ms-hermes-composer { position: relative; display: flex; flex-wrap: wrap; gap: 6px; padding: 4px 0; }
      .ms-hermes-check { position: absolute; left: 0; top: 100%; z-index: 100; border: 1px solid var(--ms-border); border-radius: 10px; background: var(--ms-bg); box-shadow: 0 12px 32px #0005; }
      .ms-hermes-confirm { max-width: min(90vw, 480px); padding: 20px; border: 1px solid var(--ms-border); border-radius: 12px; color: var(--ms-text); background: var(--ms-bg); }
      .ms-hermes-confirm::backdrop { background: #0008; }
    `}</style>
    <Show when={studio.dialog()} keyed>{dialog => <StudioDialog ctx={studio.context(dialog.target)} session={dialog.target.session}
      screen={dialog.target.screen} initialTab={dialog.tab} hostDialog={{ close: studio.close } as any} />}</Show>
    <Show when={studio.confirmation()} keyed>{request => <Confirmation request={request} />}</Show>
  </>, element));
}

function Confirmation(props: { request: ConfirmRequest }) {
  let element!: HTMLDialogElement;
  onMount(() => element.showModal());
  onCleanup(() => { if (element.open) element.close(); props.request.settle(false); });
  return <dialog ref={element} class="ms-root ms-hermes-confirm" aria-label={props.request.title}
    onCancel={() => props.request.settle(false)} onClose={() => props.request.settle(false)}>
    <h2>{props.request.title}</h2><p>{props.request.description}</p>
    <div style={{ display: "flex", gap: "8px", "justify-content": "end" }}>
      <button type="button" class="ms-btn" onClick={() => props.request.settle(false)}>Cancel</button>
      <button type="button" class="ms-btn ms-btn-danger" onClick={() => props.request.settle(true)}>{props.request.confirm ?? "Confirm"}</button>
    </div>
  </dialog>;
}

export function mountHermesSurface(element: HTMLElement, studio: HermesStudio, surface: "settings" | "side" | "composer", sessionID?: string | null) {
  return studio.track(render(() => <Show when={studio.current()} keyed fallback={surface === "composer" ? null : <div class="ms-root">Open and focus a live Hermes chat to use Model Studio.</div>}>
    {target => <Show when={surface !== "composer" || target.sessionID === sessionID}>
      {surface === "settings" ? <SettingsPageView ctx={studio.context(target)} onOpenStudio={studio.open} /> :
        surface === "side" ? <SidePanel ctx={studio.context(target)} session={target.session} screen={target.screen} onExpandStudio={studio.open} /> :
          <Composer studio={studio} target={target} />}
    </Show>}
  </Show>, element));
}

function Composer(props: { studio: HermesStudio; target: HermesStudioTarget }) {
  const [expanded, setExpanded] = createSignal(false);
  const state = props.studio.store(props.target);
  const active = () => props.target.screen.composer.model();
  const ref = () => active() && JSON.stringify([active()!.providerID, active()!.modelID]);
  const progress = () => ref() ? state.activeChecks[ref()!] : undefined;
  const label = () => verificationLabel(state, ref()) ?? "Check model";
  return <div class="ms-root ms-hermes-composer" onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); setExpanded(false); } }}>
    <button type="button" class="ms-btn ms-btn-sm" onClick={() => props.studio.open()}>Model Studio</button>
    <Show when={active()}>
      <button type="button" class="ms-btn ms-btn-sm" aria-expanded={expanded()} aria-controls="ms-hermes-check-popover"
        title={active() ? `Verification for ${active()!.providerID}/${active()!.modelID}` : undefined} onClick={() => setExpanded(value => !value)}>{label()}</button>
      <Show when={progress()}><button type="button" class="ms-btn ms-btn-sm" onClick={() => props.target.cancelChecks()}>Cancel check</button></Show>
    </Show>
    <Show when={expanded()}><div class="ms-hermes-check" id="ms-hermes-check-popover" role="region" aria-label="Model verification">
      <button type="button" class="ms-btn ms-btn-sm" aria-label="Close model check" onClick={() => setExpanded(false)}>Close</button>
      <CheckModelPopover ctx={props.studio.context(props.target)} session={props.target.session} screen={props.target.screen}
        close={() => setExpanded(false)} onOpenStudio={props.studio.open} />
    </div></Show>
  </div>;
}

export function verificationLabel(state: StudioClientState, ref: string | null | undefined) {
  if (!ref) return;
  const check = state.activeChecks[ref];
  if (check) return `Checking…${check.samplesTotal > 0 ? ` ${check.samplesDone}/${check.samplesTotal}` : ""}`;
  const rec = state.verifications[ref];
  if (!rec) return;
  if (rec.mismatch === "mismatch" || rec.ccfp?.decision === "mismatch") return `Mismatch: ${rec.label ?? rec.ccfp?.declaredIdentity ?? "suspect"}`;
  if (rec.label) return `${rec.label}${rec.probability != null ? ` ${Math.round(rec.probability * 100)}%` : ""}`;
  if (rec.ccfp && rec.ccfp.decision !== "failed") return `CCFP ${rec.ccfp.capabilityScore != null ? `${Math.round(rec.ccfp.capabilityScore * 100)}%` : "OK"}`;
  if (rec.errorStage || rec.decision === "failed") return `Failed: ${shortFailureReason(rec.errorMessage, rec.errorStage)}`;
  if (rec.decision === "unscorable") return "Unscorable";
  if (rec.decision === "not_model") return "Unlisted model";
}
