"""Private recovery snapshots and explicit, lossless OpenCode import boundaries."""
from __future__ import annotations

import copy
import hashlib
import json
import time

from .errors import StudioError
from .host import canonical_id, entry_url, origin, provider_key
from .routing import protocol
from .storage import ProfileStore, json_bytes

_CHAT = {"@opencode/ai/providers/openai-compatible", "@ai-sdk/openai-compatible", "aisdk:@ai-sdk/openai-compatible"}
_RESPONSES = {"@opencode/ai/providers/openai-compatible/responses"}


def _merge(earlier, later):
    result = copy.deepcopy(earlier)
    for key, value in later.items():
        result[key] = _merge(result[key], value) if isinstance(result.get(key), dict) and isinstance(value, dict) else copy.deepcopy(value)
    return result


def _settings(raw):
    options, settings = raw.get("options", {}), raw.get("settings", {})
    if not isinstance(options, dict) or not isinstance(settings, dict):
        raise StudioError("invalid", "Imported provider settings must be mappings.")
    return _merge(options, settings)


def _translate(raw, *, provider=False):
    settings = _settings(raw)
    body = settings.get("body", {})
    headers = _merge(settings.get("headers", {}), raw.get("headers", {}))
    if not isinstance(body, dict) or not isinstance(headers, dict) or any(not isinstance(k, str) or not isinstance(v, str) or "\r" in v or "\n" in v for k, v in headers.items()):
        raise StudioError("invalid", "Imported provider body and headers are invalid.")
    fields = {"temperature": "temperature", "topP": "top_p", "topK": "top_k", "maxTokens": "max_tokens", "maxOutputTokens": "max_tokens", "frequencyPenalty": "frequency_penalty", "presencePenalty": "presence_penalty", "seed": "seed", "stop": "stop", "stopSequences": "stop", "responseFormat": "response_format", "parallelToolCalls": "parallel_tool_calls", "store": "store", "serviceTier": "service_tier", "reasoningEffort": "reasoning_effort"}
    request = {fields[key]: copy.deepcopy(value) for key, value in settings.items() if key in fields}
    if isinstance(settings.get("reasoning"), dict):
        body = _merge(body, {"reasoning": settings["reasoning"]})
    ignored = {"baseURL", "apiKey", "api_key", "body", "headers", "reasoning"}
    unsupported = [key for key in settings if key not in fields and key not in ignored]
    pkg = raw.get("package") or raw.get("npm")
    transport = "codex_responses" if pkg in _RESPONSES else "chat_completions" if pkg in _CHAT or not pkg else "anthropic_messages" if pkg in {"@ai-sdk/anthropic", "@opencode/ai/providers/anthropic"} else None
    if transport is None:
        unsupported.append("provider_package")
    result = {"studio_import": copy.deepcopy(raw)}
    if transport:
        result["transport"] = transport
    if body:
        result["extra_body"] = copy.deepcopy(body)
    if headers:
        result["extra_headers"] = headers
    if request:
        if provider:
            # Provider-level scalar parameters live in the same Hermes runtime override map.
            result["studio_request"] = request
        else:
            result["studio_request"] = request
    if unsupported:
        result["studio_unsupported"] = unsupported
    return result


def _provider(identity, raw, credential):
    from .host import base_url
    if not isinstance(raw, dict):
        raise StudioError("invalid", "Imported provider definitions must be mappings.")
    settings = _settings(raw)
    url = settings.get("baseURL") or raw.get("baseURL") or raw.get("api")
    entry = _translate(raw, provider=True)
    if not url:
        # Built-in provider metadata has no endpoint to invent. Keep the complete definition
        # in the recovery snapshot and report it as unavailable for native routing.
        raise StudioError("invalid", "Every imported provider needs its explicit endpoint. Built-in definitions require a Hermes provider selection.")
    entry["api"] = base_url(url)
    entry["name"] = raw.get("name") or identity
    if credential:
        if not isinstance(credential, str) or len(credential) > 8192 or "\n" in credential or "\r" in credential:
            raise StudioError("invalid", "Imported provider credential is invalid.")
        entry["api_key"] = credential
    else:
        key = settings.get("apiKey") or settings.get("api_key")
        if isinstance(key, str) and key:
            if key.startswith("{env:") or key.startswith("${"):
                entry["studio_unsupported"] = [*entry.get("studio_unsupported", []), "unresolved_credential_reference"]
            else:
                entry["api_key"] = key
    raw_models = raw.get("models", {})
    if not isinstance(raw_models, dict):
        raise StudioError("invalid", "Imported models must be a mapping.")
    models = {}
    for model_id, model in raw_models.items():
        if not isinstance(model_id, str) or not model_id or len(model_id) > 1024 or not isinstance(model, dict):
            raise StudioError("invalid", "Imported model definition is invalid.")
        converted = _translate(model)
        if not (model.get("package") or model.get("npm")):
            converted.pop("transport", None)
        if model.get("name"):
            converted["name"] = model["name"]
        limit = model.get("limit", {})
        if isinstance(limit, dict):
            if limit.get("context"):
                converted["context_length"] = limit["context"]
            if limit.get("output"):
                converted["max_output_tokens"] = limit["output"]
        if isinstance(model.get("cost"), (dict, list)):
            converted["studio_cost"] = copy.deepcopy(model["cost"])
        if isinstance(model.get("variants"), dict):
            converted["studio_variants"] = {name: _translate(value) for name, value in model["variants"].items() if isinstance(value, dict)}
        models[model_id] = converted
    entry["models"] = models
    entry["discover_models"] = not bool(models)
    if raw.get("enabled") is False:
        entry["enabled"] = False
    return entry


def _ref(ref, identities):
    try:
        parts = json.loads(ref)
        if isinstance(parts, list) and len(parts) >= 2 and parts[0] in identities:
            parts[0] = identities[parts[0]]
            return json.dumps(parts, ensure_ascii=False, separators=(",", ":"))
    except (ValueError, TypeError):
        pass
    return ref


def import_bundle(service, bundle, *, dry_run=False, cancel=None):
    if not isinstance(bundle, dict) or bundle.get("schema") != "model-studio-migration-v1" or not isinstance(bundle.get("source"), dict) or bundle["source"].get("host") != "opencode":
        raise StudioError("invalid", "Expected an OpenCode Model Studio migration bundle.")
    providers, credentials, imported = bundle.get("providers"), bundle.get("credentials", {}), bundle.get("state")
    if not isinstance(providers, dict) or not isinstance(credentials, dict) or not isinstance(imported, dict) or not isinstance(bundle.get("favorites", []), list):
        raise StudioError("invalid", "Migration bundle is incomplete.")
    json_bytes(bundle)
    identities = {identity: canonical_id(provider_key(identity)) for identity in providers}
    converted = {provider_key(identity): _provider(identity, raw, credentials.get(identity)) for identity, raw in providers.items()}
    warnings = []
    for key, entry in converted.items():
        if entry.get("studio_unsupported") or any(model.get("studio_unsupported") for model in entry["models"].values()):
            warnings.append("An imported provider or model has unsupported settings. They were retained and generation is blocked until reviewed.")
    host = service.host
    with host.mutation():
        before_config = host.config()
        existing = host.providers(config=before_config)
        conflicts = [key for key, entry in converted.items() if canonical_id(key) in existing and origin(entry_url(existing[canonical_id(key)]["entry"])) != origin(entry_url(entry))]
        if conflicts:
            raise StudioError("conflict", "Migration conflicts with an existing provider origin. Review the native provider before importing.")
        if dry_run:
            return {"ok": True, "dryRun": True, "providerCount": len(converted), "warnings": warnings, "message": "Migration validated; no configuration or state was changed."}
        before_state = host.store().read()
        identity = hashlib.sha256(json_bytes(bundle)).hexdigest()[:24] + "-" + str(time.time_ns())
        snapshot = ProfileStore(host.data_dir() / "migrations", filename=identity + ".json")
        snapshot.transaction(lambda state: state.update({"bundle": bundle, "targetBefore": {"config": before_config, "state": before_state}}))
        if cancel is not None and cancel.is_set():
            raise StudioError("cancelled", "Migration cancelled. The recovery snapshot was retained.")
        updates = {}
        for key, entry in converted.items():
            source = existing.get(canonical_id(key))
            if source is not None:
                if source["path"][0] != "providers":
                    raise StudioError("conflict", "Migration matches a legacy Hermes provider. Review it before importing.")
                entry = _merge(entry, source["entry"])
                key = str(source["key"])
            updates["providers." + key] = entry
        if updates:
            host._write(updates)

        def merge_state(state):
            for key, value in imported.items():
                if key == "studio:verification:v1":
                    continue
                if key == "studio:model-endpoints:v1" and isinstance(value, dict):
                    mapped = {_ref(ref, identities): mode for ref, mode in value.items()}
                    state[key] = _merge(mapped, state.get(key, {}))
                elif key == "studio:settings:v1" and isinstance(value, dict):
                    value = copy.deepcopy(value)
                    overrides = value.get("providerDiscoverOverrides")
                    if isinstance(overrides, dict):
                        value["providerDiscoverOverrides"] = {identities.get(provider, provider): enabled for provider, enabled in overrides.items()}
                    state[key] = _merge(value, state.get(key, {}))
                elif key not in state:
                    state[key] = copy.deepcopy(value)
            favorites = [_ref(ref, identities) for ref in bundle.get("favorites", []) if isinstance(ref, str)]
            state["studio:favorites:v1"] = list(dict.fromkeys([*state.get("studio:favorites:v1", []), *favorites]))
            if isinstance(imported.get("studio:verification:v1"), dict):
                records = {ref: {**entry, "provenance": {"host": "opencode"}} for ref, entry in imported["studio:verification:v1"].items() if isinstance(entry, dict)}
                output = service.core.run({"method": "verificationImport", "input": {"records": records}, "state": state}, cancel=cancel)
                state.clear()
                state.update(output["state"])
            state.setdefault("hermes:migrations:v1", []).append({"id": identity, "snapshotPath": str(snapshot.path), "source": copy.deepcopy(bundle["source"])})
        try:
            host.store().transaction(merge_state)
        except Exception:
            raise StudioError("migration_partial", "Provider configuration was imported, but Studio state could not be saved. Restore or retry using the private recovery snapshot.") from None
    return {"ok": True, "providerCount": len(converted), "snapshotPath": str(snapshot.path), "warnings": warnings, "message": "Imported into the selected Hermes profile. Existing native values were retained; OpenCode verification is archived separately."}


def export_bundle(service):
    host = service.host
    config, state = host.config(), host.store().read()
    identity = "hermes-export-" + str(time.time_ns())
    snapshot = ProfileStore(host.data_dir() / "migrations", filename=identity + ".json")
    snapshot.transaction(lambda target: target.update({"schema": "model-studio-native-snapshot-v1", "source": {"host": "hermes"}, "config": config, "state": state}))
    # Recovery data includes private headers and keys; return its local path, never its contents.
    return {"ok": True, "snapshotPath": str(snapshot.path), "providerCount": len(host.providers(config=config)), "message": "A private native snapshot was saved on this host. Credentials and headers are included only in that file."}
