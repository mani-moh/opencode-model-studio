declare module "*dubias-detector.cjs" {
  export interface Challenge {
    readonly id: string;
    readonly expected_count: number;
    readonly prompt: string;
  }

  export interface DetectorModelMeta {
    readonly id: string;
    readonly display_name: string;
    readonly family: string;
    readonly family_name: string;
    readonly response_count: number;
  }

  export interface DetectorBank {
    readonly built_at: string;
    readonly models: readonly DetectorModelMeta[];
  }

  export interface DecodedDetector {
    readonly schema: string;
    readonly bank_built_at: string;
    readonly model_ids: readonly string[];
    readonly response_counts: readonly number[];
    readonly base_sha256?: string;
    readonly calibration_sha256?: string;
  }

  export interface SharedOutputSample {
    readonly text: string;
    readonly expected_count: number;
  }

  export interface SharedAnalysisCandidate {
    readonly model: string;
    readonly display_name?: string;
    readonly family?: string;
    readonly family_name?: string;
    readonly score?: number;
    readonly probability: number | null;
  }

  export interface SharedAnalysisResult {
    readonly decision: "not_model" | "unscorable" | "partial" | string | null;
    readonly prediction?: string;
    readonly prediction_name?: string | null;
    readonly family_prediction?: string;
    readonly family_prediction_name?: string;
    readonly probability: number | null;
    readonly results?: readonly SharedAnalysisCandidate[];
    readonly used_outputs?: number;
  }

  export function generateChallenges(count?: number, exclude?: readonly number[]): Challenge[];
  export function decodeDetector(bytes: Uint8Array): DecodedDetector;
  export function analyzeSharedOutputs(
    outputs: readonly SharedOutputSample[],
    bank: DetectorBank,
    detector: DecodedDetector,
    options?: { readonly allowPartial?: boolean },
  ): SharedAnalysisResult;
  export function parseNumbers(text: string): number[];
}
