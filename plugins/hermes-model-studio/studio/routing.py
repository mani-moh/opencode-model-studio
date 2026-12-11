"""Unloads cleanly; changes only the transport of an exact named custom route."""
from __future__ import annotations

import copy
import inspect
import json
import threading
from pathlib import Path
from contextvars import ContextVar
from functools import wraps

from .errors import StudioError
from .host import HermesHost, canonical_id, entry_url, models_dict, route_url

_WORKSPACE = ContextVar("model_studio_workspace", default=None)
_INSTALL_LOCK = threading.RLock()
_MODES = {
    "responses": "responses", "codex_responses": "responses", "openai_responses": "responses",
    "chat-completions": "chat-completions", "chat_completions": "chat-completions", "openai": "chat-completions",
}
_WIRE = {"responses": "codex_responses", "chat-completions": "chat_completions"}


def protocol(value):
    return _MODES.get(value) if isinstance(value, str) else None


def detect_endpoint(metadata):
    if not isinstance(metadata, dict):
        return None
    values = [metadata[key] for key in ("api_type", "apiType", "endpoint", "endpoint_type") if key in metadata]
    for field in ("supported_endpoints", "supported_endpoint_types", "endpoints"):
        if field not in metadata:
            continue
        items = metadata[field]
        if not isinstance(items, list) or len(items) > 100:
            return None
        values.extend("chat-completions" if field == "supported_endpoint_types" and value == "openai" else value for value in items)
    found = set()
    for value in values:
        if value in ("responses", "/responses", "/v1/responses", "openai-response"):
            found.add("responses")
        elif value in ("chat-completions", "chat_completions", "chat/completions", "/chat/completions", "/v1/chat/completions"):
            found.add("chat-completions")
        else:
            return None
    return next(iter(found)) if len(found) == 1 else None


def configured_protocol(entry, model, provider=None):
    model_config = models_dict(entry).get(model, {})
    selected = protocol(model_config.get("api_mode") or model_config.get("transport"))
    if selected:
        return selected
    # Hermes documents api_key=None as the pure, no-I/O profile path.
    if provider:
        try:
            from providers import get_provider_profile
            profile = get_provider_profile(provider)
        except ImportError:
            profile = None
        if profile is not None:
            return protocol(profile.api_mode_for_model(model, api_key=None))
    return None


def endpoint_info(host, identity, entry, model, *, workspace=None, state=None):
    state = host.store().read() if state is None else state
    ref = json.dumps([identity, model], ensure_ascii=False, separators=(",", ":"))
    mode = state.get("studio:model-endpoints:v1", {}).get(ref, "auto")
    if mode not in ("auto", "provider-default", "responses", "chat-completions"):
        raise StudioError("corrupt_state", "Studio endpoint preferences are corrupt.")
    configured = configured_protocol(entry, model, identity)
    detected = detect_endpoint(host.cached_metadata(identity, model, workspace=workspace, state=state, entry=entry))
    provider = protocol(entry.get("api_mode") or entry.get("transport") or "chat_completions")
    effective = None if provider is None else provider if mode == "provider-default" else protocol(mode) or configured or detected or provider
    return {"mode": mode, "effective": effective, "detected": detected, "source": "manual" if mode != "auto" else "configured" if configured else "metadata" if detected else "provider", "editable": provider is not None}


def _workspace(host):
    if _WORKSPACE.get():
        return _WORKSPACE.get()
    try:
        from hermes_cli.plugin_session import session_cwd
        from pathlib import Path
        value = session_cwd()
        return str(Path(value).resolve()) if value and Path(value).is_absolute() and Path(value).is_dir() else None
    except ImportError:
        return None


def _exact_source(host, provider, config, workspace):
    try:
        from hermes_cli.runtime_provider_custom import named_custom_provider_config_path
        path = named_custom_provider_config_path(provider, config)
    except ImportError:
        path = None
    else:
        if path is None:
            return None
    if path:
        entry = config[path[0]][path[1]]
        key = path[1] if path[0] == "providers" else entry.get("provider_key") or entry.get("name")
        return canonical_id(key), entry
    entries = host.providers(config=config)
    source = entries.get(provider)
    if source is None and isinstance(provider, str) and not provider.startswith("custom:"):
        source = next((source for source in entries.values() if str(source["key"]).lower() == provider.lower()), None)
    return (canonical_id(source["key"]), source["entry"]) if source else None


def _selected(host, provider, model, config, explicit_url, *, workspace=None, actual_url=None):
    if not model:
        return None
    source = _exact_source(host, provider, config, workspace)
    if source is None:
        return None
    identity, entry = source
    expected = route_url(entry_url(entry))
    if explicit_url and route_url(explicit_url) != expected:
        return None
    if actual_url and route_url(actual_url) != expected:
        return None
    info = endpoint_info(host, identity, entry, model, workspace=workspace)
    return _WIRE.get(info["effective"])


def _matching_source(host, provider, config, explicit_url=None, actual_url=None, workspace=None):
    source = _exact_source(host, provider, config, workspace)
    if source is None:
        return None
    expected = route_url(entry_url(source[1]))
    if (explicit_url and route_url(explicit_url) != expected) or (actual_url and route_url(actual_url) != expected):
        return None
    return source


def variant_settings(model_config, variant):
    selected = model_config.get("studio_variants", {}).get(variant, {})
    if not isinstance(selected, dict) or not selected:
        return model_config
    result = {**model_config, **selected}
    for field in ("extra_body", "extra_headers", "studio_request"):
        if field in selected:
            result[field] = {**model_config.get(field, {}), **selected[field]}
    return result


def _effort(config):
    agent = config.get("agent", {})
    raw = agent.get("reasoning_effort") if isinstance(agent, dict) else None
    if raw is False or isinstance(raw, dict) and raw.get("enabled") is False:
        return "none"
    return raw.get("effort") if isinstance(raw, dict) else raw


def _model_settings(source, model, variant=None):
    entry = source[1]
    model_config = variant_settings(models_dict(entry).get(model, {}), variant)
    if entry.get("studio_unsupported") or model_config.get("studio_unsupported"):
        raise StudioError("unsupported_parameter", "Imported provider settings cannot be represented by this Hermes route. Review them before generation.")
    request = {**copy.deepcopy(entry.get("studio_request", {})), **copy.deepcopy(model_config.get("studio_request", {}))}
    body = {**copy.deepcopy(entry.get("extra_body", {})), **copy.deepcopy(model_config.get("extra_body", {}))}
    headers = {**copy.deepcopy(entry.get("extra_headers", {})), **copy.deepcopy(model_config.get("extra_headers", {}))}
    if "model" in body or "messages" in body or "input" in body:
        raise StudioError("unsupported_parameter", "Provider body overrides the selected model or prompt. Review it before generation.")
    return request, body, headers


def _merge_request(base, request, body, headers):
    result = {**base, **request}
    if body or base.get("extra_body"):
        result["extra_body"] = {**base.get("extra_body", {}), **body}
    if headers:
        result["extra_headers"] = {**base.get("extra_headers", {}), **headers}
    return result


def _force_auxiliary_wire(aux, client, model, mode, raw_codex):
    codex = getattr(aux, "CodexAuxiliaryClient", ())
    if mode == "chat_completions" and codex and isinstance(client, codex):
        return client._real_client
    if mode == "codex_responses" and codex and not raw_codex and not isinstance(client, codex):
        return codex(client, model)
    return client


def _validate_responses_request(mode, request):
    if mode == "codex_responses" and set(request) - {"temperature", "top_p", "max_tokens", "parallel_tool_calls", "store", "service_tier", "reasoning_effort"}:
        raise StudioError("unsupported_parameter", "Imported scalar settings cannot be represented by this Responses route. Review them before generation.")


def _responses_request(request, effort):
    result = dict(request)
    if "max_tokens" in result:
        result["max_output_tokens"] = result.pop("max_tokens")
    if "reasoning_effort" in result:
        configured = result.pop("reasoning_effort")
        if effort is None:
            result["reasoning"] = {"effort": configured}
    return result


def _preserve_responses_settings(adapter, request):
    original = adapter._build_responses_kwargs
    def build(kwargs):
        result, model, timeout = original(kwargs)
        body = {key: value for key, value in kwargs.get("extra_body", {}).items() if key not in {"reasoning", "service_tier"}}
        if body:
            result["extra_body"] = {**result.get("extra_body", {}), **body}
        for key in request:
            if key == "reasoning_effort":
                if "reasoning" not in result:
                    result["reasoning"] = {"effort": kwargs[key]}
            else:
                result["max_output_tokens" if key == "max_tokens" else key] = kwargs[key]
        return result, model, timeout
    adapter._build_responses_kwargs = build


def install_routing(ctx=None, *, host=None, modules=None):
    host = host or HermesHost(ctx)
    if modules is None:
        from hermes_cli import runtime_provider as rp, runtime_provider_custom as rc
        from agent import auxiliary_client as aux
    else:
        rp, rc, aux = modules
    owner = None
    if ctx is not None:
        manager = getattr(ctx, "_manager", None)
        owner = getattr(manager, "owner_home", None)
    active = True
    replacements = []

    def enabled():
        return active and (owner is None or host.home() == Path(owner).resolve())

    def install_runtime(module):
        original = module._resolve_named_custom_runtime
        signature = inspect.signature(original)
        if not {"requested_provider", "target_model", "config"}.issubset(signature.parameters) and not any(item.kind == inspect.Parameter.VAR_KEYWORD for item in signature.parameters.values()):
            raise StudioError("unsupported_host", "This Hermes runtime revision is not supported by Model Studio.")
        @wraps(original)
        def wrapped(*args, **kwargs):
            if not enabled():
                return original(*args, **kwargs)
            bound = signature.bind(*args, **kwargs)
            params = bound.arguments
            if set(params) == {"kwargs"}:
                params = params["kwargs"]
            workspace = _workspace(host)
            config = params.get("config")
            config = rp.load_config() if config is None else config
            config = host.effective_config(config, workspace=workspace)
            call = dict(kwargs)
            if workspace:
                call["config"] = config
            result = original(*args, **call)
            if not isinstance(result, dict):
                return result
            model = params.get("target_model") or result.get("model")
            mode = _selected(host, params.get("requested_provider"), model, config, params.get("explicit_base_url"), workspace=workspace, actual_url=result.get("base_url"))
            source = _matching_source(host, params.get("requested_provider"), config, params.get("explicit_base_url"), result.get("base_url"), workspace)
            if source is None:
                return result
            request, body, headers = _model_settings(source, model, _effort(config))
            _validate_responses_request(mode, request)
            result = {**result, **({"api_mode": mode} if mode else {})}
            if request or body:
                overrides = _merge_request(result.get("request_overrides", {}), request, body, {})
                result["request_overrides"] = _responses_request(overrides, _effort(config)) if mode == "codex_responses" else overrides
            if headers:
                result["extra_headers"] = {**result.get("extra_headers", {}), **headers}
            return result
        module._resolve_named_custom_runtime = wrapped
        replacements.append((module, "_resolve_named_custom_runtime", original, wrapped))

    def install_auxiliary():
        original = aux.resolve_provider_client
        signature = inspect.signature(original)
        if not {"provider", "model", "api_mode"}.issubset(signature.parameters):
            raise StudioError("unsupported_host", "This Hermes auxiliary client revision is not supported by Model Studio.")
        @wraps(original)
        def wrapped(*args, **kwargs):
            if not enabled():
                return original(*args, **kwargs)
            bound = signature.bind(*args, **kwargs)
            params = bound.arguments
            workspace = _workspace(host)
            config = host.effective_config(rp.load_config(), workspace=workspace)
            mode = _selected(host, params.get("provider"), params.get("model"), config, params.get("explicit_base_url"), workspace=workspace)
            source = _matching_source(host, params.get("provider"), config, params.get("explicit_base_url"), workspace=workspace)
            requested_async = params.get("async_mode", False)
            if mode:
                bound.arguments["api_mode"] = mode
            if source:
                request, body, headers = _model_settings(source, params.get("model"), _effort(config))
                _validate_responses_request(mode, request)
                if hasattr(aux, "_to_async_client"):
                    bound.arguments["async_mode"] = False
            with rp.frozen_runtime_config(config):
                client, model = original(*bound.args, **bound.kwargs)
            if source and client is not None:
                if mode:
                    client = _force_auxiliary_wire(aux, client, model, mode, params.get("raw_codex", False))
                request, body, headers = _model_settings(source, model, _effort(config))
                # Hermes caches clients; route-specific wrappers must never alter a cached instance.
                if hasattr(client, "chat"):
                    client = copy.copy(client)
                    client.chat = copy.copy(client.chat)
                    client.chat.completions = copy.copy(client.chat.completions)
                    if mode == "codex_responses" and hasattr(client.chat.completions, "_build_responses_kwargs"):
                        _preserve_responses_settings(client.chat.completions, request)
                if requested_async and hasattr(aux, "_to_async_client"):
                    client, model = aux._to_async_client(client, model, is_vision=params.get("is_vision", False))
                if (request or body or headers) and hasattr(client, "chat"):
                    original_create = client.chat.completions.create
                    def arguments(kwargs):
                        merged = {**request, **kwargs}
                        merged = _merge_request(merged, {}, body, headers)
                        # Explicit caller reasoning retains Hermes' effort/mandatory-reasoning policy.
                        if "reasoning" in kwargs.get("extra_body", {}):
                            merged.setdefault("extra_body", {})["reasoning"] = kwargs["extra_body"]["reasoning"]
                        return merged
                    if requested_async:
                        @wraps(original_create)
                        async def create(**kwargs):
                            return await original_create(**arguments(kwargs))
                    else:
                        @wraps(original_create)
                        def create(**kwargs):
                            return original_create(**arguments(kwargs))
                    client.chat.completions.create = create
            return client, model
        aux.resolve_provider_client = wrapped
        replacements.append((aux, "resolve_provider_client", original, wrapped))

    def dispose():
        nonlocal active
        active = False
        with _INSTALL_LOCK:
            for module, name, original, replacement in reversed(replacements):
                if getattr(module, name) is replacement:
                    setattr(module, name, original)

    with _INSTALL_LOCK:
        try:
            install_runtime(rp)
            install_runtime(rc)
            install_auxiliary()
        except BaseException:
            dispose()
            raise
    return dispose
