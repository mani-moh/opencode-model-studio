import { createElement, useEffect, useRef } from "react";
import { COMPOSER_AREAS, KEYBINDS_AREA, MODEL_MENU_ROW_AREA, PALETTE_AREA, TITLEBAR_AREAS, useComposerSession, type HermesPlugin } from "@hermes/plugin-sdk";
import { createHermesStudio, mountHermesShell, mountHermesSurface, verificationLabel, type HermesStudio } from "./frontend.js";
import type { StudioTabId } from "../gui/components/StudioDialog.js";

export { createHermesHost } from "./host.js";
export { createHermesStudio, mountHermesShell, mountHermesSurface } from "./frontend.js";

function SolidSurface(props: { studio: HermesStudio; surface: "shell" | "settings" | "side" | "composer"; sessionID?: string | null }) {
  const element = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!element.current) return;
    return props.surface === "shell" ? mountHermesShell(element.current, props.studio) :
      mountHermesSurface(element.current, props.studio, props.surface, props.sessionID);
  }, [props.studio, props.surface, props.sessionID]);
  return createElement("div", { ref: element, style: props.surface === "side" || props.surface === "settings" ? { height: "100%", minHeight: 0, overflow: "auto" } : undefined });
}

function ComposerSurface(props: { studio: HermesStudio }) {
  const { sessionId } = useComposerSession();
  return createElement(SolidSurface, { ...props, surface: "composer", sessionID: sessionId });
}

const commands: ReadonlyArray<{ id: string; title: string; tab?: StudioTabId }> = [
  { id: "models-info", title: "Open Model Studio", tab: "models" },
  { id: "add-provider", title: "Manage / Add OpenAI-compatible provider", tab: "providers" },
  { id: "remove-provider", title: "Remove custom provider", tab: "providers" },
  { id: "verify-model", title: "Verify models (Dubias)", tab: "verification" },
  { id: "dock-side", title: "Dock Model Studio in side panel" },
];

const plugin: HermesPlugin = {
  id: "model-studio",
  name: "Model Studio",
  description: "Models, providers, benchmarks and verification in your active Hermes chat.",
  register(ctx) {
    const studio = createHermesStudio(ctx);
    studio.setDockRenderer(() => createElement(SolidSurface, { studio, surface: "side" }));
    const disposers = [
      ctx.register({ id: "studio", area: TITLEBAR_AREAS.right, render: () => createElement(SolidSurface, { studio, surface: "shell" }) }),
      ctx.registerSettingsPage({ id: "model-studio", title: "Model Studio", icon: "server", render: () => createElement(SolidSurface, { studio, surface: "settings" }) }),
      ctx.register({ id: "studio", area: COMPOSER_AREAS.top, render: () => createElement(ComposerSurface, { studio }) }),
    ];
    for (const command of commands) {
      const run = () => command.tab ? studio.open(command.tab) : studio.openDock();
      disposers.push(ctx.register({ id: command.id, area: PALETTE_AREA,
        data: { id: `model-studio.${command.id}`, label: command.title, keywords: ["model", "studio", "provider", "verification", `/${command.id}`], run } }));
      disposers.push(ctx.register({ id: command.id, area: KEYBINDS_AREA, data: { id: `model-studio.${command.id}`, label: command.title,
        category: "Model Studio", defaults: command.id === "models-info" ? ["mod+shift+m"] : command.id === "dock-side" ? ["mod+alt+m"] : [], run } }));
    }
    disposers.push(ctx.register({ id: "commands", area: COMPOSER_AREAS.middleware, data: {
      handler: (draft: { text: string; attachments?: unknown[] }) => {
        if (draft.attachments?.length) return draft;
        const command = commands.find(item => draft.text.trim() === `/${item.id}`);
        if (!command) return draft;
        if (command.tab) studio.open(command.tab); else studio.openDock();
        return null;
      },
    } }));
    let disposeRows: (() => void) | undefined;
    const refreshRows = () => {
      disposeRows?.();
      disposeRows = ctx.register({ id: "verification", area: MODEL_MENU_ROW_AREA, data: {
        decorate: ({ provider, model }: { provider: string; model: string }) => {
          const target = studio.current();
          const badge = target && verificationLabel(studio.store(target), JSON.stringify([provider, model]));
          return badge ? { badge } : null;
        },
      } });
    };
    refreshRows();
    disposers.push(studio.subscribe(refreshRows));
    ctx.onDispose(() => { disposeRows?.(); for (const dispose of disposers) dispose(); });
  },
};

export default plugin;
