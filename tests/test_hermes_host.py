import copy
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "plugins" / "hermes-model-studio"))


class MemoryBackend:
    def __init__(self, doc):
        self.doc = copy.deepcopy(doc)
        self.writes = 0
        self.revision = 0

    def read_user_doc(self, home):
        return copy.deepcopy(self.doc)

    def version(self, home):
        return (self.revision,)

    def write_changes(self, home, changes):
        for key, value in changes.set.items():
            parts = key.split(".")
            target = self.doc
            for part in parts[:-1]:
                target = target.setdefault(part, {})
            target[parts[-1]] = copy.deepcopy(value)
        for key in changes.unset:
            parts = key.split(".")
            target = self.doc
            for part in parts[:-1]:
                target = target[part]
            target.pop(parts[-1], None)
        self.writes += 1
        self.revision += 1

    def locked(self, home, key):
        return None


class HermesHostTests(unittest.TestCase):
    def setUp(self):
        from studio.host import HermesHost
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name)
        self.workspace = self.home / "workspace"
        self.workspace.mkdir()
        self.backend = MemoryBackend({
            "unknown_root": ["keep"],
            "providers": {"mixed": {
                "api": "https://example.test/v1", "name": "Mixed",
                "transport": "chat_completions", "key_env": "MIXED_KEY",
                "extra_headers": {"X-Account": "private-header"},
                "extra_body": {"unrelated": True}, "unknown": {"nested": 3},
                "models": {"one": {"context_length": 9000, "unknown": 7}},
            }},
        })
        self.host = HermesHost(
            backend=self.backend, home=lambda: self.home,
            data_dir=lambda: self.home / "plugin-data" / "model-studio",
            workspace_lookup=lambda sid: str(self.workspace) if sid == "owned" else None,
            secret_lookup=lambda key: "private-key" if key == "MIXED_KEY" else "",
        )

    def test_edit_preserves_unknown_keys_headers_credentials_and_models(self):
        original = copy.deepcopy(self.backend.doc)
        self.host.save_provider({"providerID": "custom:mixed", "baseURL": "https://example.test/v2", "name": "Renamed", "overwrite": True})
        expected = original
        expected["providers"]["mixed"]["api"] = "https://example.test/v2"
        expected["providers"]["mixed"]["name"] = "Renamed"
        self.assertEqual(self.backend.doc, expected)

    def test_explicit_replacement_key_owns_route_instead_of_stale_environment_reference(self):
        self.host.save_provider({"providerID": "custom:mixed", "baseURL": "https://example.test/v1", "apiKey": "replacement-key", "overwrite": True})
        source = self.host.providers()["custom:mixed"]
        self.assertEqual(self.host.credential("custom:mixed", source), "replacement-key")
        self.assertNotIn("key_env", source["entry"])
        self.assertEqual(source["entry"]["extra_headers"], {"X-Account": "private-header"})

    def test_origin_change_requires_new_credential_and_rejects_private_headers(self):
        from studio.errors import StudioError
        original = copy.deepcopy(self.backend.doc)
        for extra in ({}, {"apiKey": "replacement-key"}):
            with self.subTest(extra=extra), self.assertRaises(StudioError) as caught:
                self.host.save_provider({"providerID": "custom:mixed", "baseURL": "https://other.test/v1", "overwrite": True, **extra})
            self.assertEqual(caught.exception.code, "approval_required")
        self.assertEqual(self.backend.doc, original)
        self.assertEqual(self.backend.writes, 0)

    def test_origin_change_refuses_model_and_variant_headers_even_with_new_key(self):
        from studio.errors import StudioError
        entry = self.backend.doc["providers"]["mixed"]
        entry.pop("extra_headers")
        for settings in ({"extra_headers": {"X-Private": "old-origin-secret"}}, {"studio_variants": {"high": {"extra_headers": {"X-Private": "old-variant-secret"}}}}):
            entry["models"]["one"] = settings
            before = copy.deepcopy(self.backend.doc)
            with self.assertRaises(StudioError) as caught:
                self.host.save_provider({"providerID": "mixed", "baseURL": "https://new.test/v1", "apiKey": "replacement-key", "overwrite": True})
            self.assertEqual(caught.exception.code, "approval_required")
            self.assertEqual(self.backend.doc, before)

    def test_project_overlay_needs_exact_owned_workspace_and_never_writes_global(self):
        from studio.errors import StudioError
        original = copy.deepcopy(self.backend.doc)
        payload = {"providerID": "local", "baseURL": "http://localhost:9191/v1", "scope": "project"}
        for session, workspace in ((None, self.workspace), ("other", self.workspace), ("owned", self.home), ("owned", "C:\\not-on-this-host")):
            with self.subTest(session=session, workspace=workspace), self.assertRaises(StudioError):
                self.host.save_provider(payload, session_id=session, workspace=str(workspace))
        self.host.save_provider(payload, session_id="owned", workspace=str(self.workspace))
        self.assertIn("custom:local", self.host.providers(session_id="owned", workspace=str(self.workspace)))
        self.assertNotIn("custom:local", self.host.providers())
        self.assertEqual(self.backend.doc, original)

    def test_corrupt_config_fails_closed(self):
        from studio.errors import StudioError
        self.backend.doc = ["broken root"]
        with self.assertRaises(StudioError):
            self.host.save_provider({"providerID": "new", "baseURL": "https://example.test/v1"})
        self.assertEqual(self.backend.writes, 0)

    def test_refresh_merges_model_metadata_without_erasing_existing_tuning(self):
        self.host.merge_discovery("custom:mixed", {"nativeModels": [{"id": "one", "name": "One", "limit": {"context": 12000}}, {"id": "two", "name": "Two"}], "rawById": {"one": {"id": "one", "supported_endpoints": ["/v1/responses"]}}})
        entry = self.backend.doc["providers"]["mixed"]
        self.assertEqual(entry["models"]["one"]["context_length"], 9000)
        self.assertEqual(entry["models"]["one"]["unknown"], 7)
        self.assertIn("two", entry["models"])
        self.assertEqual(entry["extra_headers"], {"X-Account": "private-header"})
        self.assertEqual(self.host.cached_metadata("custom:mixed", "one")["supported_endpoints"], ["/v1/responses"])

    def test_agent_add_never_accepts_key_or_new_origin(self):
        from studio.errors import StudioError
        for payload in (
            {"providerID": "new", "baseURL": "https://new.test/v1"},
            {"providerID": "new", "baseURL": "https://example.test/v1", "apiKey": "hidden"},
        ):
            with self.assertRaises(StudioError):
                self.host.authorize_agent_provider(payload)
        allowed = self.host.authorize_agent_provider({"providerID": "new", "baseURL": "https://example.test/v2"})
        self.assertNotIn("apiKey", allowed)

    def test_stale_discovery_cannot_overwrite_changed_provider(self):
        from studio.errors import StudioError
        source = self.host.providers()["custom:mixed"]
        self.backend.doc["providers"]["mixed"]["api"] = "https://changed.test/v1"
        with self.assertRaises(StudioError) as caught:
            self.host.merge_discovery("custom:mixed", {"nativeModels": [{"id": "two"}]}, expected=source)
        self.assertEqual(caught.exception.code, "conflict")
        self.assertNotIn("two", self.backend.doc["providers"]["mixed"]["models"])

    def test_discovery_keeps_dynamic_provider_refreshable(self):
        self.backend.doc["providers"]["mixed"]["models"] = {}
        self.host.merge_discovery("custom:mixed", {"nativeModels": [{"id": "new"}]})
        self.assertTrue(self.backend.doc["providers"]["mixed"]["models_discovered"])

    def test_global_edit_does_not_copy_a_project_overlay_into_profile_config(self):
        project = {"providerID": "custom:mixed", "baseURL": "https://example.test/project", "scope": "project", "overwrite": True}
        self.host.save_provider(project, session_id="owned", workspace=str(self.workspace))
        self.host.save_provider({"providerID": "custom:mixed", "baseURL": "https://example.test/global", "scope": "global", "overwrite": True}, session_id="owned", workspace=str(self.workspace))
        self.assertEqual(self.backend.doc["providers"]["mixed"]["api"], "https://example.test/global")
        self.assertEqual(self.host.providers(session_id="owned", workspace=str(self.workspace))["custom:mixed"]["entry"]["api"], "https://example.test/project")

    def test_list_never_returns_credentials_or_headers(self):
        result = self.host.list_providers()
        self.assertEqual(result["providers"][0]["id"], "custom:mixed")
        self.assertEqual(result["providers"][0]["authSource"], "env")
        self.assertNotIn("private", str(result))
        self.assertNotIn("MIXED_KEY", str(result))


if __name__ == "__main__":
    unittest.main()
