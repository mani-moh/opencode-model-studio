import type { CatalogModel, VerificationMatch, VerificationMismatch } from "./types.js";

export function isConfigZeroUnverified(model: Pick<CatalogModel, "id" | "price">): boolean {
  return (
    model.price?.input === 0 &&
    model.price?.output === 0 &&
    model.price?.source !== "Provider API" &&
    !/(:free|-free)$/i.test(model.id)
  );
}

/**
 * Only treats models as confirmed free when the provider API explicitly reports
 * zero input and output prices, or the model ID explicitly carries a `:free` /
 * `-free` tier suffix. Config/discovery `$0` defaults are excluded unless
 * `allowConfigZero` is explicitly enabled in settings.
 */
export function isConfirmedFreeModel(
  model: Pick<CatalogModel, "id" | "price">,
  allowConfigZero = false,
): boolean {
  if (!model.price || model.price.input !== 0 || model.price.output !== 0) {
    return /(:free|-free)$/i.test(model.id);
  }
  if (allowConfigZero) return true;
  if (model.price.source === "Provider API") return true;
  return /(:free|-free)$/i.test(model.id);
}

const NON_CHAT_MODEL_RE =
  /\b(?:embed(?:ding)?s?|rerank(?:er)?|moderation|whisper|transcribe|tts|speech|audio-only|dall-?e|sdxl|stable-diffusion|flux|imagen|veo|sora|lyria|midjourney|illustrious|pony|voyage-\d|voyage-(?:code|law|finance|multilingual|lite|large)|toolcall|content-safety|safety-guard|riva-translate|ising-calibration)\b/i;

export function isAutoVerifiableChatModel(model: Pick<CatalogModel, "id" | "name">): boolean {
  return !NON_CHAT_MODEL_RE.test(`${model.id} ${model.name ?? ""}`);
}

const FAMILY_RULES: ReadonlyArray<readonly [string, RegExp]> = [
  ["claude", /\bclaude\b|anthropic/i],
  ["gpt-oss", /\bgpt[-_.\s]?oss\b/i],
  ["gpt", /\bgpt[-_.\s]?\d|\bo[134](?:-|\b)|chatgpt|openai/i],
  ["gemini", /\bgemini\b/i],
  ["gemma", /\bgemma\b/i],
  ["deepseek", /\bdeepseek\b/i],
  ["qwen", /\bqwen\b|qwq/i],
  ["llama", /\bllama\b|meta-llama/i],
  ["muse", /\bmuse\b/i],
  ["flint", /\bflint\b|\brecursive\b/i],
  ["mistral", /\bmistral\b|\bdevstral\b|\bcodestral\b|\bmixtral\b/i],
  ["glm", /\bglm\b|chatglm|zhipu|z-ai/i],
  ["grok", /\bgrok\b|xai/i],
  ["minimax", /\bminimax\b/i],
  ["kimi", /\bkimi\b|\bmoonshot\b/i],
  ["nemotron", /\bnemotron\b/i],
  ["cohere", /\bcommand\b|\bcohere\b/i],
  ["mimo", /\bmimo\b/i],
  ["phi", /\bphi[-_.\s]?\d/i],
  ["nova", /\bamazon\b.*\bnova\b|\bnova-(?:pro|lite|micro|premier)\b/i],
  ["ergo", /\bergo\b/i],
  ["jamba", /\bjamba\b/i],
  ["step", /\bstep[-_.\s]?\d/i],
  ["ernie", /\bernie\b/i],
  ["doubao", /\bdoubao\b|\bseed\b/i],
  ["hunyuan", /\bhunyuan\b|\bhy\d\b/i],
  ["openpangu", /\bopenpangu\b|\bpangu\b/i],
  ["swe", /\bswe[-_.\s]?\d/i],
  ["mercury", /\bmercury\b/i],
  ["lfm", /\blfm\b|\bliquid\b/i],
];

// Routing/umbrella aliases advertise no single model family, so any detected model is plausible.
// Do NOT match tier suffixes like `:free` on real models (e.g. `meta/muse-ember-1.1:free`).
const GENERIC_ALIAS = /^(?:openrouter\/free|free-coding|auto|free|router|default|fallback)$/i;

function isGenericAlias(modelId: string): boolean {
  const trimmed = modelId.trim();
  if (GENERIC_ALIAS.test(trimmed)) return true;
  const slash = trimmed.lastIndexOf("/");
  const base = slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
  return GENERIC_ALIAS.test(base);
}

function normalizedSlug(value: string | null | undefined): string {
  if (!value) return "";
  const cleaned = value
    .trim()
    .toLowerCase()
    .replace(/^~/, "")
    .replace(/(:free|-free)$/i, "");
  const slash = cleaned.lastIndexOf("/");
  return (slash >= 0 ? cleaned.slice(slash + 1) : cleaned).replace(/[^a-z0-9]+/g, "");
}

export function extractModelFamily(value: string | null | undefined): string | null {
  if (!value) return null;
  for (const [family, pattern] of FAMILY_RULES) {
    if (pattern.test(value)) return family;
  }
  return null;
}

export function classifyVerificationMismatch(
  model: { readonly id: string; readonly name?: string; readonly metadata?: Record<string, unknown> | null },
  topMatch: VerificationMatch | null | undefined,
  decision: string | null | undefined,
): VerificationMismatch {
  if (decision === "not_model" || decision === "failed" || decision === "unscorable") {
    return "unknown";
  }
  if (!topMatch || topMatch.probability == null || !Number.isFinite(topMatch.probability) || topMatch.probability < 0.5) {
    return "low_confidence";
  }

  const canonical = typeof model.metadata?.canonical_slug === "string" ? model.metadata.canonical_slug : "";
  const advertisedRaw = `${model.id} ${model.name ?? ""} ${canonical}`;
  if (isGenericAlias(model.id)) {
    return "unknown";
  }

  // Direct slug match catches models whose family is newer than FAMILY_RULES.
  const advSlug = normalizedSlug(model.id);
  const detSlug = normalizedSlug(topMatch.model) || normalizedSlug(topMatch.label);
  if (advSlug.length >= 4 && detSlug.length >= 4 && (advSlug === detSlug || advSlug.startsWith(detSlug) || detSlug.startsWith(advSlug))) {
    return "match";
  }

  const advertisedFamily = extractModelFamily(advertisedRaw);
  const detectedFamily =
    extractModelFamily(topMatch.family) ??
    extractModelFamily(topMatch.label) ??
    extractModelFamily(topMatch.model);

  if (!advertisedFamily || !detectedFamily) {
    return "unknown";
  }
  if (advertisedFamily === detectedFamily) {
    return "match";
  }
  return topMatch.probability >= 0.65 ? "mismatch" : "low_confidence";
}
