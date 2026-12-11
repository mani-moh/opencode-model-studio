import { createMemo, createRoot, createSignal } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import type { Context, MountedSession, ServerRef } from "@opencode/plugin/gui";
import {
  DEFAULT_BENCHMARK,
  buildAAIndex,
  filterModels,
  matchAnalysis,
  modelRef,
  rankModels,
} from "../../shared/explorer.js";
import { StudioRpc } from "../../shared/rpc.js";
import type { ModelEndpointMode } from "../../shared/endpoints.js";
import type {
  AAResponse,
  CatalogModel,
  CatalogResponse,
  CcfpResult,
  CheckProgress,
  ConfigScope,
  EnrichedModel,
  ExplorerFilters,
  ManagedProviderInfo,
  ProviderRefreshResult,
  ProviderRemoveResult,
  ProviderSaveResult,
  ProviderTestResult,
  ProvidersListResponse,
  StudioSettings,
  StyleClassificationResult,
  StyleTemplate,
  VerificationMethod,
  VerificationRecord,
  WorkloadConfig,
} from "../../shared/types.js";
import { STYLE_VECTOR_DIM } from "../../shared/style-classifier.js";
import { SEED_STYLE_TEMPLATES } from "../../shared/style-seed-bank.js";
import { runCcfpCheck } from "./ccfpDetector.js";
import { isAutoVerifiableChatModel, isConfirmedFreeModel } from "../../shared/verification.js";
import { checkFailureMessage, extractFailureReason, runVerificationCheck } from "./detector.js";
import { runStyleCheck } from "./styleDetector.js";

const LEGACY_VERIFY_DB_KEY = "local-model-info:verification-db:v1";

export function formatCount(value: number | null | undefined): string {
  return value == null ? "—" : Number(value).toLocaleString();
}

export function formatPrice(value: number | null | undefined, currency?: string | null): string {
  if (value == null) return "—";
  if (value === 0) return "$0";
  const prefix = typeof currency === "string" && currency !== "USD" ? `${currency} ` : "$";
  return `${prefix}${Number(value).toLocaleString(undefined, { maximumFractionDigits: 4 })}`;
}

export function formatRelativeTime(ts: number | undefined | null): string {
  if (!ts || !Number.isFinite(ts)) return "Never";
  const diff = Date.now() - ts;
  if (diff < 60_000) return "just now";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  return `${Math.floor(diff / 86_400_000)}d ago`;
}

export interface StudioClientState {
  readonly catalog: () => CatalogResponse | null;
  readonly catalogLoading: () => boolean;
  readonly catalogStatus: () => string;
  readonly analysis: () => AAResponse | null;
  readonly analysisLoading: () => boolean;
  readonly analysisStatus: () => string;
  readonly providersData: () => ProvidersListResponse | null;
  readonly providersLoading: () => boolean;
  readonly settings: () => StudioSettings;
  readonly verifications: Readonly<Record<string, VerificationRecord>>;
  readonly styleBank: () => StyleTemplate[];
  readonly activeChecks: Readonly<Record<string, CheckProgress>>;
  readonly favorites: () => string[];
  readonly compared: () => string[];
  readonly filters: () => ExplorerFilters;
  readonly workload: () => WorkloadConfig;
  readonly autoQueueRunning: () => boolean;
  readonly autoQueuePaused: () => boolean;
  readonly autoQueueRemaining: () => number;
  readonly aaIndex: () => ReturnType<typeof buildAAIndex> | null;
  readonly enrichedModels: () => EnrichedModel[];
  readonly rankedModels: () => EnrichedModel[];
  readonly filteredModels: () => EnrichedModel[];
  loadCatalog: (refresh?: boolean) => Promise<void>;
  loadAnalysis: (refresh?: boolean) => Promise<void>;
  loadProviders: () => Promise<void>;
  loadVerifications: () => Promise<void>;
  loadStyleBank: () => Promise<void>;
  loadSettings: () => Promise<void>;
  updateSettings: (patch: Partial<StudioSettings>) => Promise<StudioSettings>;
  connectAnalysis: (key: string) => Promise<{ readonly connected: boolean; readonly status?: string }>;
  toggleFavorite: (ref: string) => void;
  toggleCompare: (ref: string) => { readonly ok: boolean; readonly reason?: string };
  clearCompare: () => void;
  setFilters: (next: ExplorerFilters | ((prev: ExplorerFilters) => ExplorerFilters)) => void;
  resetFilters: () => void;
  setWorkload: (next: WorkloadConfig | ((prev: WorkloadConfig) => WorkloadConfig)) => void;
  verifyModel: (
    model: Pick<CatalogModel, "providerID" | "id" | "name" | "price" | "metadata"> & { readonly variant?: string },
    source: "auto" | "manual" | "pill",
    method?: VerificationMethod,
  ) => Promise<VerificationRecord | null>;
  enrollStyleReference: (
    model: Pick<CatalogModel, "providerID" | "id" | "name" | "price" | "metadata"> & { readonly variant?: string },
    existingStyle?: StyleClassificationResult,
  ) => Promise<StyleTemplate | null>;
  removeStyleReference: (id: string) => Promise<void>;
  verifyMissingFreeModels: () => void;
  pauseAutoQueue: () => void;
  resumeAutoQueue: () => void;
  clearVerifications: (ref?: string) => Promise<void>;
  testProvider: (input: { readonly providerID?: string; readonly baseURL: string; readonly apiKey?: string }) => Promise<ProviderTestResult>;
  saveProvider: (input: {
    readonly providerID: string;
    readonly baseURL: string;
    readonly name?: string;
    readonly apiKey?: string;
    readonly scope?: ConfigScope;
    readonly overwrite?: boolean;
    readonly discover?: boolean;
  }) => Promise<ProviderSaveResult>;
  removeProvider: (input: { readonly providerID: string; readonly scope?: ConfigScope }) => Promise<ProviderRemoveResult>;
  refreshProviders: (providerID?: string) => Promise<ProviderRefreshResult>;
  setModelEndpoint: (model: Pick<CatalogModel, "id" | "providerID">, mode: ModelEndpointMode) => Promise<void>;
  dispose: () => void;
}

const DEFAULT_SETTINGS: StudioSettings = {
  aaUsePro: false,
  autoVerifyFree: false,
  autoVerifyConcurrency: 1,
  autoVerifyStaleDays: 30,
  autoVerifyAllowConfigZero: false,
  universalReasoningEfforts: true,
  defaultProviderScope: "global",
  displayStyle: "slug",
  providerDiscoverOverrides: {},
};

export interface StudioSessionTarget {
  readonly key?: string;
  readonly server: ServerRef;
  readonly directory: string;
}

const instances = new Map<string, StudioClientState>();

export function getStudioStore(session: StudioSessionTarget): StudioClientState {
  const scopeKey = `${session.server.id ?? ""}\0${session.directory}`;
  const existing = instances.get(scopeKey);
  if (existing) return existing;

  const sessionLike = {
    key: session.key ?? scopeKey,
    server: session.server,
    directory: session.directory,
  };

  return createRoot((disposeRoot) => {
  const client = sessionLike.server.client.rpc(StudioRpc) as any;
  const locationOpt = { location: { directory: sessionLike.directory } };
  const favKey = `local-model-info:favorites:${sessionLike.server.id ?? ""}:${sessionLike.directory}`;

  let initialFavs: string[] = [];
  try {
    const parsed = JSON.parse(localStorage.getItem(favKey) ?? "[]");
    if (Array.isArray(parsed)) initialFavs = parsed.filter((r): r is string => typeof r === "string").slice(0, 2000);
  } catch {
    initialFavs = [];
  }

  const [catalog, setCatalog] = createSignal<CatalogResponse | null>(null);
  const [catalogLoading, setCatalogLoading] = createSignal(false);
  const [catalogStatus, setCatalogStatus] = createSignal("Catalog ready");
  const [analysis, setAnalysis] = createSignal<AAResponse | null>(null);
  const [analysisLoading, setAnalysisLoading] = createSignal(false);
  const [analysisStatus, setAnalysisStatus] = createSignal("AA not loaded");
  const [providersData, setProvidersData] = createSignal<ProvidersListResponse | null>(null);
  const [providersLoading, setProvidersLoading] = createSignal(false);
  const [settings, setSettings] = createSignal<StudioSettings>(DEFAULT_SETTINGS);
  const [verifications, setVerifications] = createStore<Record<string, VerificationRecord>>({});
  const [styleBank, setStyleBank] = createSignal<StyleTemplate[]>([...SEED_STYLE_TEMPLATES]);
  const [activeChecks, setActiveChecks] = createStore<Record<string, CheckProgress>>({});
  const [favorites, setFavorites] = createSignal<string[]>(initialFavs);
  const [compared, setCompared] = createSignal<string[]>([]);
  const [filters, setFilters] = createSignal<ExplorerFilters>({
    currency: "USD",
    benchmark: DEFAULT_BENCHMARK,
    sort: "name",
  });
  const [workload, setWorkload] = createSignal<WorkloadConfig>({ input: 1000, output: 500, tasks: 1 });
  const [autoQueueRunning, setAutoQueueRunning] = createSignal(false);
  const [autoQueuePaused, setAutoQueuePaused] = createSignal(false);
  const [autoQueueRemaining, setAutoQueueRemaining] = createSignal(0);

  let catalogController: AbortController | undefined;
  let catalogSeq = 0;
  let aaController: AbortController | undefined;
  let aaSeq = 0;
  let migratedLegacyDb = false;
  let autoQueueActive = false;
  let settingsReady: Promise<void> | undefined;

  const aaIndex = createMemo(() => {
    const records = analysis()?.models;
    return records?.length ? buildAAIndex(records) : null;
  });

  const enrichedModels = createMemo<EnrichedModel[]>(() => {
    const models = catalog()?.models ?? [];
    const records = analysis()?.models ?? [];
    const idx = aaIndex();
    if (!models.length) return [];
    if (!records.length || !idx) return models;
    return models.map((model) => {
      const match = matchAnalysis(model, records, idx);
      return match
        ? { ...model, analysis: match.record, matchMethod: match.method, matchConfidence: match.confidence }
        : model;
    });
  });

  const rankedModels = createMemo<EnrichedModel[]>(() => {
    const f = filters();
    return rankModels(enrichedModels(), f.benchmark || DEFAULT_BENCHMARK, f.scoreOrder || "high");
  });

  const filteredModels = createMemo<EnrichedModel[]>(() => {
    const f = filters();
    return filterModels(
      rankedModels(),
      { ...f, compared: compared() },
      favorites(),
      workload(),
      verifications,
    );
  });

  async function migrateLegacyVerificationsIfNeeded() {
    if (migratedLegacyDb) return;
    migratedLegacyDb = true;
    try {
      const raw = localStorage.getItem(LEGACY_VERIFY_DB_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Record<string, any>;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
      const toImport: Record<string, Partial<VerificationRecord>> = {};
      for (const [ref, entry] of Object.entries(parsed)) {
        if (!entry || typeof entry !== "object") continue;
        try {
          const [providerID, modelID] = JSON.parse(ref) as [string, string];
          if (!providerID || !modelID) continue;
          toImport[ref] = {
            ref,
            providerID,
            modelID,
            label: typeof entry.label === "string" ? entry.label : null,
            probability: typeof entry.probability === "number" ? entry.probability : null,
            decision: typeof entry.decision === "string" ? entry.decision : null,
            matches: entry.label
              ? [{ label: entry.label, model: entry.label, probability: entry.probability ?? null }]
              : [],
            free: entry.free === true,
            source: "auto",
            attempts: entry.attempts ?? 1,
            checkedAt: entry.checkedAt ?? Date.now(),
            ...(entry.errorStage ? { errorStage: entry.errorStage } : {}),
            ...(entry.lastErrorStage ? { lastErrorStage: entry.lastErrorStage } : {}),
          };
        } catch {
          // skip malformed legacy ref
        }
      }
      if (Object.keys(toImport).length > 0) {
        await client.verificationImport({ records: toImport }, locationOpt).catch(() => {});
      }
    } catch {
      // ignore migration errors
    }
  }

  async function loadVerifications() {
    await migrateLegacyVerificationsIfNeeded();
    try {
      const res = await client.verificationList({}, locationOpt);
      if (res?.records && typeof res.records === "object") {
        setVerifications(reconcile(res.records));
      }
    } catch {
      // ignore
    }
  }

  async function loadStyleBank() {
    try {
      const res = await client.styleBankList?.({}, locationOpt);
      if (Array.isArray(res?.templates)) {
        setStyleBank(res.templates as StyleTemplate[]);
      }
    } catch {
      // keep pre-seeded templates if RPC unavailable
    }
  }

  async function loadSettings() {
    try {
      const res = await client.settingsGet({}, locationOpt);
      if (res && typeof res === "object") setSettings(res as StudioSettings);
    } catch {
      // ignore
    }
  }

  async function updateSettings(patch: Partial<StudioSettings>): Promise<StudioSettings> {
    const prev = settings();
    const res = (await client.settingsUpdate(patch, locationOpt)) as StudioSettings;
    if (res) setSettings(res);
    if (patch.aaUsePro !== undefined && patch.aaUsePro !== prev.aaUsePro) {
      void loadAnalysis(false);
    }
    if (
      (patch.universalReasoningEfforts !== undefined && patch.universalReasoningEfforts !== prev.universalReasoningEfforts) ||
      (patch.displayStyle !== undefined && patch.displayStyle !== prev.displayStyle)
    ) {
      void loadCatalog(false);
    }
    return res ?? settings();
  }

  async function loadCatalog(refresh = false, catalogOnly = false) {
    catalogController?.abort();
    catalogController = new AbortController();
    const signal = catalogController.signal;
    const seq = ++catalogSeq;
    setCatalogLoading(true);
    setCatalogStatus(refresh ? "Refreshing provider API metadata…" : "Loading provider catalog…");
    try {
      if (!catalog() && !catalogOnly) {
        const initial = (await client.catalog({ catalogOnly: true }, { ...locationOpt, signal })) as CatalogResponse;
        if (signal.aborted || seq !== catalogSeq) return;
        setCatalog(initial);
        const available = new Set(initial.models.map(modelRef));
        setCompared((prev) => prev.filter((ref) => available.has(ref)));
      }
      const updated = (await client.catalog({ refresh, ...(catalogOnly ? { catalogOnly: true } : {}) }, { ...locationOpt, signal })) as CatalogResponse;
      if (signal.aborted || seq !== catalogSeq) return;
      setCatalog(updated);
      const available = new Set(updated.models.map(modelRef));
      setCompared((prev) => prev.filter((ref) => available.has(ref)));
      setCatalogStatus(
        `Updated ${new Date(updated.updatedAt).toLocaleTimeString()} · ${updated.models.length.toLocaleString()} models across ${updated.providers.length} providers`,
      );
      // Wait for server settings before deciding whether background auto-verification is enabled.
      if (settingsReady) await settingsReady;
      if (signal.aborted || seq !== catalogSeq) return;
      if (!catalogOnly && settings().autoVerifyFree && !autoQueuePaused()) {
        void scheduleFreeChecks(updated.models);
      }
    } catch {
      if (!signal.aborted && seq === catalogSeq) {
        setCatalogStatus("Metadata request failed — catalog models remain selectable.");
      }
    } finally {
      if (seq === catalogSeq) setCatalogLoading(false);
    }
  }

  async function loadAnalysis(refresh = false) {
    aaController?.abort();
    aaController = new AbortController();
    const signal = aaController.signal;
    const seq = ++aaSeq;
    setAnalysisLoading(true);
    setAnalysisStatus("Loading Artificial Analysis benchmarks…");
    try {
      const res = (await client.analysis(
        { refresh, pro: settings().aaUsePro },
        { ...locationOpt, signal },
      )) as AAResponse;
      if (signal.aborted || seq !== aaSeq) return;
      setAnalysis(res);
      setAnalysisStatus(
        `${res.status} · ${res.models?.length ?? 0} AA configs${res.tier ? ` (${res.tier})` : ""}${res.stale ? " · stale cache" : ""}${res.quota?.remaining != null ? ` · ${res.quota.remaining} req left` : ""}`,
      );
    } catch {
      if (!signal.aborted && seq === aaSeq) {
        setAnalysisStatus("Artificial Analysis unavailable.");
      }
    } finally {
      if (seq === aaSeq) setAnalysisLoading(false);
    }
  }

  async function loadProviders() {
    setProvidersLoading(true);
    try {
      const res = (await client.providersList({}, locationOpt)) as ProvidersListResponse;
      if (res?.providers) setProvidersData(res);
    } catch {
      // ignore
    } finally {
      setProvidersLoading(false);
    }
  }

  async function connectAnalysis(key: string) {
    const res = (await client.connectAnalysis({ key }, locationOpt)) as { connected: boolean; status?: string };
    if (res?.connected) void loadAnalysis(true);
    return res;
  }

  function toggleFavorite(ref: string) {
    setFavorites((prev) => {
      const next = prev.includes(ref) ? prev.filter((item) => item !== ref) : [...prev, ref];
      try {
        localStorage.setItem(favKey, JSON.stringify(next));
      } catch {
        // best-effort persistence
      }
      return next;
    });
  }

  function toggleCompare(ref: string): { ok: boolean; reason?: string } {
    const current = compared();
    if (current.includes(ref)) {
      setCompared(current.filter((item) => item !== ref));
      return { ok: true };
    }
    if (current.length >= 4) {
      return { ok: false, reason: "Comparison supports up to four models. Remove one first." };
    }
    setCompared([...current, ref]);
    return { ok: true };
  }

  function clearCompare() {
    setCompared([]);
  }

  function resetFilters() {
    setFilters((prev) => ({
      currency: prev.currency || "USD",
      benchmark: DEFAULT_BENCHMARK,
      sort: "name",
    }));
  }

  async function verifyModel(
    model: Pick<CatalogModel, "providerID" | "id" | "name" | "price" | "metadata"> & { readonly variant?: string },
    source: "auto" | "manual" | "pill",
    method: VerificationMethod = "dubias",
  ): Promise<VerificationRecord | null> {
    const ref = modelRef(model);
    const prev = verifications[ref];
    const free = isConfirmedFreeModel(model, settings().autoVerifyAllowConfigZero);

    if (method === "ccfp" || method === "both") {
      let ccfpResult: CcfpResult;
      try {
        ccfpResult = await runCcfpCheck({
          session: sessionLike,
          model,
          ref,
          source,
          onProgress: (p) => setActiveChecks(ref, { ...p, method }),
          onClearProgress: () => {
            if (method === "ccfp") setActiveChecks(ref, undefined!);
          },
        });
      } catch (err: any) {
        ccfpResult = {
          decision: "failed",
          datasetVersion: "2.7.0",
          datasetUpdated: "2026-12",
          claimedIdentity: null,
          declaredIdentity: null,
          estimatedCutoff: null,
          capabilityScore: null,
          capabilityPassed: 0,
          capabilityTotal: 4,
          knowledgePassed: 0,
          knowledgeTotal: 3,
          probesAnswered: 0,
          probesTotal: 8,
          reasons: [],
          checkedAt: Date.now(),
          errorMessage: extractFailureReason(err, err?.checkStage ?? "model"),
        };
      }
      const baseRecord: VerificationRecord = prev
        ? { ...prev, ccfp: ccfpResult, checkedAt: Date.now() }
        : {
            ref,
            providerID: model.providerID,
            modelID: model.id,
            ...(model.variant ? { variant: model.variant } : {}),
            label: null,
            probability: null,
            decision: null,
            matches: [],
            mismatch: "unknown",
            free,
            source,
            attempts: 1,
            checkedAt: Date.now(),
            ccfp: ccfpResult,
          };
      setVerifications(ref, baseRecord);
      void client.verificationSave({ ref, entry: baseRecord }, locationOpt).catch(() => {});
      if (method === "ccfp") return baseRecord;
    }

    if (method === "style") {
      let styleResult: StyleClassificationResult | undefined;
      try {
        styleResult = await runStyleCheck({
          session: sessionLike,
          model,
          ref,
          bank: styleBank(),
          source,
          onProgress: (p) => setActiveChecks(ref, { ...p, method }),
          onClearProgress: () => setActiveChecks(ref, undefined!),
        });
      } catch (err: any) {
        styleResult = {
          probeVersion: "style-v1",
          decision: "failed",
          topModel: null,
          topDisplayName: null,
          topSimilarity: null,
          topProbability: null,
          claimedSimilarity: null,
          claimedInBank: false,
          margin: null,
          probesAnswered: 0,
          probesTotal: 6,
          matches: [],
          signals: { jsonRawValid: false, jsonFenced: false, usesLatex: false, usesCodeFence: false, usesTypeHints: false },
          vector: [],
          checkedAt: Date.now(),
          errorMessage: extractFailureReason(err, err?.checkStage ?? "model"),
        };
      }
      const baseRecord: VerificationRecord = prev
        ? { ...prev, style: styleResult, checkedAt: Date.now() }
        : {
            ref,
            providerID: model.providerID,
            modelID: model.id,
            ...(model.variant ? { variant: model.variant } : {}),
            label: null,
            probability: null,
            decision: null,
            matches: [],
            mismatch: "unknown",
            free,
            source,
            attempts: 1,
            checkedAt: Date.now(),
            style: styleResult,
          };
      setVerifications(ref, baseRecord);
      void client.verificationSave({ ref, entry: baseRecord }, locationOpt).catch(() => {});
      return baseRecord;
    }

    const latest = verifications[ref] ?? prev;
    try {
      const record = await runVerificationCheck({
        session: sessionLike,
        model,
        ref,
        free,
        source,
        prevAttempts: latest?.attempts ?? 0,
        prevLabel: latest?.label ?? null,
        onProgress: (p) => setActiveChecks(ref, { ...p, method }),
        onClearProgress: () => setActiveChecks(ref, undefined!),
      });
      const merged: VerificationRecord = {
        ...record,
        ...(latest?.ccfp ? { ccfp: latest.ccfp } : {}),
        ...(latest?.style ? { style: latest.style } : {}),
      };
      setVerifications(ref, merged);
      void client.verificationSave({ ref, entry: merged }, locationOpt).catch(() => {});
      return merged;
    } catch (error: any) {
      if (error?.alreadyRunning) return null;
      const stage = error?.checkStage ?? "model";
      const reason = extractFailureReason(error, stage);
      const attempts = (latest?.attempts ?? 0) + 1;
      const failedRecord: VerificationRecord = latest?.label
        ? { ...latest, attempts, lastErrorStage: stage, errorMessage: reason, checkedAt: latest.checkedAt }
        : {
            ref,
            providerID: model.providerID,
            modelID: model.id,
            ...(model.variant ? { variant: model.variant } : {}),
            label: null,
            probability: null,
            decision: "failed",
            matches: [],
            mismatch: "unknown",
            free,
            source,
            attempts,
            checkedAt: Date.now(),
            errorStage: stage,
            errorMessage: reason,
            ...(latest?.ccfp ? { ccfp: latest.ccfp } : {}),
            ...(latest?.style ? { style: latest.style } : {}),
          };
      setVerifications(ref, failedRecord);
      void client.verificationSave({ ref, entry: failedRecord }, locationOpt).catch(() => {});
      if (source !== "auto" && method !== "both") {
        throw Object.assign(new Error(checkFailureMessage(error, stage)), { cause: error });
      }
      return failedRecord;
    }
  }

  async function enrollStyleReference(
    model: Pick<CatalogModel, "providerID" | "id" | "name" | "price" | "metadata"> & { readonly variant?: string },
    existingStyle?: StyleClassificationResult,
  ): Promise<StyleTemplate | null> {
    const ref = modelRef(model);
    let style = existingStyle;
    if (!style || style.vector.length !== STYLE_VECTOR_DIM || style.probesAnswered < 4) {
      const rec = await verifyModel(model, "manual", "style");
      style = rec?.style;
    }
    if (!style || style.vector.length !== STYLE_VECTOR_DIM || style.probesAnswered < 4) {
      throw new Error(style?.errorMessage || "Not enough style probe responses to create a reference template.");
    }
    const res = await client.styleBankEnroll(
      {
        id: model.id,
        displayName: model.name || model.id,
        providerSource: model.providerID,
        vector: [...style.vector],
        signals: style.signals,
      },
      locationOpt,
    );
    if (Array.isArray(res?.bank)) {
      setStyleBank(res.bank as StyleTemplate[]);
    }
    return (res?.template as StyleTemplate) ?? null;
  }

  async function removeStyleReference(id: string): Promise<void> {
    const res = await client.styleBankRemove({ id }, locationOpt).catch(() => null);
    if (Array.isArray(res?.bank)) setStyleBank(res.bank as StyleTemplate[]);
  }

  async function scheduleFreeChecks(models: readonly CatalogModel[]) {
    if (autoQueueActive || autoQueuePaused()) return;
    const cfg = settings();
    const staleMs = cfg.autoVerifyStaleDays * 24 * 60 * 60 * 1000;
    const due = (model: CatalogModel) => {
      if (!isConfirmedFreeModel(model, cfg.autoVerifyAllowConfigZero)) return false;
      if (!isAutoVerifiableChatModel(model)) return false;
      const entry = verifications[modelRef(model)];
      if (!entry || entry.free !== true) return true;
      const age = Date.now() - (entry.checkedAt ?? 0);
      if (age > staleMs) return true;
      return entry.decision === "failed" && (entry.attempts ?? 0) < 3 && age > 60 * 60 * 1000;
    };

    const queue = models
      .filter(due)
      .sort((a, b) => Number(b.providerID === "openrouter") - Number(a.providerID === "openrouter"));
    if (!queue.length) return;

    autoQueueActive = true;
    setAutoQueueRunning(true);
    setAutoQueueRemaining(queue.length);
    const providerFailures = new Map<string, number>();
    const workers = Math.max(1, Math.min(2, cfg.autoVerifyConcurrency || 1));
    try {
      await Promise.all(
        Array.from({ length: workers }, async () => {
          while (queue.length && !autoQueuePaused()) {
            const next = queue.shift()!;
            if ((providerFailures.get(next.providerID) ?? 0) >= 2) {
              setAutoQueueRemaining(queue.length);
              continue;
            }
            try {
              const rec = await verifyModel(next, "auto");
              if (rec?.decision === "failed" || rec?.errorStage) {
                providerFailures.set(next.providerID, (providerFailures.get(next.providerID) ?? 0) + 1);
              } else if (rec) {
                providerFailures.set(next.providerID, 0);
              }
            } catch {
              providerFailures.set(next.providerID, (providerFailures.get(next.providerID) ?? 0) + 1);
            } finally {
              setAutoQueueRemaining(queue.length);
            }
          }
        }),
      );
    } finally {
      autoQueueActive = false;
      setAutoQueueRunning(false);
      setAutoQueueRemaining(0);
    }
  }

  function verifyMissingFreeModels() {
    setAutoQueuePaused(false);
    const models = catalog()?.models;
    if (models?.length) void scheduleFreeChecks(models);
  }

  function pauseAutoQueue() {
    setAutoQueuePaused(true);
  }

  function resumeAutoQueue() {
    setAutoQueuePaused(false);
    const models = catalog()?.models;
    if (models?.length) void scheduleFreeChecks(models);
  }

  async function clearVerifications(ref?: string) {
    if (ref) setVerifications(ref, undefined!);
    else {
      for (const key of Object.keys(verifications)) setVerifications(key, undefined!);
    }
    await client.verificationClear(ref ? { ref } : {}, locationOpt).catch(() => {});
  }

  async function testProvider(input: { readonly providerID?: string; readonly baseURL: string; readonly apiKey?: string }) {
    return (await client.providerTest(input, locationOpt)) as ProviderTestResult;
  }

  async function saveProvider(input: {
    readonly providerID: string;
    readonly baseURL: string;
    readonly name?: string;
    readonly apiKey?: string;
    readonly scope?: ConfigScope;
    readonly overwrite?: boolean;
    readonly discover?: boolean;
  }) {
    const res = (await client.providerSave(input, locationOpt)) as ProviderSaveResult;
    if (res?.ok) {
      await Promise.all([loadProviders(), loadCatalog(true)]);
    }
    return res;
  }

  async function removeProvider(input: { readonly providerID: string; readonly scope?: ConfigScope }) {
    const res = (await client.providerRemove(input, locationOpt)) as ProviderRemoveResult;
    if (res?.ok) {
      await Promise.all([loadProviders(), loadCatalog(false)]);
    }
    return res;
  }

  async function refreshProviders(providerID?: string) {
    const res = (await client.providerRefresh(providerID ? { providerID, clearCache: true } : { clearCache: true }, locationOpt)) as ProviderRefreshResult;
    await Promise.all([loadProviders(), loadCatalog(true)]);
    return res;
  }

  async function setModelEndpoint(model: Pick<CatalogModel, "id" | "providerID">, mode: ModelEndpointMode) {
    const result = await client.modelEndpointSet({ providerID: model.providerID, modelID: model.id, mode }, locationOpt);
    if (!result?.ok) throw new Error(result?.message || "Could not update the model endpoint.");
    await loadCatalog(false, true);
  }

  // Subscribe to server RPC push events when supported by client
  const unsubs: Array<() => void> = [];
  try {
    if (client.events?.on) {
      unsubs.push(client.events.on("catalogUpdated", () => void loadCatalog(false)));
      unsubs.push(client.events.on("modelEndpointUpdated", () => void loadCatalog(false, true)));
      unsubs.push(client.events.on("providersUpdated", () => void loadProviders()));
      unsubs.push(client.events.on("verificationUpdated", () => void loadVerifications()));
      unsubs.push(client.events.on("settingsUpdated", () => void loadSettings()));
    }
  } catch {
    // ignore in minimal mocks
  }

  // Hydrate initial store state eagerly
  settingsReady = loadSettings();
  void loadVerifications();
  void loadStyleBank();

  const state: StudioClientState = {
    catalog,
    catalogLoading,
    catalogStatus,
    analysis,
    analysisLoading,
    analysisStatus,
    providersData,
    providersLoading,
    settings,
    verifications,
    styleBank,
    activeChecks,
    favorites,
    compared,
    filters,
    workload,
    autoQueueRunning,
    autoQueuePaused,
    autoQueueRemaining,
    aaIndex,
    enrichedModels,
    rankedModels,
    filteredModels,
    loadCatalog,
    loadAnalysis,
    loadProviders,
    loadVerifications,
    loadStyleBank,
    loadSettings,
    updateSettings,
    connectAnalysis,
    toggleFavorite,
    toggleCompare,
    clearCompare,
    setFilters,
    resetFilters,
    setWorkload,
    verifyModel,
    enrollStyleReference,
    removeStyleReference,
    verifyMissingFreeModels,
    pauseAutoQueue,
    resumeAutoQueue,
    clearVerifications,
    testProvider,
    saveProvider,
    removeProvider,
    refreshProviders,
    setModelEndpoint,
    dispose() {
      catalogController?.abort();
      aaController?.abort();
      for (const unsub of unsubs) unsub();
      instances.delete(scopeKey);
      disposeRoot();
    },
  };

  instances.set(scopeKey, state);
  return state;
  });
}

export function getFallbackStudioStore(ctx: Context): StudioClientState | null {
  const current = ctx.sessions.current();
  if (current) return getStudioStore(current);
  const listed = ctx.sessions.list().find((s) => typeof s.location?.directory === "string" && s.location.directory.length > 0);
  if (listed?.location?.directory) {
    return getStudioStore({ key: listed.key, server: listed.server, directory: listed.location.directory });
  }
  const first = instances.values().next();
  return first.done ? null : first.value;
}

export function clearAllStudioStores(): void {
  for (const inst of instances.values()) inst.dispose();
  instances.clear();
}
