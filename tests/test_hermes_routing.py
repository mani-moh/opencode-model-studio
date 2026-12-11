import contextlib
import copy
import sys
import tempfile
import types
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "plugins" / "hermes-model-studio"))
from test_hermes_host import MemoryBackend


class RoutingTests(unittest.TestCase):
    def setUp(self):
        from studio.host import HermesHost
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)
        self.backend = MemoryBackend({"providers": {"mixed": {"api": "https://mixed.test/v1", "transport": "chat_completions", "models": {"configured": {"transport": "responses"}}}}})
        self.host = HermesHost(backend=self.backend, home=lambda: self.directory, data_dir=lambda: self.directory / "data")
        self.runtime_calls = []
        self.aux_calls = []
        def named(*, requested_provider, explicit_api_key=None, explicit_base_url=None, target_model=None, config=None):
            self.runtime_calls.append((requested_provider, target_model))
            return {"provider": "custom", "requested_provider": requested_provider, "api_mode": "chat_completions", "base_url": explicit_base_url or "https://mixed.test/v1", "api_key": "original-private", "model": target_model, "extra_headers": {"X-Private": "preserved"}, "request_overrides": {"extra_body": {"kept": 1}}}
        def auxiliary(provider, model=None, async_mode=False, raw_codex=False, explicit_base_url=None, explicit_api_key=None, api_mode=None, main_runtime=None, is_vision=False, task=None, pool_choice=None):
            self.aux_calls.append({"provider": provider, "model": model, "api_mode": api_mode, "explicit_api_key": explicit_api_key, "async_mode": async_mode})
            return types.SimpleNamespace(api_mode=api_mode, api_key="original-private", base_url=explicit_base_url or "https://mixed.test/v1"), model
        self.named = named
        self.auxiliary = auxiliary
        self.rp = types.SimpleNamespace(_resolve_named_custom_runtime=named, load_config=lambda: copy.deepcopy(self.backend.doc), frozen_runtime_config=lambda cfg: contextlib.nullcontext())
        self.rc = types.SimpleNamespace(_resolve_named_custom_runtime=named)
        self.aux = types.SimpleNamespace(resolve_provider_client=auxiliary)

    def install(self):
        from studio.routing import install_routing
        dispose = install_routing(host=self.host, modules=(self.rp, self.rc, self.aux))
        self.addCleanup(dispose)
        return dispose

    def preference(self, mode):
        self.host.store().transaction(lambda state: state.update({"studio:model-endpoints:v1": {'["custom:mixed","configured"]': mode}}))

    def test_runtime_and_auxiliary_use_same_manual_choice_and_preserve_original_route(self):
        self.preference("chat-completions")
        self.install()
        runtime = self.rp._resolve_named_custom_runtime(requested_provider="custom:mixed", target_model="configured")
        self.assertEqual(runtime["api_mode"], "chat_completions")
        self.assertEqual(runtime["api_key"], "original-private")
        self.assertEqual(runtime["extra_headers"], {"X-Private": "preserved"})
        self.assertEqual(runtime["request_overrides"], {"extra_body": {"kept": 1}})
        self.preference("responses")
        self.assertEqual(self.rc._resolve_named_custom_runtime(requested_provider="custom:mixed", target_model="configured")["api_mode"], "codex_responses")
        self.aux.resolve_provider_client("custom:mixed", "configured", async_mode=True)
        self.assertEqual(self.aux_calls[-1], {"provider": "custom:mixed", "model": "configured", "api_mode": "codex_responses", "explicit_api_key": None, "async_mode": True})

    def test_auto_precedence_configured_then_cached_metadata_then_default(self):
        self.host.cache_discovery("custom:mixed", self.backend.doc["providers"]["mixed"], {"rawById": {"detected": {"supported_endpoints": ["/v1/responses"]}, "ambiguous": {"supported_endpoints": ["/v1/responses", "/v1/chat/completions"]}, "configured": {"endpoint": "chat_completions"}}})
        self.install()
        for model, expected in (("configured", "codex_responses"), ("detected", "codex_responses"), ("ambiguous", "chat_completions"), ("looks-like-responses", "chat_completions")):
            with self.subTest(model=model):
                result = self.rp._resolve_named_custom_runtime(requested_provider="custom:mixed", target_model=model)
                self.assertEqual(result["api_mode"], expected)
        self.preference("provider-default")
        self.assertEqual(self.rp._resolve_named_custom_runtime(requested_provider="custom:mixed", target_model="configured")["api_mode"], "chat_completions")

    def test_unrelated_provider_or_explicit_route_is_untouched(self):
        self.preference("responses")
        self.install()
        for provider, url in (("other", None), ("custom:mixed", "https://mixed.test/other"), ("custom:mixed", "https://other.test/v1")):
            with self.subTest(provider=provider, url=url):
                runtime = self.rp._resolve_named_custom_runtime(requested_provider=provider, target_model="configured", explicit_base_url=url)
                self.assertEqual(runtime["api_mode"], "chat_completions")
                self.aux.resolve_provider_client(provider, "configured", explicit_base_url=url)
                self.assertIsNone(self.aux_calls[-1]["api_mode"])

    def test_metadata_is_bound_to_endpoint_and_profile_and_unload_restores(self):
        self.host.cache_discovery("custom:mixed", self.backend.doc["providers"]["mixed"], {"rawById": {"cached": {"api_type": "responses"}}})
        dispose = self.install()
        self.backend.doc["providers"]["mixed"]["api"] = "https://mixed.test/changed"
        runtime = self.rp._resolve_named_custom_runtime(requested_provider="custom:mixed", target_model="cached")
        self.assertEqual(runtime["api_mode"], "chat_completions")
        self.directory = self.directory / "another-profile"
        self.directory.mkdir()
        self.preference("responses")
        self.assertEqual(self.host.store().read()["studio:model-endpoints:v1"], {'["custom:mixed","configured"]': "responses"})
        dispose()
        self.assertIs(self.rp._resolve_named_custom_runtime, self.named)
        self.assertIs(self.rc._resolve_named_custom_runtime, self.named)
        self.assertIs(self.aux.resolve_provider_client, self.auxiliary)

    def test_original_resolver_exception_is_not_swallowed_or_retried(self):
        marker = ValueError("private upstream detail")
        def fails(**kwargs):
            raise marker
        self.rp._resolve_named_custom_runtime = fails
        self.install()
        with self.assertRaises(ValueError) as caught:
            self.rp._resolve_named_custom_runtime(requested_provider="custom:mixed", target_model="configured")
        self.assertIs(caught.exception, marker)

    def test_exact_model_runtime_keeps_imported_body_headers_and_parameters(self):
        self.backend.doc["providers"]["mixed"]["studio_request"] = {"temperature": 0.2}
        self.backend.doc["providers"]["mixed"]["models"]["configured"].update({"extra_body": {"model_knob": 3}, "extra_headers": {"X-Model": "private-model-header"}, "studio_request": {"top_p": 0.9}})
        self.install()
        runtime = self.rp._resolve_named_custom_runtime(requested_provider="custom:mixed", target_model="configured")
        self.assertEqual(runtime["request_overrides"], {"temperature": 0.2, "top_p": 0.9, "extra_body": {"kept": 1, "model_knob": 3}})
        self.assertEqual(runtime["extra_headers"], {"X-Private": "preserved", "X-Model": "private-model-header"})

    def test_discovery_metadata_cannot_cross_header_or_credential_changes(self):
        self.host.cache_discovery("custom:mixed", self.backend.doc["providers"]["mixed"], {"rawById": {"cached": {"api_type": "responses"}}})
        self.install()
        self.assertEqual(self.rp._resolve_named_custom_runtime(requested_provider="custom:mixed", target_model="cached")["api_mode"], "codex_responses")
        self.backend.doc["providers"]["mixed"]["extra_headers"] = {"X-Account": "another-account"}
        self.assertEqual(self.rp._resolve_named_custom_runtime(requested_provider="custom:mixed", target_model="cached")["api_mode"], "chat_completions")

    def test_responses_keeps_body_and_scalars_without_mutating_cached_client(self):
        class Adapter:
            def _build_responses_kwargs(self, kwargs):
                return {"model": kwargs["model"], "input": [], "reasoning": {"effort": "high"}}, kwargs["model"], None
            def create(self, **kwargs):
                return self._build_responses_kwargs(kwargs)[0]
        cached = types.SimpleNamespace(chat=types.SimpleNamespace(completions=Adapter()))
        def auxiliary(provider, model=None, api_mode=None, async_mode=False):
            return cached, model
        self.aux.resolve_provider_client = auxiliary
        entry = self.backend.doc["providers"]["mixed"]
        entry.update({"extra_body": {"routing": "original", "reasoning": {"effort": "low"}}, "studio_request": {"temperature": 0.2, "max_tokens": 123}})
        self.install()
        client, _ = self.aux.resolve_provider_client("custom:mixed", "configured")
        wire = client.chat.completions.create(model="configured", messages=[], extra_body={"caller_flag": True, "reasoning": {"effort": "high"}})
        self.assertEqual(wire["extra_body"], {"routing": "original", "caller_flag": True})
        self.assertEqual(wire["reasoning"], {"effort": "high"})
        self.assertEqual(wire["temperature"], 0.2)
        self.assertEqual(wire["max_output_tokens"], 123)
        entry["extra_body"] = {"routing": "new"}
        fresh, _ = self.aux.resolve_provider_client("custom:mixed", "configured")
        self.assertEqual(fresh.chat.completions.create(model="configured")["extra_body"], {"routing": "new"})
        self.assertNotIn("extra_body", cached.chat.completions.create(model="configured"))

    def test_responses_rejects_unrepresentable_scalar_before_inference(self):
        self.backend.doc["providers"]["mixed"]["studio_request"] = {"top_k": 4}
        self.install()
        from studio.errors import StudioError
        with self.assertRaisesRegex(StudioError, "Responses"):
            self.aux.resolve_provider_client("custom:mixed", "configured")
        self.assertEqual(self.aux_calls, [])

    def test_main_responses_runtime_uses_responses_scalar_names(self):
        self.backend.doc["providers"]["mixed"]["studio_request"] = {"max_tokens": 123, "reasoning_effort": "high"}
        self.install()
        runtime = self.rp._resolve_named_custom_runtime(requested_provider="custom:mixed", target_model="configured")
        overrides = runtime["request_overrides"]
        self.assertNotIn("max_tokens", overrides)
        self.assertNotIn("reasoning_effort", overrides)
        self.assertEqual(overrides["max_output_tokens"], 123)
        self.assertEqual(overrides["reasoning"], {"effort": "high"})


if __name__ == "__main__":
    unittest.main()
