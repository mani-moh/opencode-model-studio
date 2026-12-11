# Security

Do not put credentials, prompts, responses or raw provider error bodies into public issues. Include a sanitized error, plugin/desktop version, endpoint protocol and minimal synthetic reproduction instead.

Known baseline limitation (2026-12-11): an existing regression test shows that the recent upstream error-detail path does not remove an arbitrary synthetic credential sentinel. Common key-pattern redaction is insufficient to guarantee removal of every credential or reflected request value. Do not share diagnostic text without review. The improvement plan puts this fix ahead of further transport work.

For a sensitive report, use GitHub private vulnerability reporting if the repository offers it. Otherwise describe only that a private reporting channel is needed; do not disclose the vulnerability publicly.

Credentials belong in OpenCode's server configuration or credential store, never browser state or downloadable reference catalogs. Probe transport must preserve configured endpoint and authentication boundaries, reject credential-bearing redirects, bound response sizes and timeouts, and redact diagnostic output.
