import type { ConfigScope, StudioSettings, StyleClassificationResult, StyleTemplate, VerificationHistoryEntry, VerificationRecord } from "../shared/types.js";
import { STYLE_PROBE_VERSION, STYLE_VECTOR_DIM, mergeStyleTemplate, normalizeModelKey } from "../shared/style-classifier.js";
import { SEED_STYLE_TEMPLATES } from "../shared/style-seed-bank.js";
import { classifyVerificationMismatch } from "../shared/verification.js";
import { isEndpointMode, type ModelEndpointMode } from "../shared/endpoints.js";

const SETTINGS_KEY = "studio:settings:v1";
const MODEL_ENDPOINTS_KEY = "studio:model-endpoints:v1";
const VERIFICATION_KEY = "studio:verification:v1";
const STYLE_BANK_KEY = "studio:style-bank:v1";
const VERIFICATION_LIMIT = 5000;
const STYLE_BANK_LIMIT = 500;
const HISTORY_LIMIT = 10;
const INVALID_DUBIAS_LABELS = new Set(["暂不可评分", "不像语言模型回答"]);

export interface StorageBackendLike {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  remove?(key: string): Promise<void>;
}

export interface PluginOptionsSnapshot {
  readonly displayStyle: "slug" | "name";
  readonly providers: Record<string, { readonly discover?: boolean; readonly displayStyle?: "slug" | "name" }>;
  readonly agentOrigins: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function originOfStrict(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    if (url.username || url.password || url.search || url.hash) return undefined;
    if (url.pathname !== "/" && url.pathname !== "") return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}

export function parseOptions(raw: unknown): PluginOptionsSnapshot {
  const input = isRecord(raw) ? raw : {};
  const displayStyle = (v: unknown): "slug" | "name" | undefined => (v === "slug" || v === "name" ? v : undefined);
  const providers: Record<string, { discover?: boolean; displayStyle?: "slug" | "name" }> = {};
  if (isRecord(input.providers)) {
    for (const [id, value] of Object.entries(input.providers)) {
      if (!isRecord(value)) continue;
      providers[id] = {
        ...(typeof value.discover === "boolean" ? { discover: value.discover } : {}),
        ...(displayStyle(value.displayStyle) ? { displayStyle: displayStyle(value.displayStyle) } : {}),
      };
    }
  }
  const agentOrigins = Array.isArray(input.agentOrigins)
    ? [...new Set(input.agentOrigins.map(originOfStrict).filter((v): v is string => v !== undefined))]
    : [];
  return {
    displayStyle: displayStyle(input.displayStyle) ?? "slug",
    providers,
    agentOrigins,
  };
}

export function defaultSettings(options: PluginOptionsSnapshot): StudioSettings {
  return {
    aaUsePro: false,
    autoVerifyFree: false,
    autoVerifyConcurrency: 1,
    autoVerifyStaleDays: 30,
    autoVerifyAllowConfigZero: false,
    universalReasoningEfforts: true,
    defaultProviderScope: "global",
    displayStyle: options.displayStyle,
    providerDiscoverOverrides: {},
  };
}

function sanitizeSettings(raw: unknown, fallback: StudioSettings): StudioSettings {
  if (!isRecord(raw)) return fallback;
  const scope = (v: unknown): ConfigScope | undefined => (v === "global" || v === "project" ? v : undefined);
  const style = (v: unknown): "slug" | "name" | undefined => (v === "slug" || v === "name" ? v : undefined);
  const concurrency =
    typeof raw.autoVerifyConcurrency === "number" && Number.isInteger(raw.autoVerifyConcurrency)
      ? Math.max(1, Math.min(6, raw.autoVerifyConcurrency))
      : fallback.autoVerifyConcurrency;
  const staleDays =
    typeof raw.autoVerifyStaleDays === "number" && Number.isFinite(raw.autoVerifyStaleDays)
      ? Math.max(1, Math.min(365, Math.round(raw.autoVerifyStaleDays)))
      : fallback.autoVerifyStaleDays;

  const overrides: Record<string, boolean> = {};
  if (isRecord(raw.providerDiscoverOverrides)) {
    for (const [k, v] of Object.entries(raw.providerDiscoverOverrides)) {
      if (typeof v === "boolean") overrides[k] = v;
    }
  }

  return {
    aaUsePro: typeof raw.aaUsePro === "boolean" ? raw.aaUsePro : fallback.aaUsePro,
    autoVerifyFree: typeof raw.autoVerifyFree === "boolean" ? raw.autoVerifyFree : fallback.autoVerifyFree,
    autoVerifyConcurrency: concurrency,
    autoVerifyStaleDays: staleDays,
    autoVerifyAllowConfigZero:
      typeof raw.autoVerifyAllowConfigZero === "boolean" ? raw.autoVerifyAllowConfigZero : fallback.autoVerifyAllowConfigZero,
    universalReasoningEfforts:
      typeof raw.universalReasoningEfforts === "boolean" ? raw.universalReasoningEfforts : fallback.universalReasoningEfforts,
    defaultProviderScope: scope(raw.defaultProviderScope) ?? fallback.defaultProviderScope,
    displayStyle: style(raw.displayStyle) ?? fallback.displayStyle,
    providerDiscoverOverrides: overrides,
  };
}

function normalizeVerificationEntry(ref: string, raw: unknown): VerificationRecord | null {
  if (!isRecord(raw)) return null;
  let providerID = typeof raw.providerID === "string" ? raw.providerID : "";
  let modelID = typeof raw.modelID === "string" ? raw.modelID : "";
  if (!providerID || !modelID) {
    try {
      const parsed = JSON.parse(ref) as unknown;
      if (Array.isArray(parsed) && typeof parsed[0] === "string" && typeof parsed[1] === "string") {
        providerID ||= parsed[0];
        modelID ||= parsed[1];
      }
    } catch {
      return null;
    }
  }
  if (!providerID || !modelID) return null;

  const matches = Array.isArray(raw.matches)
    ? raw.matches
        .filter((m): m is Record<string, unknown> => isRecord(m) && typeof m.label === "string")
        .slice(0, 5)
        .map((m) => ({
          label: m.label as string,
          model: typeof m.model === "string" ? m.model : (m.label as string),
          ...(typeof m.family === "string" ? { family: m.family } : {}),
          probability: typeof m.probability === "number" && Number.isFinite(m.probability) ? m.probability : null,
        }))
    : [];

  const history: VerificationHistoryEntry[] = Array.isArray(raw.history)
    ? raw.history
        .filter((h): h is Record<string, unknown> => isRecord(h) && typeof h.checkedAt === "number")
        .slice(0, HISTORY_LIMIT)
        .map((h) => ({
          checkedAt: h.checkedAt as number,
          label: typeof h.label === "string" ? h.label : null,
          probability: typeof h.probability === "number" && Number.isFinite(h.probability) ? h.probability : null,
          decision: typeof h.decision === "string" ? h.decision : null,
          mismatch:
            h.mismatch === "match" || h.mismatch === "mismatch" || h.mismatch === "low_confidence"
              ? h.mismatch
              : "unknown",
        }))
    : [];

  const rawLabel = typeof raw.label === "string" ? raw.label : null;
  const label = rawLabel && !INVALID_DUBIAS_LABELS.has(rawLabel) ? rawLabel : null;
  const probability = typeof raw.probability === "number" && Number.isFinite(raw.probability) ? raw.probability : null;
  const decision = typeof raw.decision === "string" ? raw.decision : null;
  const topMatch = matches[0] && !INVALID_DUBIAS_LABELS.has(matches[0].label) ? matches[0] : (label ? { label, model: label, probability } : null);
  const mismatch =
    raw.mismatch === "match" || raw.mismatch === "mismatch" || raw.mismatch === "low_confidence"
      ? raw.mismatch
      : classifyVerificationMismatch({ id: modelID }, topMatch, decision);
  const ccfp = isRecord(raw.ccfp) && typeof raw.ccfp.decision === "string" ? (raw.ccfp as unknown as VerificationRecord["ccfp"]) : undefined;
  const style = isRecord(raw.style) && typeof raw.style.decision === "string" ? (raw.style as unknown as StyleClassificationResult) : undefined;

  return {
    ref,
    providerID,
    modelID,
    ...(typeof raw.variant === "string" ? { variant: raw.variant } : {}),
    label,
    probability,
    decision,
    matches: matches.filter((m) => !INVALID_DUBIAS_LABELS.has(m.label)),
    mismatch,
    free: raw.free === true,
    source: raw.source === "auto" || raw.source === "pill" ? raw.source : "manual",
    ...(raw.staleDetector === true ? { staleDetector: true } : {}),
    attempts: typeof raw.attempts === "number" && Number.isFinite(raw.attempts) ? Math.max(1, raw.attempts) : 1,
    checkedAt: typeof raw.checkedAt === "number" && Number.isFinite(raw.checkedAt) ? raw.checkedAt : Date.now(),
    ...(typeof raw.errorStage === "string" ? { errorStage: raw.errorStage } : {}),
    ...(typeof raw.lastErrorStage === "string" ? { lastErrorStage: raw.lastErrorStage } : {}),
    ...(typeof raw.errorMessage === "string" && raw.errorMessage.trim() ? { errorMessage: raw.errorMessage.slice(0, 240) } : {}),
    ...(ccfp ? { ccfp } : {}),
    ...(style ? { style } : {}),
    ...(history.length ? { history } : {}),
  };
}

function normalizeStyleTemplate(raw: unknown): StyleTemplate | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.id !== "string" || !raw.id.trim()) return null;
  if (raw.probeVersion !== STYLE_PROBE_VERSION) return null;
  if (!Array.isArray(raw.vector) || raw.vector.length !== STYLE_VECTOR_DIM) return null;
  if (!raw.vector.every((v) => typeof v === "number" && Number.isFinite(v))) return null;
  return {
    id: normalizeModelKey(raw.id),
    displayName: typeof raw.displayName === "string" && raw.displayName.trim() ? raw.displayName : raw.id,
    family: typeof raw.family === "string" ? raw.family : null,
    providerSource: typeof raw.providerSource === "string" && raw.providerSource.trim() ? raw.providerSource : "local",
    probeVersion: STYLE_PROBE_VERSION,
    sampleCount: typeof raw.sampleCount === "number" && Number.isInteger(raw.sampleCount) && raw.sampleCount > 0 ? raw.sampleCount : 1,
    vector: raw.vector as number[],
    ...(typeof raw.intraSim === "number" && Number.isFinite(raw.intraSim) ? { intraSim: raw.intraSim } : { intraSim: null }),
    capturedAt: typeof raw.capturedAt === "number" && Number.isFinite(raw.capturedAt) ? raw.capturedAt : Date.now(),
    ...(isRecord(raw.signals) ? { signals: raw.signals as unknown as StyleTemplate["signals"] } : {}),
  };
}

export class StudioStore {
  private readonly backend: StorageBackendLike | undefined;
  private readonly defaults: StudioSettings;
  private settingsCache: StudioSettings | null = null;
  private verificationCache: Record<string, VerificationRecord> | null = null;
  private styleBankCache: Record<string, StyleTemplate> | null = null;
  private writeQueue: Promise<unknown> = Promise.resolve();

  constructor(backend: StorageBackendLike | undefined, options: PluginOptionsSnapshot) {
    this.backend = backend;
    this.defaults = defaultSettings(options);
  }

  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.writeQueue.then(fn, fn);
    this.writeQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  async getSettings(): Promise<StudioSettings> {
    if (this.settingsCache) return this.settingsCache;
    if (!this.backend) {
      this.settingsCache = this.defaults;
      return this.settingsCache;
    }
    try {
      const raw = await this.backend.get(SETTINGS_KEY);
      this.settingsCache = sanitizeSettings(raw, this.defaults);
    } catch {
      this.settingsCache = this.defaults;
    }
    return this.settingsCache;
  }

  async updateSettings(patch: Partial<StudioSettings>): Promise<StudioSettings> {
    return this.serialize(async () => {
      const current = await this.getSettings();
      const merged = sanitizeSettings(
        {
          ...current,
          ...patch,
          providerDiscoverOverrides: patch.providerDiscoverOverrides ?? current.providerDiscoverOverrides,
        },
        this.defaults,
      );
      this.settingsCache = merged;
      if (this.backend) {
        await this.backend.set(SETTINGS_KEY, merged).catch(() => {});
      }
      return merged;
    });
  }

  async setProviderDiscoverOverride(providerID: string, discover: boolean | undefined): Promise<StudioSettings> {
    const current = await this.getSettings();
    const nextOverrides = { ...current.providerDiscoverOverrides };
    if (discover === undefined) delete nextOverrides[providerID];
    else nextOverrides[providerID] = discover;
    return this.updateSettings({ providerDiscoverOverrides: nextOverrides });
  }

  async getModelEndpoints(): Promise<Record<string, ModelEndpointMode>> {
    const raw = await this.backend?.get(MODEL_ENDPOINTS_KEY);
    if (!isRecord(raw)) return {};
    return Object.fromEntries(Object.entries(raw).filter((entry): entry is [string, ModelEndpointMode] => {
      const [ref, mode] = entry;
      if (!isEndpointMode(mode) || mode === "auto" || ref.length > 2048) return false;
      try {
        const ids = JSON.parse(ref);
        return Array.isArray(ids) && ids.length === 2 && ids.every(id => typeof id === "string" && id.length > 0);
      } catch { return false; }
    }));
  }

  async setModelEndpoint(ref: string, mode: ModelEndpointMode): Promise<Record<string, ModelEndpointMode>> {
    return this.serialize(async () => {
      if (!this.backend) throw new Error("Persistent endpoint storage unavailable");
      const next = await this.getModelEndpoints();
      if (mode === "auto") delete next[ref];
      else next[ref] = mode;
      await this.backend.set(MODEL_ENDPOINTS_KEY, next);
      return next;
    });
  }

  async listVerifications(): Promise<Record<string, VerificationRecord>> {
    if (this.verificationCache) return { ...this.verificationCache };
    const loaded: Record<string, VerificationRecord> = {};
    if (this.backend) {
      try {
        const raw = await this.backend.get(VERIFICATION_KEY);
        if (isRecord(raw)) {
          for (const [ref, entry] of Object.entries(raw)) {
            const normalized = normalizeVerificationEntry(ref, entry);
            if (normalized) loaded[ref] = normalized;
          }
        }
      } catch {
        // start empty on read failure
      }
    }
    this.verificationCache = loaded;
    return { ...loaded };
  }

  private pruneAndPersist(records: Record<string, VerificationRecord>): Promise<void> {
    const refs = Object.keys(records);
    if (refs.length > VERIFICATION_LIMIT) {
      refs.sort((a, b) => (records[a]?.checkedAt ?? 0) - (records[b]?.checkedAt ?? 0));
      for (const stale of refs.slice(0, refs.length - VERIFICATION_LIMIT)) {
        delete records[stale];
      }
    }
    this.verificationCache = records;
    if (!this.backend) return Promise.resolve();
    return this.backend.set(VERIFICATION_KEY, records).catch(() => {});
  }

  async saveVerification(ref: string, entry: Partial<VerificationRecord>): Promise<VerificationRecord> {
    return this.serialize(async () => {
      const records = await this.listVerifications();
      const prev = records[ref];
      const normalized = normalizeVerificationEntry(ref, {
        ...entry,
        checkedAt: entry.checkedAt ?? Date.now(),
        attempts: entry.attempts ?? (prev?.attempts ?? 0) + 1,
      });
      if (!normalized) throw new Error("Invalid verification record");

      const prevHistory = prev?.history ?? [];
      const newHistItem: VerificationHistoryEntry = {
        checkedAt: normalized.checkedAt,
        label: normalized.label,
        probability: normalized.probability,
        decision: normalized.decision,
        mismatch: normalized.mismatch,
      };
      const history = [newHistItem, ...prevHistory].slice(0, HISTORY_LIMIT);
      const saved: VerificationRecord = { ...normalized, history };
      records[ref] = saved;
      await this.pruneAndPersist(records);
      return saved;
    });
  }

  async importVerifications(
    incoming: Record<string, Partial<VerificationRecord>>,
  ): Promise<{ readonly imported: number; readonly total: number }> {
    return this.serialize(async () => {
      const records = await this.listVerifications();
      let imported = 0;
      for (const [ref, raw] of Object.entries(incoming)) {
        const normalized = normalizeVerificationEntry(ref, raw);
        if (!normalized) continue;
        const existing = records[ref];
        if (!existing || normalized.checkedAt > existing.checkedAt) {
          records[ref] = normalized;
          imported++;
        }
      }
      if (imported > 0) await this.pruneAndPersist(records);
      return { imported, total: Object.keys(records).length };
    });
  }

  async clearVerifications(ref?: string): Promise<void> {
    return this.serialize(async () => {
      const records = await this.listVerifications();
      if (ref) {
        delete records[ref];
        await this.pruneAndPersist(records);
        return;
      }
      this.verificationCache = {};
      if (this.backend?.remove) {
        await this.backend.remove(VERIFICATION_KEY).catch(() => {});
      } else if (this.backend) {
        await this.backend.set(VERIFICATION_KEY, {}).catch(() => {});
      }
    });
  }

  private async loadUserStyleBank(): Promise<Record<string, StyleTemplate>> {
    if (this.styleBankCache) return { ...this.styleBankCache };
    const loaded: Record<string, StyleTemplate> = {};
    if (this.backend) {
      try {
        const raw = await this.backend.get(STYLE_BANK_KEY);
        if (isRecord(raw)) {
          for (const [k, entry] of Object.entries(raw)) {
            const norm = normalizeStyleTemplate(entry);
            if (norm) loaded[norm.id || normalizeModelKey(k)] = norm;
          }
        }
      } catch {
        // start empty on read failure
      }
    }
    this.styleBankCache = loaded;
    return { ...loaded };
  }

  async listStyleBank(): Promise<StyleTemplate[]> {
    const userBank = await this.loadUserStyleBank();
    const merged = new Map<string, StyleTemplate>();
    for (const seed of SEED_STYLE_TEMPLATES) {
      merged.set(normalizeModelKey(seed.id), seed);
    }
    for (const [id, tpl] of Object.entries(userBank)) {
      merged.set(id, tpl);
    }
    return [...merged.values()].sort((a, b) => b.capturedAt - a.capturedAt);
  }

  async enrollStyleTemplate(input: {
    readonly id: string;
    readonly displayName?: string;
    readonly family?: string | null;
    readonly providerSource: string;
    readonly vector: readonly number[];
    readonly signals?: StyleTemplate["signals"];
  }): Promise<{ readonly template: StyleTemplate; readonly bank: StyleTemplate[] }> {
    return this.serialize(async () => {
      if (!Array.isArray(input.vector) || input.vector.length !== STYLE_VECTOR_DIM) {
        throw new Error(`Invalid style vector length (expected ${STYLE_VECTOR_DIM}).`);
      }
      const key = normalizeModelKey(input.id);
      if (!key) throw new Error("Invalid model ID for style bank enrollment.");
      const userBank = await this.loadUserStyleBank();
      const seedExisting = SEED_STYLE_TEMPLATES.find((s) => normalizeModelKey(s.id) === key);
      const merged = mergeStyleTemplate(userBank[key] ?? seedExisting, {
        id: key,
        displayName: input.displayName?.trim() || input.id,
        family: input.family ?? null,
        providerSource: input.providerSource,
        vector: input.vector,
        ...(input.signals ? { signals: input.signals } : {}),
      });
      userBank[key] = merged;
      const keys = Object.keys(userBank);
      if (keys.length > STYLE_BANK_LIMIT) {
        keys.sort((a, b) => (userBank[a]?.capturedAt ?? 0) - (userBank[b]?.capturedAt ?? 0));
        for (const stale of keys.slice(0, keys.length - STYLE_BANK_LIMIT)) delete userBank[stale];
      }
      this.styleBankCache = userBank;
      if (this.backend) await this.backend.set(STYLE_BANK_KEY, userBank).catch(() => {});
      return { template: merged, bank: await this.listStyleBank() };
    });
  }

  async removeStyleTemplate(id: string): Promise<StyleTemplate[]> {
    return this.serialize(async () => {
      const key = normalizeModelKey(id);
      const userBank = await this.loadUserStyleBank();
      if (key && key in userBank) {
        delete userBank[key];
        this.styleBankCache = userBank;
        if (this.backend) await this.backend.set(STYLE_BANK_KEY, userBank).catch(() => {});
      }
      return this.listStyleBank();
    });
  }
}
