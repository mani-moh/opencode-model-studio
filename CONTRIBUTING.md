# Contributing

Keep changes small, preserve provider configuration and verification history, and use the current TypeScript source under `plugins/local-model-info/src`.

Before a behavior change, describe the concrete problem, affected callers and acceptance criteria. Add a focused regression check for non-trivial logic. Run the typecheck and unified Model Studio suite described in the root README. UI changes also need keyboard, hover, dark/light and narrow-layout checks.

Never commit credentials, live provider configuration, captured conversation content or unsanitized HTTP errors. Use synthetic fixtures. Do not remove legacy files until their imports, tests and replacement behavior have been checked.

For fingerprinting changes, record the dataset source, license, version/hash, required sampling settings and limitations. Report measured calls, tokens, latency, false matches and unknown-model behavior. Distinguish observed results from upstream claims.

Build in an unwatched checkout or use the staged build. Publish source changes before installing a live update, and record the installed revision so interrupted sessions can resume without rebuilding repeatedly.
