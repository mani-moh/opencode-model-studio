import { For, Show, createMemo, createSignal } from "solid-js";
import type { Context } from "@opencode/plugin/gui";
import type { ConfigScope, ManagedProviderInfo, ProviderTestResult } from "../../shared/types.js";
import { formatRelativeTime, type StudioClientState } from "../services/studioStore.js";

export function ProvidersTab(props: {
  readonly ctx: Context;
  readonly store: StudioClientState;
}) {
  const [query, setQuery] = createSignal("");
  const [filterKind, setFilterKind] = createSignal<"all" | "dynamic" | "global" | "project" | "builtin" | "errors">("all");
  const [drawerMode, setDrawerMode] = createSignal<"closed" | "add" | "edit">("closed");

  const [formId, setFormId] = createSignal("");
  const [formName, setFormName] = createSignal("");
  const [formUrl, setFormUrl] = createSignal("");
  const [formKey, setFormKey] = createSignal("");
  const [showKey, setShowKey] = createSignal(false);
  const [formScope, setFormScope] = createSignal<ConfigScope>("global");
  const [formDiscover, setFormDiscover] = createSignal<boolean>(true);
  const [testing, setTesting] = createSignal(false);
  const [testResult, setTestResult] = createSignal<ProviderTestResult | null>(null);
  const [saving, setSaving] = createSignal(false);
  const [saveError, setSaveError] = createSignal<string | null>(null);
  const [reloadingAll, setReloadingAll] = createSignal(false);
  const [reloadingId, setReloadingId] = createSignal<string | null>(null);
  const [removingId, setRemovingId] = createSignal<string | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = createSignal<string | null>(null);

  const providers = () => props.store.providersData()?.providers ?? [];
  const defaultModel = () => props.store.providersData()?.defaultModel;

  const stats = createMemo(() => {
    const list = providers();
    return {
      total: list.length,
      dynamic: list.filter((p) => p.discoveryMode === "auto" || p.discoveryMode === "opt-in").length,
      errors: list.filter((p) => Boolean(p.lastError)).length,
      models: list.reduce((acc, p) => acc + p.modelCount, 0),
    };
  });

  const filteredProviders = createMemo(() => {
    const q = query().toLowerCase().trim();
    const kind = filterKind();
    return providers().filter((p) => {
      if (q && !`${p.id} ${p.name} ${p.baseURL}`.toLowerCase().includes(q)) return false;
      if (kind === "dynamic" && p.discoveryMode !== "auto" && p.discoveryMode !== "opt-in") return false;
      if (kind === "global" && !p.inGlobalConfig) return false;
      if (kind === "project" && !p.inProjectConfig) return false;
      if (kind === "builtin" && (p.inGlobalConfig || p.inProjectConfig)) return false;
      if (kind === "errors" && !p.lastError) return false;
      return true;
    });
  });

  function openAdd() {
    setFormId("");
    setFormName("");
    setFormUrl("");
    setFormKey("");
    setShowKey(false);
    setFormScope(props.store.settings().defaultProviderScope || "global");
    setFormDiscover(true);
    setTestResult(null);
    setSaveError(null);
    setDrawerMode("add");
  }

  function openEdit(p: ManagedProviderInfo) {
    setFormId(p.id);
    setFormName(p.name === p.id ? "" : p.name);
    setFormUrl(p.baseURL);
    setFormKey("");
    setShowKey(false);
    setFormScope(p.inProjectConfig ? "project" : "global");
    setFormDiscover(p.discoveryMode === "auto" || p.discoveryMode === "opt-in");
    setTestResult(null);
    setSaveError(null);
    setDrawerMode("edit");
  }

  async function handleTest() {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await props.store.testProvider({
        ...(formId().trim() ? { providerID: formId().trim() } : {}),
        baseURL: formUrl().trim(),
        ...(formKey() ? { apiKey: formKey() } : {}),
      });
      setTestResult(res);
    } finally {
      setTesting(false);
    }
  }

  async function handleSave(e: Event) {
    e.preventDefault();
    setSaving(true);
    setSaveError(null);
    try {
      const res = await props.store.saveProvider({
        providerID: formId().trim(),
        baseURL: formUrl().trim(),
        ...(formName().trim() ? { name: formName().trim() } : {}),
        ...(formKey() ? { apiKey: formKey() } : {}),
        scope: formScope(),
        overwrite: drawerMode() === "edit",
        discover: formDiscover(),
      });
      if (!res.ok) {
        if (res.code === "duplicate" && drawerMode() === "add") {
          setSaveError(`${res.message} Switch to Edit on the existing provider or change the ID.`);
        } else {
          setSaveError(res.message);
        }
        return;
      }
      props.ctx.toast.show({
        variant: "success",
        title: drawerMode() === "edit" ? "Provider updated" : "Provider added",
        description: [res.message, ...(res.warnings ?? [])].join("\n"),
      });
      setDrawerMode("closed");
    } finally {
      setSaving(false);
    }
  }

  async function handleReloadAll() {
    setReloadingAll(true);
    try {
      const res = await props.store.refreshProviders();
      props.ctx.toast.show({
        variant: res.failures > 0 ? "error" : "success",
        title: res.failures > 0 ? "Reload completed with errors" : "Providers reloaded",
        description: `${res.totalModels} model(s) across ${res.updatedProviderIds.length} provider(s)${res.failures ? ` · ${res.failures} failed` : ""}`,
      });
    } finally {
      setReloadingAll(false);
    }
  }

  async function handleReloadOne(id: string) {
    setReloadingId(id);
    try {
      const res = await props.store.refreshProviders(id);
      props.ctx.toast.show({
        variant: res.failures > 0 ? "error" : "success",
        title: res.failures > 0 ? `Failed to refresh ${id}` : `Refreshed ${id}`,
        description: res.errors[0] ?? `${res.totalModels} model(s) loaded.`,
      });
    } finally {
      setReloadingId(null);
    }
  }

  async function handleRemove(p: ManagedProviderInfo) {
    setRemovingId(p.id);
    try {
      const res = await props.store.removeProvider({
        providerID: p.id,
        scope: p.inProjectConfig ? "project" : "global",
      });
      setConfirmRemoveId(null);
      if (!res.ok) {
        props.ctx.toast.show({ variant: "error", title: "Could not remove provider", description: res.message });
        return;
      }
      props.ctx.toast.show({ variant: "success", title: "Provider removed", description: res.message });
    } finally {
      setRemovingId(null);
    }
  }

  return (
    <div class="ms-models-layout">
      <div class="ms-pane-pad">
        <div class="ms-stats-row">
          <div class="ms-stat-box">
            <span class="ms-stat-val">{stats().total}</span>
            <span class="ms-stat-lbl">Active providers</span>
          </div>
          <div class="ms-stat-box">
            <span class="ms-stat-val">{stats().dynamic}</span>
            <span class="ms-stat-lbl">Dynamic discovery</span>
          </div>
          <div class="ms-stat-box">
            <span class="ms-stat-val">{stats().models.toLocaleString()}</span>
            <span class="ms-stat-lbl">Total models</span>
          </div>
          <div class="ms-stat-box">
            <span class="ms-stat-val" style={{ color: stats().errors > 0 ? "var(--ms-danger-fg)" : "var(--ms-success-fg)" }}>
              {stats().errors}
            </span>
            <span class="ms-stat-lbl">Discovery errors</span>
          </div>
        </div>

        <div class="ms-toolbar">
          <div class="ms-search-wrap">
            <input
              type="search"
              class="ms-input"
              aria-label="Filter providers"
              placeholder="Filter providers by ID, name, or URL…"
              value={query()}
              onInput={(e) => setQuery(e.currentTarget.value)}
            />
          </div>
          <div class="ms-chip-wrap">
            {(
              [
                ["all", "All"],
                ["dynamic", "Dynamic"],
                ["global", "Global"],
                ["project", "Project"],
                ["builtin", "Built-in"],
                ["errors", "Errors"],
              ] as const
            ).map(([id, label]) => (
              <button
                type="button"
                class="ms-chip-btn"
                aria-pressed={filterKind() === id}
                onClick={() => setFilterKind(id)}
              >
                {label}
              </button>
            ))}
          </div>
          <button
            type="button"
            class="ms-btn ms-btn-sm"
            disabled={reloadingAll()}
            onClick={() => void handleReloadAll()}
          >
            {reloadingAll() ? "Reloading…" : "Reload all dynamic"}
          </button>
          <button type="button" class="ms-btn ms-btn-sm ms-btn-primary" onClick={openAdd}>
            + Add provider
          </button>
        </div>

        <Show when={defaultModel()}>
          <div class="ms-status-strip">
            <span>
              Default model: <strong style={{ "font-family": "var(--ms-font-mono)" }}>{defaultModel()}</strong>
            </span>
            <span>Global config: {props.store.providersData()?.globalConfigPath || "~/.config/opencode/opencode.jsonc"}</span>
          </div>
        </Show>

        <div class="ms-table-wrap" tabindex="0" role="region" aria-label="Configured providers">
          <table class="ms-table ms-table-providers">
            <thead>
              <tr>
                <th scope="col" style={{ width: "23%" }}>Provider</th>
                <th scope="col">Base URL</th>
                <th scope="col" style={{ width: "92px" }}>Discovery</th>
                <th scope="col" data-num="true" style={{ width: "68px" }}>Models</th>
                <th scope="col" style={{ width: "168px" }}>Status</th>
                <th scope="col" style={{ width: "205px", "text-align": "right" }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              <Show
                when={filteredProviders().length > 0}
                fallback={
                  <tr>
                    <td colSpan={6} style={{ padding: "32px", "text-align": "center", color: "var(--ms-muted)" }}>
                      {props.store.providersLoading() ? "Loading providers…" : "No matching providers."}
                    </td>
                  </tr>
                }
              >
                <For each={filteredProviders()}>
                  {(p) => {
                    const editable = p.inGlobalConfig || p.inProjectConfig;
                    const isConfirming = () => confirmRemoveId() === p.id;
                    return (
                      <tr class="ms-row">
                        <td>
                          <div style={{ display: "flex", "flex-direction": "column", gap: "1px" }}>
                            <div style={{ display: "flex", "align-items": "center", gap: "6px" }}>
                              <strong style={{ "font-weight": 500 }}>{p.name}</strong>
                              <Show when={p.isDefaultModelProvider}>
                                <span class="ms-badge ms-badge-success" title="Active default model provider">default</span>
                              </Show>
                              <span class="ms-badge">{p.scope}</span>
                              <Show when={p.authSource !== "none"}>
                                <span class="ms-badge">{p.authSource}</span>
                              </Show>
                            </div>
                            <span style={{ "font-size": "11px", color: "var(--ms-faint)", "font-family": "var(--ms-font-mono)" }}>
                              {p.id}
                            </span>
                          </div>
                        </td>
                        <td style={{ "font-family": "var(--ms-font-mono)", "font-size": "11.5px", color: "var(--ms-muted)" }} title={p.baseURL}>
                          {p.baseURL || "—"}
                        </td>
                        <td>
                          <span
                            class={`ms-badge ${
                              p.discoveryMode === "auto" || p.discoveryMode === "opt-in"
                                ? "ms-badge-info"
                                : p.discoveryMode === "disabled"
                                  ? "ms-badge-danger"
                                  : ""
                            }`}
                          >
                            {p.discoveryMode}
                          </span>
                        </td>
                        <td data-num="true">{p.modelCount.toLocaleString()}</td>
                        <td>
                          <div style={{ display: "flex", "flex-direction": "column", gap: "1px" }}>
                            <span
                              style={{
                                "font-size": "11.5px",
                                color: p.lastError ? "var(--ms-danger-fg)" : "var(--ms-muted)",
                                overflow: "hidden",
                                "text-overflow": "ellipsis",
                              }}
                              title={p.lastError ?? p.status}
                            >
                              {p.lastError ?? p.status}
                            </span>
                            <Show when={p.refreshedAt}>
                              <span style={{ "font-size": "10.5px", color: "var(--ms-faint)" }}>
                                {formatRelativeTime(p.refreshedAt)}
                              </span>
                            </Show>
                          </div>
                        </td>
                        <td style={{ "text-align": "right" }}>
                          <div class="ms-row-actions">
                            <Show when={p.discoveryMode === "auto" || p.discoveryMode === "opt-in"}>
                              <button
                                type="button"
                                class="ms-btn ms-btn-ghost ms-btn-sm"
                                disabled={reloadingId() === p.id}
                                onClick={() => void handleReloadOne(p.id)}
                              >
                                {reloadingId() === p.id ? "…" : "Refresh"}
                              </button>
                            </Show>
                            <Show when={editable}>
                              <button type="button" class="ms-btn ms-btn-sm" onClick={() => openEdit(p)}>
                                Edit
                              </button>
                              <Show
                                when={isConfirming()}
                                fallback={
                                  <button
                                    type="button"
                                    class="ms-btn ms-btn-ghost ms-btn-ghost-danger ms-btn-sm"
                                    disabled={p.isDefaultModelProvider}
                                    title={p.isDefaultModelProvider ? "Change default model before removing" : "Remove provider"}
                                    onClick={() => setConfirmRemoveId(p.id)}
                                  >
                                    Remove
                                  </button>
                                }
                              >
                                <button
                                  type="button"
                                  class="ms-btn ms-btn-danger ms-btn-sm"
                                  disabled={removingId() === p.id}
                                  onClick={() => void handleRemove(p)}
                                >
                                  {removingId() === p.id ? "…" : "Confirm"}
                                </button>
                                <button
                                  type="button"
                                  class="ms-btn ms-btn-ghost ms-btn-sm"
                                  onClick={() => setConfirmRemoveId(null)}
                                >
                                  Cancel
                                </button>
                              </Show>
                            </Show>
                          </div>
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

      {/* Add / Edit Provider Drawer */}
      <Show when={drawerMode() !== "closed"}>
        <aside class="ms-drawer" aria-label={drawerMode() === "add" ? "Add provider" : "Edit provider"}>
          <div class="ms-drawer-head">
            <strong style={{ "font-size": "13.5px" }}>
              {drawerMode() === "add" ? "Add OpenAI-Compatible Provider" : `Edit ${formId()}`}
            </strong>
            <button
              type="button"
              class="ms-btn ms-btn-ghost ms-btn-icon"
              aria-label="Close provider form"
              onClick={() => setDrawerMode("closed")}
            >
              ✕
            </button>
          </div>
          <form class="ms-drawer-body" onSubmit={(e) => void handleSave(e)}>
            <label class="ms-field-label">
              <span>Provider ID</span>
              <input
                type="text"
                class="ms-input"
                required
                disabled={drawerMode() === "edit"}
                placeholder="e.g. tokenharbor"
                value={formId()}
                onInput={(e) => setFormId(e.currentTarget.value)}
              />
            </label>

            <label class="ms-field-label">
              <span>Display Name (optional)</span>
              <input
                type="text"
                class="ms-input"
                placeholder="e.g. Token Harbor"
                value={formName()}
                onInput={(e) => setFormName(e.currentTarget.value)}
              />
            </label>

            <label class="ms-field-label">
              <span>Base URL (OpenAI-compatible /v1)</span>
              <input
                type="url"
                class="ms-input"
                required
                placeholder="https://api.example.com/v1"
                value={formUrl()}
                onInput={(e) => setFormUrl(e.currentTarget.value)}
              />
            </label>

            <label class="ms-field-label">
              <span>API Key (optional — stored in OpenCode credential store, never config)</span>
              <div style={{ display: "flex", gap: "6px" }}>
                <input
                  type={showKey() ? "text" : "password"}
                  class="ms-input"
                  style={{ flex: "1" }}
                  autocomplete="off"
                  placeholder={drawerMode() === "edit" ? "Leave blank to keep existing credential" : "sk-..."}
                  value={formKey()}
                  onInput={(e) => setFormKey(e.currentTarget.value)}
                />
                <button type="button" class="ms-btn ms-btn-sm" onClick={() => setShowKey((v) => !v)}>
                  {showKey() ? "Hide" : "Show"}
                </button>
              </div>
            </label>

            <div class="ms-field-row">
              <label class="ms-field-label">
                <span>Config scope</span>
                <select
                  class="ms-select"
                  value={formScope()}
                  onChange={(e) => setFormScope(e.currentTarget.value as ConfigScope)}
                >
                  <option value="global">Global (~/.config/opencode)</option>
                  <option value="project">Project (this workspace)</option>
                </select>
              </label>
              <label class="ms-field-label">
                <span>Dynamic /models discovery</span>
                <select
                  class="ms-select"
                  value={formDiscover() ? "true" : "false"}
                  onChange={(e) => setFormDiscover(e.currentTarget.value === "true")}
                >
                  <option value="true">Enabled</option>
                  <option value="false">Disabled</option>
                </select>
              </label>
            </div>

            <div style={{ display: "flex", gap: "8px" }}>
              <button
                type="button"
                class="ms-btn"
                disabled={testing() || !formUrl().trim()}
                onClick={() => void handleTest()}
              >
                {testing() ? "Testing…" : "Test connection"}
              </button>
              <button type="submit" class="ms-btn ms-btn-primary" style={{ flex: "1" }} disabled={saving()}>
                {saving() ? "Saving…" : drawerMode() === "edit" ? "Update provider" : "Discover & save"}
              </button>
            </div>

            <Show when={testResult()}>
              {(res) => (
                <div class={`ms-alert ${res().ok ? "ms-alert-success" : "ms-alert-danger"}`}>
                  <div>{res().message}</div>
                  <Show when={res().sampleModels?.length}>
                    <div style={{ "margin-top": "6px", "font-family": "var(--ms-font-mono)", "font-size": "11px" }}>
                      Sample: {res().sampleModels!.join(", ")}
                    </div>
                  </Show>
                </div>
              )}
            </Show>

            <Show when={saveError()}>
              <div class="ms-alert ms-alert-danger">{saveError()}</div>
            </Show>
          </form>
        </aside>
      </Show>
    </div>
  );
}
