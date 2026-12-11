# Preserved Hermes integrations

These sources preserve the original workspace's sync utility, scheduled wrapper,
hidden VBS launcher, and one-shot `opencode-local` skill. They do not install
themselves, change a scheduled task, replace live plugins, or make
provider/generation requests.

## Native import contract

The client sends exactly one JSON object over SSH stdin:

```json
{
  "bundle": {
    "schema": "model-studio-migration-v1",
    "source": { "host": "opencode", "directory": "optional source workspace", "serverID": "optional source server" },
    "providers": { "provider-id": { "package": "original OpenCode package", "settings": {}, "models": {} } },
    "credentials": { "provider-id": "resolved API key; private stdin only" },
    "state": { "studio:settings:v1": {}, "studio:model-endpoints:v1": {}, "studio:verification:v1": {}, "studio:style-bank:v1": {} },
    "favorites": [],
    "defaultModel": "optional original OpenCode model string",
    "exportedAt": "UTC ISO timestamp"
  }
}
```

`providers` contains the complete, original OpenCode definitions, including model
configuration, protocol packages, settings, options, headers and unknown fields.
`credentials` maps IDs directly to API key strings, not credential objects. API
keys are resolved only for apply, using explicit settings/header references,
provider environment variables, the original per-provider secrets files, and
active API-key entries in OpenCode's credential table. OAuth grants and unrelated
account tables are not exported. No credential is placed in argv, a report, a
temporary script or a log. SSH uses the owner's configured alias and host-key
policy, batch mode and a timeout; the client never uploads or executes source
received in a bundle.

`state` retains original storage keys and values, including unknown keys and
unmodified verification/history records. When the global plugin entry contains
options, the client also includes its original options at
`state["opencode:plugin-options:v1"]`. It fills missing stored display/discovery
settings from those defaults while keeping explicit stored choices authoritative.
The backend owns normalization and
OpenCode provenance on import. It must retain that evidence separately from
verification through Hermes, retain the private original snapshot for recovery,
and keep verification manual only. Legacy automatic-check settings never enable checks.
Windows `source.directory` is provenance, never permission to write that path on
the remote host. Browser favorites can be provided as an explicit JSON array;
the utility does not guess or merge favorites from unrelated workspaces.

The backend implements `StudioService.call("migrationImport", {"bundle": bundle})`.
It converts original OpenCode entries into native provider configuration under
Hermes' existing profile/config locks. Map all supported runtime semantics,
including per-model endpoint settings, headers and unknown provider options;
retaining a field only in an archive is insufficient when Hermes can use it.
Preserve unrelated destination fields and definitions. Missing fields retain
destination values; explicit false, zero, null and lists have their explicit
meaning. Unsupported local endpoints or credential/file/header references need
an explicit import result, rather than silently creating an unusable route.
The utility's `merge_provider_definition` is a pure helper defining those merge
semantics; it never writes YAML. Explicit `--delete` uses the native Remove
provider action so its active/default-model guards remain authoritative.

`import-studio.py` is an installed, standalone worker. Run it with the target
Hermes environment's Python, an explicit `--plugin-dir`, and `--profile` set to
an **existing absolute profile home**. It binds `HERMES_HOME` before loading
`studio.service.StudioService`, then calls `migrationImport`. The separately
selected `--remove-providers` mode accepts only a `removeProviders` ID array and
calls `providerRemove` with global scope; it stops on the first refusal, preserves
prior successful deletions in the safe count, and does not expose a generic RPC
bridge. It accepts a
32 MiB maximum stdin payload and emits only fixed status/count fields. Plugin
stdout/stderr and exceptions are suppressed so they cannot leak source secrets.
Its default/`--dry-run` validates and reports counts without importing the plugin
or writing anything. It handles synchronous and asynchronous service results.
Use an environment where Hermes' own modules are importable.

## Source export and dry-run

Read-only schema inspection confirmed OpenCode 2.5.1 uses table `kv` with columns
`key`, `value`, `time_created`, `time_updated`. The `local-model-info` namespace is
`plugin:` followed by its UTF-16BE hexadecimal ID and `:`. `read_storage_local`
selects only that prefix in a read transaction, including unknown keys; it does
not copy the database, scan account credentials, or print stored values. A
different schema fails closed and requires an explicit `--storage` JSON export.
The original plugin configuration was checked by key names only; its global
entry has `options.providers`. Full plugin options are retained in the private
state extension above. Provider discovery defaults and global display style are
mapped to settings; per-provider display style and any unknown options also need
the backend's runtime mapping or an explicit unsupported-setting result.

```powershell
python -B integrations/hermes/sync-opencode-providers-to-hermes.py --dry-run
python -B integrations/hermes/sync-opencode-providers-to-hermes.py --dry-run --config PATH_TO_CONFIG --storage PATH_TO_STORAGE_JSON --favorites PATH_TO_FAVORITES_JSON
python -B integrations/hermes/sync-opencode-providers-to-hermes.py --check-handoff
```

Dry-run is also the default. It makes no network requests, reads no API-key
database entries, creates no export/report/lock/log files, and prints only safe
provider IDs, classification, configured model counts and state-key counts.
Full source URLs, paths, header values, settings and credentials are excluded.
`--no-probe` remains accepted for old callers; migration is always offline.
The old `/models` probing belongs to the explicit native Test provider action;
`--delete` uses the guarded native Remove provider action. Responses packages and
per-model route preferences are preserved rather than guessed or tested by the
migration client.

## Scheduled-writer handoff

The original scheduled task runs every ten minutes against the original
workspace. Merely installing these files does **not** change its target. Never
enable this wrapper while that writer remains enabled.

1. Build and review the native package, worker, redacted dry-run and importer
   results in an isolated profile. Keep the original task and live config as-is
   during preparation.
2. Run `--check-handoff` on the source PC. It inspects task action filenames, including
   `sync-providers-hidden.vbs`, and
   reports task identity/enabled state and whether they target this copy, without
   printing executable arguments. Disabled-but-running tasks and mixed legacy/current
   task actions still block apply. Unknown inspection results block apply.
3. At the explicit handoff, the owner disables the original task and waits for
   any already-running legacy sync to finish. Review its last result and retain
   its original target for recovery. The utility does not stop or modify tasks.
4. Apply with `--handoff-confirmed` and an explicit trusted import target. Every
   apply checks scheduled writers again and takes an atomic `.sync.lock`; stale
   locks are never stolen automatically. A second enabled writer blocks apply.
5. Only after reviewing the import receipt should the owner repoint the existing
   task to `sync-providers-auto.ps1`, preserving its ten-minute trigger and
   account/permissions. Pass `-Apply -HandoffConfirmed -ExpectedTask` with its
   exact task path/name plus explicit target parameters (`-HermesProfile` is the
   existing absolute remote profile home). The wrapper is a
   read-only dry-run by default and never registers or enables a task.

Example apply, with placeholders replaced by the reviewed installation:

```powershell
python -B integrations/hermes/sync-opencode-providers-to-hermes.py --apply --handoff-confirmed --ssh-host TRUSTED_ALIAS --remote-python /path/to/hermes/venv/bin/python --remote-script /path/to/import-studio.py --plugin-dir /path/to/model-studio --profile /path/to/existing/hermes/profile
```

For scheduled runs after the handoff, also pass `--expected-task` with the exact
task identity so that the one enabled task targeting this copy is recognized.
If Windows inspection is unavailable on a different source OS, the owner can
explicitly attest that the legacy writer was disabled with
`--legacy-writer-disabled`; this cannot override a detected active writer.
The current wrapper emits a safe receipt instead of maintaining an unbounded
log. Task Scheduler can capture that receipt using the owner's chosen logging
policy. No scheduled generation, provider calls or background delegation is added.

`sync-providers-hidden.vbs` remains available for the original hidden-window
launch behavior. It resolves the adjacent PowerShell wrapper and forwards its
explicit arguments without a hardcoded account/project path. It never bypasses
PowerShell execution policy, configures a task, or turns a default dry-run into
apply. Prefer the direct PowerShell task action if hiding the window is unnecessary.

## One-shot local OpenCode skill

Copy `skills/opencode-local/SKILL.md` to the selected Hermes profile's
`skills/opencode-local/SKILL.md` during the approved installation. It preserves
explicit `device="user"` delegation to one `opencode run` task, handles Git Bash
and portable CLI discovery, and stops on Off, denied/expired approval or a
missing device. It contains no account-specific paths or service credentials.
Hermes Desktop owns the connection and approval policy. The Webapp/embed does
not gain local execution by installing the skill, though it can view a chat
whose live native Desktop device remains connected.

## Verification

```powershell
python -B tests/hermes-integration-migration.py
node --test tests/hermes-integration-relay.mjs tests/hermes-integration-embed.cjs
```

Build `plugins/hermes-tab/gui-experimental.cjs` before the embed test. The tests
exercise lossless merge/input semantics, exact bundle shape, SQLite namespace
export, redacted/no-write dry-run, handoff refusal, private SSH stdin, standalone
worker isolation, real CONNECT sockets/head forwarding, invalid/private targets,
bounded pending DNS, native view navigation and cleanup. They use fixtures and
loopback servers, never paid or live provider calls. An installed Desktop OAuth
flow and actual native remote import still need host-level verification.
