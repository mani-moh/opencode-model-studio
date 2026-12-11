import { createRoot, createSignal } from "solid-js";
import type { MountedSession, SessionScreen } from "@opencode/plugin/gui";
import { host, surfaceModelSwitchConfirm, type GuardedModelSwitchResult, type PluginContext, type PluginProfileRoute } from "@hermes/plugin-sdk";
import { StudioRpc } from "../shared/rpc.js";

type StudioMethod = keyof typeof StudioRpc.methods | "preferencesGet" | "preferencesUpdate" | "verificationBegin";
type ProbeModel = { providerID: string; id: string; variant?: string };
type CallOptions = { signal?: AbortSignal; location?: { directory: string }; verification?: { model: ProbeModel; route: string } };
type Model = { providerID: string; modelID: string; variant?: string };

export interface HermesStudioTarget {
  readonly route: PluginProfileRoute | null;
  readonly sessionID: string;
  readonly session: MountedSession;
  readonly screen: SessionScreen;
  call(method: StudioMethod, input: unknown, options?: CallOptions): Promise<any>;
  cancelChecks(): void;
  confirmationHandled(): boolean;
}

export function createHermesHost(ctx: PluginContext) {
  return createRoot(disposeRoot => {
    const [current, setCurrent] = createSignal<HermesStudioTarget>();
    const targets = new Set<() => void>();
    const unsubs: Array<() => void> = [];
    let disposed = false;
    let identity = "";
    let epoch = 0;
    let retire: (() => void) | undefined;

    function capture() {
      const owner = host.state.focusedSessionOwner.get();
      const sessionID = host.state.focusedSessionId.get();
      if (!owner?.connectionId || !owner.profile || !sessionID) return;
      // `cwd` belongs to the primary workspace; a focused tile can run on another machine.
      const ownsWorkspace = host.state.activeSessionId.get() === sessionID && host.state.connectionId.get() === owner.connectionId && host.state.profile.get() === owner.profile;
      const workspace = ownsWorkspace ? host.state.cwd.get() || "" : "";
      const storedID = host.state.focusedStoredSessionId.get();
      return { owner: { ...owner }, sessionID, workspace,
        key: JSON.stringify([owner.connectionId, owner.profile, sessionID, storedID, workspace]) };
    }

    async function sync() {
      const captured = capture()!;
      const key = captured?.key ?? "";
      if (disposed || key === identity) return;
      retire?.();
      retire = undefined;
      identity = key;
      const visit = ++epoch;
      setCurrent(undefined);
      if (!captured) return;
      let route: PluginProfileRoute | null = null;
      try {
        const matches = (await host.profileRoutes()).filter(item =>
          item.connectionId === captured.owner.connectionId && item.profile === captured.owner.profile);
        if (matches.length !== 1) return;
        route = Object.freeze({ ...matches[0] });
      } catch {
        // Webapp has no Desktop registry; its exact ambient owner can use the SDK's bound REST door.
        if (host.state.connectionId.get() !== captured.owner.connectionId || host.state.profile.get() !== captured.owner.profile) return;
      }
      if (disposed || visit !== epoch || capture()?.key !== key) return;
      const active = () => !disposed && epoch === visit && capture()?.key === key;
      const assertActive = () => {
        if (!active()) throw new Error("The active Hermes session changed. Re-open Model Studio in this chat.");
      };
      const assertAmbient = () => {
        assertActive();
        if (host.state.connectionId.get() !== captured.owner.connectionId || host.state.profile.get() !== captured.owner.profile) {
          throw new Error("This Hermes connection changed. Re-open Model Studio in this chat.");
        }
      };
      const native = async <T>(method: string, params: Record<string, unknown>): Promise<T> => {
        assertActive();
        if (route) return host.requestProfile<T>(route, method, { ...params, profile: route.targetProfile });
        assertAmbient();
        return host.request<T>(method, params);
      };
      const pending = new Map<string, { method: string; abort: () => void }>();
      let verificationController = new AbortController();
      const listeners = new Map<string, Set<(data: unknown) => void>>();
      const emit = (name: string, data: unknown = {}) => {
        if (active()) for (const listener of listeners.get(name) ?? []) listener(data);
      };
      const on = (name: string, fn: (data: unknown) => void) => {
        const set = listeners.get(name) ?? new Set();
        set.add(fn);
        listeners.set(name, set);
        return () => set.delete(fn);
      };
      const cancel = (requestID: string) => {
        const params = { request_id: requestID };
        if (route) void host.requestProfile(route, "plugin.model-studio.cancel", params, 10_000).catch(() => {});
        else {
          if (host.state.connectionId.get() !== captured.owner.connectionId || host.state.profile.get() !== captured.owner.profile) return;
          void ctx.rest("/cancel", { method: "POST", body: params, timeoutMs: 10_000 }).catch(() => {});
        }
      };
      const call = async (method: StudioMethod, input: unknown = {}, options?: CallOptions): Promise<any> => {
        assertActive();
        if (!Object.hasOwn(StudioRpc.methods, method) && !["preferencesGet", "preferencesUpdate", "verificationBegin"].includes(method)) throw new Error("Unknown Model Studio operation.");
        if (options?.location && options.location.directory !== captured.workspace) throw new Error("Model Studio workspace changed.");
        if (options?.signal?.aborted) throw abortError();
        const requestID = crypto.randomUUID();
        const timeoutMs = method === "generateText" ? 240_000 : 120_000;
        const body = { method, input, session_id: captured.sessionID, request_id: requestID,
          ...(captured.workspace ? { workspace: captured.workspace } : {}), ...(options?.verification ? { verification: options.verification } : {}) };
        let abort!: () => void;
        let cancelled = false;
        const aborted = new Promise<never>((_resolve, reject) => {
          abort = () => { if (cancelled) return; cancelled = true; cancel(requestID); reject(abortError()); };
        });
        pending.set(requestID, { method, abort });
        options?.signal?.addEventListener("abort", abort, { once: true });
        try {
          const operation = route
            ? host.requestProfile<any>(route, "plugin.model-studio.call", body, timeoutMs)
            : (assertAmbient(), ctx.rest<any>("/rpc", { method: "POST", body, timeoutMs }));
          const result = await Promise.race([operation, aborted]);
          assertActive();
          const event = ({ providerSave: "providersUpdated", providerRemove: "providersUpdated", providerRefresh: "providersUpdated",
            modelEndpointSet: "modelEndpointUpdated", settingsUpdate: "settingsUpdated", verificationImport: "verificationUpdated",
            verificationClear: "verificationUpdated", verificationSave: "verificationUpdated" } as Record<string, string>)[method];
          if (event && result?.ok !== false) emit(event, input);
          return result;
        } finally {
          pending.delete(requestID);
          options?.signal?.removeEventListener("abort", abort);
        }
      };
      const rpc = Object.fromEntries(Object.keys(StudioRpc.methods).map(method =>
        [method, (input: unknown, options?: CallOptions) => call(method as StudioMethod, input, options)]));
      Object.assign(rpc, { events: { on }, on });
      const [model, setModel] = createSignal<Model>();
      let pickEpoch = 0;
      let refreshEpoch = 0;
      let queued = false;
      let confirmationHandled = false;
      async function refreshModel() {
        const read = ++refreshEpoch;
        try {
          const [result, effort] = await Promise.all([
            native<{ model?: string; provider?: string }>("model.options", { session_id: captured.sessionID, explicit_only: true }),
            native<{ value?: string }>("config.get", { key: "reasoning", session_id: captured.sessionID }),
          ]);
          const selected = model();
          const confirmsQueued = selected && selected.modelID === result.model && selected.providerID === result.provider &&
            (!selected.variant || selected.variant === effort.value);
          if (active() && read === refreshEpoch && (!queued || confirmsQueued) && result.model && result.provider) {
            queued = false;
            setModel({ providerID: result.provider, modelID: result.model, ...(effort.value ? { variant: effort.value } : {}) });
          }
        } catch { /* The active route stays unknown until its own metadata is available. */ }
      }
      async function setVariant(variant?: string) {
        assertActive();
        if (variant === undefined) return true;
        if (!["none", "minimal", "low", "medium", "high", "xhigh", "max"].includes(variant)) throw new Error("Unknown reasoning effort.");
        const result = await native<{ value?: string; ok?: boolean }>("config.set", {
          session_id: captured.sessionID, key: "reasoning", value: variant, scope: "session",
        });
        assertActive();
        if (result?.ok === false) return false;
        setModel(prev => prev && { ...prev, variant });
        return true;
      }
      async function selectModel(selection: Model) {
        assertActive();
        confirmationHandled = false;
        for (const part of [selection.modelID, selection.providerID]) {
          if (!part || /[\s\x00-\x1f\x7f]/.test(part) || part.startsWith("-")) throw new Error("This model or provider id cannot be selected safely.");
        }
        if (selection.variant && !["none", "minimal", "low", "medium", "high", "xhigh", "max"].includes(selection.variant)) {
          throw new Error("Unknown reasoning effort.");
        }
        const token = ++pickEpoch;
        ++refreshEpoch;
        const before = model();
        const stale = () => !active() || token !== pickEpoch || JSON.stringify(model()) !== JSON.stringify(before);
        const request = (confirmed = false) => {
          assertActive();
          if (token !== pickEpoch) throw new Error("A newer model selection replaced this request.");
          return native<GuardedModelSwitchResult>("config.set", { session_id: captured.sessionID, key: "model",
            value: `${selection.modelID} --provider ${selection.providerID} --session${selection.variant ? ` --reasoning ${selection.variant}` : ""}`,
            ...(confirmed ? { confirm_expensive_model: true } : {}),
          });
        };
        const finish = (result?: GuardedModelSwitchResult) => {
          if (!active() || token !== pickEpoch) return;
          if (!result || result.ok === false) throw new Error(result?.message || "Hermes rejected the model selection.");
          if (result?.confirm_required) throw new Error("Hermes did not accept the model confirmation.");
          queued = result?.deferred === true;
          setModel({ providerID: result?.provider || selection.providerID, modelID: result?.model || selection.modelID,
            ...(selection.variant ? { variant: selection.variant } : {}) });
          if (queued) host.notify({ kind: "info", message: `${selection.modelID} is queued for the next turn.` });
        };
        const result = await request();
        if (!active() || token !== pickEpoch) return false;
        if (result?.confirm_required) {
          confirmationHandled = true;
          const accepted = await surfaceModelSwitchConfirm({ confirmMessage: result.confirm_message, failureMessage: "Could not switch the active Hermes model.",
            model: selection.modelID, isStale: stale, requestConfirmed: () => {
              if (stale()) return Promise.reject(new Error("The active session or model changed."));
              return request(true);
            }, finish,
          });
          return accepted && active() && token === pickEpoch;
        }
        finish(result);
        return true;
      }
      const screen = { composer: { model, setModel: selectModel, setVariant } } as unknown as SessionScreen;
      const client = { rpc: () => rpc, studioPreferences: {
        get: () => call("preferencesGet", {}),
        set: (input: { favorites: string[] }) => call("preferencesUpdate", input),
      }, studioVerification: async (selected: ProbeModel, signal: AbortSignal) => {
        const model = { providerID: selected.providerID, id: selected.id, ...(selected.variant ? { variant: selected.variant } : {}) };
        const started = await call("verificationBegin", { model }, { signal });
        if (started?.ok !== true) throw new Error(started?.message || "The verification route could not be captured.");
        const verification = { model, route: started.provenance.route };
        const scopedRpc = { ...rpc, generateText: (input: { prompt: string; model: ProbeModel }, options?: CallOptions) => {
          const probe = input.model;
          return call("generateText", { prompt: input.prompt, model: { providerID: probe.providerID, id: probe.id, ...(probe.variant ? { variant: probe.variant } : {}) } }, { ...options, verification });
        } };
        return { provenance: started.provenance, session: { directory: captured.workspace, server: { client: { rpc: () => scopedRpc } } } };
      }, get studioSignal() { return verificationController.signal; }, model: { list: async (_input: unknown, options?: { signal?: AbortSignal }) => {
        const catalog = await call("catalog", { catalogOnly: true }, options);
        return { data: catalog.models.map((item: any) => ({ id: item.id, providerID: item.providerID, variants: (item.variants ?? []).map((id: string) => ({ id })) })) };
      } } };
      const serverID = `hermes:${JSON.stringify([captured.owner.connectionId, captured.owner.profile, route?.targetProfile ?? captured.owner.profile])}`;
      const session = { key: `${serverID}\n${captured.sessionID}`, id: captured.sessionID, visit: {}, directory: captured.workspace,
        location: { directory: captured.workspace }, server: { id: serverID, client },
      } as unknown as MountedSession;
      const target: HermesStudioTarget = { route, sessionID: captured.sessionID, session, screen, call, confirmationHandled: () => confirmationHandled,
        cancelChecks: () => {
          verificationController.abort();
          verificationController = new AbortController();
          for (const item of pending.values()) if (item.method === "generateText") item.abort();
        },
      };
      const stopEvents = ctx.onEvent("*", event => {
        if (!active()) return;
        const data = event.payload ?? event.data ?? {};
        const connectionID = event.connectionId ?? event.connection_id;
        // Unqualified gateway events are hints only; re-read through the captured route.
        if (event.session_id === captured.sessionID && event.type === "session.info") {
          if (connectionID && connectionID !== captured.owner.connectionId) return;
          if (event.profile && event.profile !== captured.owner.profile && event.profile !== route?.targetProfile) return;
          void refreshModel();
        }
        if (event.type.startsWith("plugin.model-studio.") && connectionID === captured.owner.connectionId &&
            (event.profile === captured.owner.profile || event.profile === route?.targetProfile)) {
          emit(event.type.slice("plugin.model-studio.".length), data);
        }
      });
      const dispose = () => {
        verificationController.abort();
        for (const item of pending.values()) item.abort();
        listeners.clear();
        stopEvents();
        targets.delete(dispose);
      };
      retire = dispose;
      targets.add(dispose);
      setCurrent(target);
      void refreshModel();
    }

    for (const atom of [host.state.focusedSessionOwner, host.state.focusedSessionId, host.state.focusedStoredSessionId, host.state.activeSessionId,
      host.state.cwd, host.state.connectionId, host.state.profile]) unsubs.push(atom.listen(() => void sync()));
    void sync();
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      ++epoch;
      for (const fn of targets) fn();
      targets.clear();
      for (const fn of unsubs) fn();
      setCurrent(undefined);
      disposeRoot();
    };
    ctx.onDispose(dispose);
    return { current, dispose };
  });
}

function abortError() {
  return Object.assign(new Error("Model Studio request cancelled."), { name: "AbortError" });
}
