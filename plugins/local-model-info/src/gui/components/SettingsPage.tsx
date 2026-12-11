import { Show, createSignal, onMount } from "solid-js";
import type { Context } from "@opencode/plugin/gui";
import type { ConfigScope, StudioSettings } from "../../shared/types.js";
import { getFallbackStudioStore, type StudioClientState } from "../services/studioStore.js";
import type { StudioTabId } from "./StudioDialog.js";

export function SettingsPageView(props: {
  readonly ctx: Context;
  readonly target?: string;
  readonly onOpenStudio: (tab?: StudioTabId) => void;
}) {
  const [aaKey, setAaKey] = createSignal("");
  const [savingKey, setSavingKey] = createSignal(false);
  const [keyStatus, setKeyStatus] = createSignal<string | null>(null);
  const [clearingDb, setClearingDb] = createSignal(false);

  const session = () => props.ctx.sessions.current();
  const store = (): StudioClientState | null => getFallbackStudioStore(props.ctx);

  onMount(() => {
    const s = store();
    if (s) {
      void s.loadSettings();
      void s.loadAnalysis(false);
      void s.loadVerifications();
    }
  });

  async function patchSetting(patch: Partial<StudioSettings>) {
    const s = store();
    if (!s) return;
    try {
      await s.updateSettings(patch);
      const triggersReload =
        patch.universalReasoningEfforts !== undefined ||
        patch.displayStyle !== undefined ||
        patch.providerDiscoverOverrides !== undefined;
      props.ctx.toast.show({
        variant: "success",
        title: triggersReload ? "Setting saved — models reloaded" : "Setting saved",
      });
    } catch (err: any) {
      props.ctx.toast.show({
        variant: "error",
        title: "Could not save setting",
        description: err?.message ?? "Unexpected error while updating Model Studio settings.",
      });
    }
  }

  async function handleConnectAA() {
    const s = store();
    const key = aaKey().trim();
    if (!s || !key) return;
    setSavingKey(true);
    setKeyStatus(null);
    try {
      const res = await s.connectAnalysis(key);
      setKeyStatus(res.status ?? (res.connected ? "Connected to Artificial Analysis." : "Could not connect."));
      if (res.connected) {
        setAaKey("");
        props.ctx.toast.show({ variant: "success", title: "Artificial Analysis connected" });
      }
    } finally {
      setSavingKey(false);
    }
  }

  async function handleClearVerifications() {
    const s = store();
    if (!s) return;
    const confirmed = await props.ctx.dialogs.confirm({
      title: "Clear verification history?",
      description: "Remove all saved Dubias verification results and history from server storage.",
      confirm: "Clear all",
    });
    if (!confirmed) return;
    setClearingDb(true);
    try {
      await s.clearVerifications();
      props.ctx.toast.show({ variant: "success", title: "Verification history cleared" });
    } finally {
      setClearingDb(false);
    }
  }

  const currentSettings = () => store()?.settings();
  const verificationCount = () => {
    const s = store();
    return s ? Object.keys(s.verifications).length : 0;
  };

  return (
    <props.ctx.ui.SettingsLayout
      title="Model Studio"
      description="Configure dynamic custom providers, Artificial Analysis benchmarks, and Dubias + CCFingerprint model verification."
      actions={
        <Show when={session()}>
          <props.ctx.ui.Button variant="contrast" icon="models" onClick={() => props.onOpenStudio("models")}>
            Open Model Studio
          </props.ctx.ui.Button>
        </Show>
      }
    >
      <Show
        when={store() && currentSettings()}
        fallback={
          <props.ctx.ui.SettingsSection title="Session required">
            <props.ctx.ui.SettingsRow
              title="No active session"
              description="Open any workspace session to load and edit Model Studio server settings."
            />
          </props.ctx.ui.SettingsSection>
        }
      >
        {(settings) => (
          <>
            <props.ctx.ui.SettingsSection
              title="Providers & Discovery"
              footer={
                <span style={{ "font-size": "12px", color: "var(--v2-text-muted, var(--text-weak, #9ca3af))" }}>
                  Global config preserves your existing custom providers and comments using safe JSONC edits.
                </span>
              }
            >
              <props.ctx.ui.SettingsRow
                id="ms-universal-reasoning"
                title="Universal reasoning efforts"
                description="Expose all 7 reasoning effort variants (none, minimal, low, medium, high, xhigh, max) across models."
              >
                <props.ctx.ui.Switch
                  label="Universal reasoning efforts"
                  hideLabel
                  checked={settings().universalReasoningEfforts}
                  onChange={(checked) => void patchSetting({ universalReasoningEfforts: checked })}
                />
              </props.ctx.ui.SettingsRow>

              <props.ctx.ui.SettingsRow
                id="ms-provider-scope"
                title="Default provider config scope"
                description="Where new providers are saved by default when added through Model Studio."
              >
                <props.ctx.ui.Select<ConfigScope>
                  label="Default provider config scope"
                  value={settings().defaultProviderScope}
                  options={[
                    { value: "global", label: "Global (~/.config/opencode)" },
                    { value: "project", label: "Project (opencode.jsonc)" },
                  ]}
                  onChange={(value) => void patchSetting({ defaultProviderScope: value })}
                />
              </props.ctx.ui.SettingsRow>

              <props.ctx.ui.SettingsRow
                id="ms-display-style"
                title="Discovered model display style"
                description="Show dynamically discovered models by their clean slug or formatted display name."
              >
                <props.ctx.ui.Select<"slug" | "name">
                  label="Discovered model display style"
                  value={settings().displayStyle}
                  options={[
                    { value: "slug", label: "Model slug" },
                    { value: "name", label: "Display name" },
                  ]}
                  onChange={(value) => void patchSetting({ displayStyle: value })}
                />
              </props.ctx.ui.SettingsRow>
            </props.ctx.ui.SettingsSection>

            <props.ctx.ui.SettingsSection
              title="Artificial Analysis"
              footer={
                <Show when={keyStatus() ?? store()?.analysisStatus()}>
                  {(msg) => (
                    <span
                      role="status"
                      aria-live="polite"
                      style={{ "font-size": "12px", color: "var(--v2-text-muted, var(--text-weak, #9ca3af))" }}
                    >
                      {msg()}
                    </span>
                  )}
                </Show>
              }
            >
              <props.ctx.ui.SettingsRow
                id="ms-aa-key"
                title="Artificial Analysis API key"
                description="Stored in OpenCode's credential store to fetch live intelligence, speed, and latency benchmarks."
              >
                <div style={{ display: "flex", gap: "8px", "align-items": "center" }}>
                  <props.ctx.ui.TextInput
                    label="Artificial Analysis API key"
                    type="password"
                    placeholder="aa_..."
                    value={aaKey()}
                    onInput={setAaKey}
                    onSubmit={() => void handleConnectAA()}
                  />
                  <props.ctx.ui.Button
                    variant="contrast"
                    busy={savingKey()}
                    disabled={!aaKey().trim()}
                    onClick={() => void handleConnectAA()}
                  >
                    Connect
                  </props.ctx.ui.Button>
                </div>
              </props.ctx.ui.SettingsRow>

              <props.ctx.ui.SettingsRow
                id="ms-aa-pro"
                title="Use Artificial Analysis Pro endpoint"
                description="Enable if your API key includes Pro benchmark access."
              >
                <props.ctx.ui.Switch
                  label="Use Artificial Analysis Pro endpoint"
                  hideLabel
                  checked={settings().aaUsePro}
                  onChange={(checked) => void patchSetting({ aaUsePro: checked })}
                />
              </props.ctx.ui.SettingsRow>
            </props.ctx.ui.SettingsSection>

            <props.ctx.ui.SettingsSection title="Model Verification (Dubias + CCFingerprint)">
              <props.ctx.ui.SettingsRow
                id="ms-auto-verify-free"
                title="Auto-verify confirmed free models"
                description="Automatically queue background identity checks for confirmed $0/free models."
              >
                <props.ctx.ui.Switch
                  label="Auto-verify confirmed free models"
                  hideLabel
                  checked={settings().autoVerifyFree}
                  onChange={(checked) => void patchSetting({ autoVerifyFree: checked })}
                />
              </props.ctx.ui.SettingsRow>

              <props.ctx.ui.SettingsRow
                id="ms-auto-verify-concurrency"
                title="Background check concurrency"
                description="Maximum number of simultaneous verification checks."
              >
                <props.ctx.ui.Select<string>
                  label="Background check concurrency"
                  value={String(settings().autoVerifyConcurrency)}
                  options={[
                    { value: "1", label: "1 at a time" },
                    { value: "2", label: "2 concurrent" },
                    { value: "3", label: "3 concurrent" },
                    { value: "4", label: "4 concurrent" },
                  ]}
                  onChange={(value) => void patchSetting({ autoVerifyConcurrency: Number(value) })}
                />
              </props.ctx.ui.SettingsRow>

              <props.ctx.ui.SettingsRow
                id="ms-auto-verify-stale"
                title="Verification expiry window"
                description="Re-check auto-verified models after this many days."
              >
                <props.ctx.ui.Select<string>
                  label="Verification expiry window"
                  value={String(settings().autoVerifyStaleDays)}
                  options={[
                    { value: "7", label: "7 days" },
                    { value: "14", label: "14 days" },
                    { value: "30", label: "30 days" },
                    { value: "90", label: "90 days" },
                  ]}
                  onChange={(value) => void patchSetting({ autoVerifyStaleDays: Number(value) })}
                />
              </props.ctx.ui.SettingsRow>

              <props.ctx.ui.SettingsRow
                id="ms-auto-verify-config-zero"
                title="Treat unverified $0 config defaults as free"
                description="Off by default to avoid accidentally sending paid models to background verification."
              >
                <props.ctx.ui.Switch
                  label="Treat unverified $0 config defaults as free"
                  hideLabel
                  checked={settings().autoVerifyAllowConfigZero}
                  onChange={(checked) => void patchSetting({ autoVerifyAllowConfigZero: checked })}
                />
              </props.ctx.ui.SettingsRow>

              <props.ctx.ui.SettingsRow
                id="ms-clear-verifications"
                title="Verification database"
                description={`${verificationCount().toLocaleString()} model record(s) persisted in server storage.`}
              >
                <props.ctx.ui.Button
                  variant="danger"
                  busy={clearingDb()}
                  disabled={verificationCount() === 0}
                  onClick={() => void handleClearVerifications()}
                >
                  Clear history
                </props.ctx.ui.Button>
              </props.ctx.ui.SettingsRow>
            </props.ctx.ui.SettingsSection>
          </>
        )}
      </Show>
    </props.ctx.ui.SettingsLayout>
  );
}
