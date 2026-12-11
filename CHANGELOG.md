# Changelog

Changes are listed by date. Source publication and installation are separate steps; a source entry does not imply every installation has updated.

## 1.1.0 — in development

- Native Hermes port with shared Studio interface, scoring, settings and private profile storage; progress and parity evidence are tracked in [HERMES_PORT.md](docs/HERMES_PORT.md).
- Native favorites persistence across client surfaces and historical verification host attribution.
- Removed automatic free-model verification, background queues and their settings. Manual verification and existing history remain available; legacy opt-in settings cannot restart automatic checks.
- Separate Hermes package with standalone core, frontend, native backend and file checksums; published v1.0.0 artifacts remain immutable.

## 1.0.0 — 2026-12-11

First numbered public release. The package's historical private `2.0.0` label is replaced by `1.0.0`; the Studio title displays this version.

### Included

- All existing unified Model Studio browsing, provider management, verification, comparison, composer and settings features.
- Persistent per-model Automatic, Responses, Chat Completions and Provider default endpoint choices, with zero additional detection requests or generated tokens.
- Safe generation failures from `ca03c88`, including bounded retry and preserved provider configuration/history.
- Downloadable built plugin with self-contained server/RPC entrypoints, source revision, file hashes, archive checksum, installation guide and bundled dependency license notices.
- Windows/Linux CI for locked installs, build, typecheck, all synthetic tests and runtime dependency audit.

### Fixed and verified

- Repaired the legacy GUI harness to execute the current Solid renderer/store. Migrated all 16 obsolete failing cases and added endpoint UI coverage; no tests skipped.
- Fixed standalone RPC packaging: extracted releases import both server and contract without installing dependencies.
- Used relative archive paths so packaging also works with Git Bash's GNU tar on Windows.
- Applied a compatible `glob` cancellation fix beneath the pinned SDK. Runtime audit has zero findings; 16 moderate and 1 high development-tree affected package remain documented, requiring SDK/tooling migration rather than an incompatible forced override.
- Established a reproducible pinned Dubias scorer source and included OpenCode/jsonc-parser MIT notices.
- Full build and typecheck pass; **114/114 tests pass**. See [release evidence](docs/RELEASE_1.0.0.md).

### Known limits

Live provider HTTP 400 and fingerprint identity accuracy are not established by synthetic tests. The pinned SDK does not declare the retry's system field. Original project code has no blanket open-source license; third-party permissions remain as documented.

## 2026-12-11 — Per-model endpoint controls

### Added

- API endpoint selection in the model inspector: Automatic, Responses, Chat Completions and Provider default.
- Persistent per-model choices without editing provider configuration or credentials. Automatic restores the model's configured protocol; Provider default explicitly bypasses a model-level package override.
- Automatic protocol selection from explicit, unambiguous metadata already returned by discovery. Detection sends no additional requests and generates no tokens. Model names, arbitrary URLs and package strings are never protocol evidence.
- Known New API `supported_endpoint_types` values are recognized. Missing or mixed protocol metadata leaves the configured endpoint unchanged.
- Inspector displays the effective protocol, its source, and whether discovery supplied usable evidence.
- Endpoint preference saves update the local model catalog without fetching provider metadata or starting automatic verification.

### Validation

See [endpoint verification](docs/ENDPOINT_VERIFICATION.md) for test evidence and limitations. Unsupported provider protocols keep their existing behavior; this release adds switching between the two OpenAI-compatible text protocols only.

## 2026-12-11 — Safe generation failures (`ca03c88`)

### Fixed

- Prevented arbitrary upstream messages, reflected prompts and credentials from reaching generation failure RPC responses and newly generated verification diagnostics.
- Returned fixed explanations for recognized error categories, validated diagnostic labels and HTTP statuses.
- Preserved the bounded missing-instructions retry and existing provider configuration/history.

Validated with build/typecheck, 24 focused tests and independent review. Historical suite at that revision: 86/102 passed, with 16 known legacy GUI harness failures. [Detailed evidence](docs/ERROR_REDACTION_VERIFICATION.md).

## 2026-12-11 — Initial public baseline (`c46f9d9`, `cfb3f77`)

- Published the unified explorer, provider manager, verification dashboard, inspector, composer controls, settings and comparison.
- Added primary-source fingerprinting research, an improvement roadmap, third-party notices and fresh-clone verification.
- Recorded known redaction, historical GUI harness and dependency audit findings. [Baseline evidence](docs/BASELINE_VERIFICATION.md).
