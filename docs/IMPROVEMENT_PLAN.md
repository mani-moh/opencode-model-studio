# Model Studio improvement plan

Status: proposed product direction; baseline publication and research are authorized. Product behavior changes need review of the concrete design. Updated 2026-12-11.

## Purpose

Make model selection and provider management dependable, and make verification inexpensive, explainable and honest about uncertainty. Preserve existing credentials, providers, settings, selection semantics and verification history. Users should be able to use public reference data without building their own bank.

## Baseline and known limits

- Current unified suite: 9 tests passed on 2026-12-11; TypeScript typecheck passed.
- Full historical suite: 82/99 passed. Sixteen old GUI harness checks fail on `solid-js/store`; one existing error-redaction check detects a synthetic credential sentinel in the new detail output. Treat the latter as a security regression requiring investigation, not obsolete test expectations.
- Generation uses the host text-generation API. The recent HTTP 400 diagnostic fix has a mock regression test; the actual `agentr/gpt-6.2-sol` failure has not been diagnosed with a fresh live response.
- Existing fingerprint and capability checks serve different purposes. Their outputs must not be collapsed into an unsupported probability of exact identity.
- Style seeds have limited calibration; they are experimental and lack an independent final evaluation set.
- Legacy documentation and tests coexist with the current TypeScript implementation.
- Staged installation reduces partial-build problems but can interrupt the agent. File replacement is not atomic; automatic recovery is not proven under every interruption.

## Approaches for the next verifier design

1. Keep host generation and improve existing scorers: least disruption, limited control over sampling and transport.
2. Add bounded server-side probe transport for supported custom endpoints, keep host generation for managed providers, and evaluate public methods before selecting defaults. Recommended, pending source/API and compatibility evidence.
3. Maintain a new trusted reference bank: greatest ownership, recurring collection cost and maintenance burden. Defer unless public data proves insufficient.

No new detector dependency, replacement transport or paid reference collection is approved by this document alone.

## Phase 0: reproducible public baseline

- [x] Inspect current architecture and run unified tests/typecheck.
- [x] Publish reviewed source, lockfile, tests, research and plan at https://github.com/mani-moh/opencode-model-studio.
- [x] Check the exact 68-file initial publication set for credentials and private runtime data; no confirmed credentials found.
- [x] Include upstream MIT notices and record provenance limits; exact Dubias scorer generation revision remains a packaged-release requirement.
- [x] Verify a fresh clone installs dependencies, builds, typechecks and passes the 9 unified tests.
- [x] Document excluded local data and known recovery limitations.

Exit: a public repository with a reproducible baseline, explicit limitations, no live configuration and no claims of unmeasured accuracy.

## Phase 1: diagnose and control probe execution

First fix the error-detail redaction regression without losing actionable failure reasons. Trace every caller and ensure arbitrary configured credentials, authorization values and reflected request data cannot reach browser diagnostics or persisted verification records. The existing failing sentinel check must pass, along with coverage for the new upstream-detail behavior.

Source fix completed 2026-12-11: generation RPC failures use fixed actionable explanations, exact known labels and validated HTTP statuses. The sentinel regression and new reflected-content tests pass; build/typecheck pass; full suite is 86/102 with only the 16 existing GUI harness failures. See [verification evidence](ERROR_REDACTION_VERIFICATION.md). Live installation and examination of historical diagnostics remain separate from this source fix.

First capture one bounded live failure from the configured provider using the existing sanitized diagnostics. Confirm the actual required protocol and parameters. Do not assume that HTTP 400 means streaming is required.

Inspect the current host generation contract before choosing direct HTTP. If direct transport is necessary, design it around the configured endpoint, credentials, headers, model and variant. Preserve managed-provider fallback without silently substituting another route after a failed check.

Acceptance criteria:

- Responses and Chat Completions compatibility are tested with synthetic HTTP fixtures for their supported modes.
- Required instructions, SSE framing, cancellation, partial/empty output, malformed events, timeouts, 429s and upstream errors have bounded behavior.
- Output limits and sampling settings are sent only when supported and required by the chosen method. No invisible parameter sweep or unbounded retry.
- A check reports its method, catalog version, call count, duration and usage when available; missing usage stays unknown.
- Authentication stays server-side and never travels to catalog hosts or redirect destinations.
- The real reported provider failure is either resolved and measured or displayed with an actionable sanitized cause.

## Phase 2: choose the cheapest method that meets measured criteria

Primary-source findings are in [the research report](fingerprinting-research-2026-12-11.md). Verified catalog contents: Dubias has 83 class IDs; yiios has 38 models; Tosea includes 11 sample references, with larger archive coverage not counted; CCFingerprint's 47 identity entries are metadata rules rather than measured identity fingerprints. UnoRouter reuses the Dubias catalog and is AGPL-3.0-only. These findings favor measuring and improving the existing Dubias integration before adding a wrapper or a new sampling method. The prior recommendation of a broadly superior 3–5-call replacement was not established.

Review primary-source code, catalogs, licenses and papers. The research report must distinguish advertised model counts from downloadable usable reference coverage, and one output token from total billed cost.

Compare existing Dubias, CCFingerprint and credible alternatives using a small fixed evaluation set. Separate trusted same-model samples, known substitutions, sibling models, unknown models and altered sampling/system prompts. Use an independent evaluation split before changing confidence thresholds.

Publish calls, input/output/reasoning tokens where available, p50/p95 latency, false-match rate, unknown rejection and failure rate. Record provider, model revision, sampling settings and dataset hash. Do not fabricate dollar costs when provider prices or hidden reasoning usage are unknown.

Proposed default: a bounded quick check, with explicit escalation when the evidence is inconclusive. Define the actual query/token budget from the measurements. Unknown is a valid result. Capability checks remain capability evidence. Envelope signatures and self-declarations remain weak provider-supplied signals.

Exit: one documented default with a credible public catalog and reproducible evidence that justifies its cost. If none meets the criteria, retain the existing checks and state the gap.

## Phase 3: make the result useful in the interface

Use consistent outcomes across dashboard, inspector and popover: unavailable, insufficient evidence, consistent with reference, conflicting evidence and capability concern. Show why, when, under which protocol/settings, and against which catalog. Retain detailed method outputs without presenting closed-set scores as universal identity probabilities.

Check keyboard navigation, focus, hover feedback, contrast, loading/cancellation, long error text, offline catalog reuse and narrow layouts. Existing provider setup and history must survive the upgrade. Visually inspect the actual desktop integration in addition to fixtures.

## Phase 4: sustainable maintenance

- Triage dependency advisories before a packaged release. Fresh-clone audit on 2026-12-11 reports 16 affected packages (15 moderate, 1 high); determine exposure and compatible fixes rather than applying a blanket forced upgrade.
- Migrate legacy tests before removing obsolete implementation files.
- Add an automated build/typecheck/current-suite workflow once it passes in a fresh checkout; it must use synthetic data and no provider secrets.
- Version catalog manifests and validate integrity, schema and provenance before reuse.
- Record changes, checks, installed revision and rollback location with each release.
- Prioritize reported failures and measured regressions before new dashboards, rankings or customization.

## Ongoing improvement loop

For each work cycle: inspect failures and research changes; choose one bounded problem; write acceptance criteria; implement the smallest complete change; run focused checks and relevant visual/live checks; update documentation; publish the verified revision; install only a known revision; record remaining uncertainty.

This plan supports work across future sessions. It does not create an unattended process or authorize indefinite paid API calls. Recurring research or maintenance can be scheduled separately with an explicit cadence and cost boundary.

## Decisions and non-goals

Recommended next decision: choose approach 2 after reviewing the research. Keep the current language, project structure, integration IDs and credentials. Do not add a hosted backend, telemetry, automatic purchases, a new reference collection service or extra UI customization in this cycle.

## Current checklist

- [x] Research reviewed against primary sources; limitations documented.
- [x] Public baseline pushed and remote verified.
- [ ] Next verifier approach selected.
- [ ] Detailed transport/evaluation design approved.
- [ ] Implementation plan written from the approved design.
- [ ] Transport, evaluation and UI phases delivered with evidence.

A separate roadmap reviewer found no unanswered decisions blocking planning of the first bounded redaction fix. The transport design and evaluation budget remain later decisions. See [baseline verification](BASELINE_VERIFICATION.md) for evidence and remaining failures.
