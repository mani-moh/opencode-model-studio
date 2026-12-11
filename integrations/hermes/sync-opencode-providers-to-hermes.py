#!/usr/bin/env python3
"""Offline, lossless OpenCode migration client. Dry-run prints a redacted report only.

--apply sends the private bundle over SSH stdin to the installed import-studio.py
worker, which calls the native plugin's migrationImport method. It never probes a
provider, uploads executable code, edits remote YAML, or changes scheduled tasks.
"""
import argparse
import copy
from contextlib import contextmanager
from datetime import datetime, timezone
import ipaddress
import json
import os
from pathlib import Path
import re
import shlex
import sqlite3
import subprocess
import sys
import urllib.parse

GLOBAL_CONFIG = Path.home() / ".config/opencode/opencode.jsonc"
DB_PATH = Path.home() / ".local/share/opencode/opencode.db"
SECRETS_DIR = Path.home() / ".config/opencode/secrets"
MAX_INPUT_BYTES = 32 * 1024 * 1024
SECRET_RE = re.compile(r"sk-[A-Za-z0-9_\-]{8,}|Bearer\s+\S+", re.I)


class MigrationError(ValueError):
    """An intentionally public error, containing no source or remote text."""


def strip_jsonc(text):
    """Remove comments and trailing commas without rewriting string values."""
    output, i = [], 0
    while i < len(text):
        if text[i] == '"':
            start = i
            i += 1
            while i < len(text):
                if text[i] == "\\":
                    i += 2
                elif text[i] == '"':
                    i += 1
                    break
                else:
                    i += 1
            else:
                raise ValueError("Unterminated JSONC string.")
            output.append(text[start:i])
        elif text.startswith("//", i):
            end = text.find("\n", i + 2)
            i = len(text) if end == -1 else end
            output.append(" ")
        elif text.startswith("/*", i):
            end = text.find("*/", i + 2)
            if end == -1:
                raise ValueError("Unterminated JSONC comment.")
            output.append(" " + "\n" * text[i:end].count("\n"))
            i = end + 2
        else:
            output.append(text[i])
            i += 1
    text = "".join(output)
    output, i, in_string = [], 0, False
    while i < len(text):
        char = text[i]
        if in_string and char == "\\":
            output.append(text[i:i + 2])
            i += 2
            continue
        if char == '"':
            in_string = not in_string
        if not in_string and char == ",":
            end = i + 1
            while end < len(text) and text[end].isspace():
                end += 1
            if end < len(text) and text[end] in "}]":
                i += 1
                continue
        output.append(char)
        i += 1
    return "".join(output)


def _unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Duplicate JSON key.")
        result[key] = value
    return result


def _invalid_constant(_value):
    raise ValueError("Non-finite JSON number.")


def read_json(path, *, jsonc=False):
    with open(path, "rb") as handle:
        raw = handle.read(MAX_INPUT_BYTES + 1)
    if len(raw) > MAX_INPUT_BYTES:
        raise ValueError("Migration input exceeds 32 MiB.")
    text = raw.decode("utf-8-sig")
    return json.loads(strip_jsonc(text) if jsonc else text,
                      object_pairs_hook=_unique_object, parse_constant=_invalid_constant)


def _mapping(value):
    if not isinstance(value, dict):
        raise ValueError("Migration input must contain mappings.")
    return value


def load_providers(path=GLOBAL_CONFIG):
    config = _mapping(read_json(path, jsonc=True))
    providers = _mapping(config.get("providers", {}))
    for definition in providers.values():
        _mapping(definition)
    return config, providers


def provider_base_url(provider):
    for source in (provider.get("options"), provider.get("settings"), provider):
        if isinstance(source, dict):
            for field in ("baseURL", "baseUrl", "base_url", "api"):
                if isinstance(source.get(field), str) and source[field]:
                    return source[field]
    return ""


def sanitize_url(value):
    """Report the origin only: paths can carry opaque credentials too."""
    try:
        parts = urllib.parse.urlsplit(value)
        if parts.scheme not in ("http", "https") or not parts.hostname:
            return "<no-valid-origin>"
        host = f"[{parts.hostname}]" if ":" in parts.hostname else parts.hostname
        return f"{parts.scheme}://{host}" + (f":{parts.port}" if parts.port else "")
    except ValueError:
        return "<invalid-url>"


def classify(_name, provider):
    value = provider_base_url(provider)
    try:
        host = (urllib.parse.urlsplit(value).hostname or "").lower()
        local = host == "localhost" or host.endswith(".localhost")
        try:
            local = local or ipaddress.ip_address(host).is_loopback
        except ValueError:
            pass
    except ValueError:
        return value, "SKIPPED-invalid-baseurl"
    if local:
        return value, "SKIPPED-localhost"
    if not host:
        return value, "SKIPPED-no-baseurl"
    package = str(provider.get("package") or provider.get("npm") or "")
    return value, "responses-verify-first" if "responses" in package else "chat"


def _env_value_for_expr(expression):
    expression = expression.strip()
    match = re.fullmatch(r"\{env:([A-Za-z_][A-Za-z0-9_]*)\}", expression)
    if match:
        return "env:" + match[1], os.environ.get(match[1])
    if expression.startswith("{"):
        return "reference", None
    return ("config-literal", expression) if expression else (None, None)


def resolve_key_local(name, provider, db_index, *, secrets_dir=SECRETS_DIR):
    """Resolve API keys in memory. OAuth credentials stay owned by OpenCode."""
    for source in (provider.get("settings"), provider.get("options"), provider):
        if not isinstance(source, dict):
            continue
        for field in ("apiKey", "api_key"):
            raw = source.get(field)
            if isinstance(raw, str):
                label, value = _env_value_for_expr(raw)
                if value:
                    return "found", label, value
        headers = source.get("headers")
        if isinstance(headers, dict):
            for field, raw in headers.items():
                if field.lower() == "authorization" and isinstance(raw, str) and raw.lower().startswith("bearer "):
                    label, value = _env_value_for_expr(raw[7:])
                    if value:
                        return "found", label, value
    for variable in provider.get("env", []) if isinstance(provider.get("env"), list) else []:
        if isinstance(variable, str) and os.environ.get(variable):
            return "found", "env:" + variable, os.environ[variable]
    directory = Path(secrets_dir)
    if directory.is_dir():
        for path in sorted(directory.glob("*.txt")):
            stem = re.sub(r"(-keys?|-api-keys?)$", "", path.stem).lower()
            if stem == name.lower() and path.is_file() and path.stat().st_size <= 65536:
                value = path.read_text(encoding="utf-8").strip()
                if value:
                    return "found", "secrets:" + path.name, value
    if name in db_index:
        source, value = db_index[name]
        return "found", "db:" + source, value
    return "missing", "", None


def extract_key_value(raw):
    if not isinstance(raw, str) or len(raw) > 65536:
        return None
    value = raw.strip()
    if value.startswith("{"):
        data = json.loads(value, object_pairs_hook=_unique_object, parse_constant=_invalid_constant)
        if not isinstance(data, dict) or data.get("type", "api") not in ("api", "api_key", "key"):
            return None
        return next((data[field].strip() for field in ("key", "apiKey", "api_key")
                     if isinstance(data.get(field), str) and data[field].strip()), None)
    return value or None


@contextmanager
def _read_database(path):
    # A read transaction includes committed WAL state without a disk snapshot or a broad account scan.
    source = sqlite3.connect(Path(path).resolve().as_uri() + "?mode=ro", uri=True, timeout=5)
    try:
        source.execute("BEGIN")
        yield source
    finally:
        source.close()


def read_storage_local(db_path=DB_PATH, *, plugin_id="local-model-info"):
    """OpenCode 2.5.1 stores plugin keys under a UTF-16BE hex namespace in kv."""
    if not Path(db_path).is_file():
        return {}
    prefix = "plugin:" + plugin_id.encode("utf-16-be").hex() + ":"
    result = {}
    total = 0
    try:
        with _read_database(db_path) as connection:
            for key, raw in connection.execute("SELECT key, value FROM kv WHERE key >= ? AND key < ? ORDER BY key",
                                               (prefix, prefix + "\uffff")):
                if not isinstance(raw, (str, bytes)):
                    raise ValueError("Invalid Studio storage value.")
                total += len(raw)
                if total > MAX_INPUT_BYTES:
                    raise ValueError("Studio storage exceeds 32 MiB.")
                result[key[len(prefix):]] = json.loads(raw, object_pairs_hook=_unique_object, parse_constant=_invalid_constant)
    except sqlite3.Error:
        raise MigrationError("Studio storage schema could not be read. Supply an explicit --storage JSON export.") from None
    return result


def build_credential_index(db_path=DB_PATH, provider_names=()):
    wanted = {name.lower(): name for name in provider_names}
    index = {}
    if not Path(db_path).is_file() or not wanted:
        return index
    try:
        with _read_database(db_path) as connection:
            for identifier, raw in connection.execute(
                    "SELECT integration_id, value FROM credential WHERE active = 1 ORDER BY time_updated DESC"):
                name = wanted.get(identifier.lower()) if isinstance(identifier, str) else None
                if name is None or name in index:
                    continue
                value = extract_key_value(raw)
                if value:
                    index[name] = ("credential.api", value)
    except sqlite3.OperationalError as error:
        if "no such table" not in str(error):
            raise ValueError("OpenCode credential database could not be read.") from None
    return index


def build_db_index(db_path=DB_PATH, provider_names=()):
    """Retain the old helper without guessing secrets from unrelated account tables."""
    index = build_credential_index(db_path, provider_names)
    return index, [{"table": "credential", "mode": "api-key-only"}] if Path(db_path).is_file() else []


def probe_models(_base_url, _key=None):
    raise ValueError("Provider probes belong to the native Test provider action; migration is offline.")


def merge_provider_definition(existing, incoming):
    """Absent fields retain the destination; explicit scalars/lists replace it."""
    result = copy.deepcopy(_mapping(existing))
    for key, value in _mapping(incoming).items():
        result[key] = merge_provider_definition(result[key], value) if isinstance(result.get(key), dict) and isinstance(value, dict) else copy.deepcopy(value)
    return result


def studio_options(config):
    options = {}
    for plugin in config.get("plugins", []):
        if not isinstance(plugin, dict) or not isinstance(plugin.get("package"), str):
            continue
        package = plugin["package"].replace("\\", "/").rstrip("/")
        if package.rsplit("/", 1)[-1].split("@", 1)[0] == "local-model-info":
            options = merge_provider_definition(options, _mapping(plugin.get("options", {})))
    return options


def migration_state(config, storage):
    state = copy.deepcopy(_mapping(storage))
    options = studio_options(config)
    if not options:
        return state
    # Preserve raw plugin-level options as well as their effective stored-setting defaults.
    if "opencode:plugin-options:v1" in state and state["opencode:plugin-options:v1"] != options:
        raise MigrationError("Stored source plugin options conflict with the selected config. Review the source before import.")
    state["opencode:plugin-options:v1"] = options
    settings = copy.deepcopy(_mapping(state.get("studio:settings:v1", {})))
    defaults = {}
    if options.get("displayStyle") in ("slug", "name"):
        defaults["displayStyle"] = options["displayStyle"]
    providers = _mapping(options.get("providers", {}))
    discovery = {identity: definition["discover"] for identity, definition in providers.items()
                 if isinstance(definition, dict) and type(definition.get("discover")) is bool}
    if discovery:
        defaults["providerDiscoverOverrides"] = discovery
    if defaults:
        state["studio:settings:v1"] = merge_provider_definition(defaults, settings)
    return state


def build_bundle(config, storage, *, directory=None, server_id=None, credentials=None, favorites=None):
    _mapping(config)
    _mapping(storage)
    providers = _mapping(config.get("providers", {}))
    for definition in providers.values():
        _mapping(definition)
    for key in ("studio:settings:v1", "studio:model-endpoints:v1", "studio:verification:v1", "studio:style-bank:v1"):
        if key in storage:
            _mapping(storage[key])
    favorites = copy.deepcopy(storage.get("studio:favorites:v1", []) if favorites is None else favorites)
    if not isinstance(favorites, list) or not all(isinstance(ref, str) for ref in favorites):
        raise ValueError("Favorites must be a list of model references.")
    source = {"host": "opencode"}
    for field, value in (("directory", directory), ("serverID", server_id)):
        if value is not None:
            if not isinstance(value, str) or not value or len(value) > 4096 or re.search(r"[\x00-\x1f\x7f]", value):
                raise ValueError("Invalid migration source identity.")
            source[field] = value
    credentials = copy.deepcopy(_mapping(credentials or {}))
    if not all(isinstance(key, str) and isinstance(value, str) and value for key, value in credentials.items()):
        raise ValueError("Credentials must map provider IDs to API key strings.")
    bundle = {"schema": "model-studio-migration-v1", "source": source,
              "providers": copy.deepcopy(providers), "state": migration_state(config, storage),
              "favorites": favorites, "credentials": credentials,
              "exportedAt": datetime.now(timezone.utc).isoformat()}
    if isinstance(config.get("model"), str) and config["model"]:
        bundle["defaultModel"] = config["model"]
    canonical = json.dumps(bundle, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode("utf-8")
    if len(canonical) > MAX_INPUT_BYTES:
        raise ValueError("Migration bundle exceeds 32 MiB.")
    return bundle


def build_rows(probe=False, *, config_path=GLOBAL_CONFIG, db_path=DB_PATH, resolve_credentials=False):
    if probe:
        probe_models("")
    _config, providers = load_providers(config_path)
    index, schema = build_db_index(db_path, providers) if resolve_credentials else ({}, [])
    rows = []
    for name, provider in providers.items():
        url, transport = classify(name, provider)
        status, source, value = resolve_key_local(name, provider, index) if resolve_credentials else ("not-read", "", None)
        rows.append({"name": name, "base_url": sanitize_url(url), "transport_class": transport,
                     "key_status": status, "key_source": source, "models_count": len(provider.get("models", {}))
                     if isinstance(provider.get("models"), (dict, list)) else None, "_key": value, "_raw_url": url})
    return rows, schema


def build_report(probe=False, *, config_path=GLOBAL_CONFIG, storage=None, handoff=None):
    rows, _schema = build_rows(probe, config_path=config_path)
    config, _providers = load_providers(config_path)
    # Never serialize arbitrary source settings, credential values, headers, paths or remote output.
    return {"dryRun": True, "networkRequests": 0, "writeRequests": 0,
            "providers": [{key: value for key, value in row.items() if key in
                           ("name", "transport_class", "models_count", "key_status")} for row in rows],
            "storageKeys": len(storage) if storage is not None else 0,
            "pluginOptionsPresent": bool(studio_options(config)),
            "storageSupplied": storage is not None, "handoff": handoff or {"status": "unchecked"}}


def render_rows(report):
    return json.dumps(report, ensure_ascii=True, allow_nan=False, indent=2)


def check_handoff(*, expected_task=None):
    if os.name != "nt":
        return {"status": "unknown", "reason": "Windows scheduled tasks must be checked on the source PC.", "tasks": []}
    script = r'''
$ErrorActionPreference = 'Stop'
$rows = @(Get-ScheduledTask | ForEach-Object {
  $task = $_
  $matching = @($task.Actions | Where-Object { ($_.Execute + ' ' + $_.Arguments) -match 'sync-(opencode-providers-to-hermes\.py|providers-(auto\.ps1|hidden\.vbs))' })
  if ($matching.Count -gt 0 -or $task.TaskName -match '(Hermes.*Provider.*Sync|OpenCode.*Hermes.*Sync)') {
    [pscustomobject]@{ id = $task.TaskPath + $task.TaskName; enabled = [bool]$task.Settings.Enabled;
      running = [bool]($task.State -eq 'Running');
      thisCopy = [bool]($matching.Count -gt 0 -and $task.Actions.Count -eq $matching.Count -and @($matching | Where-Object {
        -not (($_.Arguments -replace '\\','/').ToLowerInvariant().Contains($env:HERMES_SYNC_THIS_SCRIPT) -or
        ($_.Arguments -replace '\\','/').ToLowerInvariant().Contains($env:HERMES_SYNC_THIS_WRAPPER) -or
        ($_.Arguments -replace '\\','/').ToLowerInvariant().Contains($env:HERMES_SYNC_THIS_HIDDEN))
      }).Count -eq 0) }
  }
})
ConvertTo-Json -Compress -InputObject $rows
'''
    environment = dict(os.environ, HERMES_SYNC_THIS_SCRIPT=str(Path(__file__).resolve()).replace("\\", "/").lower(),
                       HERMES_SYNC_THIS_WRAPPER=str(Path(__file__).with_name("sync-providers-auto.ps1").resolve()).replace("\\", "/").lower(),
                       HERMES_SYNC_THIS_HIDDEN=str(Path(__file__).with_name("sync-providers-hidden.vbs").resolve()).replace("\\", "/").lower())
    try:
        result = subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script],
                                capture_output=True, text=True, timeout=30, env=environment)
        if result.returncode != 0:
            raise ValueError()
        tasks = json.loads(result.stdout)
        if not isinstance(tasks, list):
            raise ValueError()
        for task in tasks:
            if not isinstance(task, dict) or not isinstance(task.get("id"), str) or any(type(task.get(field)) is not bool for field in ("enabled", "running", "thisCopy")):
                raise ValueError()
        active = [task for task in tasks if (task["enabled"] or task["running"]) and not (task["thisCopy"] and task["id"] == expected_task)]
        return {"status": "active" if active else "clear", "tasks": tasks,
                "expectedTask": expected_task, "basis": "live-scheduled-task-inspection"}
    except (OSError, ValueError, subprocess.SubprocessError):
        return {"status": "unknown", "reason": "Scheduled-task inspection failed; no write is allowed.", "tasks": []}


def require_handoff(report):
    if not isinstance(report, dict) or report.get("status") != "clear":
        raise MigrationError("Apply blocked: inspect and disable the old scheduled writer, then confirm the handoff.")


def _ssh(args, inp=None, timeout=180, *, ssh_host):
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.@-]{0,253}", ssh_host):
        raise MigrationError("Use an explicitly configured SSH host alias.")
    return subprocess.run(["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", ssh_host, args],
                          input=inp, text=True, capture_output=True, timeout=timeout)


def send_bundle(bundle, *, ssh_host, remote_python, remote_script, plugin_dir, profile, remove_providers=None):
    for value in (remote_python, remote_script, plugin_dir, profile):
        if not isinstance(value, str) or not value or re.search(r"[\x00-\x1f\x7f]", value):
            raise MigrationError("Invalid remote import target.")
    arguments = [remote_python, "-B", remote_script, "--apply", "--plugin-dir", plugin_dir, "--profile", profile]
    if remove_providers is not None:
        arguments.append("--remove-providers")
    command = shlex.join(arguments)
    payload = json.dumps({"removeProviders": remove_providers} if remove_providers is not None else {"bundle": bundle},
                         ensure_ascii=True, allow_nan=False, separators=(",", ":"))
    if len(payload.encode("utf-8")) > MAX_INPUT_BYTES:
        raise ValueError("Migration bundle exceeds 32 MiB.")
    result = _ssh(command, payload, ssh_host=ssh_host)
    if result.returncode != 0:
        raise MigrationError("Native Hermes import failed. Remote output was withheld to protect credentials.")
    try:
        response = json.loads(result.stdout)
    except ValueError:
        raise MigrationError("Native Hermes import returned an invalid receipt.") from None
    if not isinstance(response, dict) or response.get("ok") is not True:
        raise MigrationError("Native Hermes import did not acknowledge success.")
    # The remote worker is a trust boundary: only fixed booleans and integer counts may enter logs.
    return {"ok": True, **{key: response[key] for key in ("imported", "providers", "providerCount", "unchanged", "deleted", "warningsCount", "requiresReview")
                           if type(response.get(key)) in (bool, int) and (type(response[key]) is bool or response[key] >= 0)}}


@contextmanager
def _sync_lock(path):
    try:
        descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        raise MigrationError("Sync lock already exists. Check the running writer before removing a stale lock.") from None
    try:
        with os.fdopen(descriptor, "w", encoding="ascii") as handle:
            handle.write(str(os.getpid()))
        yield
    finally:
        os.unlink(path)


def apply_sync(*, config_path, storage, directory=None, server_id=None, favorites=None, only=None,
               include_responses=False, delete=None, quiet=False, db_path=DB_PATH, **target):
    if delete:
        if only:
            raise MigrationError("Select an import or explicit removal, not both.")
        if not all(isinstance(identity, str) and re.fullmatch(r"(?:custom:)?[A-Za-z0-9][A-Za-z0-9_-]{0,120}", identity) for identity in delete):
            raise MigrationError("Invalid provider removal selection.")
        result = send_bundle(None, remove_providers=delete, **target)
        print(json.dumps(result, separators=(",", ":")))
        return 0
    config, providers = load_providers(config_path)
    if only:
        missing = set(only) - providers.keys()
        if missing:
            raise ValueError("An explicitly selected provider is absent from the source config.")
    selected = {name: entry for name, entry in providers.items() if not only or name in only}
    index, _schema = build_db_index(db_path, selected)
    credentials = {}
    for name, entry in selected.items():
        if classify(name, entry)[1].startswith("SKIPPED"):
            continue
        status, source, value = resolve_key_local(name, entry, index)
        if status == "found":
            credentials[name] = value
    selected_config = {**config, "providers": selected}
    bundle = build_bundle(selected_config, storage, directory=directory, server_id=server_id,
                          credentials=credentials, favorites=favorites)
    # Package metadata and per-model overrides replace the old responses opt-in guessing.
    receipt = send_bundle(bundle, **target)
    print(json.dumps(receipt, separators=(",", ":")) if quiet else json.dumps(receipt, indent=2))
    return 0


def self_test():
    assert json.loads(strip_jsonc('{"a":"https://example/a,}",/*ok*/"b":[1,],}')) == {"a": "https://example/a,}", "b": [1]}
    assert merge_provider_definition({"headers": {"keep": "yes"}}, {"headers": {"new": "yes"}}) == {"headers": {"keep": "yes", "new": "yes"}}
    assert build_bundle({"providers": {}}, {})["source"]["host"] == "opencode"
    print("SELF-TEST PASS (offline JSONC, lossless merge, migration contract)")
    return 0


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--self-test", action="store_true")
    parser.add_argument("--config", type=Path, default=GLOBAL_CONFIG)
    parser.add_argument("--storage", type=Path, help="Explicit Studio storage JSON export, including unknown keys")
    parser.add_argument("--db", type=Path, default=DB_PATH)
    parser.add_argument("--directory", help="Source workspace metadata, never a remote write path")
    parser.add_argument("--server-id", help="Source OpenCode server identity")
    parser.add_argument("--favorites", type=Path, help="Explicit browser favorites JSON array for the selected source")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--apply", action="store_true")
    mode.add_argument("--dry-run", action="store_true", help="Read-only/offline report (also the default)")
    parser.add_argument("--only", default="")
    parser.add_argument("--delete", default="", help="Explicit provider removals through the native guarded Remove provider action")
    parser.add_argument("--include-responses", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--no-probe", action="store_true", help="Compatibility option; migration never probes providers")
    parser.add_argument("--quiet", action="store_true")
    parser.add_argument("--check-handoff", action="store_true", help="Read scheduled tasks; do not change or enable them")
    parser.add_argument("--handoff-confirmed", action="store_true", help="Confirm the reviewed switch to native import ownership")
    parser.add_argument("--expected-task", help="Exact task path/name after an explicit task handoff to this copy")
    parser.add_argument("--legacy-writer-disabled", action="store_true", help="Explicit owner attestation when Windows task inspection is unavailable")
    parser.add_argument("--ssh-host", help="Trusted preconfigured SSH alias")
    parser.add_argument("--remote-python", default="python3")
    parser.add_argument("--remote-script", help="Installed standalone import-studio.py path on the trusted host")
    parser.add_argument("--plugin-dir", help="Installed native Model Studio directory on the trusted host")
    parser.add_argument("--profile", help="Existing absolute target Hermes profile home")
    args = parser.parse_args(argv)
    try:
        if args.self_test:
            return self_test()
        handoff = check_handoff(expected_task=args.expected_task) if args.check_handoff or args.apply else {"status": "unchecked"}
        if args.check_handoff and not args.apply:
            print(render_rows({"dryRun": True, "networkRequests": 0, "writeRequests": 0, "handoff": handoff}))
            return 0 if handoff["status"] == "clear" else 2
        config, _providers = load_providers(args.config)
        storage = _mapping(read_json(args.storage)) if args.storage else read_storage_local(args.db)
        favorites = read_json(args.favorites) if args.favorites else None
        build_bundle(config, storage, directory=args.directory, server_id=args.server_id, favorites=favorites)
        if not args.apply:
            print(render_rows(build_report(config_path=args.config, storage=storage, handoff=handoff)))
            return 0
        if not args.handoff_confirmed:
            raise MigrationError("Apply requires --handoff-confirmed after reviewing --check-handoff.")
        if handoff.get("status") == "unknown" and args.legacy_writer_disabled:
            handoff = {"status": "clear", "basis": "explicit-owner-attestation"}
        require_handoff(handoff)
        if not all((args.ssh_host, args.remote_script, args.plugin_dir, args.profile)):
            raise MigrationError("Apply requires --ssh-host, --remote-script, --plugin-dir and --profile.")
        with _sync_lock(Path(__file__).with_name(".sync.lock")):
            return apply_sync(config_path=args.config, storage=storage, directory=args.directory,
                              server_id=args.server_id, favorites=favorites,
                              only=[item.strip() for item in args.only.split(",") if item.strip()] or None,
                              delete=[item.strip() for item in args.delete.split(",") if item.strip()] or None,
                              quiet=args.quiet, db_path=args.db, ssh_host=args.ssh_host,
                              remote_python=args.remote_python, remote_script=args.remote_script,
                              plugin_dir=args.plugin_dir, profile=args.profile)
    except MigrationError as error:
        print(str(error), file=sys.stderr)
        return 1
    except (OSError, ValueError, sqlite3.Error, subprocess.SubprocessError, RecursionError):
        # Even a parser/SSH exception can contain a source credential. Do not echo it.
        print("Migration could not proceed safely. Check input shape, explicit import target and scheduled-writer handoff. No provider calls were made.", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
