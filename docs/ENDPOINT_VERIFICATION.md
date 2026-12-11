# Per-model endpoint controls

Date: 2026-12-11.

## Behavior

Open a model in Model Studio and use **API endpoint → Protocol for this model**. Responses and Chat Completions override only that model's transport package. Provider default uses the provider's configured package. Automatic preserves an explicitly configured model package; otherwise it uses unambiguous supported-protocol metadata from that provider's existing dynamic discovery inventory, falling back to the provider package.

Preferences are stored under a separate plugin storage key. Provider configuration, credentials, headers, body settings, reasoning variants and verification history are not rewritten. Writes are serialized so simultaneous edits to different models do not erase each other; a storage failure reports failure before changing the active transport.

## Detection budget and evidence

Detection adds **zero requests and zero generated tokens**. It inspects metadata returned by the discovery request already performed. It does not probe endpoints, issue empty POSTs, generate completions or infer protocol from a model name. This statement concerns the incremental detection work; third-party providers control billing policies for their existing discovery endpoints.

Recognized fields are `api_type`, `apiType`, `endpoint`, `endpoint_type`, `supported_endpoints`, `supported_endpoint_types`, and `endpoints` (arrays). Only fixed protocol names and relative standard paths are recognized. Multiple recognized protocols, conflicts, missing fields, unknown values, remote URLs and arbitrary package names do not trigger a switch.

New API's `supported_endpoint_types` uses `openai` for Chat Completions and `openai-response` for Responses. Sources consulted through Context7: [model listing](https://github.com/QuantumNous/new-api/blob/main/controller/model.go), [model DTO](https://github.com/QuantumNous/new-api/blob/main/relaykit/dto/pricing.go), and [endpoint metadata editor](https://github.com/QuantumNous/new-api/blob/main/web/src/features/models/components/drawers/model-mutate-drawer.tsx). This is provider-declared capability, not a successful live compatibility test.

Cached hints apply only when their discovery source matches the current provider endpoint/package/integration. A cached hint from another endpoint cannot silently select a transport.

## Verification record

The original 24 current/server tests passed before implementation. New tests were observed failing before implementation, then passing. They cover metadata ambiguity and fixed tokens, durable/concurrent saves, persistence failure, per-model isolation, restoration of configured/provider defaults, sensitive-field preservation, invalid inputs, incompatible providers, stale endpoint cache rejection and a save path with HTTP requests blocked.

Full build and typecheck passed. All five endpoint tests plus the original current/server tests pass (29/29), including discovery-budget coverage proving only the existing discovery/catalog GETs occur and provider credentials are not sent to the public catalog. Full suite: 91/107 passed; the same 16 historical GUI tests fail because their VM harness rejects `solid-js/store`.

Release 1.0.0 follow-up: the obsolete GUI harness was migrated to the current Solid renderer/store, including endpoint pending/save/error/retry/read-only behaviors. The rebuilt complete suite now passes **114/114 without skips**, including extracted-package checks. The earlier 91/107 count above is historical evidence for the endpoint implementation commit.

Independent review found two issues, both reproduced with failing tests and fixed: Automatic now also preserves a package supplied by an earlier model transform, and mixed declarations involving other/unknown protocols remain unknown rather than selecting Responses. Live installation checks are recorded separately after publication.

## Limits

- Only configured OpenAI-compatible text providers can switch protocols. Arbitrary endpoint URLs, Anthropic Messages, legacy prompt Completions, embeddings, images and other protocol implementations are outside this change.
- Choosing Responses does not establish the model's identity, pricing, availability or support for every reasoning/tool parameter.
- Existing installations need the updated build. Existing explicit model packages continue to win in Automatic mode.
- Historical verification records remain intact. Changing an endpoint does not reinterpret old scores as new observations.
