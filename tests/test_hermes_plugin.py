import importlib.util
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1] / "plugins" / "hermes-model-studio"
sys.path.insert(0, str(ROOT))


class PluginTests(unittest.TestCase):
    def test_plugin_host_refuses_before_registering_partial_routing(self):
        spec = importlib.util.spec_from_file_location("isolated_studio_plugin", ROOT / "__init__.py")
        plugin = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(plugin)
        with patch.dict("os.environ", {"HERMES_PLUGIN_HOST_PROCESS": "1"}), patch.object(plugin, "StudioService") as service:
            with self.assertRaisesRegex(RuntimeError, "plugins.isolation: in_process"):
                plugin.register(types.SimpleNamespace())
            service.assert_not_called()

    def test_native_handler_uses_authorized_host_session_and_unload_disposes(self):
        spec = importlib.util.spec_from_file_location("test_model_studio_plugin", ROOT / "__init__.py")
        plugin = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(plugin)
        handlers, unloads, tools, skills = {}, [], {}, {}
        ctx = types.SimpleNamespace(register_rpc=lambda name, fn: handlers.update({name: fn}), on_unload=unloads.append, register_tool=lambda **kwargs: tools.update({kwargs["name"]: kwargs}), register_command=lambda *args, **kwargs: None, register_skill=lambda name, path: skills.update({name: path}), get_config=lambda key, default=None: default)
        calls = []
        service = types.SimpleNamespace(host=types.SimpleNamespace(home=lambda: ROOT), call=lambda method, input, session_id=None, **kwargs: calls.append((method, session_id)) or {"ok": True}, cancel=lambda request_id, session_id=None: {"ok": True, "cancelled": True}, close=lambda: calls.append("closed"))
        with patch.object(plugin, "StudioService", return_value=service), patch.object(plugin, "install_routing", return_value=lambda: calls.append("routing restored")):
            plugin.register(ctx)
        self.assertFalse(handlers["call"]({"method": "settingsGet", "input": {}, "session_id": "other"}, session_id="authorized")["ok"])
        self.assertTrue(handlers["call"]({"method": "settingsGet", "input": {}, "session_id": "authorized"}, session_id="authorized")["ok"])
        self.assertEqual(calls, [("settingsGet", "authorized")])
        self.assertIn("refresh-models", tools)
        self.assertIn("add-provider", tools)
        self.assertEqual(skills.get("opencode-local"), ROOT / "skills" / "opencode-local" / "SKILL.md")
        for callback in reversed(unloads):
            callback()
        self.assertIn("closed", calls)
        self.assertIn("routing restored", calls)

    def test_mounted_http_routes_return_plain_rpc_result(self):
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        spec = importlib.util.spec_from_file_location("test_model_studio_api", ROOT / "dashboard" / "plugin_api.py")
        api = importlib.util.module_from_spec(spec)
        sys.modules[spec.name] = api
        self.addCleanup(sys.modules.pop, spec.name, None)
        spec.loader.exec_module(api)
        service = types.SimpleNamespace(call=lambda method, input, session_id=None, **kwargs: {"favorites": ["kept"]}, cancel=lambda request_id, session_id=None: {"ok": True, "cancelled": True})
        app = FastAPI()
        app.include_router(api.router, prefix="/api/plugins/model-studio")
        with patch.object(api, "get_service", return_value=service), TestClient(app) as client:
            response = client.post("/api/plugins/model-studio/rpc", json={"method": "preferencesGet", "input": {}, "session_id": "owned"})
            self.assertEqual(response.json(), {"favorites": ["kept"]})
            self.assertEqual(client.post("/api/plugins/model-studio/cancel", json={"request_id": "r1"}).json(), {"ok": True, "cancelled": True})
            self.assertEqual(client.post("/api/plugins/model-studio/rpc", json={"method": "preferencesGet", "input": {}, "profile": "untrusted"}).status_code, 400)


if __name__ == "__main__":
    unittest.main()
