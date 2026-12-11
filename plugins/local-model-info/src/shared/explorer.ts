import type {
  AAMatchResult,
  AAModelRecord,
  CatalogModel,
  EnrichedModel,
  ExplorerFilters,
  ModelMetrics,
  VerificationRecord,
  WorkloadConfig,
} from "./types.js";
import { isConfirmedFreeModel } from "./verification.js";

export const DEFAULT_BENCHMARK = "artificial_analysis_intelligence_index";

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const nonnegative = (value: unknown): value is number => finite(value) && value >= 0;

const normalizeName = (value: unknown): string =>
  String(value ?? "")
    .toLowerCase()
    .trim()
    .replace(/(?<=\d)\.(?=\d)/g, "-")
    .replace(/[ _]+/g, "-")
    .replace(/[/,:]+/g, "-")
    .replace(/[()]/g, "")
    .replace(/-+/g, "-");

export const modelRef = (model: { readonly providerID: string; readonly id: string }): string =>
  JSON.stringify([model.providerID, model.id]);

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

const ignoredIdentityTokens = new Set(["api", "current", "default", "free", "latest", "online"]);
const variantIdentityTokens = new Set([
  "base",
  "chat",
  "code",
  "coder",
  "experimental",
  "flash",
  "high",
  "instruct",
  "low",
  "max",
  "medium",
  "minimal",
  "preview",
  "reasoning",
  "thinking",
  "vision",
  "vl",
  "xhigh",
]);

interface IdentityProfile {
  readonly tokens: Set<string>;
  readonly numbers: Set<string>;
  readonly numberCounts: Map<string, number>;
  readonly numberSig: string;
  readonly variants: Set<string>;
  readonly family: string | null;
}

function identityTokens(value: unknown): IdentityProfile {
  const str = String(value ?? "");
  const suffix = str.slice(str.lastIndexOf("/") + 1);
  const tokens = normalizeName(suffix)
    .split("-")
    .filter(Boolean)
    .filter((token) => !ignoredIdentityTokens.has(token) && !/^\d{8}$/.test(token));
  const familyToken = tokens.find((token) => /[a-z]/.test(token));
  const numberCounts = new Map<string, number>();
  const numbers = new Set<string>();
  for (const token of tokens) {
    if (/\d/.test(token)) {
      numbers.add(token);
      numberCounts.set(token, (numberCounts.get(token) ?? 0) + 1);
    }
  }
  const numberSig = [...numberCounts.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("|");
  return {
    tokens: new Set(tokens),
    numbers,
    numberCounts,
    numberSig,
    variants: new Set(tokens.filter((token) => variantIdentityTokens.has(token))),
    family: familyToken?.replace(/\d+$/, "") || familyToken || null,
  };
}

function identitiesForModel(model: Pick<CatalogModel, "id" | "metadata">): string[] {
  const values = [model.id].filter((value) => typeof value === "string" && value.trim());
  const canonical = model.metadata?.canonical_slug;
  if (typeof canonical === "string" && canonical.trim()) {
    const modelIdentity = identityTokens(model.id);
    const canonicalIdentity = identityTokens(canonical);
    const sameNumbers =
      modelIdentity.numberCounts.size === canonicalIdentity.numberCounts.size &&
      [...modelIdentity.numberCounts].every(([token, count]) => canonicalIdentity.numberCounts.get(token) === count);
    const sameVariants =
      modelIdentity.variants.size === canonicalIdentity.variants.size &&
      [...modelIdentity.variants].every((token) => canonicalIdentity.variants.has(token));
    if (modelIdentity.family === canonicalIdentity.family && sameNumbers && sameVariants) values.push(canonical);
  }
  return values;
}

const aliasesForRecord = (record: AAModelRecord): string[] => [
  ...new Set(
    [record.slug, record.name, record.openrouterID, record.id]
      .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
      .flatMap((value) => [value, value.slice(value.lastIndexOf("/") + 1)]),
  ),
];

function scoreIdentity(left: IdentityProfile, right: IdentityProfile): number | null {
  if (left.family && right.family && left.family !== right.family) return null;
  if (left.numberCounts.size !== right.numberCounts.size) return null;
  for (const [value, count] of left.numberCounts) {
    if (right.numberCounts.get(value) !== count) return null;
  }
  if (left.variants.size !== right.variants.size) return null;
  if (left.variants.size > 0 && ![...left.variants].some((value) => right.variants.has(value))) return null;

  let sharedCount = 0;
  for (const token of left.tokens) {
    if (right.tokens.has(token)) sharedCount++;
  }
  if (!sharedCount) return null;

  const unionSize = left.tokens.size + right.tokens.size - sharedCount;
  const jaccard = sharedCount / unionSize;
  const coverage = sharedCount / Math.max(left.tokens.size, right.tokens.size);
  let numeric = 1;
  if (left.numbers.size > 0 || right.numbers.size > 0) {
    let sharedNum = 0;
    for (const value of left.numbers) {
      if (right.numbers.has(value)) sharedNum++;
    }
    numeric = sharedNum / Math.max(left.numbers.size, right.numbers.size);
  }
  return 0.55 * jaccard + 0.3 * coverage + 0.15 * numeric;
}

interface CandidateEntry {
  readonly record: AAModelRecord;
  readonly profiles: IdentityProfile[];
}

export interface AAIndex {
  readonly exact: Map<string, Set<AAModelRecord>>;
  readonly byId: Map<string, AAModelRecord[]>;
  readonly byNumbers: Map<string, CandidateEntry[]>;
}

const indexCache = new WeakMap<readonly AAModelRecord[], AAIndex>();

export function buildAAIndex(records: readonly AAModelRecord[]): AAIndex {
  const cached = indexCache.get(records);
  if (cached) return cached;

  const exact = new Map<string, Set<AAModelRecord>>();
  const byId = new Map<string, AAModelRecord[]>();
  const byNumbers = new Map<string, CandidateEntry[]>();

  for (const record of records) {
    let idList = byId.get(record.id);
    if (!idList) {
      idList = [];
      byId.set(record.id, idList);
    }
    idList.push(record);

    const aliases = aliasesForRecord(record);
    const profiles = aliases.map(identityTokens);
    const entry: CandidateEntry = { record, profiles };
    const seenSigs = new Set<string>();

    for (const alias of aliases) {
      const normalized = normalizeName(alias);
      let set = exact.get(normalized);
      if (!set) {
        set = new Set();
        exact.set(normalized, set);
      }
      set.add(record);
    }
    for (const profile of profiles) {
      if (seenSigs.has(profile.numberSig)) continue;
      seenSigs.add(profile.numberSig);
      let bucket = byNumbers.get(profile.numberSig);
      if (!bucket) {
        bucket = [];
        byNumbers.set(profile.numberSig, bucket);
      }
      bucket.push(entry);
    }
  }

  const index: AAIndex = { exact, byId, byNumbers };
  indexCache.set(records, index);
  return index;
}

export function matchAnalysis(
  model: Pick<CatalogModel, "id" | "metadata">,
  records: readonly AAModelRecord[],
  precomputed?: AAIndex,
): AAMatchResult | null {
  if (!records.length) return null;
  const index = precomputed ?? buildAAIndex(records);

  const explicit = model.metadata?.artificial_analysis_id;
  if (typeof explicit === "string") {
    const exact = index.byId.get(explicit) ?? [];
    return exact.length === 1 ? { record: exact[0], method: "Provider AA ID", confidence: 1 } : null;
  }

  // Aliases must keep the full identity suffix, including explicit effort/version.
  const suffix = (value: string) => normalizeName(value.slice(value.lastIndexOf("/") + 1));
  const canonical = model.metadata?.canonical_slug;
  const identities = [model.id];
  if (typeof canonical === "string" && suffix(canonical) === suffix(model.id)) identities.push(canonical);

  const exactMatches = new Set<AAModelRecord>();
  for (const value of identities) {
    for (const candidate of [value, value.slice(value.lastIndexOf("/") + 1)]) {
      const set = index.exact.get(normalizeName(candidate));
      if (set) for (const record of set) exactMatches.add(record);
    }
  }
  if (exactMatches.size === 1) {
    const [only] = exactMatches;
    return { record: only, method: "Exact model alias; inspect AA configuration", confidence: 1 };
  }
  if (exactMatches.size > 1) return null;

  const modelProfiles = identitiesForModel(model).map(identityTokens);
  const candidateScores = new Map<AAModelRecord, number>();
  for (const left of modelProfiles) {
    const bucket = index.byNumbers.get(left.numberSig);
    if (!bucket) continue;
    for (const candidate of bucket) {
      let bestForEntry = candidateScores.get(candidate.record) ?? -1;
      for (const right of candidate.profiles) {
        const score = scoreIdentity(left, right);
        if (score !== null && score > bestForEntry) {
          bestForEntry = score;
        }
      }
      if (bestForEntry >= 0) {
        candidateScores.set(candidate.record, bestForEntry);
      }
    }
  }

  let bestRecord: AAModelRecord | null = null;
  let bestScore = -1;
  let secondScore = -1;
  for (const [record, score] of candidateScores) {
    if (score > bestScore) {
      secondScore = bestScore;
      bestScore = score;
      bestRecord = record;
    } else if (score > secondScore) {
      secondScore = score;
    }
  }

  if (!bestRecord || bestScore < 0.86 || (secondScore >= 0 && bestScore - secondScore < 0.08)) return null;
  return {
    record: bestRecord,
    method: `Scored fuzzy model identity (${bestScore.toFixed(2)} confidence)`,
    confidence: bestScore,
  };
}

export function metrics(
  model: { readonly price?: { readonly input?: number | null; readonly output?: number | null; readonly currency?: string | null }; readonly analysis?: AAModelRecord },
  workload: WorkloadConfig = {},
  benchmark = DEFAULT_BENCHMARK,
): ModelMetrics {
  const { input = 1000, output = 500, tasks = 1, currency = "USD" } = workload;
  const score = model.analysis?.evaluations?.[benchmark];
  const intelligence = model.analysis?.evaluations?.[DEFAULT_BENCHMARK];
  let taskCost: number | null = null;
  if (
    nonnegative(input) &&
    nonnegative(output) &&
    nonnegative(tasks) &&
    nonnegative(model.price?.input) &&
    nonnegative(model.price?.output) &&
    model.price?.currency === currency
  ) {
    const estimated = (input * model.price.input + output * model.price.output) / 1_000_000;
    if (Number.isFinite(estimated)) taskCost = estimated;
  }
  const total = taskCost === null ? null : taskCost * tasks;
  const perPoint = taskCost !== null && finite(intelligence) && intelligence > 0 ? taskCost / intelligence : null;
  return {
    score: finite(score) ? score : null,
    taskCost,
    totalCost: total !== null && Number.isFinite(total) ? total : null,
    costPerPoint: finite(perPoint) ? perPoint : null,
  };
}

export function rankModels<T extends EnrichedModel>(
  models: readonly T[],
  benchmark = DEFAULT_BENCHMARK,
  scoreOrder: "high" | "low" = "high",
): Array<T & { readonly rank: number | null; readonly rankTotal: number }> {
  const groups = new Map<string, Map<string, number>>();
  const groupKey = (aa?: AAModelRecord) => JSON.stringify([aa?.version, aa?.trustedAccess === true]);
  for (const model of models) {
    const aa = model.analysis;
    const score = aa?.evaluations?.[benchmark];
    if (!aa?.version || !finite(score)) continue;
    const key = groupKey(aa);
    let group = groups.get(key);
    if (!group) {
      group = new Map();
      groups.set(key, group);
    }
    group.set(aa.id, score);
  }
  return models.map((model) => {
    const aa = model.analysis;
    const group = groups.get(groupKey(aa));
    const score = aa?.evaluations?.[benchmark];
    let rank: number | null = null;
    if (group && finite(score)) {
      let better = 0;
      for (const other of group.values()) {
        if (scoreOrder === "low" ? other < score : other > score) better++;
      }
      rank = 1 + better;
    }
    return { ...model, rank, rankTotal: group?.size ?? 0 };
  });
}

export function capabilities(model: {
  readonly metadata?: Record<string, unknown> | null;
  readonly analysis?: AAModelRecord;
  readonly capabilities?: Record<string, unknown>;
}) {
  const raw = (model.metadata ?? {}) as Record<string, unknown>;
  const aa = model.analysis;
  const caps = (model.capabilities ?? {}) as Record<string, unknown>;
  const has = (value: unknown, item: string) => Array.isArray(value) && value.includes(item);
  const inputCaps = caps.input as Record<string, unknown> | unknown[] | undefined;
  const arch = raw.architecture as Record<string, unknown> | undefined;
  return {
    tools: caps.tools === true || raw.tool_call === true || has(raw.supported_parameters, "tools"),
    image:
      (!Array.isArray(inputCaps) && inputCaps?.image === true) ||
      has(inputCaps, "image") ||
      has(arch?.input_modalities, "image"),
    reasoning: caps.reasoning === true || raw.reasoning === true || has(raw.supported_parameters, "reasoning"),
    open: aa?.openWeights === true,
  };
}

export function filterModels<T extends EnrichedModel>(
  models: readonly T[],
  filters: ExplorerFilters = {},
  favorites: readonly string[] = [],
  workload: WorkloadConfig = {},
  verifications?: Readonly<Record<string, VerificationRecord>>,
): T[] {
  const benchmark = filters.benchmark || DEFAULT_BENCHMARK;
  const currency = filters.currency || "USD";
  const terms = String(filters.query ?? "")
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const favSet = favorites.length ? new Set(favorites) : null;
  const compareSet = filters.compared?.length ? new Set(filters.compared) : null;
  const bounded = (value: unknown, bound: unknown, min = true) => {
    if (bound === "" || bound == null) return true;
    const numBound = Number(bound);
    return finite(value) && finite(numBound) && (min ? value >= numBound : value <= numBound);
  };

  const rows = models.filter((model) => {
    const aa = model.analysis;
    const cap = capabilities(model);
    const value = metrics(model, { ...workload, currency }, benchmark);
    const ref = modelRef(model);

    if (terms.length > 0) {
      const text = `${model.name} ${model.id} ${model.providerID} ${model.provider} ${aa?.creator ?? ""}`.toLowerCase();
      if (!terms.every((term) => text.includes(term))) return false;
    }
    if (filters.provider && model.providerID !== filters.provider) return false;
    if (filters.version && aa?.version !== filters.version) return false;
    if (filters.favorites && !favSet?.has(ref)) return false;
    if (filters.compareOnly && !compareSet?.has(ref)) return false;
    if (filters.matched && (filters.matched === "yes" ? !aa : Boolean(aa))) return false;
    if (filters.freeOnly && !isConfirmedFreeModel(model, false)) return false;
    if (filters.verification && verifications) {
      const rec = verifications[ref];
      if (filters.verification === "verified" && !(rec?.label && Number.isFinite(rec.probability))) return false;
      if (filters.verification === "mismatch" && rec?.mismatch !== "mismatch") return false;
      if (filters.verification === "unverified" && rec != null) return false;
      if (filters.verification === "failed" && rec?.decision !== "failed") return false;
      if (filters.verification === "not_model" && rec?.decision !== "not_model") return false;
    }
    if (filters.tools && !cap.tools) return false;
    if (filters.image && !cap.image) return false;
    if (filters.reasoning && !cap.reasoning) return false;
    if (filters.open && !cap.open) return false;
    if (filters.apiPrices && model.price?.source !== "Provider API") return false;
    if (
      filters.maxInput != null &&
      filters.maxInput !== "" &&
      (model.price?.currency !== currency || !bounded(model.price.input, filters.maxInput, false))
    ) {
      return false;
    }
    if (
      filters.maxOutput != null &&
      filters.maxOutput !== "" &&
      (model.price?.currency !== currency || !bounded(model.price.output, filters.maxOutput, false))
    ) {
      return false;
    }
    if (!bounded(model.limit?.context, filters.minContext)) return false;
    if (!bounded(value.score, filters.minScore)) return false;
    if (!bounded(aa?.speed, filters.minSpeed)) return false;
    if (!bounded(aa?.latency, filters.maxLatency, false)) return false;
    return true;
  });

  const sort = filters.sort || "name";
  const defaultDesc =
    ["speed", "context", "release"].includes(sort) || (sort === "score" && filters.scoreOrder !== "low");
  const descending = filters.sortDirection ? filters.sortDirection === "desc" : defaultDesc;

  const sortValue = (model: T): string | number | null | undefined => {
    const value = metrics(model, { ...workload, currency }, benchmark);
    switch (sort) {
      case "provider":
        return model.provider ?? model.providerID;
      case "input":
      case "output":
        return model.price?.currency === currency ? model.price[sort] : null;
      case "context":
        return model.limit?.context;
      case "score":
        return value.score;
      case "speed":
        return model.analysis?.speed;
      case "latency":
        return model.analysis?.latency;
      case "release":
        return model.analysis?.releaseDate;
      case "aaCost":
        return model.analysis?.costPerTask;
      case "taskCost":
      case "costPerPoint":
        return value[sort];
      default:
        return model.name ?? model.id;
    }
  };

  return rows.sort((a, b) => {
    const av = sortValue(a);
    const bv = sortValue(b);
    const missing = (v: unknown) => v == null || (typeof v === "number" && !finite(v));
    if (missing(av) !== missing(bv)) return missing(av) ? 1 : -1;
    // Different score versions are separate groups, never a shared leaderboard.
    if (["score", "costPerPoint"].includes(sort) && a.analysis?.version !== b.analysis?.version) {
      return collator.compare(String(b.analysis?.version ?? ""), String(a.analysis?.version ?? ""));
    }
    if (
      ["score", "costPerPoint"].includes(sort) &&
      Boolean(a.analysis?.trustedAccess) !== Boolean(b.analysis?.trustedAccess)
    ) {
      return a.analysis?.trustedAccess ? 1 : -1;
    }
    const result = missing(av)
      ? 0
      : typeof av === "number" && typeof bv === "number"
        ? av - bv
        : collator.compare(String(av), String(bv));
    return (
      (descending ? -result : result) ||
      collator.compare(String(a.name ?? a.id), String(b.name ?? b.id)) ||
      collator.compare(a.providerID, b.providerID)
    );
  });
}

export function toCSV(
  models: readonly EnrichedModel[],
  workload: WorkloadConfig = {},
  benchmark = DEFAULT_BENCHMARK,
): string {
  const header = [
    "Provider",
    "Model",
    "Name",
    "Currency",
    "Input per 1M",
    "Output per 1M",
    "Price source",
    "Context tokens",
    "AA model",
    "AA configuration",
    "AA index version",
    "Benchmark",
    "Score",
    "Rank among matched models",
    "AA reference tokens/s",
    "AA reference TTFT seconds",
    "AA benchmark cost/task USD",
    "Estimated task cost",
    "Estimated total cost",
    "Estimated cost per intelligence point",
    "Input tokens/task",
    "Output including reasoning tokens/task",
    "Task count",
    "AA source",
    "Estimate currency",
    "Restricted access",
    "AA Intelligence Index",
  ];
  const rows: unknown[][] = [header];
  for (const model of models) {
    const aa = model.analysis;
    const value = metrics(model, workload, benchmark);
    rows.push([
      model.providerID,
      model.id,
      model.name,
      model.price?.currency,
      model.price?.input,
      model.price?.output,
      model.price?.source,
      model.limit?.context,
      aa?.id,
      aa?.name,
      aa?.version,
      benchmark,
      value.score,
      model.rank,
      aa?.speed,
      aa?.latency,
      aa?.costPerTask,
      value.taskCost,
      value.totalCost,
      value.costPerPoint,
      workload.input ?? 1000,
      workload.output ?? 500,
      workload.tasks ?? 1,
      aa ? "https://artificialanalysis.ai/" : "",
      workload.currency ?? "USD",
      aa ? aa.trustedAccess === true : "",
      metrics(model).score,
    ]);
  }
  return rows
    .map((row) =>
      row
        .map((value) => {
          let text = value == null ? "" : String(value);
          if (typeof value === "string" && /^[\s]*[=+\-@\t\r]/.test(text)) text = "'" + text;
          return '"' + text.replaceAll('"', '""') + '"';
        })
        .join(","),
    )
    .join("\r\n");
}
