# Bundled scorer provenance

Verified 2026-12-11 without model calls. No identity accuracy claims follow from source reproducibility.

## Dubias

The committed `plugins/local-model-info/dubias-detector.cjs` is reproducible from [mani-moh/dubias revision 5bce80e08041488a7b1e25764867c4995f6f35d0](https://github.com/mani-moh/dubias/tree/5bce80e08041488a7b1e25764867c4995f6f35d0). Its [build recipe](https://github.com/mani-moh/dubias/blob/5bce80e08041488a7b1e25764867c4995f6f35d0/cli/build-opencode-plugin.ts) bundles `shared/opencode-plugin.ts` for the browser in CJS format with minification. Rebuilding its six-source closure in memory with Bun 1.4.4 produced the exact committed Git blob.

- Committed/reproduced bytes: 36,271.
- SHA-256: `9d150033d1348917481b110c760c599ba5ff073a30e7d75899fd975f3708e7ad`.
- Git blob: `5d67f65d4b96481c03f497ad068d2163deb1a608`.
- Windows checkout may convert the final LF to CRLF; the 36,272-byte working copy then hashes to `781871baf401cdcf4a67c5d2def88a20ff3051101ca7698ff931154782d5b39b`.

The historical generation checkout is not uniquely provable: upstream revision `1b67000065592c53a6870bab39ccc8e46ce13ef5` has identical relevant source files, build recipe and license. The reproducible pinned source is established; a unique historical origin is not claimed.

| Source in pinned revision | SHA-256 |
| --- | --- |
| `shared/opencode-plugin.ts` | `373a6acbd552df32bed23094e93cefcda686db1c9c419374c8925c076b8c1e4a` |
| `shared/challenge-browser.js` | `9abc720ff3f93294e54a466c25472cbc9ca1d3b7e0b23d806e92b81339377e80` |
| `shared/fingerprint-core.js` | `8ae793cc6b566169393b15c9ba092238c8405b39f797a1e553c2cb08cdc614a9` |
| `shared/detector-codec.ts` | `dc81fc16d94e7d4e34918142338bc810e07f42e0ddea32d5e229dced254addbb` |
| `shared/shared-detector.ts` | `dbcfc936f163ddc750aabcaac3a76400147ab08094540d58aa7bfaf55ba477c2` |
| `shared/positional.ts` | `e2c72c352ac3c1120ff23891ec40fff9a652973345badb29a9ce389de9cfc28a` |

The license is MIT, copyright 2026 xqy2006, retained under `LICENSES/Dubias-MIT.txt`. Downloaded reference labels remain third-party claims; their exact identities were not authenticated.

## CCFingerprint

The six retained fields of the bundled subset compare deeply equal to [HoneyMeta/ccfingerprint revision 4dac13d5c0a04523d31396bdbc9fe42593c5e0c7](https://github.com/HoneyMeta/ccfingerprint/blob/4dac13d5c0a04523d31396bdbc9fe42593c5e0c7/src/dataset.json): 5 self-declaration probes, 20 knowledge probes, 47 identity rules and 9 capability probes. Upstream `note` and `behavior` are omitted. The upstream dataset SHA-256 is `1fa99125cd505216d32fd48594ca226096a0a1ae013aaa16a12959e3732db7f9`.

The license is MIT, copyright 2026 HoneyMeta, retained under `LICENSES/CCFingerprint-MIT.txt`.

## Prebuilt dependency notices

The server and standalone RPC contract include OpenCode's MIT RPC definition helper. The server includes jsonc-parser's MIT implementation. Their full licenses are included in the release. The GUI requires host-provided `solid-js`, `solid-js/web`, `solid-js/store`, `@opencode/plugin/gui` and `@opencode/plugin/rpc`; those implementations are external to the plugin archive.
