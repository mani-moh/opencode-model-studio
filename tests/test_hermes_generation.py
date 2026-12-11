import sys
import types
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "plugins" / "hermes-model-studio"))


class GenerationTests(unittest.TestCase):
    def test_exact_model_effort_and_private_request_extras_reach_original_builder(self):
        from studio.generation import generate_once
        calls = []
        def create(**kwargs):
            calls.append(kwargs)
            return types.SimpleNamespace(choices=[types.SimpleNamespace(message=types.SimpleNamespace(content="probe answer"))])
        client = types.SimpleNamespace(base_url="https://example.test/v1", chat=types.SimpleNamespace(completions=types.SimpleNamespace(create=create)))
        def resolve(provider, **kwargs):
            self.assertEqual(provider, "custom:mixed")
            self.assertEqual(kwargs["model"], "one")
            self.assertEqual(kwargs["api_mode"], "codex_responses")
            return client, "one"
        def build(provider, model, messages, **kwargs):
            self.assertEqual(kwargs["reasoning_config"], {"enabled": True, "effort": "xhigh"})
            return {"model": model, "messages": messages, "extra_body": {"kept": 1, "reasoning": {"effort": "xhigh"}}}
        result = generate_once({"prompt": "probe", "model": {"providerID": "custom:mixed", "id": "one", "variant": "xhigh"}, "runtime": {"api_mode": "codex_responses", "base_url": "https://example.test/v1", "api_key": "private-key", "request_overrides": {"extra_body": {"custom": "body"}}}, "modelConfig": {"extra_headers": {"X-Private": "secret"}}}, resolver=resolve, builder=build)
        self.assertEqual(result, {"ok": True, "text": "probe answer"})
        self.assertEqual(calls[0]["model"], "one")
        self.assertEqual(calls[0]["extra_body"], {"kept": 1, "reasoning": {"effort": "xhigh"}, "custom": "body"})
        self.assertEqual(calls[0]["extra_headers"], {"X-Private": "secret"})

    def test_resolver_model_fallback_is_refused_before_inference(self):
        from studio.generation import generate_once
        def create(**kwargs):
            self.fail("inference must not run for a substituted model")
        client = types.SimpleNamespace(chat=types.SimpleNamespace(completions=types.SimpleNamespace(create=create)))
        result = generate_once({"prompt": "probe", "model": {"providerID": "custom:mixed", "id": "one"}, "runtime": {}}, resolver=lambda *args, **kwargs: (client, "unrelated"), builder=lambda *args, **kwargs: {})
        self.assertFalse(result["ok"])
        self.assertEqual(result["error"]["hint"], "not_found")

    def test_private_upstream_errors_are_classified_without_echoing(self):
        from studio.errors import generation_failure
        error = RuntimeError('private-api-key X-Credential=secret invalid reasoning_effort from https://private.internal')
        result = generation_failure(error)
        self.assertEqual(result["error"]["hint"], "reasoning_unsupported")
        self.assertNotIn("private", str(result))
        self.assertNotIn("secret", str(result))

    def test_unsupported_migrated_options_fail_before_generation(self):
        from studio.generation import generate_once
        def resolve(*args, **kwargs):
            self.fail("unsupported settings must be refused before credentials or inference")
        result = generate_once({"prompt": "probe", "model": {"providerID": "custom:mixed", "id": "one"}, "runtime": {}, "modelConfig": {"studio_unsupported": ["customSetting"]}}, resolver=resolve, builder=lambda *args, **kwargs: {})
        self.assertFalse(result["ok"])
        self.assertEqual(result["error"]["hint"], "unsupported_parameter")

    def test_explicit_effort_wins_over_imported_static_effort(self):
        from studio.generation import generate_once
        calls = []
        def create(**kwargs):
            calls.append(kwargs)
            return types.SimpleNamespace(choices=[types.SimpleNamespace(message=types.SimpleNamespace(content="ok"))])
        client = types.SimpleNamespace(chat=types.SimpleNamespace(completions=types.SimpleNamespace(create=create)))
        result = generate_once({"prompt": "probe", "model": {"providerID": "custom:mixed", "id": "one", "variant": "high"}, "runtime": {"request_overrides": {"extra_body": {"reasoning": {"effort": "low"}}}}, "modelConfig": {"studio_request": {"reasoning_effort": "minimal"}}}, resolver=lambda *args, **kwargs: (client, "one"), builder=lambda *args, **kwargs: {"model": "one", "extra_body": {"reasoning": {"effort": "high"}}})
        self.assertTrue(result["ok"])
        self.assertEqual(calls[0]["extra_body"]["reasoning"], {"effort": "high"})
        self.assertNotIn("reasoning_effort", calls[0])

    def test_imported_variant_body_and_headers_reach_selected_effort(self):
        from studio.generation import generate_once
        calls = []
        def create(**kwargs):
            calls.append(kwargs)
            return types.SimpleNamespace(choices=[types.SimpleNamespace(message=types.SimpleNamespace(content="ok"))])
        client = types.SimpleNamespace(chat=types.SimpleNamespace(completions=types.SimpleNamespace(create=create)))
        result = generate_once({"prompt": "probe", "model": {"providerID": "custom:mixed", "id": "one", "variant": "high"}, "runtime": {}, "modelConfig": {"extra_body": {"base": 1}, "studio_variants": {"high": {"extra_body": {"variant_knob": True}, "extra_headers": {"X-Variant": "private"}}}}}, resolver=lambda *args, **kwargs: (client, "one"), builder=lambda *args, **kwargs: {"model": "one"})
        self.assertTrue(result["ok"])
        self.assertEqual(calls[0]["extra_body"], {"base": 1, "variant_knob": True})
        self.assertEqual(calls[0]["extra_headers"], {"X-Variant": "private"})


if __name__ == "__main__":
    unittest.main()
