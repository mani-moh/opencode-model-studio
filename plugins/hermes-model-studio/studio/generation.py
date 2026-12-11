"""One exact Hermes call. The owning process enforces cancellation and the wall clock."""
from __future__ import annotations
import copy

from .errors import StudioError, generation_failure
from .host import EFFORTS, route_url


def _merge_kwargs(base, patch):
    result = {**base, **patch}
    for key in ("extra_body", "extra_headers"):
        if key in base or key in patch:
            result[key] = {**base.get(key, {}), **patch.get(key, {})}
    return result


def generate_once(job, *, resolver=None, builder=None):
    client = None
    try:
        model = job["model"]
        provider, model_id = model["providerID"], model["id"]
        model_config = job.get("modelConfig", {})
        runtime = job.get("runtime", {})
        if model_config.get("studio_unsupported") or runtime.get("studio_unsupported"):
            raise ValueError("unsupported parameter in migrated provider settings")
        variant = model.get("variant")
        if variant is not None and variant not in EFFORTS:
            raise ValueError("unsupported reasoning_effort")
        from .routing import variant_settings
        model_config = variant_settings(model_config, variant)
        if model_config.get("studio_unsupported"):
            raise ValueError("unsupported parameter in migrated variant settings")
        if resolver is None or builder is None:
            from agent.auxiliary_client import resolve_provider_client, _build_call_kwargs
            resolver = resolver or resolve_provider_client
            builder = builder or _build_call_kwargs
        client, resolved_model = resolver(provider, model=model_id, api_mode=runtime.get("api_mode"), explicit_base_url=runtime.get("base_url"), explicit_api_key=runtime.get("api_key"), main_runtime=runtime)
        if client is None or resolved_model != model_id:
            raise LookupError("Model not found on the selected provider")
        if runtime.get("base_url") and getattr(client, "base_url", None) and route_url(str(client.base_url)) != route_url(runtime["base_url"]):
            raise LookupError("Model not found on the selected provider route")
        reasoning = None if variant is None else {"enabled": False} if variant == "none" else {"enabled": True, "effort": variant}

        def generate(with_system=False):
            messages = ([{"role": "system", "content": "Follow the user's request directly."}] if with_system else []) + [{"role": "user", "content": job["prompt"]}]
            kwargs = builder(provider, model_id, messages, timeout=45, reasoning_config=reasoning, base_url=runtime.get("base_url"))
            built = kwargs
            kwargs = _merge_kwargs(kwargs, runtime.get("request_overrides", {}))
            kwargs = _merge_kwargs(kwargs, model_config.get("studio_request", {}))
            if model_config.get("extra_body"):
                kwargs = _merge_kwargs(kwargs, {"extra_body": model_config["extra_body"]})
            if model_config.get("extra_headers"):
                kwargs = _merge_kwargs(kwargs, {"extra_headers": model_config["extra_headers"]})
            if variant is not None:
                for key in ("reasoning_effort", "reasoning", "_reasoning_config", "thinking"):
                    if key in built:
                        kwargs[key] = built[key]
                    else:
                        kwargs.pop(key, None)
                for key in ("reasoning", "reasoning_effort", "thinking"):
                    if key in built.get("extra_body", {}):
                        kwargs.setdefault("extra_body", {})[key] = built["extra_body"][key]
                    elif "extra_body" in kwargs:
                        kwargs["extra_body"].pop(key, None)
            # The selected route and effort outrank imported static settings.
            kwargs["model"] = model_id
            response = client.chat.completions.create(**kwargs)
            choices = getattr(response, "choices", None)
            if not choices:
                raise ValueError("Provider response has no choices")
            text = getattr(getattr(choices[0], "message", None), "content", None)
            return {"ok": True, "text": text if isinstance(text, str) else None}
        try:
            return generate()
        except Exception as first:
            if generation_failure(first)["error"].get("hint") == "instructions_required":
                return generate(True)
            raise
    except Exception as error:
        return generation_failure(error)
    finally:
        if client is not None:
            close = getattr(client, "close", None)
            if callable(close):
                try:
                    close()
                except Exception:
                    pass


def generate_job(job):
    """Run only in the owned worker; use Hermes' original auth and profile policy."""
    from agent.runtime_scope import bind_state, scope_for_profile
    from hermes_cli import runtime_provider as rp
    from .host import HermesHost, models_dict
    from .routing import install_routing, _WORKSPACE
    host = HermesHost()
    with bind_state(scope_for_profile(job["home"]), secrets=job["secretScope"], hydrate_secrets=False, terminal=False):
        workspace_token = _WORKSPACE.set(job.get("workspace"))
        dispose = install_routing(host=host)
        try:
            model = job["model"]
            config = copy.deepcopy(job["config"])
            if model.get("variant") is not None:
                config.setdefault("agent", {})["reasoning_effort"] = model["variant"]
            with rp.frozen_runtime_config(config):
                runtime = rp.resolve_runtime_provider(requested=model["providerID"], target_model=model["id"])
                declared = runtime.get("requested_provider")
                if declared and declared != model["providerID"]:
                    raise LookupError("Model not found on the selected provider")
                entries = host.providers(config=config)
                source = entries.get(model["providerID"])
                model_config = models_dict(source["entry"]).get(model["id"], {}) if source else {}
                return generate_once({**job, "runtime": runtime, "modelConfig": model_config})
        except Exception as error:
            return generation_failure(error)
        finally:
            dispose()
            _WORKSPACE.reset(workspace_token)
