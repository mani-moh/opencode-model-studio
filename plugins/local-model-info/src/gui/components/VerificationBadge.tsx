import { Show } from "solid-js";
import type { CcfpResult, CheckProgress, StyleClassificationResult, VerificationRecord } from "../../shared/types.js";
import { shortFailureReason } from "../services/detector.js";

export function CcfpBadge(props: {
  readonly ccfp?: CcfpResult;
  readonly compact?: boolean;
}) {
  return (
    <Show when={props.ccfp}>
      {(c) => {
        const res = c();
        const capPct = res.capabilityScore != null ? Math.round(res.capabilityScore * 100) : null;
        const cut = res.estimatedCutoff ? ` · ≥${res.estimatedCutoff}` : "";
        const tip = [
          `CCFingerprint v${res.datasetVersion} (${res.datasetUpdated})`,
          capPct != null ? `Capability: ${capPct}% (${res.capabilityPassed}/${res.capabilityTotal})` : null,
          res.estimatedCutoff ? `Cutoff: ≥ ${res.estimatedCutoff}` : null,
          res.declaredIdentity ? `Declared: ${res.declaredIdentity}` : null,
          res.reasons.length ? res.reasons.join(" · ") : null,
          res.errorMessage ? `Error: ${res.errorMessage}` : null,
        ]
          .filter(Boolean)
          .join(" | ");

        if (res.decision === "match") {
          return (
            <span class="ms-badge ms-badge-success" title={tip}>
              {props.compact
                ? `✓ ${capPct != null ? `${capPct}%` : "OK"}${cut}`
                : `✓ Cap ${capPct ?? "—"}%${cut}`}
            </span>
          );
        }
        if (res.decision === "mismatch") {
          return (
            <span class="ms-badge ms-badge-danger" title={tip}>
              {props.compact
                ? `⚠ ${res.declaredIdentity || "Mismatch"}`
                : `⚠ Suspect: ${res.declaredIdentity || res.reasons[0] || "Mismatch"}`}
            </span>
          );
        }
        if (res.decision === "degraded") {
          return (
            <span class="ms-badge ms-badge-warn" title={tip}>
              {props.compact ? `~ Degraded ${capPct ?? 0}%` : `~ Degraded (${capPct ?? 0}% cap)`}
            </span>
          );
        }
        return (
          <span class="ms-badge ms-badge-danger" title={tip}>
            {`Failed: ${shortFailureReason(res.errorMessage)}`}
          </span>
        );
      }}
    </Show>
  );
}

export function StyleBadge(props: {
  readonly style?: StyleClassificationResult;
  readonly compact?: boolean;
}) {
  return (
    <Show when={props.style}>
      {(s) => {
        const res = s();
        const simPct = res.topSimilarity != null ? Math.round(res.topSimilarity * 100) : null;
        const name = res.topDisplayName || res.topModel;
        if (res.decision === "match" && name) {
          return (
            <span
              class="ms-badge ms-badge-success"
              title={`Style classifier match: ${name} (${simPct ?? 0}% cosine similarity, ${res.probesAnswered}/${res.probesTotal} probes)`}
            >
              {props.compact ? `✓ ${name} ${simPct ?? 0}%` : `✓ ${name} · ${simPct ?? 0}%`}
            </span>
          );
        }
        if (res.decision === "mismatch" && name) {
          return (
            <span
              class="ms-badge ms-badge-danger"
              title={`Style mismatch: closest to ${name} (${simPct ?? 0}% sim${res.claimedSimilarity != null ? `, claimed ${Math.round(res.claimedSimilarity * 100)}%` : ""})`}
            >
              {props.compact ? `⚠ ${name} ${simPct ?? 0}%` : `⚠ Suspect: ${name} (${simPct ?? 0}%)`}
            </span>
          );
        }
        if (res.decision === "low_confidence" && name) {
          return (
            <span
              class="ms-badge ms-badge-warn"
              title={`Style low confidence: ${name} (${simPct ?? 0}% sim)`}
            >
              {props.compact ? `~ ${name} ${simPct ?? 0}%` : `~ ${name} · ${simPct ?? 0}%`}
            </span>
          );
        }
        if (res.decision === "unknown_model") {
          return (
            <span
              class="ms-badge"
              title={`Not in style reference bank${name ? ` (closest: ${name} ${simPct ?? 0}%)` : ""}. Save as reference to enroll this model.`}
            >
              {props.compact ? "? Unenrolled" : `? New / Unenrolled${simPct != null ? ` (${simPct}%)` : ""}`}
            </span>
          );
        }
        return (
          <span class="ms-badge ms-badge-danger" title={res.errorMessage || "Style check failed"}>
            {`Style failed: ${shortFailureReason(res.errorMessage)}`}
          </span>
        );
      }}
    </Show>
  );
}

export function VerificationBadge(props: {
  readonly record?: VerificationRecord;
  readonly progress?: CheckProgress;
  readonly compact?: boolean;
}) {
  return (
    <Show when={props.progress || props.record}>
      {(() => {
        const prog = props.progress;
        if (prog) {
          const prefix =
            prog.method === "ccfp"
              ? "CCFP "
              : prog.method === "style"
                ? "Style "
                : prog.method === "both"
                  ? "Check "
                  : "";
          const text =
            prog.stage === "detector"
              ? "Detector…"
              : prog.stage === "sampling"
                ? `${prefix}${prog.samplesDone}/${prog.samplesTotal}…`
                : `${prefix}Scoring…`;
          return (
            <span class="ms-badge ms-badge-info" title="Model identity verification in progress">
              {text}
            </span>
          );
        }
        const rec = props.record!;
        const when = rec.checkedAt ? new Date(rec.checkedAt).toLocaleString() : "unknown";
        if (rec.label && rec.probability != null && Number.isFinite(rec.probability)) {
          const pct = Math.round(rec.probability * 100);
          if (rec.mismatch === "mismatch") {
            return (
              <span
                class="ms-badge ms-badge-danger"
                title={`Advertised identity differs from Dubias match: ${rec.label} (${pct}%) · checked ${when} · closed-set estimate`}
              >
                {props.compact ? `⚠ ${rec.label} ${pct}%` : `⚠ Suspect: ${rec.label} (${pct}%)`}
              </span>
            );
          }
          const cls = rec.mismatch === "low_confidence" ? "ms-badge ms-badge-warn" : "ms-badge ms-badge-success";
          return (
            <span
              class={cls}
              title={`Dubias match: ${rec.label} (${pct}%) · checked ${when} · closed-set estimate, not proof of identity`}
            >
              {props.compact ? `✓ ${rec.label} ${pct}%` : `✓ ${rec.label} · ${pct}%`}
            </span>
          );
        }
        if (rec.decision === "partial" && rec.label) {
          return (
            <span class="ms-badge ms-badge-warn" title={`Partial Dubias match (1-2/3 valid samples): ${rec.label} · ${when}`}>
              {props.compact ? `~ ${rec.label}` : `~ Partial: ${rec.label}`}
            </span>
          );
        }
        if (rec.decision === "unscorable") {
          return (
            <span class="ms-badge ms-badge-warn" title={`Dubias unscorable (too few valid numbers returned) · ${when}`}>
              Unscorable
            </span>
          );
        }
        if (rec.decision === "not_model") {
          return (
            <span class="ms-badge ms-badge-warn" title={`No reference match · checked ${when}`}>
              ✗ No match
            </span>
          );
        }
        if (rec.decision === "failed") {
          return (
            <span
              class="ms-badge ms-badge-danger"
              title={`${rec.errorMessage || `Check failed at ${rec.errorStage ?? "model"} stage`} (${rec.attempts} attempt(s)) · ${when}`}
            >
              {`Failed: ${shortFailureReason(rec.errorMessage, rec.errorStage)}`}
            </span>
          );
        }
        if (rec.ccfp) {
          return <CcfpBadge ccfp={rec.ccfp} compact={props.compact} />;
        }
        if (rec.style) {
          return <StyleBadge style={rec.style} compact={props.compact} />;
        }
        return null;
      })()}
    </Show>
  );
}
