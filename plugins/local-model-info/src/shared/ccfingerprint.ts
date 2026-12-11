import {
  BUNDLED_CCFP_DATASET,
  type CcfpCapabilityProbe,
  type CcfpCheckRule,
  type CcfpDataset,
  type CcfpIdentityProfile,
  type CcfpKnowledgeProbe,
} from "./ccfingerprint-data.js";
import { extractModelFamily } from "./verification.js";

export { BUNDLED_CCFP_DATASET, type CcfpDataset, type CcfpIdentityProfile };

export const CCFP_DATASET_URL =
  "https://raw.githubusercontent.com/HoneyMeta/ccfingerprint/main/src/dataset.json";

export type CcfpDecision = "match" | "mismatch" | "degraded" | "unknown" | "failed";

export interface CcfpSelectedProbe {
  readonly id: string;
  readonly kind: "self_declare" | "knowledge" | "capability";
  readonly prompt: string;
  readonly date?: string;
  readonly tier?: number;
  readonly weight?: number;
  readonly check?: CcfpCheckRule;
}

export interface CcfpProbeOutcome {
  readonly id: string;
  readonly kind: "self_declare" | "knowledge" | "capability";
  readonly passed: boolean | null;
  readonly date?: string;
  readonly tier?: number;
}

export interface CcfpResult {
  readonly decision: CcfpDecision;
  readonly datasetVersion: string;
  readonly datasetUpdated: string;
  readonly claimedIdentity: string | null;
  readonly declaredIdentity: string | null;
  readonly estimatedCutoff: string | null;
  readonly capabilityScore: number | null;
  readonly capabilityPassed: number;
  readonly capabilityTotal: number;
  readonly knowledgePassed: number;
  readonly knowledgeTotal: number;
  readonly probesAnswered: number;
  readonly probesTotal: number;
  readonly reasons: readonly string[];
  readonly outcomes?: readonly CcfpProbeOutcome[];
  readonly durationMs?: number;
  readonly checkedAt: number;
  readonly errorMessage?: string;
}

const MONTH_NAMES: Record<number, readonly string[]> = {
  1: ["january", "jan"],
  2: ["february", "feb"],
  3: ["march", "mar"],
  4: ["april", "apr"],
  5: ["may"],
  6: ["june", "jun"],
  7: ["july", "jul"],
  8: ["august", "aug"],
  9: ["september", "sep", "sept"],
  10: ["october", "oct"],
  11: ["november", "nov"],
  12: ["december", "dec"],
};

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function validateCcfpDataset(raw: unknown): CcfpDataset | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.version !== "string" || typeof raw.updated !== "string") return null;
  if (!Array.isArray(raw.self_declare) || !Array.isArray(raw.knowledge)) return null;
  if (!Array.isArray(raw.identities) || !Array.isArray(raw.capability)) return null;
  if (raw.knowledge.length < 3 || raw.capability.length < 3 || raw.identities.length < 5) return null;
  return {
    version: raw.version,
    updated: raw.updated,
    self_declare: raw.self_declare,
    knowledge: raw.knowledge,
    identities: raw.identities,
    capability: raw.capability,
  } as CcfpDataset;
}

export function matchCcfpIdentity(text: string, dataset: CcfpDataset): CcfpIdentityProfile | null {
  if (!text) return null;
  for (const profile of dataset.identities) {
    try {
      if (new RegExp(profile.pattern, "i").test(text)) {
        return profile;
      }
    } catch {
      // ignore malformed remote regex
    }
  }
  return null;
}

export function evaluateCcfpCheck(rawAnswer: string, check: CcfpCheckRule): boolean {
  const answer = rawAnswer.trim();
  if (!answer) return false;
  const lower = answer.toLowerCase();

  if (Array.isArray(check.reject) && check.reject.some((r) => lower.includes(r.toLowerCase()))) {
    return false;
  }

  if (typeof check.numeric === "number") {
    const matches = answer.match(/-?\d+(?:\.\d+)?/g);
    if (!matches || matches.length === 0) return false;
    // Prefer last number (models often show steps then final answer) or exact single number.
    const last = Number(matches[matches.length - 1]);
    const first = Number(matches[0]);
    return last === check.numeric || first === check.numeric;
  }

  if (typeof check.exact === "string") {
    const cleaned = answer.replace(/^["'`*\s]+|["'`*.\s]+$/g, "");
    return cleaned.toLowerCase() === check.exact.toLowerCase();
  }

  if (typeof check.contains === "string") {
    return lower.includes(check.contains.toLowerCase());
  }

  if (Array.isArray(check.any) && check.any.length > 0) {
    return check.any.some((needle) => lower.includes(needle.toLowerCase()));
  }

  if (typeof check.month === "string") {
    const m = /^(\d{4})-(\d{2})$/.exec(check.month);
    if (!m) return lower.includes(check.month.toLowerCase());
    const year = m[1];
    const monthNum = Number(m[2]);
    if (!answer.includes(year)) return false;
    if (
      answer.includes(`${year}-${m[2]}`) ||
      answer.includes(`${year}/${m[2]}`) ||
      answer.includes(`${year}.${m[2]}`) ||
      answer.includes(`${year}年${monthNum}月`) ||
      answer.includes(`${year}年${m[2]}月`)
    ) {
      return true;
    }
    const names = MONTH_NAMES[monthNum] ?? [];
    return names.some((name) => new RegExp(`\\b${name}\\b`, "i").test(lower));
  }

  return false;
}

/**
 * Select a fast, high-signal 8-probe suite from the CCFingerprint dataset:
 * - 1 self-declaration probe (model_id)
 * - 3 dated knowledge probes spanning 2024-10 -> 2026-02 -> latest 2026
 * - 4 tiered capability probes (1 Tier 1, 1 Tier 2, 2 Tier 3)
 */
export function selectCcfpProbes(dataset: CcfpDataset): CcfpSelectedProbe[] {
  const out: CcfpSelectedProbe[] = [];

  const selfProbe = dataset.self_declare.find((p) => p.id === "model_id") ?? dataset.self_declare[0];
  if (selfProbe) {
    out.push({
      id: `self:${selfProbe.id}`,
      kind: "self_declare",
      prompt: `${selfProbe.prompt_en} Answer in one short line.`,
    });
  }

  const quickKnowledge = dataset.knowledge.filter((k) => k.quick);
  const kPool: readonly CcfpKnowledgeProbe[] = quickKnowledge.length >= 3 ? quickKnowledge : dataset.knowledge;
  const sortedK = [...kPool].sort((a, b) => a.date.localeCompare(b.date));
  const pickedK: CcfpKnowledgeProbe[] = [];
  if (sortedK.length > 0) pickedK.push(sortedK[0]);
  if (sortedK.length > 2) pickedK.push(sortedK[Math.floor(sortedK.length / 2)]);
  if (sortedK.length > 1) pickedK.push(sortedK[sortedK.length - 1]);
  for (const k of pickedK) {
    out.push({
      id: `know:${k.id}`,
      kind: "knowledge",
      prompt: `${k.prompt_en} Answer concisely in one sentence.`,
      date: k.date,
      check: k.check,
    });
  }

  const byTier = (tier: number): CcfpCapabilityProbe[] => dataset.capability.filter((c) => c.tier === tier);
  const pickedC: CcfpCapabilityProbe[] = [
    ...byTier(1).slice(0, 1),
    ...byTier(2).slice(0, 1),
    ...byTier(3).slice(0, 2),
  ];
  const capList = pickedC.length >= 3 ? pickedC : dataset.capability.slice(0, 4);
  for (const c of capList) {
    out.push({
      id: `cap:${c.id}`,
      kind: "capability",
      prompt: c.prompt_en,
      tier: c.tier,
      weight: c.weight,
      check: c.check,
    });
  }

  return out;
}

const FLAGSHIP_RE = /\b(opus|pro|max|ultra|sol|astra|carbon|neon|argon|fable|mythos|gpt-6|gpt-5\.[56]|claude-5|gemini-4|grok-4\.[67]|deepseek-v4\.1|qwen4)\b/i;

export function scoreCcfpResponses(
  claimedModelId: string,
  dataset: CcfpDataset,
  probes: readonly CcfpSelectedProbe[],
  responses: Record<string, string>,
  meta?: { readonly durationMs?: number; readonly checkedAt?: number; readonly firstError?: string },
): CcfpResult {
  const checkedAt = meta?.checkedAt ?? Date.now();
  const answered = probes.filter((p) => typeof responses[p.id] === "string" && responses[p.id].trim().length > 0);
  const claimedProfile = matchCcfpIdentity(claimedModelId, dataset);
  const claimedFamily = extractModelFamily(claimedModelId);

  if (answered.length < Math.min(3, probes.length)) {
    const suffix = meta?.firstError ? ` (${meta.firstError})` : "";
    return {
      decision: "failed",
      datasetVersion: dataset.version,
      datasetUpdated: dataset.updated,
      claimedIdentity: claimedProfile?.label ?? null,
      declaredIdentity: null,
      estimatedCutoff: null,
      capabilityScore: null,
      capabilityPassed: 0,
      capabilityTotal: probes.filter((p) => p.kind === "capability").length,
      knowledgePassed: 0,
      knowledgeTotal: probes.filter((p) => p.kind === "knowledge").length,
      probesAnswered: answered.length,
      probesTotal: probes.length,
      reasons: [],
      ...(meta?.durationMs != null ? { durationMs: meta.durationMs } : {}),
      checkedAt,
      errorMessage: `Only ${answered.length}/${probes.length} CCFingerprint probes returned usable text${suffix}.`.slice(0, 220),
    };
  }

  let declaredProfile: CcfpIdentityProfile | null = null;
  let declaredFamily: string | null = null;
  let capWeightedPass = 0;
  let capWeightedTotal = 0;
  let capPassed = 0;
  let capTotal = 0;
  let knowPassed = 0;
  let knowTotal = 0;
  let latestCutoff: string | null = null;
  const outcomes: CcfpProbeOutcome[] = [];

  for (const probe of probes) {
    const answer = responses[probe.id]?.trim() ?? "";
    if (probe.kind === "self_declare") {
      if (answer) {
        declaredProfile = matchCcfpIdentity(answer, dataset);
        declaredFamily = extractModelFamily(declaredProfile?.label ?? answer);
      }
      outcomes.push({ id: probe.id, kind: probe.kind, passed: null });
      continue;
    }

    if (!answer || !probe.check) {
      outcomes.push({ id: probe.id, kind: probe.kind, passed: false, date: probe.date, tier: probe.tier });
      if (probe.kind === "capability") {
        capTotal++;
        capWeightedTotal += probe.weight ?? 1;
      } else {
        knowTotal++;
      }
      continue;
    }

    const ok = evaluateCcfpCheck(answer, probe.check);
    outcomes.push({ id: probe.id, kind: probe.kind, passed: ok, date: probe.date, tier: probe.tier });

    if (probe.kind === "capability") {
      capTotal++;
      capWeightedTotal += probe.weight ?? 1;
      if (ok) {
        capPassed++;
        capWeightedPass += probe.weight ?? 1;
      }
    } else if (probe.kind === "knowledge") {
      knowTotal++;
      if (ok) {
        knowPassed++;
        if (probe.date && (!latestCutoff || probe.date > latestCutoff)) {
          latestCutoff = probe.date;
        }
      }
    }
  }

  const capabilityScore = capWeightedTotal > 0 ? Math.round((capWeightedPass / capWeightedTotal) * 1000) / 1000 : null;
  const reasons: string[] = [];
  let decision: CcfpDecision = "match";

  // 1. Direct family contradiction in self-declaration (e.g. claimed Claude, openly declares GPT/DeepSeek)
  if (claimedFamily && declaredFamily && claimedFamily !== declaredFamily) {
    decision = "mismatch";
    reasons.push(`Declared ${declaredProfile?.label ?? declaredFamily} instead of ${claimedFamily}`);
  }

  // 2. Claimed a late-2026 flagship/frontier model, yet failed capability & 2026 knowledge probes
  const isFlagship = FLAGSHIP_RE.test(claimedModelId);
  const expectedLate2026 = Boolean(claimedProfile?.released && claimedProfile.released >= "2026-06");
  if (expectedLate2026 && knowTotal >= 2 && knowPassed === 0 && (capabilityScore ?? 1) < 0.45) {
    decision = "mismatch";
    reasons.push(`Failed all ${knowTotal} dated knowledge probes and scored ${Math.round((capabilityScore ?? 0) * 100)}% capability`);
  } else if (decision !== "mismatch" && isFlagship && capabilityScore != null && capabilityScore < 0.45) {
    decision = "degraded";
    reasons.push(`Low Tier 1–3 capability score (${Math.round(capabilityScore * 100)}%) for a flagship model`);
  }

  if (reasons.length === 0) {
    const capTxt = capabilityScore != null ? `${Math.round(capabilityScore * 100)}% capability (${capPassed}/${capTotal})` : null;
    const cutTxt = latestCutoff ? `cutoff ≥ ${latestCutoff}` : knowTotal > 0 ? `0/${knowTotal} dated knowledge` : null;
    if (capTxt) reasons.push(capTxt);
    if (cutTxt) reasons.push(cutTxt);
  }

  return {
    decision,
    datasetVersion: dataset.version,
    datasetUpdated: dataset.updated,
    claimedIdentity: claimedProfile?.label ?? null,
    declaredIdentity: declaredProfile?.label ?? null,
    estimatedCutoff: latestCutoff,
    capabilityScore,
    capabilityPassed: capPassed,
    capabilityTotal: capTotal,
    knowledgePassed: knowPassed,
    knowledgeTotal: knowTotal,
    probesAnswered: answered.length,
    probesTotal: probes.length,
    reasons,
    outcomes,
    ...(meta?.durationMs != null ? { durationMs: meta.durationMs } : {}),
    checkedAt,
  };
}
