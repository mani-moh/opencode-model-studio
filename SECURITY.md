# Security

Do not put credentials, prompts, responses or raw provider error bodies into public issues. Include a sanitized error, plugin/desktop version, endpoint protocol and minimal synthetic reproduction instead.

Generation error handling (source fix, 2026-12-11): upstream bodies and messages are private classifier inputs. RPC failures return fixed explanations, known diagnostic labels and validated HTTP statuses. Arbitrary upstream wording is withheld because common key-pattern redaction cannot guarantee removal of credentials or reflected request content. Unknown failures retain a generic explanation. This protects newly generated failures; existing stored records are preserved, and installations running the earlier build still need updating.

For a sensitive report, use GitHub private vulnerability reporting if the repository offers it. Otherwise describe only that a private reporting channel is needed; do not disclose the vulnerability publicly.

Credentials belong in OpenCode's server configuration or credential store, never browser state or downloadable reference catalogs. Probe transport must preserve configured endpoint and authentication boundaries, reject credential-bearing redirects, bound response sizes and timeouts, and redact diagnostic output.
