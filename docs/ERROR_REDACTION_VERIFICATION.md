# Generation error redaction fix

Date: 2026-12-11. Implements the approved first bounded task in Phase 1 of [the improvement plan](IMPROVEMENT_PLAN.md).

## Problem and change

The recently added upstream diagnostic path returned arbitrary text after pattern-based key redaction. Unusual credentials, encoded secrets and reflected prompts could survive; error tags, names and reasons were also copied without validation. The original synthetic credential-sentinel regression reproduced before edits.

The shared generation RPC now classifies error text privately and returns fixed explanations. It recognizes protocol, reasoning, missing instructions, streaming, tools, billing, rate limits, timeout, authentication, missing models, server errors and unsupported parameters. Unknown failures receive a generic explanation. Diagnostic labels require exact known values; HTTP statuses require integer values from 100 through 599 (or three-digit strings). No arbitrary upstream wording is copied into failure responses.

All three verifier clients already consume the shared failure response, so the fix applies to Dubias, CCFingerprint and style failure diagnostics without client changes. Existing success output, provider selection and the one-time missing-instructions retry are retained.

## Evidence

- Reproduced the original sentinel regression before implementation.
- Added RPC regression checks and observed all five focused generation tests fail before implementation.
- After implementation, unified Model Studio suite plus older server suite: **24/24 passed**, including original sentinel protection, nested JSON errors, raw/malformed/HTML bodies, message/cause fields, encoded secrets, reflected prompts, diagnostic metadata, valid/invalid statuses and retry limits.
- New-record check saves the safe generation failure explanation through the real verification RPC/storage path and checks the resulting records for reflected private content.
- Current unified suite: **12 tests**, included in the combined passing run.
- Full seven-file historical suite: **86/102 passed**, **16 failed**. Every remaining failure is in `opencode-model-info-gui.test.cjs` and reports the existing `solid-js/store` harness rejection. No new historical failures were introduced.
- Full build and TypeScript typecheck passed in an isolated Git worktree. Build retains the known GUI output-directory warning.
- No dependencies or host APIs changed. The prior dependency audit findings remain unresolved: 15 moderate and 1 high affected packages.
- Independent code review found no material findings and separately confirmed the 24 focused tests pass.

The historical GUI failures cover command/pill selection, search, effort reset, variant changes, redacted selection IDs, lazy details, close/cancellation, filters/favorites/comparison, AA connection, missing comparison recovery, intelligence display, browse layout, expandable cards, fullscreen/table layout, OpenRouter layout and missing-intelligence display. Their migration remains in the improvement plan.

## Limits and deliberate choices

Fixed categories describe an upstream error claim; they do not independently verify the claim. Unrecognized parameter names, endpoint text and other arbitrary details are intentionally withheld. A provider can misreport an error category, but cannot pass arbitrary text through these output fields.

Existing stored records are not scrubbed or deleted: preserving user history is a project requirement. This change prevents the generation failure path from supplying raw text for new records; it does not sanitize arbitrary user-authored verification imports, successful model output, or the host application's independent logs.

No live provider calls, desktop visual checks or live plugin installation were performed. The running plugin remains unchanged until a deliberate build installation. The reported provider HTTP 400 still needs safe reproduction in a later phase.
