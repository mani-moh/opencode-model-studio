# Hermes port verification — v1.1.0

The implementation is verified in the isolated worktree. It has not replaced live plugins, changed live configuration, repointed the scheduled writer, or been published. Full installed Desktop/Webapp acceptance is still pending.

## Evidence

| Check | Result | Coverage |
| --- | --- | --- |
| Node suites, including integration/embed tests | 163 passed, no skips | Shared catalog/filters/ranking/cost/CSV, providers, endpoints, detectors, style bank, AA, history, native routes/selection, surfaces, cancellation, relay and packages |
| Python backend suites on Windows | 56 passed, 4 pinned-host checks skipped locally | Locked storage, corruption refusal, provider scopes, migration, origin boundaries, process/cancellation, routing and shared-core RPC |
| Real AWS Hermes revision `2e0157dd930767521e3f9ed1a7f61a7b59a0576d` | 4 passed | Named and auxiliary resolver agreement, real main-chat Responses argument builder, exact verification variant settings, plugin registration/disposal |
| Migration integration suite | 20 passed | Read-only export, original state preservation, redaction, worker contract and scheduled-writer conflict |
| TypeScript typecheck and OpenCode/Hermes builds | Passed | Shared code, native frontend/core, preserved embed built using existing locked dependencies |
| Real extracted native package | Passed | Every file hash, standalone Node settings call, Python service import, malformed worker rejection, frontend bundle and integrations |
| Compiled native UI in Chromium | Passed with synthetic data | Catalog, inspector, endpoint save, settings and verification tab; removed automatic-check controls absent; zero generation calls and no console errors |

Pinned checks use a temporary Hermes profile and fake provider clients. They call the real resolver and request builders without sending inference. The verification test replaces the redundant upstream endpoint-body lookup because importing its agent initializer provisions a separate profile runtime; Studio's own effective body/header handling is exercised by the test.

## Review fixes

Each issue below was reproduced with a failing regression before its fix:

1. Origin changes now refuse existing model/variant headers as well as provider headers, even when a replacement key is supplied.
2. Main-chat Responses overrides convert token and reasoning fields to Responses names; the real pinned transport builder verifies the final arguments.
3. Verification binds both runtime and auxiliary resolution to its explicitly requested effort, preserving that variant's body and headers.
4. Provider saving merges discovery models in the same mutation as its configuration write. Cached metadata retains the saved route identity and cannot certify an interleaved replacement endpoint.
5. Imported configured prices reach the catalog without discovery, retaining configuration provenance and workload/filter/comparison behavior.

Additional regressions cover arbitrary Responses body forwarding, cached-client isolation, the packaged worker, and old `autoVerifyFree: true` settings issuing zero automatic checks. Historical automatic-check evidence remains readable; automatic checking and its settings/queue UI are removed at the owner's request.

## Deployment requirements and remaining acceptance

- The pinned Hermes revision requires `plugins.isolation: in_process` for actual-chat compatibility hooks. Model Studio refuses plugin-host registration before partial functionality can load. Do not override managed isolation policy.
- Node 20 or newer must be available to the gateway, or configured through `HERMES_MODEL_STUDIO_NODE`/the plugin node setting. An isolated, checksum-verified Node runtime was used for AWS tests.
- Migrated scalar settings without a Responses representation fail before inference. The original definitions remain in the recovery snapshot for review.
- Live Desktop/Webapp/embed rendering, OAuth, real migration and scheduled-task handoff are not certified by synthetic checks. Migration apply still guards against the enabled original scheduled writer.
- Existing loopback providers need an intentionally connected local device when Hermes runs remotely. This port does not redirect them to the owner's computer.
- No claim is made about the existing `agentr/gpt-6.2-sol` HTTP 400 without authorized live evidence.
