"""Run against the real pinned Hermes checkout with an isolated HERMES_HOME.

Set HERMES_SOURCE_ROOT to the source checkout. The test never sends a provider request.
"""
import copy
import importlib.util
import json
import os
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1] / "plugins" / "hermes-model-studio"
sys.path.insert(0, str(ROOT))
if os.environ.get("HERMES_SOURCE_ROOT"):
    sys.path.insert(0, os.environ["HERMES_SOURCE_ROOT"])


@unittest.skipUnless(importlib.util.find_spec("hermes_cli") is not None, "Set HERMES_SOURCE_ROOT to the pinned Hermes checkout")
class PinnedHermesTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name)
        self.env = patch.dict(os.environ, {"HERMES_HOME": str(self.home), "HERMES_CONFIG_BACKEND": "file", "PYTHONDONTWRITEBYTECODE": "1"})
        self.env.start()
        self.addCleanup(self.env.stop)
        from agent.runtime_scope import bind_profile_scope
        self.scope = bind_profile_scope(self.home, hydrate_secrets=False)
        self.scope.__enter__()
        self.addCleanup(self.scope.__exit__, None, None, None)
        self.config = {"providers": {"mixed": {"name": "Mixed", "api": "https://example.test/v1", "api_key": "isolated-private-key", "transport": "chat_completions", "extra_headers": {"X-Private": "isolated-header"}, "extra_body": {"routing": "preserved"}, "models": {"responses-model": {"transport": "responses", "extra_headers": {"X-Model": "private-model"}, "extra_body": {"model_flag": True}}, "chat-model": {"transport": "chat_completions"}}}}}
        (self.home / "config.yaml").write_text(json.dumps(self.config), encoding="utf-8")

    def test_real_named_resolvers_and_auxiliary_client_agree_without_network(self):
        from hermes_cli import runtime_provider as rp, runtime_provider_custom as rc
        from agent import auxiliary_client as aux
        from studio.host import HermesHost
        from studio.routing import install_routing
        host = HermesHost()
        captured = []
        def create(*, api_key, base_url, **kwargs):
            captured.append((api_key, base_url, kwargs))
            def no_inference(**kwargs):
                raise AssertionError("This test must never send a provider request")
            return types.SimpleNamespace(api_key=api_key, base_url=base_url, chat=types.SimpleNamespace(completions=types.SimpleNamespace(create=no_inference)))
        with patch.object(rp, "load_pool", return_value=None), patch.object(aux, "_create_openai_client", side_effect=create), rp.frozen_runtime_config(self.config):
            original = rp._resolve_named_custom_runtime
            dispose = install_routing(host=host)
            try:
                for resolve in (rp._resolve_named_custom_runtime, rc._resolve_named_custom_runtime):
                    runtime = resolve(requested_provider="custom:mixed", target_model="responses-model")
                    self.assertEqual(runtime["api_mode"], "codex_responses")
                    self.assertEqual(runtime["api_key"], "isolated-private-key")
                    self.assertEqual(runtime["extra_headers"], {"X-Private": "isolated-header", "X-Model": "private-model"})
                    self.assertEqual(runtime["request_overrides"]["extra_body"], {"routing": "preserved", "model_flag": True})
                client, model = aux.resolve_provider_client("custom:mixed", "responses-model")
                self.assertIsInstance(client, aux.CodexAuxiliaryClient)
                self.assertEqual(model, "responses-model")
                self.assertEqual(captured[-1][0], "isolated-private-key")
                self.assertEqual(captured[-1][2]["default_headers"]["X-Private"], "isolated-header")
                wire, wire_model, _ = client.chat.completions._build_responses_kwargs({"model": model, "messages": [{"role": "user", "content": "synthetic"}], "extra_body": {"routing": "preserved", "model_flag": True}})
                self.assertEqual(wire["extra_body"], {"routing": "preserved", "model_flag": True})
                self.assertEqual(wire_model, "responses-model")
                host.store().transaction(lambda state: state.update({"studio:model-endpoints:v1": {'["custom:mixed","responses-model"]': "chat-completions"}}))
                client, model = aux.resolve_provider_client("custom:mixed", "responses-model")
                self.assertNotIsInstance(client, aux.CodexAuxiliaryClient)
            finally:
                dispose()
            self.assertIs(rp._resolve_named_custom_runtime, original)

    def test_real_plugin_registration_has_no_model_calls_and_restores_runtime(self):
        from hermes_cli import runtime_provider as rp
        from studio.service import StudioService
        spec = importlib.util.spec_from_file_location("isolated_model_studio", ROOT / "__init__.py")
        plugin = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(plugin)
        handlers, unloads = {}, []
        ctx = types.SimpleNamespace(register_rpc=lambda name, fn: handlers.update({name: fn}), on_unload=unloads.append, register_tool=lambda **kwargs: None, register_command=lambda *args, **kwargs: None, register_skill=lambda *args, **kwargs: None, get_config=lambda key, default=None: default)
        original = rp._resolve_named_custom_runtime
        plugin.register(ctx)
        self.addCleanup(lambda: [callback() for callback in reversed(unloads)])
        self.assertFalse(handlers["call"]({"method": "settingsGet", "input": {}, "session_id": "wrong"}, session_id="authorized")["ok"])
        settings = handlers["call"]({"method": "settingsGet", "input": {}}, session_id="authorized")
        self.assertNotIn("autoVerifyFree", settings)
        self.assertEqual(handlers["call"]({"method": "providerSave", "input": {"providerID": "mixed", "baseURL": "https://unapproved.test/v1", "overwrite": True}}, session_id="authorized")["code"], "approval_required")
        for callback in reversed(unloads):
            callback()
        self.assertIs(rp._resolve_named_custom_runtime, original)

    def test_verification_requested_variant_owns_runtime_and_auxiliary_settings(self):
        from agent import auxiliary_client as aux
        from hermes_cli import runtime_provider as rp
        from studio.generation import generate_job
        config = copy.deepcopy(self.config)
        config["agent"] = {"reasoning_effort": "low"}
        config["providers"]["mixed"]["models"]["chat-model"]["studio_variants"] = {
            effort: {"extra_body": {"variant_knob": effort}, "extra_headers": {"X-Variant": effort}} for effort in ("low", "high")}
        captured = []
        def create(**kwargs):
            captured.append(kwargs)
            return types.SimpleNamespace(choices=[types.SimpleNamespace(message=types.SimpleNamespace(content="synthetic"))])
        def client(**kwargs):
            return types.SimpleNamespace(api_key=kwargs["api_key"], base_url=kwargs["base_url"], chat=types.SimpleNamespace(completions=types.SimpleNamespace(create=create)), close=lambda: None)
        # This redundant upstream lookup imports agent_init and provisions a new profile runtime.
        with patch.object(rp, "load_pool", return_value=None), patch.object(aux, "_create_openai_client", side_effect=client), patch.object(aux, "_with_custom_endpoint_extra_body", side_effect=lambda body, *args: body):
            result = generate_job({"home": str(self.home), "secretScope": {}, "config": config, "prompt": "synthetic", "model": {"providerID": "custom:mixed", "id": "chat-model", "variant": "high"}})
        self.assertTrue(result["ok"], result)
        self.assertEqual(captured[0]["extra_body"]["variant_knob"], "high")
        self.assertEqual(captured[0]["extra_headers"]["X-Variant"], "high")

    def test_real_main_chat_builder_keeps_responses_scalars_without_chat_arguments(self):
        from hermes_cli import runtime_provider as rp
        from agent.transports.codex import ResponsesApiTransport
        from studio.routing import install_routing
        config = copy.deepcopy(self.config)
        config["providers"]["mixed"]["studio_request"] = {"max_tokens": 123, "reasoning_effort": "high"}
        with patch.object(rp, "load_pool", return_value=None), rp.frozen_runtime_config(config):
            dispose = install_routing()
            self.addCleanup(dispose)
            runtime = rp._resolve_named_custom_runtime(requested_provider="custom:mixed", target_model="responses-model")
            wire = ResponsesApiTransport().build_kwargs("responses-model", [{"role": "user", "content": "synthetic"}], provider="custom:mixed", base_url=runtime["base_url"], request_overrides=runtime["request_overrides"])
        self.assertNotIn("max_tokens", wire)
        self.assertNotIn("reasoning_effort", wire)
        self.assertEqual(wire["max_output_tokens"], 123)
        self.assertEqual(wire["reasoning"]["effort"], "high")


if __name__ == "__main__":
    unittest.main()
