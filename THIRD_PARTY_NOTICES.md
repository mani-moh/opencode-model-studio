# Third-party sources and publication status

This is a source publication of the existing project. No new blanket license is assigned in this baseline: upstream material must retain its applicable license and notices. An explicit project license and a complete redistribution inventory are release requirements.

| Material | Source | Handling |
| --- | --- | --- |
| Dubias scorer (`dubias-detector.cjs`) and reference-bank integration | https://github.com/mani-moh/dubias | MIT, copyright 2026 xqy2006; see `LICENSES/Dubias-MIT.txt`. License checked at revision `5bce80e08041488a7b1e25764867c4995f6f35d0`. Generated scorer retained as required build input; its exact generation revision remains unverified. Remote reference data is fetched separately. |
| CCFingerprint bundled data subset and derived scorer | https://github.com/HoneyMeta/ccfingerprint | MIT, copyright 2026 HoneyMeta; see `LICENSES/CCFingerprint-MIT.txt`. Included dataset sections match revision `4dac13d5c0a04523d31396bdbc9fe42593c5e0c7`; local snapshot omits upstream behavior and note sections. |
| OpenCode plugin SDK | https://opencode.ai/docs/build/plugins | Installed through the package lock; no vendored SDK or node_modules is published. |
| Other dependencies | `plugins/local-model-info/package-lock.json` | Installed through the package manager; dependency license files remain with their packages. |
| Artificial Analysis | https://artificialanalysis.ai/ | Optional external metadata service; account terms and API access apply separately. No account keys or captured datasets are included. |

Do not interpret public availability of a research catalog as permission to relicense or redistribute it. The research report records findings separately from these unresolved release requirements.
