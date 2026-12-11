# Changelog

Changes are listed by date. Source publication and installation are separate steps; a source entry does not imply every installation has updated.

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
