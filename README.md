# OpenCode Model Studio

A desktop plugin for browsing models, managing providers, comparing published metadata, and running behavioral model checks in OpenCode.

This repository contains the existing implementation and its improvement plan. It is an early public baseline, not a claim that fingerprinting proves the identity of a remote model.

Known baseline results (2026-12-11): typecheck, staged build/import smoke check and all 9 unified tests pass. The full historical suite passes 82/99: 16 GUI harness failures reject the current bundle's `solid-js/store` import, and one error-redaction regression exposes a synthetic credential sentinel. Fixing that redaction regression is the first product priority. Avoid sharing upstream diagnostic text until reviewed; pattern-based sanitization is not a guarantee that arbitrary credentials are removed.

## Current capabilities

- Model search, filtering, favorites, comparison, selection and CSV export.
- Provider management with comment-preserving configuration edits and cached model discovery.
- Dubias numerical fingerprints, CCFingerprint knowledge/capability checks, and an optional experimental style classifier.
- Verification history, settings, inspector, composer controls and side panel.
- Optional Artificial Analysis integration using a separate user-supplied credential.

Model identity, capability, provider availability and pricing are different signals. A reference-bank match estimates similarity among candidates in that bank. Provider metadata and response envelopes are claims from the endpoint. Neither is independent proof of model identity.

## Development

The current dependency lock targets OpenCode plugin SDK 2.5.1. Other desktop versions have not been established as compatible.

```powershell
cd plugins/local-model-info
npm ci
npm run typecheck
npm run build
cd ../..
node --test tests/opencode-model-studio.test.mjs
```

Use that build command only in a checkout that is not loaded by OpenCode. For a loaded development directory, build outside the watched directory:

```powershell
cd plugins/local-model-info
powershell -ExecutionPolicy Bypass -File scripts/safe-build.ps1 -NoSwap
```

Omit `-NoSwap` only when ready to install the build. Installation can interrupt active plugin sessions. The installer replaces individual files with the server bundle written last; the complete update is not atomic. Backups and a log-based rollback attempt are available, but recovery through an interrupted agent session is not guaranteed.

After building in an unwatched checkout, add the absolute `plugins/local-model-info` directory to the `plugins` array in your global OpenCode configuration to load the desktop plugin. Preserve your other configuration entries. See the [OpenCode plugin guide](https://opencode.ai/docs/build/plugins).

## Project layout

| Path | Purpose |
| --- | --- |
| `plugins/local-model-info/src/server` | Provider management, metadata, generation RPC and storage |
| `plugins/local-model-info/src/gui` | Current desktop interface and verifier clients |
| `plugins/local-model-info/src/shared` | Contracts, scoring and reference data |
| `plugins/local-model-info/scripts` | Staged build, installation and rollback |
| `tests/opencode-model-studio.test.mjs` | Current unified regression suite |
| `docs/IMPROVEMENT_PLAN.md` | Proposed priorities, acceptance criteria and ongoing workflow |
| `docs/BASELINE_VERIFICATION.md` | Fresh-clone checks, historical failures and dependency audit |

Primary-source [fingerprinting research](docs/fingerprinting-research-2026-12-11.md) compares downloadable catalog contents, request budgets, licensing and limits. It corrects the earlier assumption that another catalog offers a proven cheap exact-identity replacement.

Root JavaScript/CJS implementation files and several older tests are retained for migration review. They are not the source of truth for the current GUI. The plugin-local README contains historical material; use this document for current build instructions.

## Privacy and publication

Local OpenCode configuration, credentials, backups, captured browser fixtures and individual fingerprint captures are excluded from this repository. Credentials must remain on the server and go only to the configured provider. Public research data downloads must never receive provider credentials.

See [security guidance](SECURITY.md), [contributing](CONTRIBUTING.md), and [third-party notices](THIRD_PARTY_NOTICES.md). Public visibility does not change third-party license terms.
