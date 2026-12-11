export interface ModelPrice {
  readonly input: number | null;
  readonly output: number | null;
  readonly currency: string | null;
  readonly source: string;
  readonly unit: string;
}

export interface ModelLimit {
  readonly context: number | null;
  readonly output: number | null;
  readonly contextSource: string;
  readonly outputSource: string;
}

export interface CatalogModel {
  readonly endpoint?: import("./endpoints.js").ModelEndpointInfo;
  readonly id: string;
  readonly providerID: string;
  readonly name: string;
  readonly provider: string;
  readonly price: ModelPrice;
  readonly limit: ModelLimit;
  readonly variants: readonly string[];
  readonly capabilities: Record<string, unknown>;
  readonly catalogPrices: readonly Record<string, unknown>[];
  readonly metadata: Record<string, unknown> | null;
  readonly selectionKey: string;
}

export interface CatalogProvider {
  readonly id: string;
  readonly name: string;
  readonly status?: string;
  readonly updatedAt: string | null;
  readonly limits: Record<string, unknown> | null;
  readonly metadata: Record<string, unknown> | null;
}

export interface CatalogResponse {
  readonly models: CatalogModel[];
  readonly providers: CatalogProvider[];
  readonly updatedAt: string;
  readonly usage: unknown;
}

export interface AAModelRecord {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly creator: string | null;
  readonly version: string | null;
  readonly evaluations: Record<string, number | null>;
  readonly costPerTask: number | null;
  readonly benchmarkCosts: Record<string, unknown> | null;
  readonly pricing: Record<string, unknown> | null;
  readonly speed: number | null;
  readonly latency: number | null;
  readonly firstAnswer: number | null;
  readonly performanceSource: string;
  readonly performance: Record<string, unknown> | null;
  readonly releaseDate: string | null;
  readonly reasoning: boolean;
  readonly openWeights: boolean;
  readonly trustedAccess: boolean;
  readonly modalities: Record<string, unknown> | null;
  readonly context: number | null;
  readonly openrouterID: string | null;
}

export interface AAResponse {
  readonly status: string;
  readonly models: AAModelRecord[];
  readonly tier?: string | null;
  readonly version?: string | null;
  readonly quota?: {
    readonly limit?: string | null;
    readonly remaining?: string | null;
    readonly reset?: string | null;
  } | null;
  readonly updatedAt?: string;
  readonly source?: string;
  readonly stale?: boolean;
  readonly retryAt?: string;
}

export interface AAMatchResult {
  readonly record: AAModelRecord;
  readonly method: string;
  readonly confidence: number;
}

export interface EnrichedModel extends CatalogModel {
  readonly analysis?: AAModelRecord;
  readonly matchMethod?: string;
  readonly matchConfidence?: number;
  readonly rank?: number | null;
  readonly rankTotal?: number;
}

export interface ModelMetrics {
  readonly score: number | null;
  readonly taskCost: number | null;
  readonly totalCost: number | null;
  readonly costPerPoint: number | null;
}

export interface WorkloadConfig {
  readonly input?: number;
  readonly output?: number;
  readonly tasks?: number;
  readonly currency?: string;
}

export type VerificationFilter = "" | "verified" | "mismatch" | "unverified" | "failed" | "not_model";

export interface ExplorerFilters {
  readonly query?: string;
  readonly provider?: string;
  readonly version?: string;
  readonly benchmark?: string;
  readonly scoreOrder?: "high" | "low";
  readonly currency?: string;
  readonly sort?: string;
  readonly sortDirection?: "asc" | "desc";
  readonly favorites?: boolean;
  readonly compareOnly?: boolean;
  readonly compared?: readonly string[];
  readonly matched?: "" | "yes" | "no";
  readonly freeOnly?: boolean;
  readonly verification?: VerificationFilter;
  readonly tools?: boolean;
  readonly image?: boolean;
  readonly reasoning?: boolean;
  readonly open?: boolean;
  readonly apiPrices?: boolean;
  readonly maxInput?: number | string | null;
  readonly maxOutput?: number | string | null;
  readonly minContext?: number | string | null;
  readonly minScore?: number | string | null;
  readonly minSpeed?: number | string | null;
  readonly maxLatency?: number | string | null;
}

export type ConfigScope = "global" | "project";
export type ProviderScope = ConfigScope | "builtin";
export type AuthSource = "credential" | "env" | "settings" | "none";
export type DiscoveryMode = "auto" | "opt-in" | "explicit" | "native" | "disabled";

export interface ManagedProviderInfo {
  readonly id: string;
  readonly name: string;
  readonly baseURL: string;
  readonly package: string;
  readonly scope: ProviderScope;
  readonly inGlobalConfig: boolean;
  readonly inProjectConfig: boolean;
  readonly authSource: AuthSource;
  readonly discoveryMode: DiscoveryMode;
  readonly discoverOverride?: boolean;
  readonly modelCount: number;
  readonly dynamicModelCount: number;
  readonly status: string;
  readonly lastError?: string;
  readonly refreshedAt?: number;
  readonly pending?: boolean;
  readonly isDefaultModelProvider?: boolean;
}

export interface ProvidersListResponse {
  readonly providers: ManagedProviderInfo[];
  readonly globalConfigPath: string;
  readonly projectConfigPath: string | null;
  readonly defaultModel: string | null;
}

export interface ProviderTestResult {
  readonly ok: boolean;
  readonly modelCount?: number;
  readonly sampleModels?: string[];
  readonly latencyMs?: number;
  readonly pricingDetected?: boolean;
  readonly message: string;
}

export interface ProviderSaveResult {
  readonly ok: boolean;
  readonly code?: "invalid" | "duplicate" | "approval_required" | "discovery_failed" | "config_error" | "conflict" | "cancelled";
  readonly message: string;
  readonly modelCount?: number;
  readonly configPath?: string;
  readonly credentialStored?: boolean;
  readonly warnings?: string[];
}

export interface ProviderRemoveResult {
  readonly ok: boolean;
  readonly code?: "invalid" | "not_found" | "default_model" | "config_error" | "conflict" | "cancelled";
  readonly message: string;
  readonly configPath?: string;
  readonly cleanedDiscover?: boolean;
}

export interface ProviderRefreshResult {
  readonly providerCount: number;
  readonly totalModels: number;
  readonly failures: number;
  readonly updatedProviderIds: string[];
  readonly warnings: string[];
  readonly errors: string[];
  readonly providers: Array<{
    readonly id: string;
    readonly baseURL: string;
    readonly models: number;
    readonly modelIDs: string[];
    readonly refreshedAt?: number;
    readonly lastError?: string;
    readonly pending?: boolean;
  }>;
  readonly cancelled?: boolean;
}

import type { CcfpResult } from "./ccfingerprint.js";
import type { StyleClassificationResult, StyleTemplate } from "./style-classifier.js";

export type { CcfpResult, StyleClassificationResult, StyleTemplate };

export interface VerificationMatch {
  readonly label: string;
  readonly model: string;
  readonly family?: string;
  readonly probability: number | null;
}

export type VerificationMismatch = "match" | "mismatch" | "low_confidence" | "unknown";
export type VerificationSource = "auto" | "manual" | "pill";
export type VerificationMethod = "dubias" | "ccfp" | "style" | "both";

export interface VerificationProvenance {
  readonly host: "opencode" | "hermes";
  readonly route?: string;
  readonly endpoint?: "responses" | "chat-completions";
}

export interface VerificationHistoryEntry {
  readonly provenance?: VerificationProvenance;
  readonly checkedAt: number;
  readonly label: string | null;
  readonly probability: number | null;
  readonly decision: string | null;
  readonly mismatch: VerificationMismatch;
}

export interface VerificationRecord {
  readonly provenance?: VerificationProvenance;
  readonly ref: string;
  readonly providerID: string;
  readonly modelID: string;
  readonly variant?: string;
  readonly label: string | null;
  readonly probability: number | null;
  readonly decision: string | null;
  readonly matches: VerificationMatch[];
  readonly mismatch: VerificationMismatch;
  readonly free: boolean;
  readonly source: VerificationSource;
  readonly staleDetector?: boolean;
  readonly attempts: number;
  readonly checkedAt: number;
  readonly errorStage?: string;
  readonly lastErrorStage?: string;
  readonly errorMessage?: string;
  readonly ccfp?: CcfpResult;
  readonly style?: StyleClassificationResult;
  readonly history?: VerificationHistoryEntry[];
}

export interface StudioSettings {
  readonly aaUsePro: boolean;
  readonly universalReasoningEfforts: boolean;
  readonly defaultProviderScope: ConfigScope;
  readonly displayStyle: "slug" | "name";
  readonly providerDiscoverOverrides: Record<string, boolean>;
}

export interface CheckProgress {
  readonly ref: string;
  readonly method?: VerificationMethod;
  readonly stage: "detector" | "sampling" | "scoring";
  readonly samplesDone: number;
  readonly samplesTotal: number;
  readonly staleDetector?: boolean;
  readonly startedAt: number;
}
