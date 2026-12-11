export const CHAT_PACKAGE = "@opencode/ai/providers/openai-compatible";
export const RESPONSES_PACKAGE = `${CHAT_PACKAGE}/responses`;

export type EndpointProtocol = "responses" | "chat-completions";
export type ModelEndpointMode = EndpointProtocol | "auto" | "provider-default";
export interface ModelEndpointInfo {
  readonly mode: ModelEndpointMode;
  readonly effective: EndpointProtocol | null;
  readonly detected: EndpointProtocol | null;
  readonly source: "manual" | "configured" | "metadata" | "provider";
  readonly editable: boolean;
}

export function isEndpointMode(value: unknown): value is ModelEndpointMode {
  return value === "auto" || value === "provider-default" || value === "responses" || value === "chat-completions";
}

export function packageProtocol(pkg: unknown): EndpointProtocol | undefined {
  if (pkg === RESPONSES_PACKAGE) return "responses";
  if (pkg === CHAT_PACKAGE || pkg === "@ai-sdk/openai-compatible" || pkg === "aisdk:@ai-sdk/openai-compatible") {
    return "chat-completions";
  }
  return undefined;
}

export function protocolPackage(protocol: EndpointProtocol): string {
  return protocol === "responses" ? RESPONSES_PACKAGE : CHAT_PACKAGE;
}

/** Only fixed tokens/paths are evidence; remote URLs and package names never become executable settings. */
export function detectEndpoint(metadata: unknown): EndpointProtocol | undefined {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return undefined;
  const raw = metadata as Record<string, unknown>;
  const protocols = new Set<EndpointProtocol>();
  const values = [raw.api_type, raw.apiType, raw.endpoint, raw.endpoint_type];
  for (const field of [raw.supported_endpoints, raw.supported_endpoint_types, raw.endpoints]) {
    if (field === undefined) continue;
    if (!Array.isArray(field) || field.length > 100) return undefined;
    // New API names the chat route "openai" specifically in supported_endpoint_types.
    values.push(...field.map(value => field === raw.supported_endpoint_types && value === "openai" ? "chat-completions" : value));
  }
  for (const value of values) {
    if (value === undefined) continue;
    if (typeof value !== "string") return undefined;
    if (["responses", "/responses", "/v1/responses", "openai-response"].includes(value)) protocols.add("responses");
    else if (["chat-completions", "chat_completions", "chat/completions", "/chat/completions", "/v1/chat/completions"].includes(value)) {
      protocols.add("chat-completions");
    } else return undefined;
  }
  return protocols.size === 1 ? [...protocols][0] : undefined;
}
