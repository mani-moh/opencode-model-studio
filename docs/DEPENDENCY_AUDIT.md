# Model Studio dependency audit

Date: 2026-12-11. Release target: Model Studio 1.0.0. Baseline: `a22cdfc`. Commands ran in `plugins/local-model-info` on Windows with Node.js `24.18.0` and npm `11.16.0`.

## Results

| Dependency tree | Command | Moderate | High | Total affected packages | Exit |
| --- | --- | ---: | ---: | ---: | ---: |
| Original lockfile | `npm audit --json` | 15 | 1 | 16 | 1 |
| Original lockfile, production only | `npm audit --omit=dev --json` | 0 | 0 | 0 | 0 |
| After the compatible patch | `npm audit --json` | 16 | 1 | 17 | 1 |
| After the compatible patch, production only | `npm audit --omit=dev --json` | 0 | 0 | 0 | 0 |

There are no low or critical findings in these results. The full development tree still has unresolved vulnerabilities; this is not a clean full audit.

The higher affected-package count after patching is real npm output. Comparing raw reports shows that exactly one direct advisory was removed and none were added. npm newly flags `@npmcli/package-json` and `cacache` through `glob`, and stops flagging `@npmcli/config`. These are changes in npm's transitive vulnerability calculations, not additional installed packages. A second audit of the original manifest and lockfile copied from `a22cdfc` into a temporary directory reproduced the original 15 moderate / 1 high result against the same registry.

## Compatible remediation applied

Added this narrowly scoped override and regenerated the lockfile with `npm install --ignore-scripts --no-fund --audit=false`:

```json
"overrides": {
  "@opencode/util@2.5.1": {
    "glob": "13.0.7"
  }
}
```

Only one installed package changed: `glob` from `13.0.5` to `13.0.7`. Its lock entry now contains the published version, integrity hash, dependency ranges, and engine metadata. Other locked package versions did not change. No dependency was added, and the dependency edit retained the existing Model Studio package version for the release owner to update separately.

This removes [GHSA-3g3m-2fjr-6pw4](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4), which permits traversal to continue after cancellation. The [upstream v13.0.7 changelog](https://github.com/isaacs/node-glob/blob/v13.0.7/changelog.md) identifies the abort fix as a backport. `13.0.7` is a patch within the existing major version and preserves the `glob` API used by the installed utility package and npm tooling. `npm ls` reports a valid, deduplicated tree. A local assert-based smoke check of `@opencode/util/glob` passed for scanning, ignore patterns, direct matching, and compiled matching.

`glob@13.0.7` remains deprecated and vulnerable to other advisories below. This override is intentionally scoped to the current utility version so a future SDK upgrade can adopt its own dependency choices. Remove or reassess it with that upgrade.

The baseline `npm audit fix --dry-run --json --ignore-scripts` proposed zero additions, changes, or removals. No forced audit fix or major SDK upgrade was applied.

## Exposure and actual dependency paths

Every flagged lockfile entry is marked `dev: true` and descends from the direct development dependency `@opencode/plugin@2.5.1`. The only declared production dependency is `jsonc-parser@3.3.1`, which has no findings in these audit results.

| Path below `@opencode/plugin@2.5.1 > @opencode/util@2.5.1` | Affected functionality |
| --- | --- |
| `glob@13.0.7`, `minimatch@10.2.5` | Utility filesystem scans and pattern matching |
| `@npmcli/arborist@9.4.0 > @npmcli/map-workspaces@5.0.3 > glob/minimatch` | Workspace discovery and package installation tooling |
| `@npmcli/arborist > @npmcli/package-json@7.0.5 > glob`; `@npmcli/arborist > cacache@20.0.4 > glob` | Package metadata/cache operations |
| `@npmcli/arborist > @npmcli/metavuln-calculator@9.0.3 > pacote@21.5.1` | Package audit/metadata tooling |
| `pacote@21.5.1 > tar@7.5.24` | Package archive creation and extraction |
| `@npmcli/arborist > @npmcli/run-script@10.0.4 > node-gyp@12.4.0 > tar@7.5.24` | Native build header archive extraction |
| `pacote > npm-packlist@10.0.4 > ignore-walk@8.0.0 > minimatch` | Selecting files for package archives |
| `pacote > sigstore@4.1.1 > @sigstore/tuf@4.0.2 > tuf-js@4.1.0 > @tufjs/models@4.1.0 > minimatch` | Package signature/trust metadata matching |

The installed utility's `npm.js` dynamically loads Arborist for installation and Pacote for package checks; its `glob.js` calls `glob`, `minimatch`, and `Minimatch`. These are real tooling paths, so development classification alone is not a mitigation for tools that process hostile archives or patterns.

For Model Studio's emitted server, an esbuild metadata check using the same entry and bundling options as `build:server` found 16 inputs, of which 15 contribute output bytes. No `glob`, `minimatch`, `tar`, `@opencode/util`, or npm-tooling source is included. The only `@opencode/plugin` input is `dist/rpc.js`, a zero-byte re-export of `@opencode/schema/rpc`; the schema implementation is bundled. This is evidence about this server bundle, not about every SDK or host feature.

Static inspection of the GUI source, existing bundle, and installed GUI Vite preset found no imports of the affected utility/npm tools. The preset imports Node built-ins and `vite-plugin-solid`; the emitted GUI references host-provided `solid-js/web`, `solid-js`, `solid-js/store`, `@opencode/plugin/gui`, and `@opencode/plugin/rpc`. This triage did not rebuild or exercise the GUI. OpenCode's own installed dependencies are outside this package audit, and a zero production-only audit does not certify the host application.

The unbundled `dist/shared/rpc.js` produced by the original TypeScript command imports `@opencode/plugin/rpc`. The release follow-up adds `build:rpc` to bundle that entrypoint; the extracted-package import regression passes without node_modules. The dependency audit does not claim that `npm ci --omit=dev` alone builds a complete release.

## SDK compatibility and why broader overrides were rejected

`@opencode/plugin`, `@opencode/util`, `@opencode/client`, `@opencode/schema`, and `@opencode/protocol` remain aligned at `2.5.1`. Registry metadata on the audit date lists `2.5.1` as the latest stable plugin and utility release. The utility pins `glob@13.0.5`, `minimatch@10.2.5`, `pacote@21.5.1`, Arborist `9.4.0`, and npm config `10.8.1`; an ordinary install cannot float those exact pins to fixed majors.

The current [OpenCode plugin guide](https://opencode.ai/docs/build/plugins) requires SDK versions compatible with the target host release. Model Studio uses the V2 GUI and RPC contracts, including `@opencode/plugin/gui`, `/gui/vite`, and `/rpc`. Typecheck and server build pass against the retained SDK. Context7 had no version-specific `2.5.1` index and served current documentation; the compatibility assessment therefore also inspected the actual installed package exports and implementations. Context7 also had no matching node-tar entry, so its published migration guide supplies the v8 API comparison below. Desktop/installed-package compatibility testing remains separate.

| Package | Fixed line indicated by audit/registry | Compatibility decision |
| --- | --- | --- |
| `tar@7.5.24` | All current findings require at least `8.0.2`; latest is `8.1.7` | Keep the residual finding. Pacote `21.5.1` declares `tar: ^7.4.3`, calls `tar.x(...)` as an event-emitting writable stream, pipes archive bytes into it, and calls `.on(...).pipe(...)` on `tar.c(...)`. The [v8 migration guide](https://github.com/isaacs/node-tar/blob/v8.1.7/README.md#migration-from-version-7) replaces those APIs with promises/web streams and raises Node support from 18+ to 22+. A `tar@8` override would break these actual consumers even if application typecheck passed. |
| `minimatch@10.2.5` | `11.0.8+` for both listed advisories; latest is `11.0.12` | Keep the residual findings. SDK and npm-tooling callers require v10. `glob@13` also consumes `Minimatch.set` with `RegExp` segments. The [v11 documentation](https://github.com/isaacs/minimatch/blob/v11.0.12/README.md#important-security-consideration) describes its replacement matching engine as a change too deep to backport without a major release. A blanket v11 override is not a proven compatible fix. |
| `glob@13.0.7` | `14.0.6+` for its remaining direct advisories; latest is `15.0.3` | Keep the residual findings. A fixed major also moves to minimatch v11 and a new `path-scurry` major. Applying it across SDK and npm internals needs consumer migration/validation beyond this compatible patch. |
| npm/signature tooling ancestors | npm reports some as `fixAvailable: true` | Those flags do not prove a complete compatible root-tree fix. Latest Pacote `22.0.2` still declares `tar: ^7.4.3`; the current stable SDK still pins the older tooling. Replacing the entire toolchain or forking its archive integration is outside this dependency-only change. |

## Residual advisories

The direct advisory sources are `glob`, `minimatch`, and `tar`. The other affected package records below inherit findings through their dependencies.

| Package | Advisory | Severity / consequence |
| --- | --- | --- |
| `glob` | [GHSA-qxr8-q827-836c](https://github.com/advisories/GHSA-qxr8-q827-836c) | Moderate: ignore-pattern brace expansion lacks the pattern limit, allowing resource exhaustion |
| `glob` | [GHSA-c6wh-w8c3-cv3g](https://github.com/advisories/GHSA-c6wh-w8c3-cv3g) | Moderate: braces in root/cwd can bypass absolute ignore patterns |
| `minimatch` | [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249) | Moderate: globparts amplification denial of service |
| `minimatch` | [GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4) | Moderate: escaped literals can match too much or too little |
| `tar` | [GHSA-25mm-r35j-6hgm](https://github.com/advisories/GHSA-25mm-r35j-6hgm), [GHSA-98v3-7xjr-fg83](https://github.com/advisories/GHSA-98v3-7xjr-fg83) | High: failed-entry synchronous extraction and relative-link asynchronous extraction can fail to complete |
| `tar` | [GHSA-mhqm-9wj8-w7r4](https://github.com/advisories/GHSA-mhqm-9wj8-w7r4), [GHSA-jmj2-9c5q-vw73](https://github.com/advisories/GHSA-jmj2-9c5q-vw73), [GHSA-hqgx-p3r3-2cfg](https://github.com/advisories/GHSA-hqgx-p3r3-2cfg), [GHSA-gvrf-jx37-rjv5](https://github.com/advisories/GHSA-gvrf-jx37-rjv5), [GHSA-6wwr-g865-f46r](https://github.com/advisories/GHSA-6wwr-g865-f46r), [GHSA-4pf9-5fpx-xmr6](https://github.com/advisories/GHSA-4pf9-5fpx-xmr6), [GHSA-3wwj-8j6r-q339](https://github.com/advisories/GHSA-3wwj-8j6r-q339) | High: several symlink/path-containment bypasses, including one specific to non-Windows hosts |
| `tar` | [GHSA-wpwg-r92p-fjjh](https://github.com/advisories/GHSA-wpwg-r92p-fjjh), [GHSA-rgjp-p5j7-w36x](https://github.com/advisories/GHSA-rgjp-p5j7-w36x), [GHSA-qv2w-fc3h-pm27](https://github.com/advisories/GHSA-qv2w-fc3h-pm27), [GHSA-mpg7-vg3p-wc3m](https://github.com/advisories/GHSA-mpg7-vg3p-wc3m), [GHSA-ffhw-4r4q-5cwv](https://github.com/advisories/GHSA-ffhw-4r4q-5cwv) | High: NUL/PAX parsing differences, forged entry attributes, and extraction-path/validation bypasses; the newline-injection advisory includes Windows postinstall execution impact |
| `tar` | [GHSA-p96f-8xj2-g85p](https://github.com/advisories/GHSA-p96f-8xj2-g85p) | Moderate: pending PAX size permits metadata-body file smuggling |
| `tar` | [GHSA-7c32-79xj-j3jp](https://github.com/advisories/GHSA-7c32-79xj-j3jp), [GHSA-xm6h-2993-3ch9](https://github.com/advisories/GHSA-xm6h-2993-3ch9), [GHSA-9hmx-4f52-v64x](https://github.com/advisories/GHSA-9hmx-4f52-v64x), [GHSA-9239-v992-p74f](https://github.com/advisories/GHSA-9239-v992-p74f), [GHSA-5qxq-cgm8-6j7r](https://github.com/advisories/GHSA-5qxq-cgm8-6j7r), [GHSA-343g-5v7x-x325](https://github.com/advisories/GHSA-343g-5v7x-x325) | High: memory/CPU exhaustion through path reservations, deep links, entry queues, or decompression |
| `tar` | [GHSA-72fp-85cc-g945](https://github.com/advisories/GHSA-72fp-85cc-g945) | High: crafted zstd header can cause an uncaught exception on runtimes lacking native zstd |

This accounts for all 26 remaining direct advisory records: 4 moderate glob/minimatch advisories and 22 tar advisories (21 high, 1 moderate). npm counts affected packages rather than counting these advisory records in its headline total.

The complete post-change affected-package inventory is:

| Package | Locked version | Reported severity | Via |
| --- | --- | --- | --- |
| `@npmcli/arborist` | `9.4.0` | Moderate | metavuln-calculator, minimatch, pacote |
| `@npmcli/map-workspaces` | `5.0.3` | Moderate | glob, minimatch |
| `@npmcli/metavuln-calculator` | `9.0.3` | Moderate | pacote |
| `@npmcli/package-json` | `7.0.5` | Moderate | glob |
| `@opencode/plugin` | `2.5.1` | Moderate | @opencode/util |
| `@opencode/util` | `2.5.1` | Moderate | arborist, glob, minimatch, pacote |
| `@sigstore/tuf` | `4.0.2` | Moderate | tuf-js |
| `@tufjs/models` | `4.1.0` | Moderate | minimatch |
| `cacache` | `20.0.4` | Moderate | glob |
| `glob` | `13.0.7` | Moderate | two direct advisories, minimatch |
| `ignore-walk` | `8.0.0` | Moderate | minimatch |
| `minimatch` | `10.2.5` | Moderate | two direct advisories |
| `npm-packlist` | `10.0.4` | Moderate | ignore-walk |
| `pacote` | `21.5.1` | Moderate | npm-packlist, sigstore |
| `sigstore` | `4.1.1` | Moderate | @sigstore/tuf |
| `tar` | `7.5.24` | High | 22 direct advisories |
| `tuf-js` | `4.1.0` | Moderate | @tufjs/models |

## Verification and limits

| Check | Result |
| --- | --- |
| `npm install --ignore-scripts --no-fund --audit=false` | Passed; exactly one installed package changed; emitted the expected `glob@13.0.7` deprecation warning |
| `npm ls @opencode/plugin @opencode/util glob minimatch tar pacote --all` | Passed; SDK `2.5.1`, glob `13.0.7` override valid; no invalid dependency edges |
| `npm run typecheck` | Passed, exit 0 |
| `npm run build:server` | Passed, exit 0; JSONC bundle 51.3 kB and server bundle 230.1 kB |
| Local glob wrapper smoke assertions | Passed after normalizing Windows path separators in the probe |
| Temporary server bundle with `--metafile` | Passed; affected utility/tooling code absent; SDK RPC re-export contributes zero bytes |
| Raw before/after advisory-set assertions | Passed; one removed advisory, zero added |
| Full post-change audit | Completed, exit 1 because 16 moderate / 1 high remain |
| Production-only post-change audit | Passed, exit 0; zero findings |

Some initial parallel terminal requests timed out, and one audit attempt failed with registry DNS `ENOTFOUND`. Sequential reruns produced the completed results above. The first one-off probes assumed forward-slash output on Windows and treated a zero-byte RPC re-export as emitted vulnerable code; corrected probes passed. These probe corrections did not require product changes.

No GUI bundle was regenerated by this dependency work. GUI regression testing and release/RPC packaging are separate work. No live provider requests, paid calls, desktop actions, user configuration changes, plugin installation, commits, or publication were performed. No claim is made about exploitability of the separately installed OpenCode host. Re-run both audits when updating the SDK, lockfile, or release because advisory data and npm's transitive calculations can change.
