import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import type { Context, MountedSession, SessionScreen } from "@opencode/plugin/gui";
import { DEFAULT_BENCHMARK, capabilities, metrics, modelRef, toCSV } from "../../shared/explorer.js";
import type { EnrichedModel, ExplorerFilters } from "../../shared/types.js";
import { isConfirmedFreeModel } from "../../shared/verification.js";
import { selectModelInComposer } from "../services/selection.js";
import { formatCount, formatPrice, type StudioClientState } from "../services/studioStore.js";
import { CompareModal } from "./CompareModal.js";
import { ModelInspector } from "./ModelInspector.js";
import { VerificationBadge } from "./VerificationBadge.js";

const ROW_HEIGHT = 46;
const OVERSCAN = 8;

function formatCompactContext(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  if (value >= 1_000_000) {
    const m = value / 1_000_000;
    return `${Number.isInteger(m) ? m : Number(m.toFixed(2))}M`;
  }
  if (value >= 1_000) {
    const k = value / 1_000;
    return `${Number.isInteger(k) ? k : Math.round(k)}k`;
  }
  return value.toLocaleString();
}

export function ModelsTab(props: {
  readonly ctx: Context;
  readonly session: MountedSession;
  readonly screen: SessionScreen;
  readonly store: StudioClientState;
  readonly onUsed: () => void;
}) {
  const [railOpen, setRailOpen] = createSignal(true);
  const [selectedRef, setSelectedRef] = createSignal<string | null>(null);
  const [focusedIndex, setFocusedIndex] = createSignal(0);
  const [compareOpen, setCompareOpen] = createSignal(false);
  const [scrollTop, setScrollTop] = createSignal(0);
  const [viewportHeight, setViewportHeight] = createSignal(560);
  const [sortStatusText, setSortStatusText] = createSignal("");

  let tableWrapEl: HTMLDivElement | undefined;
  let searchEl: HTMLInputElement | undefined;

  const filters = () => props.store.filters();
  const workload = () => props.store.workload();
  const models = () => props.store.filteredModels();
  const currency = () => filters().currency || "USD";
  const benchmark = () => filters().benchmark || DEFAULT_BENCHMARK;

  const selectedModel = createMemo(() => {
    const ref = selectedRef();
    if (!ref) return null;
    return models().find((m) => modelRef(m) === ref) ?? props.store.rankedModels().find((m) => modelRef(m) === ref) ?? null;
  });

  const comparedModels = createMemo(() => {
    const refs = new Set(props.store.compared());
    return props.store.rankedModels().filter((m) => refs.has(modelRef(m)));
  });

  const providerOptions = createMemo(() => {
    const map = new Map<string, { id: string; name: string; count: number }>();
    for (const m of props.store.catalog()?.models ?? []) {
      const existing = map.get(m.providerID);
      if (existing) existing.count++;
      else map.set(m.providerID, { id: m.providerID, name: m.provider || m.providerID, count: 1 });
    }
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
  });

  const benchmarkOptions = createMemo(() => {
    const set = new Set<string>([DEFAULT_BENCHMARK]);
    for (const aa of props.store.analysis()?.models ?? []) {
      for (const [key, val] of Object.entries(aa.evaluations ?? {})) {
        if (typeof val === "number" && Number.isFinite(val)) set.add(key);
      }
    }
    return [...set].map((id) => ({
      id,
      label: id.replace(/^artificial_analysis_|^aa_/, "").replaceAll("_", " "),
    }));
  });

  const versionOptions = createMemo(() => {
    const set = new Set<string>();
    for (const aa of props.store.analysis()?.models ?? []) {
      if (aa.version) set.add(aa.version);
    }
    return [...set].sort();
  });

  const currencyOptions = createMemo(() => {
    const set = new Set<string>(["USD"]);
    for (const m of props.store.catalog()?.models ?? []) {
      if (m.price.currency) set.add(m.price.currency);
    }
    return [...set].sort();
  });

  // Reset scroll ONLY when search/filter/sort criteria change — NEVER when verifications or metadata arrive.
  createEffect(() => {
    void filters();
    void workload();
    if (tableWrapEl) {
      tableWrapEl.scrollTop = 0;
      setScrollTop(0);
    }
    setFocusedIndex(0);
  });

  const visibleSlice = createMemo(() => {
    const list = models();
    const start = Math.max(0, Math.floor(scrollTop() / ROW_HEIGHT) - OVERSCAN);
    const visibleCount = Math.ceil(viewportHeight() / ROW_HEIGHT) + OVERSCAN * 2;
    const end = Math.min(list.length, start + visibleCount);
    return {
      start,
      end,
      items: list.slice(start, end),
      topPad: start * ROW_HEIGHT,
      bottomPad: Math.max(0, (list.length - end) * ROW_HEIGHT),
    };
  });

  function patchFilter(patch: Partial<ExplorerFilters>) {
    props.store.setFilters((prev) => ({ ...prev, ...patch }));
  }

  function applyPreset(preset: "all" | "free" | "verified" | "mismatch" | "intel" | "fast" | "context") {
    const base: ExplorerFilters = { currency: currency(), benchmark: DEFAULT_BENCHMARK };
    if (preset === "all") props.store.setFilters({ ...base, sort: "name" });
    else if (preset === "free") props.store.setFilters({ ...base, freeOnly: true, sort: "score" });
    else if (preset === "verified") props.store.setFilters({ ...base, verification: "verified", sort: "score" });
    else if (preset === "mismatch") props.store.setFilters({ ...base, verification: "mismatch", sort: "name" });
    else if (preset === "intel") props.store.setFilters({ ...base, sort: "score", matched: "yes" });
    else if (preset === "fast") props.store.setFilters({ ...base, sort: "speed", matched: "yes" });
    else if (preset === "context") props.store.setFilters({ ...base, sort: "context", minContext: 128000 });
  }

  function toggleSort(column: string, defaultDesc = false) {
    const f = filters();
    const nextDir: "asc" | "desc" =
      f.sort === column
        ? f.sortDirection === "asc"
          ? "desc"
          : "asc"
        : defaultDesc
          ? "desc"
          : "asc";
    patchFilter({ sort: column, sortDirection: nextDir });
    setSortStatusText(`Sorted by ${column}, ${nextDir === "asc" ? "ascending" : "descending"}, ${models().length} models`);
  }

  function ariaSortFor(column: string): "ascending" | "descending" | undefined {
    const f = filters();
    if (f.sort !== column) return undefined;
    const desc =
      f.sortDirection
        ? f.sortDirection === "desc"
        : ["speed", "context", "release"].includes(column) || (column === "score" && f.scoreOrder !== "low");
    return desc ? "descending" : "ascending";
  }

  function exportCSV() {
    const csv = toCSV(models(), { ...workload(), currency: currency() }, benchmark());
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "models-and-benchmarks.csv";
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  function handleTableKeyDown(e: KeyboardEvent) {
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === "INPUT" || target.tagName === "SELECT" || target.tagName === "TEXTAREA")) return;
    const list = models();
    if (!list.length) return;

    if (e.key === "/") {
      e.preventDefault();
      searchEl?.focus();
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      const next = Math.min(list.length - 1, focusedIndex() + 1);
      setFocusedIndex(next);
      setSelectedRef(modelRef(list[next]));
      if (tableWrapEl) {
        const y = next * ROW_HEIGHT;
        if (y + ROW_HEIGHT > tableWrapEl.scrollTop + tableWrapEl.clientHeight) {
          tableWrapEl.scrollTop = y + ROW_HEIGHT - tableWrapEl.clientHeight;
        }
      }
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      const prev = Math.max(0, focusedIndex() - 1);
      setFocusedIndex(prev);
      setSelectedRef(modelRef(list[prev]));
      if (tableWrapEl && prev * ROW_HEIGHT < tableWrapEl.scrollTop) {
        tableWrapEl.scrollTop = prev * ROW_HEIGHT;
      }
      return;
    }
    const activeRow = list[focusedIndex()];
    if (!activeRow) return;
    if (e.key === "Enter" && e.shiftKey) {
      e.preventDefault();
      void selectModelInComposer({
        ctx: props.ctx,
        session: props.session,
        screen: props.screen,
        model: activeRow,
        onSelected: props.onUsed,
      });
    } else if (e.key === "Enter") {
      e.preventDefault();
      setSelectedRef(modelRef(activeRow));
    } else if (e.key === "f") {
      e.preventDefault();
      props.store.toggleFavorite(modelRef(activeRow));
    } else if (e.key === "c") {
      e.preventDefault();
      props.store.toggleCompare(modelRef(activeRow));
    } else if (e.key === "v") {
      e.preventDefault();
      void props.store.verifyModel(activeRow, "manual").catch(() => {});
    }
  }

  const activeComposerModel = () => props.screen.composer.model();
  const mismatchCount = () =>
    Object.values(props.store.verifications).filter((r) => r.mismatch === "mismatch").length;

  return (
    <div class="ms-models-layout" onKeyDown={handleTableKeyDown}>
      {/* Left Filter Rail */}
      <aside class="ms-filter-rail" data-collapsed={!railOpen()} aria-label="Model filters">
        <div class="ms-filter-group">
          <div class="ms-filter-heading">
            <span>Quick Views</span>
            <button type="button" class="ms-btn ms-btn-ghost ms-btn-sm" onClick={() => props.store.resetFilters()}>
              Reset
            </button>
          </div>
          <div class="ms-chip-wrap">
            <button
              type="button"
              class="ms-chip-btn"
              aria-pressed={!filters().freeOnly && !filters().verification && !filters().matched && !filters().minContext}
              onClick={() => applyPreset("all")}
            >
              All
            </button>
            <button
              type="button"
              class="ms-chip-btn"
              aria-pressed={Boolean(filters().freeOnly)}
              onClick={() => applyPreset("free")}
            >
              Free
            </button>
            <button
              type="button"
              class="ms-chip-btn"
              aria-pressed={filters().verification === "verified"}
              onClick={() => applyPreset("verified")}
            >
              ✓ Verified
            </button>
            <button
              type="button"
              class="ms-chip-btn"
              aria-pressed={filters().verification === "mismatch"}
              onClick={() => applyPreset("mismatch")}
            >
              ⚠ Suspect{mismatchCount() ? ` (${mismatchCount()})` : ""}
            </button>
            <button
              type="button"
              class="ms-chip-btn"
              aria-pressed={filters().sort === "score" && filters().matched === "yes"}
              onClick={() => applyPreset("intel")}
            >
              Top AA
            </button>
            <button
              type="button"
              class="ms-chip-btn"
              aria-pressed={filters().sort === "speed" && filters().matched === "yes"}
              onClick={() => applyPreset("fast")}
            >
              Fastest
            </button>
            <button
              type="button"
              class="ms-chip-btn"
              aria-pressed={Number(filters().minContext) >= 128000}
              onClick={() => applyPreset("context")}
            >
              128k+
            </button>
          </div>
        </div>

        <div class="ms-filter-group">
          <div class="ms-filter-heading">Scope &amp; Verification</div>
          <label class="ms-field-label">
            <span>Provider</span>
            <select
              class="ms-select"
              aria-label="Provider filter"
              value={filters().provider ?? ""}
              onChange={(e) => patchFilter({ provider: e.currentTarget.value })}
            >
              <option value="">All providers ({providerOptions().length})</option>
              <For each={providerOptions()}>
                {(p) => (
                  <option value={p.id}>
                    {p.name} ({p.count})
                  </option>
                )}
              </For>
            </select>
          </label>
          <label class="ms-field-label">
            <span>Verification status</span>
            <select
              class="ms-select"
              aria-label="Verification status filter"
              value={filters().verification ?? ""}
              onChange={(e) => patchFilter({ verification: e.currentTarget.value as ExplorerFilters["verification"] })}
            >
              <option value="">All models</option>
              <option value="verified">✓ Verified match</option>
              <option value="mismatch">⚠ Suspected mismatch</option>
              <option value="unverified">Unchecked</option>
              <option value="not_model">✗ No reference match</option>
              <option value="failed">Check failed</option>
            </select>
          </label>
          <div class="ms-chip-wrap">
            <button
              type="button"
              class="ms-chip-btn"
              aria-pressed={Boolean(filters().favorites)}
              onClick={() => patchFilter({ favorites: !filters().favorites })}
            >
              ★ Favorites ({props.store.favorites().length})
            </button>
            <button
              type="button"
              class="ms-chip-btn"
              aria-pressed={Boolean(filters().freeOnly)}
              onClick={() => patchFilter({ freeOnly: !filters().freeOnly })}
            >
              Free tier
            </button>
            <button
              type="button"
              class="ms-chip-btn"
              aria-pressed={Boolean(filters().apiPrices)}
              onClick={() => patchFilter({ apiPrices: !filters().apiPrices })}
            >
              API priced
            </button>
          </div>
        </div>

        <div class="ms-filter-group">
          <div class="ms-filter-heading">Capabilities</div>
          <div class="ms-chip-wrap">
            {(
              [
                ["tools", "Tools"],
                ["image", "Vision"],
                ["reasoning", "Reasoning"],
                ["open", "Open weights"],
              ] as const
            ).map(([key, label]) => (
              <button
                type="button"
                class="ms-chip-btn"
                aria-pressed={Boolean(filters()[key])}
                onClick={() => patchFilter({ [key]: !filters()[key] })}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div class="ms-filter-group">
          <div class="ms-filter-heading">Price &amp; Context</div>
          <div class="ms-field-row">
            <label class="ms-field-label">
              <span>Max in $/1M</span>
              <input
                type="number"
                min="0"
                step="any"
                class="ms-input"
                placeholder="Any"
                value={filters().maxInput ?? ""}
                onInput={(e) => patchFilter({ maxInput: e.currentTarget.value })}
              />
            </label>
            <label class="ms-field-label">
              <span>Max out $/1M</span>
              <input
                type="number"
                min="0"
                step="any"
                class="ms-input"
                placeholder="Any"
                value={filters().maxOutput ?? ""}
                onInput={(e) => patchFilter({ maxOutput: e.currentTarget.value })}
              />
            </label>
          </div>
          <div class="ms-field-row">
            <label class="ms-field-label">
              <span>Min context</span>
              <input
                type="number"
                min="0"
                step="1000"
                class="ms-input"
                placeholder="e.g. 128000"
                value={filters().minContext ?? ""}
                onInput={(e) => patchFilter({ minContext: e.currentTarget.value })}
              />
            </label>
            <label class="ms-field-label">
              <span>Currency</span>
              <select
                class="ms-select"
                aria-label="Currency"
                value={currency()}
                onChange={(e) => patchFilter({ currency: e.currentTarget.value })}
              >
                <For each={currencyOptions()}>{(c) => <option value={c}>{c}</option>}</For>
              </select>
            </label>
          </div>
        </div>

        <div class="ms-filter-group">
          <div class="ms-filter-heading">Artificial Analysis</div>
          <label class="ms-field-label">
            <span>Benchmark</span>
            <select
              class="ms-select"
              aria-label="AA benchmark"
              value={benchmark()}
              onChange={(e) => patchFilter({ benchmark: e.currentTarget.value })}
            >
              <For each={benchmarkOptions()}>{(b) => <option value={b.id}>{b.label}</option>}</For>
            </select>
          </label>
          <div class="ms-field-row">
            <label class="ms-field-label">
              <span>Version</span>
              <select
                class="ms-select"
                aria-label="AA index version"
                value={filters().version ?? ""}
                onChange={(e) => patchFilter({ version: e.currentTarget.value })}
              >
                <option value="">All</option>
                <For each={versionOptions()}>{(v) => <option value={v}>v{v}</option>}</For>
              </select>
            </label>
            <label class="ms-field-label">
              <span>Coverage</span>
              <select
                class="ms-select"
                aria-label="AA coverage"
                value={filters().matched ?? ""}
                onChange={(e) => patchFilter({ matched: e.currentTarget.value as ExplorerFilters["matched"] })}
              >
                <option value="">All</option>
                <option value="yes">Matched</option>
                <option value="no">Unmatched</option>
              </select>
            </label>
          </div>
          <div class="ms-field-row">
            <label class="ms-field-label">
              <span>Min score</span>
              <input
                type="number"
                step="any"
                class="ms-input"
                placeholder="Any"
                value={filters().minScore ?? ""}
                onInput={(e) => patchFilter({ minScore: e.currentTarget.value })}
              />
            </label>
            <label class="ms-field-label">
              <span>Min tok/s</span>
              <input
                type="number"
                min="0"
                step="any"
                class="ms-input"
                placeholder="Any"
                value={filters().minSpeed ?? ""}
                onInput={(e) => patchFilter({ minSpeed: e.currentTarget.value })}
              />
            </label>
          </div>
        </div>

        <details>
          <summary style={{ cursor: "pointer", "font-size": "11.5px", "font-weight": 600, color: "var(--ms-muted)" }}>
            Workload Cost Estimator
          </summary>
          <div style={{ display: "flex", "flex-direction": "column", gap: "8px", "margin-top": "8px" }}>
            <div class="ms-field-row">
              <label class="ms-field-label">
                <span>Input tok</span>
                <input
                  type="number"
                  min="0"
                  class="ms-input"
                  value={workload().input ?? 1000}
                  onInput={(e) =>
                    props.store.setWorkload((w) => ({ ...w, input: e.currentTarget.value === "" ? 0 : Number(e.currentTarget.value) }))
                  }
                />
              </label>
              <label class="ms-field-label">
                <span>Output tok</span>
                <input
                  type="number"
                  min="0"
                  class="ms-input"
                  value={workload().output ?? 500}
                  onInput={(e) =>
                    props.store.setWorkload((w) => ({ ...w, output: e.currentTarget.value === "" ? 0 : Number(e.currentTarget.value) }))
                  }
                />
              </label>
            </div>
            <label class="ms-field-label">
              <span>Tasks count</span>
              <input
                type="number"
                min="1"
                class="ms-input"
                value={workload().tasks ?? 1}
                onInput={(e) =>
                  props.store.setWorkload((w) => ({ ...w, tasks: e.currentTarget.value === "" ? 1 : Number(e.currentTarget.value) }))
                }
              />
            </label>
          </div>
        </details>
      </aside>

      {/* Center Results Table */}
      <div class="ms-results-col">
        <div class="ms-toolbar">
          <button
            type="button"
            class="ms-btn ms-btn-sm"
            aria-pressed={railOpen()}
            onClick={() => setRailOpen((v) => !v)}
          >
            {railOpen() ? "Hide filters" : "Show filters"}
          </button>

          <div class="ms-search-wrap">
            <input
              ref={searchEl}
              type="search"
              class="ms-input"
              aria-label="Search models and providers"
              placeholder="Search model, provider, ID or creator… (/)"
              value={filters().query ?? ""}
              onInput={(e) => patchFilter({ query: e.currentTarget.value })}
            />
            <Show when={filters().query}>
              <button
                type="button"
                class="ms-search-clear"
                aria-label="Clear search"
                onClick={() => patchFilter({ query: "" })}
              >
                ✕
              </button>
            </Show>
          </div>

          <select
            class="ms-select"
            aria-label="Sort models"
            value={filters().sort ?? "name"}
            onChange={(e) => patchFilter({ sort: e.currentTarget.value, sortDirection: undefined })}
          >
            <option value="name">Sort: Name</option>
            <option value="provider">Sort: Provider</option>
            <option value="input">Sort: Input price ↑</option>
            <option value="output">Sort: Output price ↑</option>
            <option value="context">Sort: Context ↓</option>
            <option value="score">Sort: AA Score ↓</option>
            <option value="speed">Sort: AA Speed ↓</option>
            <option value="latency">Sort: AA Latency ↑</option>
            <option value="taskCost">Sort: Est. task cost ↑</option>
            <option value="costPerPoint">Sort: Cost / Index pt ↑</option>
          </select>

          <button type="button" class="ms-btn ms-btn-sm" onClick={exportCSV}>
            Export CSV
          </button>
        </div>

        <div class="ms-status-strip">
          <span>
            Showing <strong>{models().length.toLocaleString()}</strong> of{" "}
            {(props.store.catalog()?.models.length ?? 0).toLocaleString()} models ·{" "}
            {props.store.rankedModels().filter((m) => m.analysis).length.toLocaleString()} AA matched
          </span>
          <span>{props.store.catalogStatus()}</span>
          <span role="status" class="ms-sr-only">
            {sortStatusText()}
          </span>
        </div>

        <div
          ref={tableWrapEl}
          class="ms-table-wrap"
          tabindex="0"
          role="region"
          aria-labelledby="ms-models-caption"
          onScroll={(e) => {
            setScrollTop(e.currentTarget.scrollTop);
            setViewportHeight(e.currentTarget.clientHeight || 560);
          }}
        >
          <table class="ms-table" aria-rowcount={models().length}>
            <caption id="ms-models-caption" class="ms-sr-only">
              Models catalog with pricing, context limits, Artificial Analysis benchmarks, and Dubias verification
            </caption>
            <thead>
              <tr>
                <th scope="col" aria-sort={ariaSortFor("name")}>
                  <button
                    type="button"
                    class="ms-sort-btn"
                    aria-description="Sortable"
                    onClick={() => toggleSort("name", false)}
                  >
                    <span>Model</span>
                    <svg class="ms-sort-icon" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                      <path fill="currentColor" d="M6 3L2.5 7.5h7L6 3z" />
                    </svg>
                  </button>
                </th>
                <th scope="col" data-num="true" aria-sort={ariaSortFor("input")} style={{ width: "74px" }}>
                  <button
                    type="button"
                    class="ms-sort-btn"
                    aria-description="Sortable"
                    onClick={() => toggleSort("input", false)}
                  >
                    <span>Input</span>
                    <svg class="ms-sort-icon" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                      <path fill="currentColor" d="M6 3L2.5 7.5h7L6 3z" />
                    </svg>
                  </button>
                </th>
                <th scope="col" data-num="true" aria-sort={ariaSortFor("output")} style={{ width: "74px" }}>
                  <button
                    type="button"
                    class="ms-sort-btn"
                    aria-description="Sortable"
                    onClick={() => toggleSort("output", false)}
                  >
                    <span>Output</span>
                    <svg class="ms-sort-icon" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                      <path fill="currentColor" d="M6 3L2.5 7.5h7L6 3z" />
                    </svg>
                  </button>
                </th>
                <th scope="col" data-num="true" aria-sort={ariaSortFor("context")} class="ms-col-hide-sm" style={{ width: "72px" }}>
                  <button
                    type="button"
                    class="ms-sort-btn"
                    aria-description="Sortable"
                    onClick={() => toggleSort("context", true)}
                  >
                    <span>Context</span>
                    <svg class="ms-sort-icon" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                      <path fill="currentColor" d="M6 3L2.5 7.5h7L6 3z" />
                    </svg>
                  </button>
                </th>
                <th scope="col" aria-sort={ariaSortFor("score")} class="ms-col-hide-sm" style={{ width: "110px" }}>
                  <button
                    type="button"
                    class="ms-sort-btn"
                    aria-description="Sortable"
                    onClick={() => toggleSort("score", true)}
                  >
                    <span>Intelligence</span>
                    <svg class="ms-sort-icon" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                      <path fill="currentColor" d="M6 3L2.5 7.5h7L6 3z" />
                    </svg>
                  </button>
                </th>
                <th scope="col" style={{ width: "124px", "text-align": "right" }}>
                  Actions
                </th>
              </tr>
            </thead>
            <tbody>
              <Show
                when={models().length > 0}
                fallback={
                  <tr>
                    <td colSpan={6} style={{ padding: "36px 16px", "text-align": "center", color: "var(--ms-muted)" }}>
                      {props.store.catalogLoading() ? "Loading models…" : "No models match the active filters."}
                    </td>
                  </tr>
                }
              >
                <Show when={visibleSlice().topPad > 0}>
                  <tr aria-hidden="true" style={{ height: `${visibleSlice().topPad}px` }}>
                    <td colSpan={6} style={{ padding: 0, border: "none" }} />
                  </tr>
                </Show>

                <For each={visibleSlice().items}>
                  {(model, localIdx) => {
                    const rowRef = modelRef(model);
                    const rowIndex = () => visibleSlice().start + localIdx();
                    const isSelected = () => selectedRef() === rowRef;
                    const isActive = () =>
                      activeComposerModel()?.providerID === model.providerID &&
                      activeComposerModel()?.modelID === model.id;
                    const isFav = () => props.store.favorites().includes(rowRef);
                    const isCmp = () => props.store.compared().includes(rowRef);
                    const verification = () => props.store.verifications[rowRef];
                    const checkProg = () => props.store.activeChecks[rowRef];
                    const caps = capabilities(model);
                    const aaScore = metrics(model).score;
                    const initials = model.provider
                      .split(/\s+/)
                      .filter(Boolean)
                      .slice(0, 2)
                      .map((w) => w[0])
                      .join("")
                      .toUpperCase() || "?";

                    return (
                      <tr
                        class="ms-row"
                        aria-rowindex={rowIndex() + 1}
                        data-selected={isSelected()}
                        data-active-model={isActive()}
                        onClick={() => {
                          setFocusedIndex(rowIndex());
                          setSelectedRef(rowRef);
                        }}
                      >
                        <td>
                          <div class="ms-model-cell">
                            <span class="ms-avatar" aria-hidden="true">
                              {initials}
                            </span>
                            <div class="ms-model-meta">
                              <div class="ms-model-line1">
                                <span class="ms-model-name" title={`${model.name} · ${model.provider}`}>
                                  {model.name}
                                </span>
                                <Show when={isConfirmedFreeModel(model, false)}>
                                  <span class="ms-badge ms-badge-success">Free</span>
                                </Show>
                                <VerificationBadge record={verification()} progress={checkProg()} compact />
                              </div>
                              <div class="ms-model-line2">
                                <span class="ms-model-slug" title={`${model.providerID}/${model.id}`}>
                                  {model.providerID}/{model.id}
                                </span>
                                <span class="ms-cap-dots">
                                  <Show when={caps.tools}>
                                    <span class="ms-cap-tag">Tools</span>
                                  </Show>
                                  <Show when={caps.image}>
                                    <span class="ms-cap-tag">Vision</span>
                                  </Show>
                                  <Show when={caps.reasoning}>
                                    <span class="ms-cap-tag">Reason</span>
                                  </Show>
                                </span>
                              </div>
                            </div>
                          </div>
                        </td>
                        <td data-num="true">{formatPrice(model.price.input, model.price.currency)}</td>
                        <td data-num="true">{formatPrice(model.price.output, model.price.currency)}</td>
                        <td data-num="true" class="ms-col-hide-sm" title={model.limit.context != null ? `${formatCount(model.limit.context)} tokens` : undefined}>
                          {formatCompactContext(model.limit.context)}
                        </td>
                        <td class="ms-col-hide-sm">
                          <Show
                            when={model.analysis}
                            fallback={<span style={{ color: "var(--ms-faint)" }}>—</span>}
                          >
                            <div style={{ display: "flex", "align-items": "center", gap: "6px" }}>
                              <span style={{ "font-weight": 600 }}>
                                {aaScore == null ? "—" : formatCount(aaScore)}
                              </span>
                              <Show when={model.analysis?.speed != null}>
                                <span style={{ "font-size": "11px", color: "var(--ms-muted)" }}>
                                  {formatCount(model.analysis!.speed)} t/s
                                </span>
                              </Show>
                            </div>
                          </Show>
                        </td>
                        <td style={{ "text-align": "right" }} onClick={(e) => e.stopPropagation()}>
                          <div class="ms-row-actions">
                            <button
                              type="button"
                              class="ms-btn ms-btn-ghost ms-btn-sm"
                              title={isFav() ? "Remove favorite" : "Favorite model"}
                              aria-label={isFav() ? `Unfavorite ${model.name}` : `Favorite ${model.name}`}
                              aria-pressed={isFav()}
                              onClick={() => props.store.toggleFavorite(rowRef)}
                            >
                              {isFav() ? "★" : "☆"}
                            </button>
                            <button
                              type="button"
                              class="ms-btn ms-btn-ghost ms-btn-sm"
                              title={isCmp() ? "Remove from comparison" : "Add to comparison"}
                              aria-label={isCmp() ? `Remove ${model.name} from compare` : `Compare ${model.name}`}
                              aria-pressed={isCmp()}
                              onClick={() => {
                                const res = props.store.toggleCompare(rowRef);
                                if (!res.ok) {
                                  props.ctx.toast.show({ variant: "error", title: "Compare full", description: res.reason });
                                }
                              }}
                            >
                              {isCmp() ? "✓" : "⇄"}
                            </button>
                            <button
                              type="button"
                              class="ms-btn ms-btn-sm ms-btn-primary"
                              onClick={() =>
                                void selectModelInComposer({
                                  ctx: props.ctx,
                                  session: props.session,
                                  screen: props.screen,
                                  model,
                                  onSelected: props.onUsed,
                                })
                              }
                            >
                              Use
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  }}
                </For>

                <Show when={visibleSlice().bottomPad > 0}>
                  <tr aria-hidden="true" style={{ height: `${visibleSlice().bottomPad}px` }}>
                    <td colSpan={6} style={{ padding: 0, border: "none" }} />
                  </tr>
                </Show>
              </Show>
            </tbody>
          </table>
        </div>

        {/* Sticky Compare Tray */}
        <Show when={comparedModels().length > 0}>
          <div class="ms-compare-tray">
            <div class="ms-compare-chips">
              <span style={{ "font-size": "12px", "font-weight": 600 }}>
                Compare ({comparedModels().length}/4):
              </span>
              <For each={comparedModels()}>
                {(m) => (
                  <span class="ms-badge">
                    {m.name}
                    <button
                      type="button"
                      style={{ border: "none", background: "transparent", color: "inherit", cursor: "pointer", padding: "0 2px" }}
                      aria-label={`Remove ${m.name}`}
                      onClick={() => props.store.toggleCompare(modelRef(m))}
                    >
                      ✕
                    </button>
                  </span>
                )}
              </For>
            </div>
            <div style={{ display: "flex", gap: "8px" }}>
              <button type="button" class="ms-btn ms-btn-sm" onClick={() => props.store.clearCompare()}>
                Clear
              </button>
              <button type="button" class="ms-btn ms-btn-sm ms-btn-primary" onClick={() => setCompareOpen(true)}>
                Compare ({comparedModels().length})
              </button>
            </div>
          </div>
        </Show>
      </div>

      {/* Right Slide-over Model Inspector */}
      <Show when={selectedModel()}>
        {(model) => (
          <ModelInspector
            ctx={props.ctx}
            session={props.session}
            screen={props.screen}
            store={props.store}
            model={model()}
            onClose={() => setSelectedRef(null)}
            onUsed={props.onUsed}
          />
        )}
      </Show>

      {/* Compare Modal Overlay */}
      <Show when={compareOpen()}>
        <CompareModal
          store={props.store}
          models={comparedModels()}
          onClose={() => setCompareOpen(false)}
        />
      </Show>
    </div>
  );
}
