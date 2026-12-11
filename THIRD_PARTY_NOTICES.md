# Third-party sources and publication status

No blanket license is assigned to the project's original code. The owner is publishing this release; recipients receive only the permissions granted by the applicable licenses. Third-party material retains its own license and notices. Choosing a project-wide open-source license remains an owner decision.

| Material | Source | Handling |
| --- | --- | --- |
| Dubias scorer (`dubias-detector.cjs`) and reference-bank integration | https://github.com/mani-moh/dubias | MIT, copyright 2026 xqy2006; see `LICENSES/Dubias-MIT.txt`. Scorer reproducible byte-for-byte from revision `5bce80e08041488a7b1e25764867c4995f6f35d0`; see [provenance evidence](docs/SCORER_PROVENANCE.md). Remote reference data is fetched separately. |
| CCFingerprint bundled data subset and derived scorer | https://github.com/HoneyMeta/ccfingerprint | MIT, copyright 2026 HoneyMeta; see `LICENSES/CCFingerprint-MIT.txt`. Included dataset sections match revision `4dac13d5c0a04523d31396bdbc9fe42593c5e0c7`; local snapshot omits upstream behavior and note sections. |
| OpenCode RPC/schema helper, 2.5.1 | https://github.com/anomalyco/opencode/tree/d98c6c183c72d0f9aa66108721b2a27c04936df2 | MIT, copyright 2025 opencode; `LICENSES/OpenCode-MIT.txt`. Small RPC definition helper is included in the OpenCode server/RPC bundles. OpenCode supplies its GUI SDK and Solid runtime. |
| Solid runtime for the native Hermes frontend | https://github.com/solidjs/solid | MIT, copyright 2016–2025 Ryan Carniato; `LICENSES/Solid-MIT.txt`. The Hermes build bundles the locked Solid client runtime; Hermes supplies React and its SDK. |
| seroval / seroval-plugins | https://github.com/lxsmnsyc/seroval | MIT, copyright 2025 Alexis Munsayac; `LICENSES/Seroval-MIT.txt`. Notices retained for Solid's locked runtime dependencies if included by the build. |
| jsonc-parser, 3.3.1 | https://github.com/microsoft/node-jsonc-parser | MIT, copyright Microsoft; `LICENSES/Jsonc-parser-MIT.txt`. Parser, scanner, formatter and edits are bundled in the server. |
| Build dependencies | `plugins/local-model-info/package-lock.json` | Installed through the package manager for source builds. The release excludes node_modules; build tool implementations are not included in the plugin. |
| Artificial Analysis | https://artificialanalysis.ai/ | Optional external metadata service; account terms and API access apply separately. No account keys or captured datasets are included. |

Do not interpret public availability of a research catalog as permission to relicense or redistribute it. The research report records findings separately from these unresolved release requirements.
