# Hermes delivery repair implementation plan

> **For agentic workers:** Use executing-plans for implementation. Desktop testing is delegated to the user-selected free Muse Ember model; repository, backend and Webapp work remain inline.

**Goal:** Deliver an installable Hermes plugin whose supported behavior, installed UI and GitHub state match the documented claims.

**Architecture:** Retain the existing Python backend and compiled desktop/Webapp frontend, checking each against Hermes' pinned public contracts. Correct reproducible defects once at their shared boundary, and record unsupported requirements rather than masking them with successful synthetic tests.

**Tech Stack:** Hermes revision `2e0157dd930767521e3f9ed1a7f61a7b59a0576d`, Python, Node, TypeScript, Solid and Hermes' React contribution host.

**Spec:** `docs/HERMES_PORT.md`, supplemented by the owner's request for supported plugin development, maintained GitHub delivery, and installed-surface verification.

## Global constraints

- Preserve settings, credentials, providers, model choices and verification history.
- Keep published v1.0.0 immutable.
- No paid inference, automatic verification or autonomous orchestration.
- Do not expose credentials to the free desktop test agent.
- Use documented plugin registration, transport, persistence and installation APIs; identify missing public hooks explicitly.
- GitHub work uses issues, a pushed branch, a draft PR and CI; release only verified artifacts with an accurate support statement.

## Review focus

- Remote Desktop does not share the AWS plugin filesystem; install and verify the local frontend.
- A hosted Webapp discovers its own server's UI copy; no per-browser file installation.
- Plugin import, registration and disposal must survive the real SDK loader.
- Per-chat/provider/effort requests must keep the selected route without unsupported overrides being described as supported.
- Embed refresh must work through the installed host and preserve session/authentication.

## Tasks

### 1. Establish contracts and publish current work for review

- [x] Read pinned Hermes plugin and desktop SDK installation, registration, persistence, isolation and compatibility contracts.
- [x] Read GitHub's official flow, issues and release guidance; inspect remote branches, releases, PRs and CI.
- [x] Run Hermes doctor and validator against the staged package; Doctor passes, validator's three core overrides remain release blockers.
- [x] Push existing reviewed implementation; create tracking issue #1 and draft PR #2 with current acceptance failures.

### 2. Repair supported installation and runtime defects

- [x] Compare runtime overrides with public routing hooks; document named-custom bypass, late/fail-open middleware and missing auxiliary coverage in HERMES_VERIFICATION.md.
- [x] Reproduce storage, skill-registration and destroyed-embed refresh defects with failing regressions before fixes.
- [x] Apply the smallest complete fixes, including callers, fixtures and installation instructions.
- [x] Run focused regression checks before broader verification.

Final review repairs: derive omitted secondary-chat workspaces; select global provider sources before discovery; bind all manual probes and saves to the captured route; avoid OpenCode 2.5.1's stale IPC method cache with a new controls token. Each behavior has a failing-then-passing regression. Installed refresh and native Desktop acceptance remain open until their real host checks pass.

### 3. Verify real installations and complete delivery

- [ ] Verify Desktop loading, enable state, composer button, dialog, catalog, tabs, settings and docking without inference.
- [ ] Verify hosted Webapp discovery, activation, chat-bound catalog/settings calls and console/network errors.
- [ ] Verify the installed OpenCode embed and its Refresh Hermes action.
- [x] Run builds, both TypeScript checks, full Node/Python/migration suites, dependency audit and extracted-package hash/smoke checks for implementation 9341a6b.
- [x] Review the whole branch; reproduce/fix the three Important findings and compare parity claims with evidence. Installed-surface and admission gates remain open.
- [ ] Commit and push fixes, record CI results, update README/install/verification docs and the draft PR; publish only if acceptance supports the release claim.

Any unchecked acceptance item remains open, with a concrete reason and reproduction. A passing unit suite alone does not close installed UI acceptance.
