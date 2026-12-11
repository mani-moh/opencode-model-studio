import {
  Command,
  ComposerPill,
  MenuItem,
  Panel,
  Plugin,
  SettingsPage,
  Style,
  type ComposerPillTone,
  type Context,
  type PanelTab,
} from "@opencode/plugin/gui";
import { CheckModelPopover } from "./components/CheckModelPopover.js";
import { SettingsPageView } from "./components/SettingsPage.js";
import { SidePanel } from "./components/SidePanel.js";
import { StudioDialog, type StudioTabId } from "./components/StudioDialog.js";
import { shortFailureReason } from "./services/detector.js";
import { getStudioStore } from "./services/studioStore.js";
import studioCss from "./styles/studio.css?inline";

function openStudioOverlay(ctx: Context, initialTab: StudioTabId = "models") {
  const session = ctx.sessions.current();
  const screen = ctx.screen.current();
  if (!session || !screen) {
    ctx.toast.show({
      variant: "default",
      title: "Open a session first",
      description: "Model Studio requires an active workspace session.",
    });
    return;
  }
  ctx.dialogs.open((hostDialog) => (
    <StudioDialog
      ctx={ctx}
      hostDialog={hostDialog}
      session={session}
      screen={screen}
      initialTab={initialTab}
    />
  ));
}

export default Plugin.define({
  setup(ctx) {
    ctx.add(Style, studioCss);

    const sideTab: PanelTab = {
      id: "studio",
      title: "Model Studio",
      closable: "compact",
      draggable: true,
    };

    // Option B (secondary): Dockable side panel
    ctx.add(Panel, {
      id: "studio",
      region: "side",
      width: 380,
      list: (input) => (input.open.includes("studio") ? [sideTab] : []),
      render: (props) => (
        <SidePanel
          ctx={ctx}
          session={props.session}
          screen={props.screen}
          onExpandStudio={(tab) => openStudioOverlay(ctx, tab ?? "models")}
        />
      ),
    });

    ctx.add(MenuItem, () => {
      const session = ctx.sessions.current();
      return {
        menu: "session.panel" as const,
        id: "open-studio-side",
        title: "Model Studio",
        icon: "models" as const,
        description: "Models, providers & verification",
        order: 30,
        run: () => {
          if (session) ctx.layout.open(`${ctx.id}:studio`, session);
        },
      };
    });

    // Native Settings page (Settings > Model Studio)
    ctx.add(SettingsPage, {
      id: ctx.id,
      title: "Model Studio",
      icon: "models",
      entries: [
        {
          id: ctx.id,
          title: "Model Studio",
          description: "Dynamic custom providers, Artificial Analysis, and Dubias model verification",
          keywords: "models providers dubias verify artificial analysis reasoning",
        },
        {
          id: "ms-universal-reasoning",
          title: "Universal reasoning efforts",
          description: "Expose 7 reasoning effort variants across models",
          keywords: "reasoning effort variants thinking xhigh max",
        },
        {
          id: "ms-provider-scope",
          title: "Default provider config scope",
          description: "Global or project config for newly added providers",
          keywords: "provider global project config jsonc",
        },
        {
          id: "ms-aa-key",
          title: "Artificial Analysis API key",
          description: "Connect your Artificial Analysis key for live benchmarks",
          keywords: "artificial analysis aa benchmarks intelligence speed",
        },
        {
          id: "ms-auto-verify-free",
          title: "Auto-verify confirmed free models",
          description: "Background Dubias identity checks for free models",
          keywords: "dubias verify free background check",
        },
      ],
      render: ({ target }) => (
        <SettingsPageView
          ctx={ctx}
          target={target}
          onOpenStudio={(tab) => openStudioOverlay(ctx, tab ?? "models")}
        />
      ),
    });

    // Palette + slash commands (preserving all existing slash commands)
    ctx.add(Command, () => ({
      id: "models-info",
      title: "Open Model Studio",
      description: "Browse models, Artificial Analysis benchmarks, providers, and verification",
      keywords: "models picker explorer artificial analysis studio",
      section: "model" as const,
      slash: { name: "models-info" },
      enabled: Boolean(ctx.sessions.current()),
      run: () => openStudioOverlay(ctx, "models"),
    }));

    ctx.add(Command, () => ({
      id: "add-provider",
      title: "Manage / Add OpenAI-compatible provider",
      description: "Add, edit, test, or refresh custom providers in global or project config",
      keywords: "provider custom openai baseurl api key",
      section: "model" as const,
      slash: { name: "add-provider" },
      enabled: Boolean(ctx.sessions.current()),
      run: () => openStudioOverlay(ctx, "providers"),
    }));

    ctx.add(Command, () => ({
      id: "remove-provider",
      title: "Remove custom provider",
      description: "Open Providers manager to remove a configured provider",
      keywords: "provider delete remove global project",
      section: "model" as const,
      slash: { name: "remove-provider" },
      enabled: Boolean(ctx.sessions.current()),
      run: () => openStudioOverlay(ctx, "providers"),
    }));

    ctx.add(Command, () => ({
      id: "verify-model",
      title: "Verify models (Dubias)",
      description: "Open the Model Verification dashboard and fingerprint tester",
      keywords: "dubias verify check model fingerprint spoof",
      section: "model" as const,
      slash: { name: "verify-model" },
      enabled: Boolean(ctx.sessions.current()),
      run: () => openStudioOverlay(ctx, "verification"),
    }));

    ctx.add(Command, () => ({
      id: "dock-side",
      title: "Dock Model Studio in side panel",
      description: "Open the compact Model Studio companion beside your chat",
      keywords: "model studio side panel dock",
      section: "model" as const,
      enabled: Boolean(ctx.sessions.current()),
      run: () => {
        const session = ctx.sessions.current();
        if (session) ctx.layout.open(`${ctx.id}:studio`, session);
      },
    }));

    // Composer Pill 1: Quick-launch full-screen Model Studio
    ctx.add(ComposerPill, {
      id: "model-studio",
      order: 10,
      show: () => ({
        icon: "models" as const,
        label: "Model Studio",
        title: "Open Model Studio (Models, Providers & Verification)",
        run: () => openStudioOverlay(ctx, "models"),
      }),
    });

    // Composer Pill 2: Live Dubias verification pill with rich native popover
    ctx.add(ComposerPill, {
      id: "check-model",
      order: 11,
      show: (input) => {
        const active = input.screen.composer.model();
        if (!active) return undefined;
        const store = getStudioStore(input.session);
        const ref = JSON.stringify([active.providerID, active.modelID]);
        const progress = store.activeChecks[ref];
        if (progress) {
          const detail =
            progress.stage === "sampling" && progress.samplesTotal > 0
              ? ` ${progress.samplesDone}/${progress.samplesTotal}`
              : "";
          return {
            icon: "flask",
            tone: "warning",
            label: `Checking…${detail}`,
            title: `Checking ${active.providerID}/${active.modelID}`,
          };
        }
        const rec = store.verifications[ref];
        if (!rec) {
          return {
            icon: "flask",
            label: "Check model",
            title: `Verify ${active.providerID}/${active.modelID} with Dubias`,
          };
        }
        let tone: ComposerPillTone | undefined;
        let label = "Check model";
        let title = `Verification for ${active.providerID}/${active.modelID}`;
        if (rec.mismatch === "mismatch" || rec.ccfp?.decision === "mismatch") {
          tone = "danger";
          label = `Mismatch: ${rec.label ?? rec.ccfp?.declaredIdentity ?? "suspect"}`;
          title = rec.ccfp?.reasons?.[0] || title;
        } else if (rec.label) {
          tone = rec.mismatch === "match" ? "success" : "warning";
          const pct = rec.probability != null ? ` ${Math.round(rec.probability * 100)}%` : "";
          label = `${rec.label}${pct}`;
        } else if (rec.ccfp && rec.ccfp.decision !== "failed") {
          tone = rec.ccfp.decision === "match" ? "success" : "warning";
          const cap = rec.ccfp.capabilityScore != null ? `${Math.round(rec.ccfp.capabilityScore * 100)}%` : "OK";
          label = `CCFP ${cap}${rec.ccfp.estimatedCutoff ? ` · ≥${rec.ccfp.estimatedCutoff}` : ""}`;
        } else if (rec.errorStage || rec.decision === "failed") {
          tone = "warning";
          label = `Failed: ${shortFailureReason(rec.errorMessage, rec.errorStage)}`;
          title = rec.errorMessage || title;
        } else if (rec.decision === "unscorable") {
          tone = "warning";
          label = "Unscorable";
          title = rec.errorMessage || "Model returned too few valid numbers for Dubias";
        } else if (rec.decision === "not_model") {
          tone = "warning";
          label = "Unlisted model";
        }
        return {
          icon: tone === "danger" ? "warning" : tone === "success" ? "circle-check" : "flask",
          tone,
          label,
          title,
        };
      },
      menu: (input) => (
        <CheckModelPopover
          ctx={ctx}
          session={input.session}
          screen={input.screen}
          close={input.close}
          onOpenStudio={(tab) => openStudioOverlay(ctx, tab ?? "verification")}
        />
      ),
    });
  },
});
