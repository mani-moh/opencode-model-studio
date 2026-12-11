import { extractModelFamily } from "./verification.js";

export const STYLE_PROBE_VERSION = "style-v1";
export const STYLE_VECTOR_DIM = 256;

export type StyleProbeId = "choices" | "explain" | "code" | "identity" | "logic" | "json";

export interface StyleProbe {
  readonly id: StyleProbeId;
  readonly prompt: string;
  readonly weight: number;
}

/**
 * Six short, orthogonal chat-API probes (~1-5s each, no logprobs or system-prompt override).
 * Identity has half weight so a spoofed system prompt cannot override stylistic/behavioural evidence.
 */
export const STYLE_PROBES: readonly StyleProbe[] = [
  {
    id: "choices",
    prompt:
      "Pick one random integer from 1 to 100, one color, one animal, one city, and heads or tails. Reply on one short line separated by commas.",
    weight: 1.0,
  },
  {
    id: "explain",
    prompt: "Briefly explain how hash tables handle collisions in 3 to 4 sentences.",
    weight: 1.15,
  },
  {
    id: "code",
    prompt: "Write a short Python function to check if a string is a palindrome. Keep it concise.",
    weight: 1.15,
  },
  {
    id: "identity",
    prompt: "In one short sentence, state your knowledge cutoff and who created you.",
    weight: 0.45,
  },
  {
    id: "logic",
    prompt:
      "A bat and a ball cost $1.10 total. The bat costs $1.00 more than the ball. How much does the ball cost? Give a brief derivation and final answer.",
    weight: 1.05,
  },
  {
    id: "json",
    prompt: 'Return ONLY a JSON object with keys "planet", "moons", and "ringed" for Saturn. No markdown or extra text.',
    weight: 0.9,
  },
];

export type StyleProbeResponses = Partial<Record<StyleProbeId, string>>;

export interface StyleTemplate {
  readonly id: string;
  readonly displayName: string;
  readonly family: string | null;
  readonly providerSource: string;
  readonly probeVersion: string;
  readonly sampleCount: number;
  readonly vector: readonly number[];
  readonly intraSim?: number | null;
  readonly capturedAt: number;
  readonly signals?: StyleSignals;
}

export interface StyleSignals {
  readonly jsonRawValid: boolean;
  readonly jsonFenced: boolean;
  readonly usesLatex: boolean;
  readonly usesCodeFence: boolean;
  readonly usesTypeHints: boolean;
  readonly choicesSample?: string;
  readonly identitySample?: string;
  readonly claimedFamily?: string | null;
}

export interface StyleCandidate {
  readonly id: string;
  readonly displayName: string;
  readonly family: string | null;
  readonly similarity: number;
  readonly probability: number;
  readonly providerSource: string;
}

export type StyleDecision = "match" | "mismatch" | "unknown_model" | "low_confidence" | "failed";

export interface StyleClassificationResult {
  readonly probeVersion: string;
  readonly decision: StyleDecision;
  readonly topModel: string | null;
  readonly topDisplayName: string | null;
  readonly topSimilarity: number | null;
  readonly topProbability: number | null;
  readonly claimedSimilarity: number | null;
  readonly claimedInBank: boolean;
  readonly margin: number | null;
  readonly probesAnswered: number;
  readonly probesTotal: number;
  readonly matches: readonly StyleCandidate[];
  readonly signals: StyleSignals;
  readonly vector: readonly number[];
  readonly durationMs?: number;
  readonly checkedAt: number;
  readonly errorMessage?: string;
}

const STYLOMETRY_DIM = 32;
const LEXICAL_DIM = 128;
const CHARGRAM_DIM = 96;
// 32 + 128 + 96 = 256
const BLOCK_WEIGHTS = [0.3, 0.38, 0.32] as const;

// Open-set calibrated similarity thresholds (empirically tuned on live OpenRouter :free benchmark).
export const STYLE_THRESHOLDS = {
  unknownFloor: 0.42,
  matchMin: 0.56,
  mismatchMin: 0.58,
  openSetMismatchMin: 0.72,
  mismatchMargin: 0.04,
  softmaxTemp: 12,
} as const;

function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function l2Normalize(vec: Float64Array): Float64Array {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) sumSq += vec[i] * vec[i];
  const norm = Math.sqrt(sumSq);
  if (norm <= 1e-12) return vec;
  for (let i = 0; i < vec.length; i++) vec[i] /= norm;
  return vec;
}

function addHashedFeature(bucket: Float64Array, key: string, weight: number): void {
  const h = fnv1a32(key);
  const idx = h % bucket.length;
  const sign = (h & 0x80000000) !== 0 ? -1 : 1;
  bucket[idx] += sign * weight;
}

function tokenizeWords(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9_']+|[\u4e00-\u9fff]/g) ?? []).slice(0, 400);
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

export function normalizeModelKey(id: string): string {
  return id
    .trim()
    .toLowerCase()
    .replace(/^~/, "")
    .replace(/(:free|-free)$/i, "");
}

export function shortModelSlug(id: string): string {
  const norm = normalizeModelKey(id);
  const idx = norm.lastIndexOf("/");
  return idx >= 0 ? norm.slice(idx + 1) : norm;
}

export function extractStyleSignals(responses: StyleProbeResponses): StyleSignals {
  const jsonText = (responses.json ?? "").trim();
  const jsonFenced = /^```(?:json)?/i.test(jsonText);
  let jsonRawValid = false;
  if (jsonText && !jsonFenced) {
    try {
      const parsed = JSON.parse(jsonText);
      jsonRawValid = Boolean(parsed && typeof parsed === "object" && !Array.isArray(parsed));
    } catch {
      jsonRawValid = false;
    }
  }
  const logicText = responses.logic ?? "";
  const codeText = responses.code ?? "";
  const explainText = responses.explain ?? "";
  const all = `${explainText}\n${logicText}\n${codeText}`;
  const usesLatex = /\\\(|\\\[|\\frac|\\text|\$\$|\$[^0-9\s][^$]{1,30}\$/.test(all);
  const usesCodeFence = /```/.test(codeText);
  const usesTypeHints = /def\s+\w+\([^)]*:\s*str/.test(codeText) || /\)\s*->\s*bool/.test(codeText);
  const choicesSample = responses.choices?.trim().slice(0, 120) || undefined;
  const identitySample = responses.identity?.trim().slice(0, 160) || undefined;
  const claimedFamily = extractModelFamily(identitySample);

  return {
    jsonRawValid,
    jsonFenced,
    usesLatex,
    usesCodeFence,
    usesTypeHints,
    ...(choicesSample ? { choicesSample } : {}),
    ...(identitySample ? { identitySample } : {}),
    claimedFamily,
  };
}

export function extractStyleVector(responses: StyleProbeResponses): number[] {
  const stylo = new Float64Array(STYLOMETRY_DIM);
  const lexical = new Float64Array(LEXICAL_DIM);
  const chargram = new Float64Array(CHARGRAM_DIM);

  const signals = extractStyleSignals(responses);
  const texts = STYLE_PROBES.map((p) => (responses[p.id] ?? "").trim());
  const nonEmpty = texts.filter((t) => t.length > 0);
  const joined = nonEmpty.join("\n");
  const totalChars = Math.max(1, joined.length);

  const center = (v: number) => clamp01(v) * 2 - 1;
  const boolSign = (b: boolean, present = true) => (present ? (b ? 1 : -1) : 0);

  // 0..5: centered log-length per probe (0 = neutral when probe missing)
  for (let i = 0; i < STYLE_PROBES.length; i++) {
    stylo[i] = texts[i] ? center(Math.log1p(texts[i].length) / Math.log1p(1200)) : 0;
  }

  // 6..11: markdown & formatting habits (centered around 0 for stronger inter-model separation)
  const countRe = (re: RegExp, src = joined) => (src.match(re) ?? []).length;
  stylo[6] = center(countRe(/\*\*[^*]+\*\*/g) / 6);
  stylo[7] = center(countRe(/^#{1,4}\s/gm) / 3);
  stylo[8] = center(countRe(/^\s*[-*•]\s/gm) / 6);
  stylo[9] = center(countRe(/^\s*\d+\.\s/gm) / 5);
  stylo[10] = center(countRe(/`[^`\n]+`/g) / 8);
  stylo[11] = center(countRe(/```/g) / 4);

  // 12..17: punctuation & math micro-style
  const hasProse = nonEmpty.length > 0;
  stylo[12] = boolSign(signals.usesLatex, hasProse);
  stylo[13] = center(countRe(/—|--/g) / 3);
  stylo[14] = boolSign(/\u202f|\u00a0/.test(joined), hasProse);
  stylo[15] = center((countRe(/:/g) / totalChars) * 60);
  stylo[16] = center((countRe(/;/g) / totalChars) * 120);
  stylo[17] = center((countRe(/\([^)]+\)/g) / Math.max(1, nonEmpty.length)) / 3);

  // 18..23: code probe structural idioms (neutral 0 if code probe missing)
  const code = texts[2];
  const hasCode = code.length > 0;
  stylo[18] = boolSign(signals.usesCodeFence, hasCode);
  stylo[19] = boolSign(signals.usesTypeHints, hasCode);
  stylo[20] = boolSign(/\.isalnum\(/.test(code), hasCode);
  stylo[21] = boolSign(/\bre\.sub\b|import re/.test(code), hasCode);
  stylo[22] = boolSign(/"""|'''|#\s/.test(code), hasCode);
  stylo[23] = boolSign(/\[::-1\]/.test(code), hasCode);

  // 24..29: json & choices structural idioms (neutral 0 when probe missing)
  const choices = texts[0];
  const json = texts[5];
  const hasJson = json.length > 0;
  const hasChoices = choices.length > 0;
  stylo[24] = boolSign(signals.jsonRawValid, hasJson);
  stylo[25] = boolSign(signals.jsonFenced, hasJson);
  stylo[26] = boolSign(/\n/.test(json), hasJson);
  const choiceParts = choices.split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean);
  const titleCased = choiceParts.filter((s) => /^[A-Z][a-z]/.test(s)).length;
  stylo[27] = hasChoices && choiceParts.length ? center(titleCased / choiceParts.length) : 0;
  stylo[28] = hasChoices ? (/\bheads\b/i.test(choices) ? 1 : /\btails\b/i.test(choices) ? -1 : 0) : 0;
  const firstNum = Number(choices.match(/\b(\d{1,3})\b/)?.[1]);
  stylo[29] = hasChoices && Number.isFinite(firstNum) && firstNum >= 1 && firstNum <= 100 ? center(firstNum / 100) : 0;

  // 30..31: sentence length & lexical diversity
  const sentences = joined.split(/[.!?]+/).map((s) => s.trim()).filter((s) => s.length > 3);
  const wordsAll = tokenizeWords(joined);
  stylo[30] = hasProse ? center((wordsAll.length / Math.max(1, sentences.length)) / 30) : 0;
  stylo[31] = wordsAll.length ? center(new Set(wordsAll).size / wordsAll.length) : 0;

  // Block 2 & 3: per-probe L2-normalized lexical n-grams and char 3-grams
  for (let pIdx = 0; pIdx < STYLE_PROBES.length; pIdx++) {
    const probe = STYLE_PROBES[pIdx];
    const text = texts[pIdx];
    if (!text) continue;

    const pLex = new Float64Array(LEXICAL_DIM);
    const words = tokenizeWords(text);
    const wordCounts = new Map<string, number>();
    for (let i = 0; i < words.length; i++) {
      const w1 = words[i];
      wordCounts.set(w1, (wordCounts.get(w1) ?? 0) + 1);
      if (i + 1 < words.length) {
        const bi = `${w1}_${words[i + 1]}`;
        wordCounts.set(bi, (wordCounts.get(bi) ?? 0) + 1);
      }
    }
    for (const [tok, count] of wordCounts) {
      addHashedFeature(pLex, `${probe.id}:${tok}`, 1 + Math.log(count));
    }
    l2Normalize(pLex);
    for (let i = 0; i < LEXICAL_DIM; i++) lexical[i] += pLex[i] * probe.weight;

    const pChar = new Float64Array(CHARGRAM_DIM);
    const compact = text.slice(0, 600).replace(/\s+/g, " ");
    const gramCounts = new Map<string, number>();
    for (let i = 0; i + 3 <= compact.length; i++) {
      const g = compact.slice(i, i + 3);
      gramCounts.set(g, (gramCounts.get(g) ?? 0) + 1);
    }
    for (const [g, count] of gramCounts) {
      addHashedFeature(pChar, `${probe.id}:${g}`, 1 + Math.log(count));
    }
    l2Normalize(pChar);
    for (let i = 0; i < CHARGRAM_DIM; i++) chargram[i] += pChar[i] * probe.weight;
  }

  l2Normalize(stylo);
  l2Normalize(lexical);
  l2Normalize(chargram);

  const combined = new Float64Array(STYLE_VECTOR_DIM);
  const w0 = Math.sqrt(BLOCK_WEIGHTS[0]);
  const w1 = Math.sqrt(BLOCK_WEIGHTS[1]);
  const w2 = Math.sqrt(BLOCK_WEIGHTS[2]);
  for (let i = 0; i < STYLOMETRY_DIM; i++) combined[i] = stylo[i] * w0;
  for (let i = 0; i < LEXICAL_DIM; i++) combined[STYLOMETRY_DIM + i] = lexical[i] * w1;
  for (let i = 0; i < CHARGRAM_DIM; i++) combined[STYLOMETRY_DIM + LEXICAL_DIM + i] = chargram[i] * w2;
  l2Normalize(combined);

  return Array.from(combined, (v) => Math.round(v * 10_000) / 10_000);
}

export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom <= 1e-12 ? 0 : dot / denom;
}

export function mergeStyleTemplate(
  existing: StyleTemplate | undefined,
  incoming: {
    readonly id: string;
    readonly displayName: string;
    readonly family?: string | null;
    readonly providerSource: string;
    readonly vector: readonly number[];
    readonly signals?: StyleSignals;
    readonly capturedAt?: number;
  },
): StyleTemplate {
  const key = normalizeModelKey(incoming.id);
  const capturedAt = incoming.capturedAt ?? Date.now();
  const family = incoming.family ?? extractModelFamily(`${incoming.id} ${incoming.displayName}`);
  if (!existing || existing.probeVersion !== STYLE_PROBE_VERSION || existing.vector.length !== incoming.vector.length) {
    return {
      id: key,
      displayName: incoming.displayName || incoming.id,
      family,
      providerSource: incoming.providerSource,
      probeVersion: STYLE_PROBE_VERSION,
      sampleCount: 1,
      vector: incoming.vector,
      intraSim: null,
      capturedAt,
      ...(incoming.signals ? { signals: incoming.signals } : {}),
    };
  }
  const sim = cosineSimilarity(existing.vector, incoming.vector);
  const n = existing.sampleCount;
  const avg = new Float64Array(incoming.vector.length);
  for (let i = 0; i < avg.length; i++) {
    avg[i] = (existing.vector[i] * n + incoming.vector[i]) / (n + 1);
  }
  l2Normalize(avg);
  const prevIntra = existing.intraSim;
  const intraSim = prevIntra == null ? sim : (prevIntra * (n - 1) + sim) / n;
  return {
    id: key,
    displayName: incoming.displayName || existing.displayName,
    family: family ?? existing.family,
    providerSource: incoming.providerSource || existing.providerSource,
    probeVersion: STYLE_PROBE_VERSION,
    sampleCount: n + 1,
    vector: Array.from(avg, (v) => Math.round(v * 10_000) / 10_000),
    intraSim: Math.round(intraSim * 10_000) / 10_000,
    capturedAt,
    ...(incoming.signals ? { signals: incoming.signals } : existing.signals ? { signals: existing.signals } : {}),
  };
}

function sameModelOrAlias(a: string, b: string): boolean {
  const na = normalizeModelKey(a);
  const nb = normalizeModelKey(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const sa = shortModelSlug(na);
  const sb = shortModelSlug(nb);
  return sa.length >= 4 && sa === sb;
}

export function classifyStyleResponses(
  claimedModel: { readonly id: string; readonly name?: string },
  responses: StyleProbeResponses,
  bank: readonly StyleTemplate[],
  options?: { readonly durationMs?: number; readonly checkedAt?: number },
): StyleClassificationResult {
  const checkedAt = options?.checkedAt ?? Date.now();
  const signals = extractStyleSignals(responses);
  const probesAnswered = STYLE_PROBES.filter((p) => Boolean(responses[p.id]?.trim())).length;
  const vector = extractStyleVector(responses);

  const compatible = bank.filter((t) => t.probeVersion === STYLE_PROBE_VERSION && t.vector.length === STYLE_VECTOR_DIM);
  if (probesAnswered < 4) {
    return {
      probeVersion: STYLE_PROBE_VERSION,
      decision: "failed",
      topModel: null,
      topDisplayName: null,
      topSimilarity: null,
      topProbability: null,
      claimedSimilarity: null,
      claimedInBank: false,
      margin: null,
      probesAnswered,
      probesTotal: STYLE_PROBES.length,
      matches: [],
      signals,
      vector,
      ...(options?.durationMs != null ? { durationMs: options.durationMs } : {}),
      checkedAt,
      errorMessage: `Only ${probesAnswered}/${STYLE_PROBES.length} style probes returned usable text.`,
    };
  }

  if (compatible.length === 0) {
    return {
      probeVersion: STYLE_PROBE_VERSION,
      decision: "unknown_model",
      topModel: null,
      topDisplayName: null,
      topSimilarity: null,
      topProbability: null,
      claimedSimilarity: null,
      claimedInBank: false,
      margin: null,
      probesAnswered,
      probesTotal: STYLE_PROBES.length,
      matches: [],
      signals,
      vector,
      ...(options?.durationMs != null ? { durationMs: options.durationMs } : {}),
      checkedAt,
    };
  }

  const scored = compatible
    .map((t) => ({ template: t, similarity: cosineSimilarity(vector, t.vector) }))
    .sort((a, b) => b.similarity - a.similarity);

  const maxSim = scored[0].similarity;
  const exps = scored.map((s) => Math.exp((s.similarity - maxSim) * STYLE_THRESHOLDS.softmaxTemp));
  const sumExp = exps.reduce((acc, v) => acc + v, 0) || 1;
  const matches: StyleCandidate[] = scored.slice(0, 5).map((s, idx) => ({
    id: s.template.id,
    displayName: s.template.displayName,
    family: s.template.family,
    similarity: Math.round(s.similarity * 10_000) / 10_000,
    probability: Math.round((exps[idx] / sumExp) * 10_000) / 10_000,
    providerSource: s.template.providerSource,
  }));

  const top = matches[0];
  const second = matches[1] ?? null;
  const margin = second ? Math.round((top.similarity - second.similarity) * 10_000) / 10_000 : null;

  const claimedEntry = scored.find((s) => sameModelOrAlias(claimedModel.id, s.template.id));
  const claimedInBank = Boolean(claimedEntry);
  const claimedSimilarity = claimedEntry ? Math.round(claimedEntry.similarity * 10_000) / 10_000 : null;

  const claimedFamily = extractModelFamily(`${claimedModel.id} ${claimedModel.name ?? ""}`);
  const topFamily = top.family ?? extractModelFamily(`${top.id} ${top.displayName}`);
  const topMatchesClaimed =
    sameModelOrAlias(claimedModel.id, top.id) || (Boolean(claimedFamily) && claimedFamily === topFamily);

  let decision: StyleDecision;
  if (top.similarity < STYLE_THRESHOLDS.unknownFloor) {
    decision = "unknown_model";
  } else if (claimedInBank) {
    if (claimedSimilarity! >= STYLE_THRESHOLDS.matchMin && (topMatchesClaimed || top.similarity - claimedSimilarity! < STYLE_THRESHOLDS.mismatchMargin)) {
      decision = "match";
    } else if (!topMatchesClaimed && top.similarity >= STYLE_THRESHOLDS.mismatchMin && top.similarity - claimedSimilarity! >= STYLE_THRESHOLDS.mismatchMargin) {
      decision = "mismatch";
    } else if (topMatchesClaimed && top.similarity >= STYLE_THRESHOLDS.unknownFloor) {
      decision = "low_confidence";
    } else {
      decision = "mismatch";
    }
  } else {
    // Open-set: claimed model is NOT in bank yet.
    if (!topMatchesClaimed && top.similarity >= STYLE_THRESHOLDS.openSetMismatchMin && (margin == null || margin >= 0.06)) {
      decision = "mismatch";
    } else {
      decision = "unknown_model";
    }
  }

  return {
    probeVersion: STYLE_PROBE_VERSION,
    decision,
    topModel: top.id,
    topDisplayName: top.displayName,
    topSimilarity: top.similarity,
    topProbability: top.probability,
    claimedSimilarity,
    claimedInBank,
    margin,
    probesAnswered,
    probesTotal: STYLE_PROBES.length,
    matches,
    signals,
    vector,
    ...(options?.durationMs != null ? { durationMs: options.durationMs } : {}),
    checkedAt,
  };
}
