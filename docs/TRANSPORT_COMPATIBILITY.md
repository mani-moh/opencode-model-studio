# Generation compatibility evidence

Release v1.0.0 keeps host text generation and changes only a selected model's transport package when explicitly selected or supported by unambiguous discovery evidence. It adds no direct generation transport or endpoint probes.

The published OpenCode V2 [server plugin guide](https://opencode.ai/docs/build/plugins/server#generate-experimental) and installed SDK 2.5.1 were inspected. The installed `ExperimentalGenerateTextInput` accepts `prompt` and optional `model` containing `providerID`, `id` and optional `variant`. This matches the normal generation RPC request. The implementation accepts both direct `{text}` and wrapped `{data:{text}}` responses for host compatibility.

The existing single retry on an explicit missing-instructions error is retained. It supplies a `system` field, which is not declared by the pinned 2.5.1 text-generation input contract. Synthetic tests establish that the retry is bounded and failures are sanitized; they do not establish that this host version forwards that field. A fresh provider failure would be needed before choosing a different transport or changing fingerprint prompts.

The reported `agentr/gpt-6.2-sol` HTTP 400 remains unconfirmed. An earlier error required Responses, and existing per-model Responses configuration is preserved. A later generic model-stage HTTP 400 does not establish its cause or imply that streaming is required. Release verification sends no paid model calls, and no live failure reproduction was authorized within that restriction. The interface retains fixed, actionable categories for protocol, authentication, billing, rate limits, timeout, unsupported parameters and provider failures.

Endpoint detection adds zero requests and zero generated tokens. That guarantee concerns the endpoint selection feature; user-triggered fingerprint checks and generation remain model calls with provider-controlled prices.
