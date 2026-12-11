# Hermes Model Studio installation

Version 1.1.0 is an experimental development build, tracked in [delivery issue #1](https://github.com/mani-moh/opencode-model-studio/issues/1) and [draft PR #2](https://github.com/mani-moh/opencode-model-studio/pull/2). It is not a supported Hermes release: its current routing adapter overrides core runtime functions, which Hermes' plugin contract forbids. A successful import or Plugin Doctor result does not establish admission compatibility. Use [HERMES_VERIFICATION.md](HERMES_VERIFICATION.md) for the remaining acceptance failures.

## Runtime and build

The original compatibility baseline is Hermes revision `2e0157dd930767521e3f9ed1a7f61a7b59a0576d`. The AWS checkout subsequently updated to `750c82d8c6ea29fe0d431cd71d4baef86692eb64`; fresh real-host tests and Doctor pass there, while its official validator still rejects the core overrides. Hermes supplies Python, its API framework, React and the desktop plugin SDK. The shared backend core additionally needs Node 20 or newer. Its bundle needs no npm installation on the Hermes server.

Chat routing requires `plugins.isolation: in_process` on this revision. A separate plugin host cannot change the gateway's resolver; Model Studio refuses loading there before registering partial functionality. Do not change managed isolation policy to install it. Migrated Responses bodies are preserved at the native conversion boundary; scalar settings without a Responses representation are rejected before inference rather than silently discarded.

## Desktop and Webapp are different installation targets

The package contains `plugin.yaml` and Python code for the agent, plus `desktop/plugin.js` for the desktop SDK. Hermes Webapp uses the same desktop SDK; the older dashboard's JavaScript SDK is a separate interface.

| Surface | Backend location | Frontend location |
| --- | --- | --- |
| Desktop with a local agent | The local agent's `plugins/model-studio/` | Hermes copies the package's frontend to the app-level `desktop-plugins/model-studio/plugin.js` |
| Desktop with a remote agent | The remote agent's `plugins/model-studio/` | The PC running Desktop needs the matching frontend in its local app-level `desktop-plugins/model-studio/plugin.js` |
| Hosted Webapp, including an embedded Webapp tab | The serving host's `plugins/model-studio/` | The serving host materializes the frontend in its own `desktop-plugins/model-studio/plugin.js`; browsers load it from there |

Webapp users do **not** install files in each browser. Desktop connected to AWS cannot read AWS's plugin filesystem; its frontend must also be installed on the PC. The normal Hermes install dialog handles agent and Desktop targets together when supplied an installable package. This repository's source checkout excludes generated bundles, so a plain Git clone of its plugin subdirectory is not an installable release. Use a complete built package for development testing.

After installing a complete package, enable Model Studio under **Hermes Market → Plugins** in the redesigned shell or **Capabilities → Plugins** in the classic shell. The frontend enable state and agent enable state both matter. Use the page's **Rescan** to refresh the materialized copy. **Ctrl+K → Reload desktop plugins** reloads frontend source, including in Webapp; refreshing the browser alone does not grant enable consent.

In a connected, focused chat, the frontend contributes a **Model Studio** button above the composer, **Open Model Studio** in the command palette, **Ctrl+Shift+M**, and `/models-info`. **Ctrl+Alt+M** or `/dock-side` opens the side panel. A missing button requires checking discovery, enable state and loader errors; a connection error must be resolved before chat-bound actions can be accepted as working.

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

Use matching frontend/backend builds for the development version: manual checks now capture their route through the native `verificationBegin` call and send a binding on each probe. An older backend cannot validate that binding; the frontend fails before generation instead of saving evidence against an untracked route.

## Staging and recovery

Package a committed, reviewed checkout with `node scripts/package-release.mjs <output-directory>`. Verify each archive against `SHA256SUMS`, then each extracted file against `release.json`. The native archive extracts to `model-studio/` and excludes configuration, credentials, plugin state, caches and dependencies.

Before live replacement, preserve the complete existing plugin directory and its profile-specific `plugin-data/model-studio` data, Hermes configuration and credentials. Install the extracted `model-studio` directory into that agent's Hermes `plugins` directory; keep the folder name `model-studio`, which is the native plugin's id. The frontend and backend must have matching versions. Check Node availability in the gateway's environment, not only an interactive shell.

Development acceptance must include `hermes plugins doctor <plugin-path> --ci` and `hermes plugins validate <plugin-path>`, followed by real Desktop, Webapp and embedded-tab checks. Doctor checks registration; the validator also checks supported API boundaries. Do not bypass a failed admission check or mark a disconnected UI as verified. Avoid invoking CLI bootstrap repeatedly while `hermes update` is still running.

Provider migration sends private credentials only over the existing authenticated SSH connection. Review a dry-run first. The existing ten-minute provider-sync task points at the earlier workspace and must be handed off deliberately; two configuration writers must not compete. Source-host verification results retain their OpenCode attribution and do not certify a Hermes request route. Verification is manual only; legacy automatic-check settings are ignored.

Rolling back means restoring the saved plugin directory and the matching state/config snapshot while keeping unrelated changes made since installation. No installer may reset the whole Hermes configuration or delete credential pools. A failed data read must be repaired from its snapshot; it must not silently initialize an empty database.

## Local OpenCode delegation

The preserved `opencode-local` integration runs only after an explicit request. It uses Hermes' user-device execution and existing approval mechanism. A browser or embedded Webapp needs a connected native device for the same chat. Installing Model Studio does not change the current device mode or create execution grants.
