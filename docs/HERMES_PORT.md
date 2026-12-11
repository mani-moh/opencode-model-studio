# Model Studio for Hermes

Port specification and progress ledger, 2026-12-11. Authorized scope: the owner's request to port our plugins to Hermes and include every existing feature. Baseline: OpenCode Studio v1.0.0 (`df972d1`), installed Hermes `2e0157dd930767521e3f9ed1a7f61a7b59a0576d`.

## Design

Ship one native Hermes package (`model-studio`) with Python agent/API integration and a desktop frontend that also loads in Hermes Webapp and therefore in the existing OpenCode Hermes tab. Preserve the OpenCode package and its public RPC identity. This is a feature release, v1.1.0; published v1.0.0 stays immutable.

Reuse the existing Solid components, stores, detectors, scoring, matching, cost calculations and CSS. Mount Solid in a React-owned container through Hermes' contribution SDK; adapt its host context, RPC transport, notifications, settings primitives and session selection. This keeps the complete interface in one source tree. Rewriting every component in React would duplicate thousands of lines; embedding the OpenCode interface without adapting its actions would target the wrong chat. Those approaches are rejected.

Reuse server-side TypeScript normalization, endpoint detection, StudioStore and analysis through a bundled Node helper. The Python backend supplies Hermes catalogs, private credential resolution, profile-scoped state and generation. Helper input travels over stdin, output over stdout, with bounded execution and no credential-bearing argv, network listener or additional service. Node is an explicit runtime requirement checked before installation. State updates merge under the profile's filesystem lock and use atomic replacement; corrupt state fails closed.

Hermes owns provider configuration and authentication. Provider edits merge into existing definitions using Hermes' config backend and preserve unknown fields, model settings, headers, credential references and unrelated configuration. Global maps to the selected Hermes profile; project scope uses a Studio-owned workspace overlay with an exact, server-side approved directory. Never silently write a Windows path on AWS. Model selection binds connection, profile and live chat; refused, stale, expensive or deferred picks retain Hermes' policy behavior.

Protocol choices use only explicit model metadata and existing configuration. Resolve manual > configured model > unambiguous cached metadata > provider default, with a provider-default bypass. No URL/model-name guessing, requests or generated tokens for detection. Installed Hermes' named-custom resolver ignores per-model profiles, so use a narrowly scoped, unloadable compatibility adapter for its custom runtime and auxiliary-client entrypoints; verify against the installed revision and test real resolver behavior without inference. Keep the original credential, headers, body and model id. No changes to upstream source files.

Verification runs explicitly against the selected Hermes provider/model/effort, with cancellation, timeouts and no fallback to another model. Existing history imports retain OpenCode provenance; imported evidence must not paint an untested Hermes route as verified. Preserve the complete original migration snapshot for recovery. Automatic free-model checking is removed at the owner's request; old settings cannot enable it. Do not make paid or live generation calls in tests.

Bring the existing Hermes tab, provider-sync utility and opencode-local skill into this repository. Preserve the persistent embed partition, launch/refresh, DNS relay and one-shot, approval-gated local delegation. No autonomous agent messaging, scheduled generation, new delegation loops or new orchestration platform. Repointing an installed scheduled task and replacing live plugins happen only after local packages and migration results are reviewable.

## Feature parity ledger

Checked items have implementation and automated evidence listed in [HERMES_VERIFICATION.md](HERMES_VERIFICATION.md). Installed-surface acceptance remains a separate, unchecked gate.

- [x] Catalog: search, all filters/sorts, rankings, metadata and limits.
- [x] Favorites, comparison, workload/cost calculations and CSV export.
- [x] Provider add/edit/test/remove/refresh, global/project scopes and discovery overrides.
- [x] Endpoint auto / provider default / Responses / Chat Completions and effective route evidence.
- [x] Active-chat model selection and all seven reasoning variants.
- [x] Dubias, CCFingerprint and style checks, retry, progress and cancellation.
- [x] Verification history, clear/import and route/host provenance.
- [x] Style-reference enrollment, removal and seed bank.
- [x] Artificial Analysis connection, pro/free data, matching, quotas and safe errors.
- [x] All remaining settings; verification starts only through an explicit manual check.
- [x] Inspector, dialog, docked panel, native settings, commands/shortcuts, composer pills/popovers and model badges.
- [x] Hermes tab launch/refresh, persistent session and DNS relay.
- [x] Provider/state migration and scheduled-sync preservation/conflict handling.
- [x] Explicit one-shot opencode-local delegation and existing device approval boundaries.
- [ ] Desktop, Webapp and embedded-surface behavior verified without paid generation.
- [x] Versioned package, extracted-artifact checks, install instructions and recovery.

## Implementation tasks

- [x] 1. Shared native backend core, contract validation and profile storage.
- [x] 2. Hermes providers, generation and per-model routing compatibility (in-process deployment required).
- [x] 3. Native frontend adapter and every Studio surface (automated and synthetic browser evidence).
- [x] 4. Integration migration, embed/skill preservation and packaging.
- [x] 5. Regression checks, extracted package verification and independent review.

## Evidence and decisions

- Existing isolated worktree: `feat/model-endpoint-controls`; dependencies already installed.
- Baseline: 114/114 Node tests pass, no skips (log in the approved temporary directory).
- Native SDK and backend contracts read from the installed revision; online documentation may describe additions absent there.
- Ruling: use the already authorized full-parity approach and execute inline without another design-approval round — the owner has already requested implementation and full scope; cost if wrong is revising host adapters, not dropping features.
- Security checklist applies to credentials, API schemas, state corruption, cross-profile/session targeting, redirect boundaries and error redaction; unrelated database/payment checklists do not apply.
- Scope update: the owner explicitly removed automatic free-model checking, including queue controls and settings. Preserve historical records and recovery snapshots, but never execute checks from legacy opt-in settings.
- Pinned AWS host checks: 4/4 pass after the automatic-check removal and review fixes in an isolated profile against `2e0157d`. No inference or live configuration changes.
- Routing: Responses body forwarding and cached-client isolation regressions pass; plugin-host loading refuses before registration because actual-chat hooks require `plugins.isolation: in_process` on the pinned revision.
- Independent whole-branch review found five important issues; all received failing regressions and fixes. Final evidence: 163/163 Node tests; 56 Python backend passes plus four pinned-host passes; 20/20 migration integration tests; typecheck and both host builds pass. Live installation and scheduled-task handoff remain pending.
