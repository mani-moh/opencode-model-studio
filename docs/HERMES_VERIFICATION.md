# Hermes port verification — v1.1.0

The v1.1.0 implementation has automated evidence, but installed Desktop/Webapp acceptance and supported-plugin compatibility have failed their current acceptance gates. The AWS backend is installed/enabled, and the matching frontend is installed in Windows Desktop. A rollback copy was made before installation. No v1.1.0 release has been published; the scheduled provider writer has not been repointed.

## Current delivery blockers

- A complete official `hermes plugins validate` run against the installed `9341a6b` package fails the **no core override** check: `aux.resolve_provider_client` and the two `install_runtime` calls in `studio/routing.py`. The documented contract forbids these rebindings, even when disposal restores them. Desktop-surface checks pass. The security scan reports caution for two generated JavaScript `inline_shell_exec` matches and warns about private Python imports. These warnings remain review items, not a clean admission result.
- The earlier Windows Desktop test reached a connection error while refreshing the remote gateway's WebSocket ticket. A fresh installed-surface check is pending. The updater has now ended and the control socket responds. A fresh browser reaches the Nous Portal sign-in page through the public Webapp URL; authenticated plugin acceptance remains unverified.
- The AWS checkout changed externally from pinned revision `2e0157d` to `750c82d` during testing. After the updater ended, the gateway was restarted to load current source, then restarted after installing the final package. The final process is active/running and its control socket responds. The CLI's update warning persists despite the confirmed restart; no update marker was manually removed. Original pinned-host evidence remains scoped to its original revision; current-source checks are recorded separately.
- OpenCode now loads the repository embed from a stable installed directory. A live check preserves login and reloads the page but still displays a Refresh failure. Logs show the earlier client rejecting `show`/`reload` as missing methods. Inspection of the installed OpenCode 2.5.1 source reveals that IPC clients retain their first method set by token id across GUI reloads. A fresh controls token and a failing-then-passing cached-client regression address that case; a new live check is pending.
- The free desktop test agent initially inspected Firefox Webapp, not native Hermes Desktop (none was running). Market discovers Model Studio v1.1.0 as Agent + Desktop, but the frontend switch is Off. Composer/dialog/docking observations from that disabled Webapp do not certify native Desktop. Enabling the frontend and a native-app check remain acceptance work.

These blockers are tracked in [issue #1](https://github.com/mani-moh/opencode-model-studio/issues/1) and [draft PR #2](https://github.com/mani-moh/opencode-model-studio/pull/2). Source changes are pushed; the PR remains draft and v1.0.0 remains immutable.

## Delivery repair evidence

- Fresh checks after the final review fixes: 166/166 Node tests, 62 local Python passes with four real-host skips, 20/20 migration tests, both builds, both TypeScript checks, and runtime dependency audit with zero findings.
- Initial GitHub CI exposed a Linux build failure: Node attempted to parse esbuild's native executable. The build now uses esbuild's portable JavaScript API. Final implementation `9341a6ba08507a9244407073e5c84e5b85414085` passes [Linux and Windows push CI](https://github.com/mani-moh/opencode-model-studio/actions/runs/48874416633) and [PR CI](https://github.com/mani-moh/opencode-model-studio/actions/runs/48874423529).
- A Windows CI race was reproduced deterministically: an empty lock-file initialization wrote a byte while another owner held that byte-range lock. Removing the unnecessary write makes contention follow the existing bounded retry path; the new regression passes.
- The shipped `opencode-local` skill was not registered with Hermes. Registration now uses `ctx.register_skill`; the existing plugin registration regression failed before the fix and passes after it.
- The destroyed-view refresh regression failed because Refresh silently returned when its embed was missing. Refresh now recreates the view through the host's current window and preserves `persist:hermes-tab`; the built regression and extracted-package smoke tests pass. The embed's separate TypeScript check also passes after installing its declared type dependencies.
- On current AWS source `750c82d8c6ea29fe0d431cd71d4baef86692eb64`, the final installed package passes the official Plugin Doctor (real discovery/import/registration, two tools), and all four real-host resolver/registration/variant/Responses-builder tests pass without inference. These checks do not establish live frontend acceptance or override the admission failure.
- The validator's two generated JavaScript `inline_shell_exec` matches were inspected: both are template strings used to filter provider/history search text (`desktop/plugin.js:9337` and `:9752` in the final build), not execution calls. The scanner output is retained without suppression; the private-import and core-override compatibility findings remain unresolved.

## Installed development artifacts

Implementation revision `9341a6ba08507a9244407073e5c84e5b85414085` is installed on AWS and Windows. Both extracted archives passed all 66 file hashes and native core/worker/import smoke checks. These are unpublished development artifacts:

| Archive | SHA-256 |
| --- | --- |
| `hermes-model-studio-v1.1.0.tar.gz` | `56885b07a95246238bcfac5d19a3247452a13671142dc1a7fac245e094edbc23` |
| `opencode-model-studio-v1.1.0.tar.gz` | `e2cc5acc25118b773211a8a34eee06b3df7f4b99d4e171249fcb20a666994ed1` |

The matching Desktop/Webapp frontend hash is `1a81b3742c6f5297d3ce90261ce6d6e2a240d765e827807e422303e7fcdd1b85`; the installed OpenCode embed hash is `e68016d5cda8294c09dc4ae7d37ce1313077ae7aa4175f7808817d4d84c67703`. The AWS recovery copy is `/home/ubuntu/.hermes/backups/model-studio-before-9341a6b-ggvvo2va`. Windows keeps the original configuration and frontend under `%LOCALAPPDATA%/Temp/opencode/hermes-install-9341a6b-1797022848094`. Installation changed the embed package path and package files; it did not replace provider configuration or the scheduled writer.

## Public routing contract investigation

The updated source at `750c82d8c6ea29fe0d431cd71d4baef86692eb64` still lacks a public resolution hook that covers this port's named custom routes and auxiliary clients together:

- `ProviderProfile.api_mode_for_model` is public, but the named-custom resolver returns its configured runtime before generic profile resolution; `_apply_custom_provider_extras` copies capabilities, headers and request overrides without invoking that hook. Registering a generic profile alone would not preserve the existing named route identity and precedence.
- `llm_request` runs after the host has chosen its transport and built that transport's arguments. `llm_execution` receives a continuation bound to the existing agent and transport (`agent/turn_api_call.py:93`); changing request kwargs does not change those bindings. Implementing an entire alternate client there would also need streaming, interruption, retry and response adaptation.
- Both middleware kinds fail open. An exception from Studio's imported-setting validation would fall through to the original call (`hermes_cli/middleware.py:206`), violating the requirement to reject unrepresentable settings before inference.
- Auxiliary client resolution is a separate path (`agent/auxiliary_client.py:5152`), with no matching middleware registration boundary in that resolver.

The supported next step needs a host hook before client/transport selection, carrying the exact profile, workspace, named provider, model, effort and effective runtime, with a fail-closed validation outcome and equivalent auxiliary coverage. Until that exists, the compatibility adapter remains experimental and the admission failure blocks a supported v1.1.0 release. No core lint is suppressed and no provider identities are rewritten to hide this limitation.

## Evidence

| Check | Result | Coverage |
| --- | --- | --- |
| Node suites, including integration/embed tests | 166 passed, no skips | Shared catalog/filters/ranking/cost/CSV, providers, endpoints, detectors, style bank, AA, history, native routes/selection, route-bound checks, cancellation, relay and packages |
| Python backend suites on Windows | 62 passed, 4 real-host checks skipped locally | Locked storage including empty Windows byte-range contention, corruption refusal, provider scopes, migration, origin boundaries, process/cancellation, route binding and shared-core RPC |
| Real AWS Hermes revision `2e0157dd930767521e3f9ed1a7f61a7b59a0576d` | 4 passed | Named and auxiliary resolver agreement, real main-chat Responses argument builder, exact verification variant settings, plugin registration/disposal |
| Updated AWS Hermes revision `750c82d8c6ea29fe0d431cd71d4baef86692eb64` | 4 passed; official Doctor passed; official validator failed | Fresh isolated-host checks pass; three core overrides block plugin admission |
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
6. Secondary chats that omit a browser workspace now derive it from the authorized server session for listing, catalog, endpoint and verification calls. Explicit global provider mutations remain global.
7. A global provider save under a project shadow uses the global definition for discovery, credentials and its stale-data check, preserving the project definition.
8. Manual checks capture a route fingerprint before probing and bind it to every probe and save. Endpoint/credential/wire changes before, during or between probes refuse evidence; explicit efforts cannot drift. Save rejection cannot paint an optimistic local badge or merge successful evidence from a different route. Capturing the route uses local RPC only and makes no provider request.

Additional regressions cover arbitrary Responses body forwarding, cached-client isolation, the packaged worker, and old `autoVerifyFree: true` settings issuing zero automatic checks. Historical automatic-check evidence remains readable; automatic checking and its settings/queue UI are removed at the owner's request.

## Deployment requirements and remaining acceptance

- The pinned Hermes revision requires `plugins.isolation: in_process` for actual-chat compatibility hooks. Model Studio refuses plugin-host registration before partial functionality can load. Do not override managed isolation policy.
- Node 20 or newer must be available to the gateway, or configured through `HERMES_MODEL_STUDIO_NODE`/the plugin node setting. An isolated, checksum-verified Node runtime was used for AWS tests.
- Migrated scalar settings without a Responses representation fail before inference. The original definitions remain in the recovery snapshot for review.
- Live Desktop/Webapp/embed rendering, OAuth, real migration and scheduled-task handoff are not certified by synthetic checks. Migration apply still guards against the enabled original scheduled writer. Installation instructions distinguish remote Desktop's local frontend from Webapp's host frontend; no per-browser file installation is required.
- Existing loopback providers need an intentionally connected local device when Hermes runs remotely. This port does not redirect them to the owner's computer.
- No claim is made about the existing `agentr/gpt-6.2-sol` HTTP 400 without authorized live evidence.
