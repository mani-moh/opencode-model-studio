import copy
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "plugins" / "hermes-model-studio"))
from test_hermes_host import MemoryBackend


class MigrationTests(unittest.TestCase):
    def setUp(self):
        from studio.host import HermesHost
        from studio.service import StudioService
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.backend = MemoryBackend({"unrelated": {"private": "kept"}})
        self.host = HermesHost(backend=self.backend, home=lambda: self.root, data_dir=lambda: self.root / "data")
        self.service = StudioService(host=self.host)
        self.addCleanup(self.service.close)
        ref = '["relay","one"]'
        self.bundle = {"schema": "model-studio-migration-v1", "source": {"host": "opencode", "directory": "C:/private/project"}, "providers": {"relay": {"name": "Relay", "package": "@opencode/ai/providers/openai-compatible", "settings": {"baseURL": "https://relay.test/v1", "body": {"provider": {"order": ["target"]}}}, "headers": {"X-Account": "header-secret"}, "models": {"one": {"name": "One", "package": "@opencode/ai/providers/openai-compatible/responses", "settings": {"temperature": 0.4, "body": {"custom": True}}, "headers": {"X-Model": "model-secret"}, "unknown": "keep"}}, "unknown": {"future": True}}}, "credentials": {"relay": "key-secret"}, "state": {"studio:settings:v1": {"autoVerifyFree": False, "displayStyle": "name"}, "studio:model-endpoints:v1": {ref: "chat-completions"}, "studio:verification:v1": {ref: {"providerID": "relay", "modelID": "one", "checkedAt": 123, "label": "One", "mismatch": "match"}}, "unrecognized:fidelity": {"keep": True}}, "favorites": [ref], "exportedAt": "2026-12-11T00:00:00Z"}

    def test_import_preserves_private_snapshot_and_maps_runtime_headers_body_model_wire(self):
        result = self.service.call("migrationImport", {"bundle": self.bundle})
        self.assertTrue(result["ok"], result)
        snapshot = Path(result["snapshotPath"])
        self.assertEqual(json.loads(snapshot.read_text())["bundle"], self.bundle)
        entry = self.backend.doc["providers"]["relay"]
        self.assertEqual(entry["extra_headers"], {"X-Account": "header-secret"})
        self.assertEqual(entry["extra_body"], {"provider": {"order": ["target"]}})
        self.assertEqual(entry["models"]["one"]["transport"], "codex_responses")
        self.assertEqual(entry["models"]["one"]["studio_request"]["temperature"], 0.4)
        self.assertEqual(entry["models"]["one"]["extra_body"], {"custom": True})
        state = self.host.store().read()
        self.assertEqual(state["studio:model-endpoints:v1"], {'["custom:relay","one"]': "chat-completions"})
        self.assertNotIn("autoVerifyFree", self.service.call("settingsGet", {}))
        records = self.service.call("verificationList", {})["records"]
        self.assertNotIn('["custom:relay","one"]', records)
        self.assertEqual(next(iter(records.values()))["provenance"]["host"], "opencode")
        self.assertNotIn("key-secret", str(result))
        self.assertEqual(self.backend.doc["unrelated"], {"private": "kept"})

    def test_imported_model_pricing_reaches_catalog_without_discovery(self):
        self.bundle["providers"]["relay"]["models"]["one"]["cost"] = {"input": 3, "output": 15}
        self.assertTrue(self.service.call("migrationImport", {"bundle": self.bundle})["ok"])
        catalog = self.service.call("catalog", {"catalogOnly": True})
        model = next(row for row in catalog["models"] if row["id"] == "one")
        self.assertEqual(model["price"]["input"], 3)
        self.assertEqual(model["price"]["output"], 15)
        self.assertEqual(model["price"]["source"], "Hermes catalog/config")

    def test_existing_native_config_and_state_win_and_import_reports_conflicts(self):
        self.backend.doc["providers"] = {"relay": {"api": "https://different.test/v1", "extra_headers": {"X-Existing": "must-stay"}, "unknown": 9}}
        self.host.store().transaction(lambda state: state.update({"studio:settings:v1": {"displayStyle": "slug", "autoVerifyFree": False}}))
        before = copy.deepcopy(self.backend.doc)
        result = self.service.call("migrationImport", {"bundle": self.bundle})
        self.assertFalse(result["ok"])
        self.assertEqual(result["code"], "conflict")
        self.assertEqual(self.backend.doc, before)
        self.assertEqual(self.host.store().read()["studio:settings:v1"]["displayStyle"], "slug")

    def test_dry_run_has_no_config_or_state_writes(self):
        before = copy.deepcopy(self.backend.doc)
        result = self.service.call("migrationImport", {"bundle": self.bundle, "dryRun": True})
        self.assertTrue(result["ok"], result)
        self.assertEqual(self.backend.doc, before)
        self.assertEqual(self.host.store().read(), {})
        self.assertNotIn("snapshotPath", result)

    def test_unsupported_settings_are_retained_and_marked_not_silently_dropped(self):
        self.bundle["providers"]["relay"]["models"]["one"]["settings"]["futureTransportSetting"] = {"keep": True}
        result = self.service.call("migrationImport", {"bundle": self.bundle})
        self.assertTrue(result["ok"], result)
        config = self.backend.doc["providers"]["relay"]["models"]["one"]
        self.assertIn("futureTransportSetting", config["studio_unsupported"])
        self.assertTrue(result["warnings"])
        self.assertEqual(json.loads(Path(result["snapshotPath"]).read_text())["bundle"], self.bundle)


if __name__ == "__main__":
    unittest.main()
