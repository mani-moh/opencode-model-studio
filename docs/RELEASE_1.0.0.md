# Model Studio 1.0.0 verification

Date: 2026-12-11. This is the first numbered public release. The final Git tag `v1.0.0` identifies the exact source revision; the downloadable `release.json` records that revision and SHA-256 hashes of its included files.

## Delivered behavior

Existing unified Model Studio features are retained. This release adds persistent per-model Automatic, Responses, Chat Completions and Provider default selection, its inspector explanation and safe saves. Automatic uses only existing unambiguous discovery evidence: zero additional requests and zero generated tokens. Existing explicit model packages, credentials, headers, body settings, variants and historical verification records are preserved.

Source changes include a current GUI harness, a compatible dependency patch, a visible version label, standalone RPC bundling, package integrity tests, third-party notices and CI. The historical private package label 2.0.0 is replaced by the requested first release version 1.0.0.

## Verification before publication

| Check | Result |
| --- | --- |
| Full build, including server, RPC and GUI | Passed |
| TypeScript typecheck | Passed |
| Complete nine-file synthetic suite | 114 passed, 0 failed, 0 skipped |
| GUI file | 52 passing cases; 16 obsolete failures migrated and 4 endpoint/history cases added |
| Release packaging regressions | 3 passing cases, including extracted server/RPC imports without dependencies |
| Runtime dependency audit | Zero findings |
| Full development dependency audit | 16 moderate and 1 high affected package remain; one direct advisory removed and none added |
| Dubias source reproduction | Exact committed scorer bytes reproduced from pinned source |

The GUI harness executes the real installed Solid client runtime, store and renderer against a small DOM adapter, with only host/RPC and network boundaries replaced. It checks rendered controls and user events, including endpoint pending/error/retry, catalog-only refreshes, trusted selection IDs, favorites/comparison, workload calculations, keyboard actions and safe metadata text. It does not simulate browser layout or native focus.

Packaging uses an explicit source-file list, rejects invalid version/revision and missing build inputs, and excludes private configuration, dependencies, captures and backups. Each archive includes full notices and checksums. Source packaging is allowed only from a clean committed checkout. CI performs locked builds and synthetic verification on Windows and Linux; its remote results are recorded after publication.

The first CI run passed Linux but exposed GNU tar interpreting a Windows `C:` archive path as a remote host. The same failure was reproduced locally with Git Bash's tar. Packaging and its tests now use relative archive paths; all three package checks then passed under GNU tar on Windows.

## Publication and installation

Publication, remote CI and desktop installation evidence are recorded after those operations. The installation must use the same verified build, retain a recovery backup, preserve the configuration hash and check installed hashes and load logs. A source entry alone does not imply a live installation has changed.

## Limits

- No live model generations or paid probes are part of release verification. The reported provider HTTP 400 remains unconfirmed; see [generation compatibility evidence](TRANSPORT_COMPATIBILITY.md).
- The existing instructions retry is bounded but uses a field absent from the pinned SDK declaration; synthetic success does not prove the host forwards it.
- Residual development tooling advisories require upstream-compatible migration. Runtime audit and emitted-bundle inspection do not certify the separate OpenCode host.
- Fingerprint scores are behavioral evidence with catalog and calibration limits. No new detector, transport or paid reference collection was added.
- No blanket project license was chosen. Bundled third-party licenses and reproducible provenance are documented in [notices](../THIRD_PARTY_NOTICES.md) and [scorer evidence](SCORER_PROVENANCE.md).
