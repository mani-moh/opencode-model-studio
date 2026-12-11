# Contributing

Keep changes small, preserve provider configuration and verification history, and use the current TypeScript source under `plugins/local-model-info/src`.

Before a behavior change, describe the concrete problem, affected callers and acceptance criteria. Add a focused regression check for non-trivial logic. Run the typecheck and unified Model Studio suite described in the root README. UI changes also need keyboard, hover, dark/light and narrow-layout checks.

Never commit credentials, live provider configuration, captured conversation content or unsanitized HTTP errors. Use synthetic fixtures. Do not remove legacy files until their imports, tests and replacement behavior have been checked.

For fingerprinting changes, record the dataset source, license, version/hash, required sampling settings and limitations. Report measured calls, tokens, latency, false matches and unknown-model behavior. Distinguish observed results from upstream claims.

Build in an unwatched checkout or use the staged build. Publish source changes before installing a live update, and record the installed revision so interrupted sessions can resume without rebuilding repeatedly.

Track user-visible bugs and unfinished acceptance in GitHub issues. Push work to a descriptive branch and open a draft PR early, linking the issue and stating current failures. Keep the description about the final behavior and evidence. A green synthetic suite does not close a real installation failure.

Before merging, rerun CI on the final revision on Linux and Windows, review the complete change and validate the extracted package. Hermes changes additionally need its official Doctor and admission validator plus real Desktop, Webapp and embedded-tab checks. Keep a PR draft while these gates fail; document the exact blocker instead of weakening a check.

Publish a release only from the reviewed revision after its acceptance gates pass. Include matching artifacts, source revision, checksums, installation/recovery instructions, changelog and known limitations. Preserve previous tags and release assets. Never label an experimental build supported merely because it imports.
