# Hermes Model Studio installation

Version 1.1.0 is under development. Use [HERMES_PORT.md](HERMES_PORT.md) for the feature ledger and actual verification status before installation.

## Runtime and build

The compatibility baseline is Hermes revision `2e0157dd930767521e3f9ed1a7f61a7b59a0576d`, which is the installed AWS source inspected for this port. Hermes supplies Python, its API framework, React and the desktop plugin SDK. The shared backend core additionally needs Node 20 or newer. Its bundle needs no npm installation on the Hermes server.

Chat routing requires `plugins.isolation: in_process` on this revision. A separate plugin host cannot change the gateway's resolver; Model Studio refuses loading there before registering partial functionality. Do not change managed isolation policy to install it. Migrated Responses bodies are preserved at the native conversion boundary; scalar settings without a Responses representation are rejected before inference rather than silently discarded.

Build in the isolated checkout:

```powershell
npm ci --prefix plugins/local-model-info
npm run build --prefix plugins/local-model-info
npm run build:hermes --prefix plugins/local-model-info
npm run typecheck --prefix plugins/local-model-info
node --test tests/*.test.mjs tests/*.test.cjs
python -m unittest discover -s tests -p 'test_hermes_*.py'
```

The native output lives in `plugins/hermes-model-studio`: Python sources, `dist/core.mjs`, `dist/contract.json`, and `desktop/plugin.js`. The frontend uses the existing Studio components in a native Hermes contribution container. The Webapp and the OpenCode Hermes tab receive that same native plugin frontend.

## Staging and recovery

Package a committed, reviewed checkout with `node scripts/package-release.mjs <output-directory>`. Verify each archive against `SHA256SUMS`, then each extracted file against `release.json`. The native archive extracts to `model-studio/` and excludes configuration, credentials, plugin state, caches and dependencies.

Before live replacement, preserve the complete existing plugin directory and its profile-specific `plugin-data/model-studio` data, Hermes configuration and credentials. Install the extracted `model-studio` directory into that agent's Hermes `plugins` directory; keep the folder name `model-studio`, which is the native plugin's id. The frontend and backend must have matching versions. Check Node availability in the gateway's environment, not only an interactive shell.

Provider migration sends private credentials only over the existing authenticated SSH connection. Review a dry-run first. The existing ten-minute provider-sync task points at the earlier workspace and must be handed off deliberately; two configuration writers must not compete. Source-host verification results retain their OpenCode attribution and do not certify a Hermes request route. Verification is manual only; legacy automatic-check settings are ignored.

Rolling back means restoring the saved plugin directory and the matching state/config snapshot while keeping unrelated changes made since installation. No installer may reset the whole Hermes configuration or delete credential pools. A failed data read must be repaired from its snapshot; it must not silently initialize an empty database.

## Local OpenCode delegation

The preserved `opencode-local` integration runs only after an explicit request. It uses Hermes' user-device execution and existing approval mechanism. A browser or embedded Webapp needs a connected native device for the same chat. Installing Model Studio does not change the current device mode or create execution grants.
