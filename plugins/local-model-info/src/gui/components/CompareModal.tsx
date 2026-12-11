import { For, Show } from "solid-js";
import { DEFAULT_BENCHMARK, metrics, modelRef, toCSV } from "../../shared/explorer.js";
import type { EnrichedModel } from "../../shared/types.js";
import { formatCount, formatPrice, type StudioClientState } from "../services/studioStore.js";
import { VerificationBadge } from "./VerificationBadge.js";

export function CompareModal(props: {
  readonly store: StudioClientState;
  readonly models: readonly EnrichedModel[];
  readonly onClose: () => void;
}) {
  const filters = () => props.store.filters();
  const workload = () => props.store.workload();
  const currency = () => filters().currency || "USD";
  const benchmark = () => filters().benchmark || DEFAULT_BENCHMARK;

  const bestInput = () => {
    const nums = props.models.map((m) => (m.price.currency === currency() ? m.price.input : null)).filter((v): v is number => v != null);
    return nums.length ? Math.min(...nums) : null;
  };
  const bestOutput = () => {
    const nums = props.models.map((m) => (m.price.currency === currency() ? m.price.output : null)).filter((v): v is number => v != null);
    return nums.length ? Math.min(...nums) : null;
  };
  const bestContext = () => {
    const nums = props.models.map((m) => m.limit.context).filter((v): v is number => v != null);
    return nums.length ? Math.max(...nums) : null;
  };
  const bestIntel = () => {
    const nums = props.models.map((m) => metrics(m).score).filter((v): v is number => v != null);
    return nums.length ? Math.max(...nums) : null;
  };
  const bestSpeed = () => {
    const nums = props.models.map((m) => m.analysis?.speed).filter((v): v is number => v != null);
    return nums.length ? Math.max(...nums) : null;
  };

  function exportComparison() {
    const csv = toCSV(props.models, { ...workload(), currency: currency() }, benchmark());
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "model-comparison.csv";
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  const rows: ReadonlyArray<{
    readonly label: string;
    readonly render: (m: EnrichedModel) => any;
  }> = [
    { label: "Provider", render: (m) => m.provider },
    {
      label: "Verification",
      render: (m) => <VerificationBadge record={props.store.verifications[modelRef(m)]} compact />,
    },
    {
      label: "Input / 1M",
      render: (m) => (
        <span style={{ color: m.price.input != null && m.price.input === bestInput() ? "var(--ms-success-fg)" : undefined, "font-weight": m.price.input != null && m.price.input === bestInput() ? 600 : undefined }}>
          {formatPrice(m.price.input, m.price.currency)}
        </span>
      ),
    },
    {
      label: "Output / 1M",
      render: (m) => (
        <span style={{ color: m.price.output != null && m.price.output === bestOutput() ? "var(--ms-success-fg)" : undefined, "font-weight": m.price.output != null && m.price.output === bestOutput() ? 600 : undefined }}>
          {formatPrice(m.price.output, m.price.currency)}
        </span>
      ),
    },
    {
      label: "Context window",
      render: (m) => (
        <span style={{ color: m.limit.context != null && m.limit.context === bestContext() ? "var(--ms-success-fg)" : undefined, "font-weight": m.limit.context != null && m.limit.context === bestContext() ? 600 : undefined }}>
          {formatCount(m.limit.context)}
        </span>
      ),
    },
    {
      label: "AA Intelligence Index",
      render: (m) => {
        const s = metrics(m).score;
        return (
          <span style={{ color: s != null && s === bestIntel() ? "var(--ms-success-fg)" : undefined, "font-weight": s != null && s === bestIntel() ? 600 : undefined }}>
            {formatCount(s)}
          </span>
        );
      },
    },
    {
      label: "Selected AA Score",
      render: (m) => formatCount(metrics(m, { ...workload(), currency: currency() }, benchmark()).score),
    },
    {
      label: "Reference Speed",
      render: (m) => (
        <span style={{ color: m.analysis?.speed != null && m.analysis.speed === bestSpeed() ? "var(--ms-success-fg)" : undefined }}>
          {m.analysis?.speed != null ? `${formatCount(m.analysis.speed)} tok/s` : "—"}
        </span>
      ),
    },
    {
      label: "Reference TTFT",
      render: (m) => (m.analysis?.latency != null ? `${formatCount(m.analysis.latency)}s` : "—"),
    },
    {
      label: "Est. task cost",
      render: (m) => formatPrice(metrics(m, { ...workload(), currency: currency() }, benchmark()).taskCost, currency()),
    },
    {
      label: "Est. total cost",
      render: (m) => formatPrice(metrics(m, { ...workload(), currency: currency() }, benchmark()).totalCost, currency()),
    },
    {
      label: "Cost / Index point",
      render: (m) => formatPrice(metrics(m, { ...workload(), currency: currency() }, benchmark()).costPerPoint, currency()),
    },
  ];

  return (
    <div class="ms-submodal-backdrop" onClick={(e) => e.target === e.currentTarget && props.onClose()}>
      <div class="ms-submodal" role="region" aria-label="Model comparison">
        <div class="ms-header">
          <div style={{ "font-weight": 600 }}>Compare Models ({props.models.length}/4)</div>
          <div style={{ display: "flex", gap: "8px" }}>
            <button type="button" class="ms-btn ms-btn-sm" onClick={exportComparison}>
              Export CSV
            </button>
            <button
              type="button"
              class="ms-btn ms-btn-sm"
              onClick={() => {
                props.store.clearCompare();
                props.onClose();
              }}
            >
              Clear all
            </button>
            <button type="button" class="ms-btn ms-btn-sm ms-btn-primary" onClick={props.onClose}>
              Done
            </button>
          </div>
        </div>
        <div class="ms-table-wrap" style={{ padding: "12px" }}>
          <table class="ms-table">
            <thead>
              <tr>
                <th style={{ width: "180px" }}>Metric</th>
                <For each={props.models}>
                  {(m) => (
                    <th>
                      <div style={{ display: "flex", "justify-content": "space-between", "align-items": "center", gap: "6px" }}>
                        <span style={{ overflow: "hidden", "text-overflow": "ellipsis" }}>{m.name}</span>
                        <button
                          type="button"
                          class="ms-btn ms-btn-ghost ms-btn-sm"
                          aria-label={`Remove ${m.name} from comparison`}
                          onClick={() => props.store.toggleCompare(modelRef(m))}
                        >
                          ✕
                        </button>
                      </div>
                    </th>
                  )}
                </For>
              </tr>
            </thead>
            <tbody>
              <Show when={props.models.length > 0}>
                <For each={rows}>
                  {(row) => (
                    <tr>
                      <th scope="row" style={{ "font-weight": 500, color: "var(--ms-muted)" }}>
                        {row.label}
                      </th>
                      <For each={props.models}>
                        {(m) => <td style={{ padding: "8px 10px", "border-bottom": "1px solid var(--ms-border)" }}>{row.render(m)}</td>}
                      </For>
                    </tr>
                  )}
                </For>
              </Show>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
