# Model Studio for OpenCode and Hermes

A desktop plugin for browsing models, managing providers, comparing published metadata, and running behavioral model checks in OpenCode.

The native Hermes port is being developed as **v1.1.0** in [draft PR #2](https://github.com/mani-moh/opencode-model-studio/pull/2), with remaining acceptance tracked in [issue #1](https://github.com/mani-moh/opencode-model-studio/issues/1). It is experimental: live Desktop/Webapp checks are blocked by the remote gateway, and its routing adapter currently violates Hermes' supported plugin contract by overriding core functions. The [verification report](docs/HERMES_VERIFICATION.md) distinguishes automated evidence from installed behavior; [Hermes installation](docs/INSTALL_HERMES.md) explains the Desktop and Webapp targets. Published v1.0.0 remains available unchanged.

The first numbered release is **v1.0.0**. Download the built plugin from [GitHub Releases](https://github.com/mani-moh/opencode-model-studio/releases) and follow the [installation guide](docs/INSTALL.md). Fingerprinting measures behavioral similarity; it does not prove the identity of a remote model.

Release checks (2026-12-11): build, typecheck and **114/114 tests pass with no skips**, including current GUI interaction and extracted-package import checks. Runtime dependency audit: zero findings. The development tree retains 16 moderate and 1 high affected package; see the [audit and exposure analysis](docs/DEPENDENCY_AUDIT.md). Generation failures return fixed actionable explanations and validated metadata. See [release evidence](docs/RELEASE_1.0.0.md), [redaction evidence](docs/ERROR_REDACTION_VERIFICATION.md) and [endpoint evidence](docs/ENDPOINT_VERIFICATION.md).

## Current capabilities

- Model search, filtering, favorites, comparison, selection and CSV export.
- Provider management with comment-preserving configuration edits and cached model discovery.
- Per-model Responses/Chat Completions selection and automatic protocol hints from existing discovery metadata, with zero additional detection requests or generated tokens.
- Dubias numerical fingerprints, CCFingerprint knowledge/capability checks, and an optional experimental style classifier.
- Verification history, settings, inspector, composer controls and side panel.
- Optional Artificial Analysis integration using a separate user-supplied credential.

Model identity, capability, provider availability and pricing are different signals. A reference-bank match estimates similarity among candidates in that bank. Provider metadata and response envelopes are claims from the endpoint. Neither is independent proof of model identity.

## Development

See the [changelog](CHANGELOG.md) for release history. In the model inspector, **API endpoint** offers Automatic, Responses, Chat Completions and Provider default. Automatic preserves explicit model configuration and uses only unambiguous discovery metadata. [Behavior and limits](docs/ENDPOINT_VERIFICATION.md).

The current dependency lock targets OpenCode plugin SDK 2.5.1. Other desktop versions have not been established as compatible.

```powershell
cd plugins/local-model-info
npm ci
npm run typecheck
npm run build
cd ../..
node --test tests/opencode-model-studio.test.mjs
node --test tests/opencode-model-endpoints.test.mjs tests/opencode-model-info.test.mjs
# Complete synthetic suite, including GUI and release packaging:
node --test tests/*.test.mjs tests/*.test.cjs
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

Release numbering starts at 1.0.0, replacing the historical private package label 2.0.0. The Studio title displays the package version. Compatible fixes increment the patch version, features increment the minor version, and incompatible changes increment the major version. Every published release has a Git tag, changelog entry, source revision, file hashes and archive checksum; see [release preparation](docs/INSTALL.md#build-and-verify-a-release-from-source).

## Privacy and publication

Local OpenCode configuration, credentials, backups, captured browser fixtures and individual fingerprint captures are excluded from this repository. Credentials must remain on the server and go only to the configured provider. Public research data downloads must never receive provider credentials.

See [security guidance](SECURITY.md), [contributing](CONTRIBUTING.md), and [third-party notices](THIRD_PARTY_NOTICES.md). Public visibility does not change third-party license terms.
