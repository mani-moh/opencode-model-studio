import { Command, MenuItem, Panel, Plugin, type PanelTab } from "@opencode/plugin/gui";
import { createMemo, createSignal, onMount } from "solid-js";
import { WebContentsView, type BrowserWindow } from "electron";
import { HermesEmbed } from "./contract.js";
import { startRelay } from "./relay.mjs";

const HERMES_URL = "https://hermes.mqj.cc.cd";
const secureNavigation = (value: string) => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch { return false; }
};

export default Plugin.define({
  setup(ctx) {
    const embed = ctx.main(HermesEmbed);
    const hermesTab: PanelTab = { id: "hermes", title: "Hermes", closable: "compact", draggable: true };
    const HermesPane = () => {
      const [error, setError] = createSignal("");
      const show = () => {
        setError("");
        void embed.show({ signal: ctx.signal }).catch(() => setError("Hermes could not be shown. Try Refresh Hermes."));
      };
      onMount(show);
      const embedId = createMemo(() => embed.state()?.embedId ?? undefined);
      return (
        <div style="display:flex;flex-direction:column;height:100%;min-height:0">
          <div style="display:flex;align-items:center;gap:8px;padding:6px 8px;flex:none">
            <button onClick={() => {
              setError("");
              void embed.reload({ signal: ctx.signal }).catch(() => setError("Hermes could not be refreshed."));
            }}>⟳ Refresh Hermes</button>
            <span role="status">{error()}</span>
          </div>
          <div style="flex:1;min-height:0">
            <ctx.embeds.View id={embedId()} visible radius={8} class="h-full w-full" />
          </div>
        </div>
      );
    };
    ctx.add(Panel, {
      id: "hermes", region: "side",
      list: input => input.open.includes("hermes") ? [hermesTab] : [],
      render: () => <HermesPane />,
      focus: () => { void embed.show({ signal: ctx.signal }).catch(() => undefined); },
    });
    ctx.add(MenuItem, () => {
      const session = ctx.sessions.current();
      return { menu: "session.panel" as const, id: "open-hermes", title: "Hermes", icon: "globe" as const,
        description: "Hermes Webapp", order: 40,
        run: () => { if (session) ctx.layout.open(`${ctx.id}:hermes`, session); } };
    });
    ctx.add(Command, (): Command => ({
      id: "open-hermes", title: "Open Hermes", keywords: "hermes aws agent",
      run: () => { const session = ctx.sessions.current(); if (session) ctx.layout.toggle(`${ctx.id}:hermes`, session); },
    }));
  },

  main(ctx) {
    const embeds = new Map<number, { view: WebContentsView; embed: ReturnType<typeof ctx.embeds.create>; dispose: () => void }>();
    let disposed = false;
    let relay: ReturnType<typeof startRelay> | undefined;
    let proxy: Promise<void> | undefined;
    let session: WebContentsView["webContents"]["session"] | undefined;
    const configureProxy = (view: WebContentsView) => {
      if (!proxy) {
        session = view.webContents.session;
        relay = startRelay();
        proxy = relay.then(async instance => {
          if (disposed) { await instance.close(); return; }
          await session!.setProxy({ proxyRules: `https=127.0.0.1:${instance.port}` });
        }).catch(async () => {
          ctx.log.write("warn", "Hermes DNS relay could not start.");
          if (relay) await relay.then(instance => instance.close(), () => undefined);
          relay = undefined;
          proxy = undefined;
          throw new Error("Hermes DNS relay unavailable.");
        });
      }
      return proxy;
    };
    const load = async (view: WebContentsView, url = HERMES_URL) => {
      await configureProxy(view);
      if (!disposed && !view.webContents.isDestroyed()) await view.webContents.loadURL(url);
    };
    const provider = ctx.provide(HermesEmbed, {
      state: (windowId: number) => ({ embedId: embeds.get(windowId)?.embed.id ?? null }),
      show: (_input: unknown, caller: { window: number }) => {
        const entry = attach(ctx.windows.get(caller.window));
        entry?.embed.show(true);
        if (entry && !entry.view.webContents.isDestroyed()) entry.view.webContents.focus();
      },
      reload: async (_input: unknown, caller: { window: number }) => {
        const entry = attach(ctx.windows.get(caller.window), false);
        if (!entry) throw new Error("Hermes window unavailable.");
        entry.embed.show(true);
        await load(entry.view);
      },
    });
    const attach = (win: BrowserWindow | undefined, initialLoad = true) => {
      if (disposed || !win || win.isDestroyed()) return;
      const existing = embeds.get(win.id);
      if (existing) return existing;
      const view = new WebContentsView({ webPreferences: {
        partition: "persist:hermes-tab", nodeIntegration: false, contextIsolation: true, sandbox: true,
      } });
      const contents = view.webContents;
      // Keep OAuth popup redirects in the persistent view, with Chromium's TLS checks intact.
      contents.setWindowOpenHandler(({ url }) => {
        if (secureNavigation(url)) void load(view, url).catch(() => ctx.log.write("warn", "Hermes popup navigation failed."));
        return { action: "deny" };
      });
      const navigate = (event: { preventDefault: () => void }, url: string) => {
        if (!secureNavigation(url)) event.preventDefault();
      };
      const failed = (_event: unknown, code: number, _description: string, _url: string, isMainFrame: boolean) => {
        if (isMainFrame && code !== -3) ctx.log.write("warn", "Hermes page load failed.", { code });
      };
      contents.on("will-navigate", navigate);
      contents.on("will-redirect", navigate);
      contents.on("did-fail-load", failed);
      const embed = ctx.embeds.create(view, win);
      let removed = false;
      const dispose = () => {
        if (removed) return;
        removed = true;
        embeds.delete(win.id);
        contents.removeListener("will-navigate", navigate);
        contents.removeListener("will-redirect", navigate);
        contents.removeListener("did-fail-load", failed);
        contents.removeListener("destroyed", dispose);
        embed.dispose();
        if (!contents.isDestroyed()) contents.close();
        if (!disposed) provider.changed(win.id);
      };
      contents.once("destroyed", dispose);
      const entry = { view, embed, dispose };
      embeds.set(win.id, entry);
      embed.show(true);
      provider.changed(win.id);
      if (initialLoad) void load(view).catch(() => ctx.log.write("warn", "Hermes initial load failed. Use Refresh Hermes to retry."));
      return entry;
    };
    const offOpen = ctx.windows.on("open", win => { attach(win); });
    const offClose = ctx.windows.on("close", win => embeds.get(win.id)?.dispose());
    ctx.windows.list().forEach(win => { attach(win); });
    ctx.onCleanup(async () => {
      disposed = true;
      offOpen();
      offClose();
      for (const entry of [...embeds.values()]) entry.dispose();
      // Close sockets before awaiting Electron; a stalled proxy change cannot outlive unload.
      const closingRelay = relay?.then(instance => instance.close(), () => undefined);
      await closingRelay;
      await proxy?.catch(() => undefined);
      await session?.setProxy({ mode: "direct" }).catch(() => undefined);
    });
  },
});
