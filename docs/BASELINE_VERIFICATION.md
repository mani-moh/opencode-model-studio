# Public baseline verification

Date: 2026-12-11. Source revision tested: `c46f9d9`. Repository: https://github.com/mani-moh/opencode-model-studio.

## Results

| Check | Result |
| --- | --- |
| Local TypeScript typecheck | Passed |
| Staged build using `safe-build.ps1 -NoSwap` | Passed; import smoke check passed; no live swap |
| Local unified Model Studio suite | 9/9 passed |
| All seven historical test files | 82/99 passed; 17 failed |
| Fresh clone from public GitHub | Succeeded |
| Fresh-clone dependency install (`npm ci --ignore-scripts`) | Succeeded; install lifecycle scripts skipped |
| Fresh-clone `npm run build` | Passed |
| Fresh-clone `npm run typecheck` | Passed |
| Fresh-clone unified suite | 9/9 passed |
| Fresh-clone `npm audit --json` | 16 affected packages: 15 moderate, 1 high; unresolved |
| GitHub visibility/default branch | PUBLIC / main |
| Reviewed initial publication contents | 68 files; no runtime config, node_modules, dist, captures or recovery backups tracked |
| Credential-pattern scan of exact initial staged files | No matches; complements manual review, not a proof of absence |

## Known failures and warnings

Sixteen historical GUI tests fail because their harness rejects the generated bundle's `solid-js/store` import. Migrate those tests to exercise the current desktop implementation; do not delete them merely to make the test count green.

One existing generation RPC test fails because a synthetic `credential-sentinel` survives in upstream error detail. This is a real redaction regression in the recent diagnostic change. The first product task is to fix the shared error path and retain actionable safe error categories/details.

The dependency audit's high-severity affected package is transitive `tar`. Moderate findings include SDK/util and npm tooling dependencies. The audit does not establish runtime exploitability; reachability and compatible updates require investigation. Some entries report no fix available. No audit-fix command or dependency upgrade was applied.

The GUI build warns that its output directory equals its root. It succeeds in the isolated clone/stage, but the warning reinforces the existing requirement to avoid direct builds in a watched live installation.

`git diff --cached --check` reported an existing extra blank line at EOF in the live entrypoint `plugins/local-model-info/index.js`. It was preserved to avoid an unnecessary live reload for formatting.

The publication audit verified MIT license text for Dubias and CCFingerprint, and matching bundled CCFingerprint data sections. It did not establish the precise source revision of the generated Dubias scorer or independently authenticate reference model identities. No blanket first-party license was selected; public visibility alone does not grant an open-source license.

## Not performed

No live paid model calls, real provider reproduction, detector accuracy/latency/cost benchmark, desktop visual inspection, npm package publication, dependency upgrade or live plugin installation occurred in this work cycle. Provider configuration, credentials and verification history were not changed.

## Next acceptance gate

Resolve the redaction regression first. Then reproduce the reported provider failure through safe diagnostics, decide transport changes from actual evidence, and compare catalog methods under fixed request/token budgets before changing defaults.
