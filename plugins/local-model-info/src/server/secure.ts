import { createHash } from "node:crypto";

export const PROVIDER_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

export function validateProviderId(providerID: string): string | null {
  if (!PROVIDER_ID_RE.test(providerID)) {
    return "Invalid provider ID. Use up to 128 letters, digits, hyphens, or underscores.";
  }
  return null;
}

export function legacyEnvName(providerID: string): string {
  return `OPENCODE_LOCAL_${providerID.toUpperCase().replaceAll(/[^A-Z0-9]/g, "_")}_API_KEY`;
}

export type BaseUrlCheckResult =
  | { readonly ok: true; readonly url: URL }
  | { readonly ok: false; readonly message: string };

/**
 * Policy for base URLs supplied through add/edit provider (before any network request
 * or config write): absolute http(s), no embedded user/password, no query string,
 * no fragment, and bounded length. Credentials belong in the credential store.
 */
export function checkBaseURL(raw: string): BaseUrlCheckResult {
  if (raw.length === 0 || raw.length > 2048) {
    return { ok: false, message: "Enter an HTTP or HTTPS base URL up to 2048 characters." };
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, message: "Invalid Base URL. Please enter a full URL (including https://)." };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, message: "Invalid Base URL. Only http:// and https:// endpoints are supported." };
  }
  if (url.username || url.password) {
    return { ok: false, message: "Base URL must not embed credentials. Use the API key field instead." };
  }
  if (url.search || raw.includes("?")) {
    return {
      ok: false,
      message: "Base URL must not contain a query string. Use the API key field instead.",
    };
  }
  if (url.hash || raw.includes("#")) {
    return { ok: false, message: "Base URL must not contain a fragment (#...)." };
  }
  return { ok: true, url };
}

export function isHttpUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export function originOf(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    return new URL(raw).origin;
  } catch {
    return undefined;
  }
}

export function displayURL(raw: string): string {
  try {
    const url = new URL(raw);
    return `${url.origin}${url.pathname}`.replace(/\/+$/, "");
  } catch {
    return "[invalid URL]";
  }
}

export function urlSecrets(raw: string): string[] {
  try {
    const url = new URL(raw);
    return [...url.searchParams.values(), url.username, url.password].filter((value) => value.length > 0);
  } catch {
    return [];
  }
}

export function fingerprint(secret: string | undefined): string {
  if (!secret) return "none";
  return createHash("sha256").update(secret).digest("hex").slice(0, 32);
}

function variants(secret: string): string[] {
  const out = new Set<string>();
  const add = (value: string) => {
    if (value.length > 0) out.add(value);
  };
  for (const base of [secret, secret.trim()]) {
    add(base);
    add(encodeURIComponent(base));
    add(encodeURI(base));
    add(JSON.stringify(base).slice(1, -1));
    add(Buffer.from(base, "utf8").toString("base64"));
    add(Buffer.from(base, "utf8").toString("base64url"));
  }
  return [...out].sort((a, b) => b.length - a.length);
}

const MIN_REDACT_LENGTH = 4;
const GENERIC: ReadonlyArray<readonly [RegExp, string]> = [
  [/Bearer\s+[^\s"',;]+/gi, "Bearer [REDACTED]"],
  [/\b(api[_-]?key|apikey|access[_-]?token|token|secret|password|key)(["']?\s*[=:]\s*["']?)[^\s"'&,;}]+/gi, "$1$2[REDACTED]"],
  [/sk-[A-Za-z0-9_-]{4,}/g, "sk-[REDACTED]"],
];

function redactKnown(message: string, secrets: readonly string[]): string | undefined {
  let text = message;
  for (const secret of secrets) {
    if (!secret) continue;
    const trimmed = secret.trim();
    if (trimmed.length < MIN_REDACT_LENGTH) {
      if (trimmed.length > 0 && text.toLowerCase().includes(trimmed.toLowerCase())) return undefined;
      continue;
    }
    for (const variant of variants(secret)) {
      const escaped = variant.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      text = text.replace(new RegExp(escaped, "gi"), "[REDACTED]");
    }
  }
  return text;
}

const WITHHELD = "[diagnostic withheld: it may contain a credential]";

export function redact(message: string, secrets: readonly string[] = []): string {
  let text = redactKnown(message, secrets);
  if (text === undefined) return WITHHELD;
  for (const [pattern, replacement] of GENERIC) {
    text = text.replace(pattern, replacement);
  }
  return text;
}

export function containsSecret(value: string, secrets: readonly string[]): boolean {
  return redactKnown(value, secrets) !== value;
}

export class SafeError extends Error {
  readonly code: string;
  constructor(message: string, code = "error") {
    super(message);
    this.code = code;
    this.name = "SafeError";
  }
}

export class CancelledError extends SafeError {
  constructor(message = "Operation cancelled") {
    super(message, "cancelled");
    this.name = "CancelledError";
  }
}

export function safeMessage(error: unknown, secrets: readonly string[] = []): string {
  if (error instanceof SafeError) return redact(error.message, secrets);
  const name = typeof error === "object" && error !== null ? String((error as { name?: unknown }).name ?? "") : "";
  if (name === "AbortError" || name === "TimeoutError") return "request timed out or was cancelled";
  return "unexpected error";
}
