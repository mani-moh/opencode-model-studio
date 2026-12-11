"""Offline behavior checks for the portable OpenCode -> Hermes import client."""
import copy
from contextlib import closing
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sqlite3
import shutil
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "integrations/hermes/sync-opencode-providers-to-hermes.py"


def load_sync():
    spec = importlib.util.spec_from_file_location("hermes_sync", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class MigrationTests(unittest.TestCase):
    def test_provider_merge_retains_nested_unknown_fields_and_explicit_values(self):
        sync = load_sync()
        existing = {"api": "https://old.example/v1", "headers": {"X-Tenant": "tenant", "Authorization": "old"},
                    "models": {"model": {"context": 64000, "extra": {"keep": True}}}, "unknown": [1],
                    "discover_models": True, "api_key": "old-key"}
        incoming = {"api": "https://new.example/v1", "headers": {"Authorization": "new"},
                    "models": {"model": {"extra": {"new": 0}}}, "discover_models": False, "api_key": None}
        originals = copy.deepcopy((existing, incoming))
        merged = sync.merge_provider_definition(existing, incoming)
        self.assertEqual(merged, {"api": "https://new.example/v1", "headers": {"X-Tenant": "tenant", "Authorization": "new"},
                                 "models": {"model": {"context": 64000, "extra": {"keep": True, "new": 0}}},
                                 "unknown": [1], "discover_models": False, "api_key": None})
        self.assertEqual((existing, incoming), originals)
        with self.assertRaises(ValueError):
            sync.merge_provider_definition([], incoming)

    def test_bundle_preserves_source_snapshot_endpoints_headers_and_history_provenance(self):
        sync = load_sync()
        config = {"providers": {"cloud": {"package": "openai-compatible", "settings": {
            "baseURL": "https://models.example/v1", "headers": {"X-Tenant": "tenant"}},
            "models": {"m": {"package": "openai-compatible/responses", "future": [1]}}}}, "future": {"keep": True}}
        ref = '["cloud","m"]'
        storage = {"studio:settings:v1": {"displayStyle": "name", "future": 7},
                   "studio:model-endpoints:v1": {ref: "provider-default"},
                   "studio:verification:v1": {ref: {"providerID": "cloud", "modelID": "m", "checkedAt": 123,
                       "provenance": {"host": "hermes", "route": "https://old.example/v1"},
                       "history": [{"checkedAt": 122, "label": "old"}], "future": True}},
                   "studio:style-bank:v1": {"m": {"vector": [1, 2]}}, "future-key": {"keep": "all"}}
        original = copy.deepcopy((config, storage))
        bundle = sync.build_bundle(config, storage, directory="D:/fixture", server_id="fixture-server",
                                   credentials={"cloud": "opaque-key"})
        self.assertEqual(bundle["schema"], "model-studio-migration-v1")
        self.assertEqual(bundle["source"], {"host": "opencode", "directory": "D:/fixture", "serverID": "fixture-server"})
        self.assertEqual(bundle["providers"], config["providers"])
        self.assertEqual(bundle["state"], storage)
        self.assertEqual(bundle["state"]["studio:model-endpoints:v1"], {ref: "provider-default"})
        self.assertEqual(bundle["state"]["studio:settings:v1"]["future"], 7)
        self.assertEqual(bundle["credentials"], {"cloud": "opaque-key"})
        self.assertTrue(bundle["exportedAt"].endswith("+00:00"))
        self.assertEqual((config, storage), original)

    def test_state_keeps_original_opt_in_value_for_backend_policy_and_recovery(self):
        sync = load_sync()
        for raw in (None, False, True, "true"):
            settings = {} if raw is None else {"autoVerifyFree": raw}
            bundle = sync.build_bundle({"providers": {}}, {"studio:settings:v1": settings})
            self.assertEqual(bundle["state"]["studio:settings:v1"], settings)

    def test_plugin_options_remain_in_private_state_with_effective_discovery_defaults(self):
        sync = load_sync()
        options = {"displayStyle": "name", "providers": {"cloud": {"discover": False, "displayStyle": "slug", "future": 7}},
                   "future": {"keep": True}}
        config = {"providers": {}, "plugins": [{"package": "file:///source/plugins/local-model-info", "options": options}]}
        storage = {"studio:settings:v1": {"providerDiscoverOverrides": {"cloud": True}}}
        bundle = sync.build_bundle(config, storage)
        self.assertEqual(bundle["state"]["opencode:plugin-options:v1"], options)
        self.assertEqual(bundle["state"]["studio:settings:v1"]["providerDiscoverOverrides"], {"cloud": True})
        empty = sync.build_bundle(config, {})
        self.assertEqual(empty["state"]["studio:settings:v1"], {"displayStyle": "name", "providerDiscoverOverrides": {"cloud": False}})
        self.assertEqual(storage, {"studio:settings:v1": {"providerDiscoverOverrides": {"cloud": True}}})

    def test_sqlite_export_reads_only_the_real_plugin_namespace_and_keeps_unknown_keys(self):
        sync = load_sync()
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "opencode.db"
            with closing(sqlite3.connect(path)) as connection, connection:
                connection.execute("CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT)")
                prefix = "plugin:006c006f00630061006c002d006d006f00640065006c002d0069006e0066006f:"
                connection.executemany("INSERT INTO kv VALUES (?, ?)", [
                    (prefix + "studio:model-endpoints:v1", '{"[\\"cloud\\",\\"m\\"]":"responses"}'),
                    (prefix + "future:key", '{"keep":true}'),
                    ("plugin:other:studio:settings:v1", '{"secret":"unrelated"}')])
            before = path.read_bytes()
            self.assertEqual(sync.read_storage_local(path), {
                "studio:model-endpoints:v1": {'["cloud","m"]': "responses"}, "future:key": {"keep": True}})
            self.assertEqual(path.read_bytes(), before)

    def test_jsonc_keeps_comma_braces_and_comment_markers_inside_strings(self):
        sync = load_sync()
        text = '{/* comment */"url":"https://example/a,}","text":"// literal", "a":[1,],}'
        self.assertEqual(json.loads(sync.strip_jsonc(text)), {"url": "https://example/a,}", "text": "// literal", "a": [1]})
        with self.assertRaises(ValueError):
            sync.strip_jsonc('{/* unterminated')

    def test_invalid_source_shapes_and_duplicate_keys_fail_closed(self):
        sync = load_sync()
        for config, storage in [({"providers": []}, {}), ({"providers": {"cloud": []}}, {}),
                                ({}, {"studio:model-endpoints:v1": []}), ({}, {"studio:settings:v1": []})]:
            with self.subTest(config=config, storage=storage), self.assertRaises(ValueError):
                sync.build_bundle(config, storage)
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "config.jsonc"
            path.write_text('{"providers":{},"providers":{}}', encoding="utf-8")
            with self.assertRaises(ValueError):
                sync.load_providers(path)

    def test_dry_run_is_redacted_offline_and_writes_no_files(self):
        with tempfile.TemporaryDirectory() as directory:
            directory = Path(directory)
            config = directory / "config.jsonc"
            config.write_text(json.dumps({"providers": {"cloud": {"settings": {
                "baseURL": "https://user:password@example.invalid/private-token?key=query-secret",
                "apiKey": "opaque-credential-812", "headers": {"X-Secret": "header-secret-941"}},
                "models": {"m": {"future": True}}}}}), encoding="utf-8")
            storage = directory / "storage.json"
            storage.write_text(json.dumps({"studio:settings:v1": {"token": "state-secret-457"}}), encoding="utf-8")
            before = {p.name: p.read_bytes() for p in directory.iterdir()}
            result = subprocess.run([sys.executable, str(SCRIPT), "--dry-run", "--config", str(config), "--storage", str(storage),
                                     "--db", str(directory / "missing.db")],
                                    text=True, capture_output=True, cwd=directory, timeout=10)
            self.assertEqual(result.returncode, 0, result.stderr)
            report = json.loads(result.stdout)
            self.assertTrue(report["dryRun"])
            self.assertEqual(report["networkRequests"], 0)
            self.assertEqual(report["writeRequests"], 0)
            for secret in ("password", "private-token", "query-secret", "opaque-credential-812", "header-secret-941", "state-secret-457"):
                self.assertNotIn(secret, result.stdout + result.stderr)
            self.assertEqual({p.name: p.read_bytes() for p in directory.iterdir()}, before)

    def test_apply_refuses_an_unchecked_or_competing_legacy_writer(self):
        sync = load_sync()
        for state in ("unchecked", "active", "unknown"):
            with self.subTest(state=state), self.assertRaises(ValueError):
                sync.require_handoff({"status": state})
        sync.require_handoff({"status": "clear"})

    def test_credential_export_excludes_oauth_and_inactive_keys(self):
        sync = load_sync()
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "opencode.db"
            with closing(sqlite3.connect(path)) as connection, connection:
                connection.execute("CREATE TABLE credential (integration_id TEXT, value TEXT, active INTEGER, time_updated INTEGER)")
                connection.executemany("INSERT INTO credential VALUES (?,?,?,?)", [
                    ("cloud", '{"type":"oauth","access":"oauth-private"}', 1, 5),
                    ("cloud", '{"type":"api","key":"active-private"}', 1, 4),
                    ("inactive", '{"type":"api","key":"inactive-private"}', 0, 3)])
            self.assertEqual(sync.build_credential_index(path, ["cloud", "inactive"]), {"cloud": ("credential.api", "active-private")})

    @unittest.skipUnless(os.name == "nt" and shutil.which("powershell.exe"), "Windows task adapter")
    def test_handoff_catches_hidden_launcher_and_disabled_but_running_legacy_task(self):
        sync = load_sync()
        from unittest.mock import patch
        original_run = subprocess.run
        fixture = r'''
function Get-ScheduledTask {
  [pscustomobject]@{TaskName='Hermes Provider Sync';TaskPath='\';State='Running';Settings=[pscustomobject]@{Enabled=$false};
    Actions=@([pscustomobject]@{Execute='wscript.exe';Arguments='"D:\original\scripts\sync-providers-hidden.vbs"'})}
}
'''
        def run(argv, **kwargs):
            return original_run([*argv[:-1], fixture + argv[-1]], **kwargs)
        with patch.object(sync.subprocess, "run", run):
            report = sync.check_handoff()
        self.assertEqual(report["status"], "active")
        self.assertEqual(report["tasks"][0]["id"], "\\Hermes Provider Sync")
        self.assertNotIn("original", json.dumps(report))

    @unittest.skipUnless(os.name == "nt" and shutil.which("powershell.exe"), "Windows task adapter")
    def test_handoff_recognizes_only_the_explicit_current_scheduled_writer(self):
        sync = load_sync()
        from unittest.mock import patch
        original_run = subprocess.run
        fixture = r'''
function Get-ScheduledTask {
  [pscustomobject]@{TaskName='Hermes Provider Sync';TaskPath='\';State='Running';Settings=[pscustomobject]@{Enabled=$true};
    Actions=@([pscustomobject]@{Execute='powershell.exe';Arguments=('-File "' + $env:HERMES_SYNC_THIS_WRAPPER + '"')})}
}
'''
        def run(argv, **kwargs):
            return original_run([*argv[:-1], fixture + argv[-1]], **kwargs)
        with patch.object(sync.subprocess, "run", run):
            self.assertEqual(sync.check_handoff()["status"], "active")
            self.assertEqual(sync.check_handoff(expected_task="\\Hermes Provider Sync")["status"], "clear")

    @unittest.skipUnless(os.name == "nt" and shutil.which("powershell.exe"), "Windows task adapter")
    def test_current_task_cannot_hide_a_second_legacy_action(self):
        sync = load_sync()
        from unittest.mock import patch
        original_run = subprocess.run
        fixture = r'''
function Get-ScheduledTask {
  [pscustomobject]@{TaskName='Hermes Provider Sync';TaskPath='\';State='Ready';Settings=[pscustomobject]@{Enabled=$true};
    Actions=@([pscustomobject]@{Execute='powershell.exe';Arguments=('-File "' + $env:HERMES_SYNC_THIS_WRAPPER + '"')},
      [pscustomobject]@{Execute='wscript.exe';Arguments='"D:\original\sync-providers-hidden.vbs"'})}
}
'''
        def run(argv, **kwargs):
            return original_run([*argv[:-1], fixture + argv[-1]], **kwargs)
        with patch.object(sync.subprocess, "run", run):
            self.assertEqual(sync.check_handoff(expected_task="\\Hermes Provider Sync")["status"], "active")

    def test_ssh_places_bundle_only_on_stdin_and_suppresses_remote_output(self):
        sync = load_sync()
        from unittest.mock import patch
        calls = []
        def run(argv, **kwargs):
            calls.append((argv, kwargs))
            return subprocess.CompletedProcess(argv, 0, '{"ok":true,"imported":1,"secret":"opaque-secret"}', "opaque-secret")
        with patch.object(sync.subprocess, "run", run):
            result = sync.send_bundle({"credentials": {"cloud": "opaque-secret"}},
                                      ssh_host="fixture-host", remote_python="/usr/bin/python3",
                                      remote_script="/opt/model studio/import-studio.py", plugin_dir="/opt/model-studio", profile="default")
        self.assertTrue(result["ok"])
        self.assertNotIn("opaque-secret", json.dumps(result))
        self.assertEqual(len(calls), 1)
        argv, kwargs = calls[0]
        self.assertNotIn("opaque-secret", " ".join(argv))
        self.assertIn("opaque-secret", kwargs["input"])
        self.assertIn("BatchMode=yes", argv)
        self.assertNotIn("StrictHostKeyChecking=no", argv)
        self.assertIn("'/opt/model studio/import-studio.py'", argv[-1])

    def test_standalone_worker_dry_run_never_loads_plugin_or_discloses_bundle(self):
        worker = ROOT / "integrations/hermes/import-studio.py"
        with tempfile.TemporaryDirectory() as directory:
            directory = Path(directory)
            bundle = {"schema": "model-studio-migration-v1", "source": {"host": "opencode"},
                      "providers": {"cloud": {"unknown": "private-setting"}}, "state": {},
                      "credentials": {"cloud": "opaque-private-key"}, "favorites": [], "exportedAt": "2026-12-11T00:00:00+00:00"}
            result = subprocess.run([sys.executable, "-B", str(worker), "--dry-run"],
                                    input=json.dumps({"bundle": bundle}), text=True, capture_output=True,
                                    cwd=directory, timeout=10)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(json.loads(result.stdout), {"ok": True, "dryRun": True, "providers": 1, "stateKeys": 0})
            self.assertNotIn("private", result.stdout + result.stderr)
            self.assertEqual(list(directory.iterdir()), [])

    def test_standalone_worker_passes_original_bundle_to_only_migration_import(self):
        worker = ROOT / "integrations/hermes/import-studio.py"
        with tempfile.TemporaryDirectory() as directory:
            directory = Path(directory)
            plugin = directory / "plugin"
            studio = plugin / "studio"
            studio.mkdir(parents=True)
            (studio / "__init__.py").write_text("", encoding="utf-8")
            (studio / "service.py").write_text(
                "import os\nclass StudioService:\n"
                " def call(self, method, data):\n"
                "  assert method == 'migrationImport'\n"
                "  assert data['bundle']['credentials'] == {'cloud':'opaque-private-key'}\n"
                "  assert data['bundle']['providers']['cloud']['future'] == {'keep':True}\n"
                "  assert os.environ['HERMES_HOME'].endswith('profile')\n"
                "  print('opaque-private-key')\n"
                "  return {'ok':True,'providerCount':1,'warnings':['opaque-private-key'],'debug':'opaque-private-key'}\n", encoding="utf-8")
            profile = directory / "profile"
            profile.mkdir()
            bundle = {"schema": "model-studio-migration-v1", "source": {"host": "opencode"},
                      "providers": {"cloud": {"future": {"keep": True}}}, "state": {},
                      "credentials": {"cloud": "opaque-private-key"}, "favorites": [], "exportedAt": "2026-12-11T00:00:00+00:00"}
            result = subprocess.run([sys.executable, "-B", str(worker), "--apply", "--plugin-dir", str(plugin), "--profile", str(profile)],
                                    input=json.dumps({"bundle": bundle}), text=True, capture_output=True, cwd=directory, timeout=10)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(json.loads(result.stdout), {"ok": True, "providerCount": 1, "warningsCount": 1, "requiresReview": True})
            self.assertNotIn("opaque-private-key", result.stdout + result.stderr)
            self.assertFalse((studio / "__pycache__").exists())

    def test_legacy_explicit_delete_uses_native_guarded_remove_without_an_import(self):
        sync = load_sync()
        from unittest.mock import patch
        calls = []
        def send(bundle, **kwargs):
            calls.append((bundle, kwargs))
            return {"ok": True, "deleted": 1}
        with patch.object(sync, "send_bundle", send), patch.object(sync, "load_providers", side_effect=AssertionError("delete must not export providers")):
            from contextlib import redirect_stdout
            import io
            with redirect_stdout(io.StringIO()):
                self.assertEqual(sync.apply_sync(config_path="unused", storage={}, delete=["custom:cloud"], ssh_host="fixture"), 0)
        self.assertEqual(calls, [(None, {"remove_providers": ["custom:cloud"], "ssh_host": "fixture"})])

    def test_standalone_worker_removal_is_limited_to_the_native_provider_guard(self):
        worker = ROOT / "integrations/hermes/import-studio.py"
        with tempfile.TemporaryDirectory() as directory:
            directory = Path(directory)
            studio = directory / "plugin/studio"
            studio.mkdir(parents=True)
            (studio / "__init__.py").write_text("", encoding="utf-8")
            (studio / "service.py").write_text(
                "class StudioService:\n def call(self, method, data):\n"
                "  assert method == 'providerRemove'\n"
                "  assert data == {'providerID':'custom:cloud','scope':'global'}\n"
                "  return {'ok':False,'code':'default_model','message':'opaque-private-key'}\n", encoding="utf-8")
            profile = directory / "profile"
            profile.mkdir()
            result = subprocess.run([sys.executable, "-B", str(worker), "--apply", "--remove-providers", "--plugin-dir", str(studio.parent), "--profile", str(profile)],
                                    input=json.dumps({"removeProviders": ["custom:cloud"]}), text=True, capture_output=True, timeout=10)
            self.assertEqual(result.returncode, 1)
            self.assertEqual(json.loads(result.stdout), {"ok": False, "deleted": 0, "requiresReview": True})
            self.assertNotIn("opaque-private-key", result.stdout + result.stderr)

    @unittest.skipUnless(os.name == "nt" and shutil.which("cscript.exe"), "Windows hidden launcher")
    def test_hidden_launcher_forwards_spaces_backslashes_and_shell_text_as_data(self):
        launcher = ROOT / "integrations/hermes/sync-providers-hidden.vbs"
        with tempfile.TemporaryDirectory() as directory:
            directory = Path(directory)
            hidden = directory / "hidden.vbs"
            hidden.write_bytes(launcher.read_bytes())
            wrapper = directory / "sync-providers-auto.ps1"
            wrapper.write_text("ConvertTo-Json -Compress -InputObject @($args) | Set-Content -LiteralPath $env:HERMES_INTEGRATION_ARGS_FILE -Encoding UTF8\n", encoding="utf-8")
            output = directory / "args.json"
            values = ["name with spaces", "C:\\folder with spaces\\", "https://example.invalid/?a=1&b=$token"]
            quote = lambda value: '"' + value.replace('"', '""') + '"'
            command = "cscript.exe //NoLogo " + " ".join(quote(value) for value in [str(hidden), *values])
            result = subprocess.run(command, text=True, capture_output=True,
                                    timeout=15, env=dict(os.environ, HERMES_INTEGRATION_ARGS_FILE=str(output)))
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertEqual(json.loads(output.read_text(encoding="utf-8-sig")), values)

    @unittest.skipUnless(os.name == "nt" and shutil.which("powershell.exe"), "Windows scheduled wrapper")
    def test_scheduler_wrapper_defaults_to_dry_run_and_forwards_only_explicit_apply_target(self):
        with tempfile.TemporaryDirectory() as directory:
            directory = Path(directory)
            wrapper = directory / "sync-providers-auto.ps1"
            wrapper.write_bytes((ROOT / "integrations/hermes/sync-providers-auto.ps1").read_bytes())
            script = directory / "sync-opencode-providers-to-hermes.py"
            script.write_text("import json,sys\nprint(json.dumps(sys.argv[1:]))\n", encoding="utf-8")
            command = ["powershell.exe", "-NoProfile", "-NonInteractive", "-File", str(wrapper)]
            dry = subprocess.run(command, text=True, capture_output=True, timeout=10)
            self.assertEqual(dry.returncode, 0, dry.stderr)
            self.assertEqual(json.loads(dry.stdout), ["--quiet", "--dry-run"])
            applied = subprocess.run([*command, "-Apply", "-HandoffConfirmed", "-ExpectedTask", "\\Hermes Provider Sync",
                                      "-SshHost", "fixture-alias", "-RemoteScript", "/opt/model studio/import-studio.py",
                                      "-PluginDir", "/opt/model studio/plugin", "-HermesProfile", "/opt/profile", "-Config", "C:\\source config.jsonc"],
                                     text=True, capture_output=True, timeout=10)
            self.assertEqual(applied.returncode, 0, applied.stderr)
            self.assertEqual(json.loads(applied.stdout), ["--quiet", "--apply", "--handoff-confirmed", "--expected-task", "\\Hermes Provider Sync",
                                                         "--ssh-host", "fixture-alias", "--remote-python", "python3", "--remote-script", "/opt/model studio/import-studio.py",
                                                         "--plugin-dir", "/opt/model studio/plugin", "--profile", "/opt/profile", "--config", "C:\\source config.jsonc"])
            self.assertEqual(sorted(path.name for path in directory.iterdir()), ["sync-opencode-providers-to-hermes.py", "sync-providers-auto.ps1"])


if __name__ == "__main__":
    unittest.main()
