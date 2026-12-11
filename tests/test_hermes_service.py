import concurrent.futures
import copy
import json
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "plugins" / "hermes-model-studio"))
from test_hermes_host import MemoryBackend


class ServiceTests(unittest.TestCase):
    def setUp(self):
        from studio.host import HermesHost
        from studio.service import StudioService
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)
        self.backend = MemoryBackend({"providers": {"mixed": {"api": "https://example.test/v1", "transport": "chat_completions", "models": {"one": {"transport": "responses"}}}}})
        self.host = HermesHost(backend=self.backend, home=lambda: self.directory, data_dir=lambda: self.directory / "data")
        self.service = StudioService(host=self.host)
        self.addCleanup(self.service.close)

    def test_real_core_settings_and_preferences_are_profile_scoped(self):
        self.assertNotIn("autoVerifyFree", self.service.call("settingsGet", {}))
        self.assertEqual(self.service.call("preferencesUpdate", {"favorites": ["one", "one", "two"]}), {"favorites": ["one", "two"]})
        self.assertEqual(self.service.call("settingsUpdate", {"displayStyle": "name"})["displayStyle"], "name")
        self.directory = self.directory / "other"
        self.assertEqual(self.service.call("preferencesGet", {}), {"favorites": []})
        self.assertEqual(self.service.call("settingsGet", {})["displayStyle"], "slug")

    def test_invalid_rpc_is_rejected_before_config_write_or_network(self):
        for method, input in (("providerSave", {"providerID": "new", "baseURL": "https://example.test/v1", "extra": True}), ("generateText", {"prompt": "a", "model": {"providerID": "mixed", "id": "one", "variant": "invented"}}), ("unknown", {})):
            with self.subTest(method=method):
                result = self.service.call(method, input)
                self.assertFalse(result["ok"])
        self.assertEqual(self.backend.writes, 0)

    def test_corrupt_state_is_not_overwritten_by_shared_core_defaults(self):
        store = self.host.store()
        store.directory.mkdir(parents=True)
        store.path.write_text('{broken')
        result = self.service.call("settingsUpdate", {"displayStyle": "name"})
        self.assertFalse(result["ok"])
        self.assertEqual(store.path.read_text(), '{broken')

    def test_concurrent_shared_core_updates_merge(self):
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as executor:
            futures = [executor.submit(self.service.call, "settingsUpdate", {"displayStyle": "name"}), executor.submit(self.service.call, "preferencesUpdate", {"favorites": ["kept"]})]
            for future in futures:
                result = future.result()
                self.assertNotEqual(result.get("ok"), False, result)
        state = self.host.store().read()
        self.assertEqual(state["studio:settings:v1"]["displayStyle"], "name")
        self.assertEqual(state["studio:favorites:v1"], ["kept"])

    def test_endpoint_change_uses_real_core_without_touching_hermes_config(self):
        result = self.service.call("modelEndpointSet", {"providerID": "custom:mixed", "modelID": "one", "mode": "chat-completions"})
        self.assertTrue(result["ok"], result)
        self.assertEqual(self.host.store().read()["studio:model-endpoints:v1"], {'["custom:mixed","one"]': "chat-completions"})
        self.assertEqual(self.backend.writes, 0)

    def test_session_workspace_is_derived_when_secondary_chat_omits_it(self):
        workspace = self.directory / "project"
        workspace.mkdir()
        self.host._workspace_lookup = lambda sid: str(workspace) if sid == "secondary" else None
        self.host.save_provider({"providerID": "mixed", "baseURL": "https://project.test/v1", "scope": "project", "overwrite": True}, session_id="secondary")
        self.host.merge_discovery("custom:mixed", {"nativeModels": [{"id": "project-only"}]}, session_id="secondary", workspace=str(workspace))
        listing = self.service.call("providersList", {}, "secondary")
        self.assertEqual(listing["providers"][0]["baseURL"], "https://project.test/v1")
        catalog = self.service.call("catalog", {}, "secondary")
        self.assertIn("project-only", [model["id"] for model in catalog["models"]])
        self.assertTrue(self.service.call("modelEndpointSet", {"providerID": "custom:mixed", "modelID": "project-only", "mode": "responses"}, "secondary")["ok"])
        def generate(input, *, workspace, **kwargs):
            return {"ok": True, "text": self.host.effective_config(workspace=workspace)["providers"]["mixed"]["api"]}
        self.service._generate = generate
        result = self.service.call("generateText", {"prompt": "synthetic", "model": {"providerID": "custom:mixed", "id": "project-only"}}, "secondary")
        self.assertEqual(result, {"ok": True, "text": "https://project.test/v1"})
        self.assertEqual(self.service.call("providersList", {})["providers"][0]["baseURL"], "https://example.test/v1")

    def test_global_provider_edit_discovers_with_global_credentials_under_project_shadow(self):
        workspace = self.directory / "project"
        workspace.mkdir()
        self.host._workspace_lookup = lambda sid: str(workspace) if sid == "owned" else None
        self.host._secret_lookup = lambda name: ""
        self.backend.doc["providers"]["mixed"]["api_key"] = "global-fixture-key"
        self.host.save_provider({"providerID": "mixed", "baseURL": "https://example.test/project", "apiKey": "project-fixture-key", "scope": "project", "overwrite": True}, session_id="owned")
        discovered = []
        def discover(input, source, **kwargs):
            discovered.append((source["entry"]["api"], self.host.credential("custom:mixed", source)))
            return {"nativeModels": [{"id": "global-new"}]}
        self.service._discover = discover
        result = self.service.call("providerSave", {"providerID": "mixed", "baseURL": "https://example.test/global-new", "scope": "global", "overwrite": True}, "owned", workspace=str(workspace))
        self.assertTrue(result["ok"], result)
        self.assertEqual(discovered, [("https://example.test/v1", "global-fixture-key")])
        self.assertEqual(self.backend.doc["providers"]["mixed"]["api"], "https://example.test/global-new")
        project = self.host.providers(session_id="owned", workspace=str(workspace))["custom:mixed"]["entry"]
        self.assertEqual(project["api"], "https://example.test/project")
        self.assertEqual(project["api_key"], "project-fixture-key")

    def test_provider_save_never_attaches_old_discovery_to_interleaved_new_endpoint(self):
        self.service._discover = lambda *args, **kwargs: {"nativeModels": [{"id": "old-model"}], "rawById": {"old-model": {"endpoint": "responses"}}}
        original_save = self.host.save_provider
        def interleave(*args, **kwargs):
            result = original_save(*args, **kwargs)
            self.backend.doc["providers"]["mixed"]["api"] = "https://new.test/v1"
            self.backend.doc["providers"]["mixed"]["models"] = {"new-model": {}}
            return result
        self.host.save_provider = interleave
        self.service.call("providerSave", {"providerID": "mixed", "baseURL": "https://example.test/v1", "overwrite": True})
        self.assertNotIn("old-model", self.backend.doc["providers"]["mixed"]["models"])
        entry = self.backend.doc["providers"]["mixed"]
        self.assertIsNone(self.host.cached_metadata("custom:mixed", "old-model", entry=entry))

    def test_imported_verification_cannot_appear_as_native_route_verification(self):
        ref = '["custom:mixed","one"]'
        entry = {"providerID": "custom:mixed", "modelID": "one", "checkedAt": 123, "mismatch": "match", "label": "one", "probability": 1}
        imported = self.service.call("verificationImport", {"records": {ref: entry}})
        self.assertGreater(imported["imported"], 0)
        records = self.service.call("verificationList", {})["records"]
        self.assertNotIn(ref, records)
        record = records[json.dumps(["opencode", ref], separators=(",", ":"))]
        self.assertEqual(record["provenance"]["host"], "opencode")

    def test_imported_provenance_cannot_claim_a_native_route(self):
        ref = '["custom:mixed","one"]'
        entry = {"providerID": "custom:mixed", "modelID": "one", "checkedAt": 123, "mismatch": "match", "provenance": {"host": "hermes", "route": "claimed-by-import"}}
        self.service.call("verificationImport", {"records": {ref: entry}})
        stored = self.host.store().read()["studio:verification:v1"]
        self.assertNotIn(ref, stored)
        self.assertEqual(next(iter(stored.values()))["provenance"]["host"], "opencode")

    def test_verification_cannot_certify_a_route_changed_after_check_started(self):
        model = {"providerID": "custom:mixed", "id": "one", "variant": "high"}
        for change in ("endpoint", "credential", "wire"):
            with self.subTest(change=change):
                started = self.service.call("verificationBegin", {"model": model})
                self.assertTrue(started["ok"], started)
                if change == "endpoint":
                    self.backend.doc["providers"]["mixed"]["api"] = "https://replacement.test/v1"
                elif change == "credential":
                    self.backend.doc["providers"]["mixed"]["api_key"] = "replacement-fixture-key"
                else:
                    self.service.call("modelEndpointSet", {"providerID": "custom:mixed", "modelID": "one", "mode": "chat-completions"})
                entry = {"providerID": "custom:mixed", "modelID": "one", "variant": "high", "checkedAt": 123, "label": "one", "mismatch": "match", "provenance": started["provenance"]}
                result = self.service.call("verificationSave", {"ref": '["custom:mixed","one"]', "entry": entry})
                self.assertEqual(result.get("code"), "stale_route", result)
                self.assertEqual(self.service.call("verificationList", {})["records"], {})

    def test_verification_refuses_route_changes_between_and_during_probes(self):
        from studio.entry import call_params
        model = {"providerID": "custom:mixed", "id": "one"}
        started = self.service.call("verificationBegin", {"model": model})
        self.assertTrue(started["ok"], started)
        binding = {"model": model, "route": started["provenance"]["route"]}
        generated = []
        def generate(input, **kwargs):
            generated.append(input)
            return {"ok": True, "text": "synthetic"}
        self.service._generate = generate
        payload = {"prompt": "synthetic", "model": {**model, "variant": "minimal"}}
        def probe():
            return call_params(self.service, {"method": "generateText", "input": payload, "verification": binding})
        self.assertTrue(probe()["ok"])
        self.backend.doc["providers"]["mixed"]["api"] = "https://changed.test/v1"
        self.assertFalse(probe()["ok"])
        self.assertEqual(len(generated), 1, "A changed route must be refused before another probe")
        started = self.service.call("verificationBegin", {"model": model})
        binding["route"] = started["provenance"]["route"]
        def change_during_probe(input, **kwargs):
            self.backend.doc["providers"]["mixed"]["api_key"] = "new-fixture-key"
            return {"ok": True, "text": "must not be scored"}
        self.service._generate = change_during_probe
        result = probe()
        self.assertFalse(result["ok"])
        self.assertNotIn("text", result)

    def test_verification_binding_rejects_another_model_or_explicit_effort(self):
        model = {"providerID": "custom:mixed", "id": "one", "variant": "high"}
        started = self.service.call("verificationBegin", {"model": model})
        binding = {"model": model, "route": started["provenance"]["route"]}
        generated = []
        def generate(input, **kwargs):
            generated.append(input)
            return {"ok": True, "text": "synthetic"}
        self.service._generate = generate
        for changed in ({**model, "id": "another"}, {**model, "providerID": "custom:other"}, {**model, "variant": "low"}):
            with self.subTest(changed=changed):
                result = self.service.call("generateText", {"prompt": "synthetic", "model": changed}, verification=binding)
                self.assertFalse(result["ok"], result)
        implicit = {"providerID": "custom:mixed", "id": "one"}
        started = self.service.call("verificationBegin", {"model": implicit})
        result = self.service.call("generateText", {"prompt": "synthetic", "model": model}, verification={"model": implicit, "route": started["provenance"]["route"]})
        self.assertFalse(result["ok"], result)
        self.assertEqual(generated, [])

    def test_cancel_is_limited_to_request_profile_and_authorized_session(self):
        entered = threading.Event()
        def generate(input, *, cancel, **kwargs):
            entered.set()
            if not cancel.wait(3):
                raise AssertionError("cancellation was not delivered")
            return {"ok": False, "error": {"hint": "timeout"}}
        self.service._generate = generate
        payload = {"prompt": "probe", "model": {"providerID": "custom:mixed", "id": "one", "variant": "high"}}
        with concurrent.futures.ThreadPoolExecutor(max_workers=1) as executor:
            future = executor.submit(self.service.call, "generateText", payload, "owned", request_id="r1")
            self.assertTrue(entered.wait(2))
            self.assertFalse(self.service.cancel("r1", session_id="other")["cancelled"])
            self.assertTrue(self.service.cancel("r1", session_id="owned")["cancelled"])
            self.assertFalse(future.result(timeout=2)["ok"])

    def test_native_verification_is_archived_after_external_endpoint_or_header_change(self):
        ref = '["custom:mixed","one"]'
        entry = {"providerID": "custom:mixed", "modelID": "one", "variant": "high", "checkedAt": 123, "label": "one", "probability": 1, "mismatch": "match"}
        def save(checked_at):
            started = self.service.call("verificationBegin", {"model": {"providerID": "custom:mixed", "id": "one", "variant": "high"}})
            return self.service.call("verificationSave", {"ref": ref, "entry": {**entry, "checkedAt": checked_at, "provenance": started["provenance"]}})
        saved = save(123)
        self.assertTrue(saved["ok"], saved)
        self.assertIn(ref, self.service.call("verificationList", {})["records"])
        self.host.store().transaction(lambda state: state.update({"studio:model-endpoints:v1": {ref: "chat-completions"}}))
        records = self.service.call("verificationList", {})["records"]
        self.assertNotIn(ref, records)
        self.assertEqual(len(records), 1)
        old = next(iter(records.values()))
        self.assertEqual(old["variant"], "high")
        self.assertEqual(old["provenance"]["endpoint"], "responses")
        self.assertEqual(old["history"][0]["provenance"]["endpoint"], "responses")
        self.assertTrue(save(124)["ok"])
        self.backend.doc["providers"]["mixed"]["api"] = "https://new-origin.test/v1"
        records = self.service.call("verificationList", {})["records"]
        self.assertNotIn(ref, records)
        self.assertEqual(len(records), 2)
        self.assertTrue(save(125)["ok"])
        self.backend.doc["providers"]["mixed"]["extra_headers"] = {"X-Private": "new-secret"}
        records = self.service.call("verificationList", {})["records"]
        self.assertNotIn(ref, records)
        self.assertEqual(len(records), 3)
        self.assertNotIn("new-secret", str(records))

    def test_separate_authenticated_transport_can_cancel_owned_work(self):
        from studio.service import StudioService
        other = StudioService(host=self.host)
        self.addCleanup(other.close)
        entered = threading.Event()
        def generate(input, *, cancel, **kwargs):
            entered.set()
            deadline = time.monotonic() + 3
            while time.monotonic() < deadline and not cancel.is_set():
                time.sleep(0.01)
            return {"ok": not cancel.is_set()}
        self.service._generate = generate
        input = {"prompt": "probe", "model": {"providerID": "custom:mixed", "id": "one"}}
        with concurrent.futures.ThreadPoolExecutor(max_workers=1) as executor:
            future = executor.submit(self.service.call, "generateText", input, "owned", request_id="cross-transport")
            self.assertTrue(entered.wait(2))
            self.assertFalse(other.cancel("cross-transport", session_id="other")["cancelled"])
            self.assertTrue(other.cancel("cross-transport")["cancelled"])
            self.assertFalse(future.result(timeout=2)["ok"])

    def test_remote_analysis_does_not_hold_state_lock_or_replace_unrelated_updates(self):
        original = self.service.core
        entered, release = threading.Event(), threading.Event()
        class SlowAnalysis:
            def contract(self):
                return original.contract()
            def run(self, job, **kwargs):
                if job["method"] != "analysis":
                    return original.run(job, **kwargs)
                entered.set()
                if not release.wait(3):
                    raise RuntimeError("analysis held the transaction lock")
                return {"result": {"status": "Loaded"}, "state": {**job["state"], "studio:analysis-cache:v1": {"result": {"status": "Loaded"}}}}
        self.service.core = SlowAnalysis()
        self.host._secret_lookup = lambda name: ""
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as executor:
            pending = executor.submit(self.service.call, "analysis", {})
            self.assertTrue(entered.wait(2))
            settings = executor.submit(self.service.call, "settingsUpdate", {"displayStyle": "name"})
            try:
                self.assertEqual(settings.result(timeout=2)["displayStyle"], "name")
            finally:
                release.set()
            self.assertEqual(pending.result(timeout=2)["status"], "Loaded")
        state = self.host.store().read()
        self.assertEqual(state["studio:settings:v1"]["displayStyle"], "name")
        self.assertIn("studio:analysis-cache:v1", state)


if __name__ == "__main__":
    unittest.main()
