"""Single RPC service shared by native plugin calls and authenticated dashboard routes."""
from __future__ import annotations

import copy
import hashlib
import json
import re
import sys
import threading
import uuid
from pathlib import Path

from .errors import StudioError, generation_failure
from .host import EFFORTS, HermesHost, canonical_id, entry_url, models_dict, provider_key
from .process import NodeCore, process_env, run_json_process
from .routing import configured_protocol, endpoint_info, protocol
from .storage import StoreError
from .validation import VERIFICATION_BINDING, validate, validate_request
from .cancellation import RequestToken, cancel_request

_CORE_METHODS = {"settingsGet", "settingsUpdate", "preferencesGet", "preferencesUpdate", "verificationList", "verificationSave", "verificationImport", "verificationClear", "styleBankList", "styleBankEnroll", "styleBankRemove", "analysis", "connectAnalysis", "modelEndpointSet"}


class StudioService:
    def __init__(self, ctx=None, *, host=None, core=None):
        self.ctx = ctx
        self.host = host or HermesHost(ctx)
        self.core = core or NodeCore(ctx)
        self._requests = {}
        self._lock = threading.Lock()
        self._closed = False

    def close(self):
        with self._lock:
            self._closed = True
            for event in self._requests.values():
                event.set()

    def cancel(self, request_id, session_id=None):
        if not isinstance(request_id, str) or not 1 <= len(request_id) <= 128:
            return {"ok": False, "cancelled": False}
        key = (str(self.host.home()), session_id, request_id)
        with self._lock:
            event = self._requests.get(key)
            if event is None and session_id is None:
                matches = [value for (profile, _, request), value in self._requests.items() if profile == str(self.host.home()) and request == request_id]
                event = matches[0] if len(matches) == 1 else None
            if event is not None:
                event.set()
        if event is not None:
            return {"ok": True, "cancelled": True}
        try:
            cancelled = cancel_request(self.host.data_dir(), request_id, session_id)
        except (StoreError, OSError):
            return {"ok": False, "cancelled": False}
        return {"ok": True, "cancelled": cancelled}

    def call(self, method, input, session_id=None, *, request_id=None, workspace=None, verification=None):
        key = None
        registered = False
        event = None
        try:
            validate_request(method, input, self.core.contract())
            if verification is not None:
                validate(verification, VERIFICATION_BINDING)
                if method != "generateText":
                    raise StudioError("invalid", "Verification binding requires a generation request.")
            if request_id is not None and (not isinstance(request_id, str) or not re.fullmatch(r"[A-Za-z0-9_.:-]{1,128}", request_id)):
                raise StudioError("invalid", "Invalid request ID.")
            key = (str(self.host.home()), session_id, request_id or uuid.uuid4().hex)
            with self._lock:
                if self._closed:
                    raise StudioError("cancelled", "Model Studio is unloading.")
                if key in self._requests:
                    raise StudioError("conflict", "This Model Studio request is already running.")
                event = RequestToken(self.host.data_dir(), key[2], session_id) if method in ("generateText", "providerSave", "providerTest", "providerRefresh", "analysis", "connectAnalysis") else threading.Event()
                self._requests[key] = event
                registered = True
            if method in ("providerSave", "providerRemove") and input.get("scope", "global") == "global":
                workspace = None
            elif workspace is None and session_id:
                workspace = self.host.session_workspace(session_id)
            approved = self.host.workspace(session_id, workspace) if workspace is not None else None
            return self._dispatch(method, copy.deepcopy(input), session_id=session_id, workspace=approved, cancel=event, verification=copy.deepcopy(verification))
        except (StudioError, StoreError) as error:
            if method == "generateText":
                return generation_failure(error)
            return {"ok": False, "code": error.code, "message": str(error)}
        except (Exception, SystemExit):
            if method == "generateText":
                return generation_failure(RuntimeError())
            return {"ok": False, "code": "operation_failed", "message": "Model Studio could not complete the request. Check the selected profile configuration."}
        finally:
            if registered:
                with self._lock:
                    self._requests.pop(key, None)
                if isinstance(event, RequestToken):
                    try:
                        event.finish()
                    except OSError:
                        pass

    def _core(self, method, input, *, cancel, prepare=None, **kwargs):
        if method in ("analysis", "connectAnalysis"):
            snapshot = self.host.store().read()
            output = self.core.run({"method": method, "input": input, "state": snapshot, **kwargs}, cancel=cancel)
            def merge(current):
                for key in snapshot.keys() | output["state"].keys():
                    if snapshot.get(key) == output["state"].get(key):
                        continue
                    if key in snapshot and current.get(key) != snapshot[key]:
                        continue
                    if key not in snapshot and key in current:
                        continue
                    if key in output["state"]:
                        current[key] = output["state"][key]
                    else:
                        current.pop(key, None)
                return output["result"]
            return self.host.store().transaction(merge)
        def transaction(state):
            if prepare is not None:
                prepare(state)
            output = self.core.run({"method": method, "input": input, "state": state, **kwargs}, cancel=cancel)
            state.clear()
            state.update(output["state"])
            return output["result"]
        return self.host.store().transaction(transaction)

    def _dispatch(self, method, input, *, session_id, workspace, cancel, verification=None):
        if method == "providersList":
            return self.host.list_providers(session_id=session_id, workspace=workspace)
        if method in ("providerSave", "providerTest", "providerRefresh", "providerRemove"):
            return self._provider(method, input, session_id=session_id, workspace=workspace, cancel=cancel)
        if method == "catalog":
            if input.get("refresh"):
                self._provider("providerRefresh", {}, session_id=session_id, workspace=workspace, cancel=cancel)
            models, providers = self._catalog(session_id=session_id, workspace=workspace)
            return self._core("catalog", input, models=models, providers=providers, cancel=cancel)
        if method == "generateText":
            if verification is not None:
                self._check_verification(verification, input["model"], session_id, workspace)
            result = self._generate(input, session_id=session_id, workspace=workspace, cancel=cancel)
            if verification is not None:
                self._check_verification(verification, input["model"], session_id, workspace)
            return result
        if method == "verificationBegin":
            model = input["model"]
            entries = self.host.providers(session_id=session_id, workspace=workspace)
            provenance = self._provenance(entries, model["providerID"], model["id"], model.get("variant"), workspace, self.host.store().read())
            return {"ok": True, "provenance": provenance}
        if method == "modelEndpointSet":
            entries = self.host.providers(session_id=session_id, workspace=workspace)
            source = entries.get(input["providerID"])
            if source is None or input["modelID"] not in models_dict(source["entry"]) or not endpoint_info(self.host, input["providerID"], source["entry"], input["modelID"], workspace=workspace)["editable"]:
                raise StudioError("invalid", "Endpoint switching requires a configured OpenAI-compatible model.")
        if method == "verificationImport":
            input["records"] = {ref: {**entry, "provenance": {"host": "opencode"}} for ref, entry in input["records"].items() if isinstance(entry, dict)}
        if method in ("verificationSave", "verificationList"):
            def prepare(state):
                entries = self.host.providers(session_id=session_id, workspace=workspace, state=state)
                self._archive_verifications(state, entries, workspace)
                if method == "verificationSave":
                    entry = input["entry"]
                    current = self._provenance(entries, entry.get("providerID"), entry.get("modelID"), entry.get("variant"), workspace, state)
                    if entry.get("provenance") != current:
                        raise StudioError("stale_route", "The model route changed. Run a new manual check before saving evidence.")
            return self._core(method, input, cancel=cancel, prepare=prepare)
        if method == "connectAnalysis":
            result = self._core(method, input, cancel=cancel)
            if result.get("connected"):
                from hermes_cli.config import require_env_writable, save_env_value
                require_env_writable("MODEL_STUDIO_ARTIFICIAL_ANALYSIS_API_KEY", "set")
                save_env_value("MODEL_STUDIO_ARTIFICIAL_ANALYSIS_API_KEY", input["key"])
            return result
        if method == "analysis":
            return self._core(method, input, credential=self.host.secret("MODEL_STUDIO_ARTIFICIAL_ANALYSIS_API_KEY"), cancel=cancel)
        if method in _CORE_METHODS:
            return self._core(method, input, cancel=cancel)
        if method in ("migrationImport", "migrationExport"):
            from .migration import import_bundle, export_bundle
            return import_bundle(self, input["bundle"], dry_run=input.get("dryRun", False), cancel=cancel) if method == "migrationImport" else export_bundle(self)
        if method == "sessionModel":
            raise StudioError("unsupported_host", "Read the active model through the authorized Hermes session config RPC.")
        raise StudioError("invalid", "Unknown Model Studio method.")

    def _check_verification(self, binding, model, session_id, workspace):
        selected = binding["model"]
        effort_matches = model.get("variant") == selected["variant"] if selected.get("variant") is not None else model.get("variant") in (None, "minimal")
        if any(selected[key] != model[key] for key in ("providerID", "id")) or not effort_matches:
            raise StudioError("stale_route", "The verification model or effort changed. Run a new manual check.")
        entries = self.host.providers(session_id=session_id, workspace=workspace)
        current = self._provenance(entries, selected["providerID"], selected["id"], selected.get("variant"), workspace, self.host.store().read())
        if current["route"] != binding["route"]:
            raise StudioError("stale_route", "The model route changed. Run a new manual check.")

    def _provenance(self, entries, provider, model, variant, workspace, state):
        source = entries.get(provider)
        entry = source["entry"] if source else self.host.config()
        endpoint = endpoint_info(self.host, provider, entry, model, workspace=workspace, state=state)["effective"] if source else None
        key_env = entry.get("key_env") or entry.get("api_key_env")
        credential = self.host.secret(key_env) if isinstance(key_env, str) and key_env else None
        builtin_auth = None
        if source is None and self.host._backend is None:
            from providers import get_provider_profile
            from hermes_cli.auth import read_credential_pool
            profile = get_provider_profile(provider)
            if profile is not None:
                endpoint = protocol(profile.api_mode_for_model(model, api_key=None) or profile.api_mode)
                builtin_auth = [{name: self.host.secret(name) for name in profile.env_vars if isinstance(name, str)}, read_credential_pool().get(provider)]
        route = hashlib.sha256(json.dumps([str(self.host.home()), workspace, provider, model, variant, entry, credential, builtin_auth, endpoint], ensure_ascii=False, sort_keys=True, separators=(",", ":"), default=str).encode()).hexdigest()
        return {"host": "hermes", "route": route, "endpoint": endpoint}

    def _archive_verifications(self, state, entries, workspace):
        records = state.get("studio:verification:v1", {})
        if not isinstance(records, dict):
            raise StudioError("corrupt_state", "Studio verification state is corrupt.")
        for ref, entry in list(records.items()):
            if not isinstance(entry, dict):
                raise StudioError("corrupt_state", "Studio verification state is corrupt.")
            provenance = entry.get("provenance", {})
            try:
                parts = json.loads(ref)
            except (ValueError, TypeError):
                parts = []
            if parts and parts[0] in ("opencode", "hermes-history"):
                continue
            current = self._provenance(entries, entry.get("providerID"), entry.get("modelID"), entry.get("variant"), workspace, state)
            if provenance.get("host") == "hermes" and provenance.get("route") == current["route"]:
                continue
            archive = json.dumps(["hermes-history", ref, provenance.get("route") or str(entry.get("checkedAt", "unknown"))], ensure_ascii=False, separators=(",", ":"))
            records[archive] = {**entry, "ref": archive}
            del records[ref]

    def _discover(self, input, source, *, cancel):
        from .host import base_url, origin, has_request_headers
        url = base_url(input.get("baseURL") or (entry_url(source["entry"]) if source else None))
        key = input.get("apiKey", "")
        if key and (not isinstance(key, str) or len(key) > 8192 or any(character in key for character in ("\r", "\n", "\0")) or key.startswith("«redacted") or key == "***"):
            raise StudioError("invalid", "Enter a complete provider credential.")
        headers = {}
        if source is not None:
            original = entry_url(source["entry"])
            if origin(original) != origin(url):
                if has_request_headers(source["entry"]) or not key:
                    raise StudioError("approval_required", "Changing this provider origin requires credential and header review.")
            else:
                key = key or self.host.credential(input.get("providerID"), source)
                headers = source["entry"].get("extra_headers", {})
        job = {"method": "discover", "input": {"baseURL": url, **({"apiKey": key} if key else {}), **({"headers": headers} if headers else {})}, "secrets": [value for value in [key, *headers.values()] if isinstance(value, str)]}
        return self.core.run(job, cancel=cancel)["result"]

    def _provider(self, method, input, *, session_id, workspace, cancel):
        if method in ("providerSave", "providerRemove") and input.get("scope", "global") == "global":
            workspace = None
        if method == "providerSave" and input.get("scope") == "project":
            workspace = self.host.workspace(session_id, workspace, required=True)
        entries = self.host.providers(session_id=session_id, workspace=workspace)
        identity = canonical_id(provider_key(input["providerID"])) if input.get("providerID") else None
        source = entries.get(identity)
        if method == "providerRemove":
            return self.host.remove_provider(input, session_id=session_id, workspace=workspace)
        if method == "providerTest":
            output = self._discover({**input, "providerID": identity}, source, cancel=cancel)
            items = output.get("nativeModels", [])
            return {"ok": bool(items), "modelCount": len(items), "sampleModels": [item["id"] for item in items[:5]], "latencyMs": output.get("latencyMs"), "pricingDetected": any(item.get("cost") for item in items), "message": "Provider model discovery completed." if items else "Provider returned no models."}
        if method == "providerSave":
            if source and input.get("overwrite") is not True:
                raise StudioError("duplicate", "Provider already exists. Confirm overwrite to edit it.")
            output = self._discover({**input, "providerID": identity}, source, cancel=cancel)
            if not output.get("nativeModels"):
                raise StudioError("discovery_failed", "Provider returned no models. Previous configuration was retained.")
            if source is None:
                current = self.host.providers(session_id=session_id, workspace=workspace)
                if identity in current:
                    raise StudioError("conflict", "Provider was added during discovery. Refresh before retrying.")
            result = self.host.save_provider(input, session_id=session_id, workspace=workspace, expected=source, discovery=output)
            return {**result, "modelCount": len(output["nativeModels"])}
        if method == "providerRefresh":
            if identity and source is None:
                raise StudioError("not_found", "Provider is not configured in this profile.")
            settings = self.host.store().read().get("studio:settings:v1", {})
            selected = [(key, entry) for key, entry in entries.items() if (identity is None or key == identity) and settings.get("providerDiscoverOverrides", {}).get(key, entry["entry"].get("discover_models", not bool(models_dict(entry["entry"])) or entry["entry"].get("models_discovered", False)))]
            result = {"providerCount": len(selected), "totalModels": 0, "failures": 0, "updatedProviderIds": [], "warnings": [], "errors": [], "providers": []}
            for key, entry in selected:
                if cancel.is_set():
                    result["cancelled"] = True
                    break
                try:
                    output = self._discover({"providerID": key}, entry, cancel=cancel)
                    self.host.merge_discovery(key, output, session_id=session_id, workspace=entry.get("workspace"), expected=entry)
                    ids = [model["id"] for model in output["nativeModels"]]
                    result["totalModels"] += len(ids)
                    result["updatedProviderIds"].append(key)
                    result["providers"].append({"id": key, "baseURL": entry_url(entry["entry"]), "models": len(ids), "modelIDs": ids, "refreshedAt": output.get("fetchedAt")})
                except (StudioError, StoreError):
                    result["failures"] += 1
                    result["errors"].append("Provider discovery failed. Previous models were retained.")
            return result

    def _catalog(self, *, session_id, workspace):
        config = self.host.config()
        entries = self.host.providers(session_id=session_id, workspace=workspace)
        providers, models = {}, {}
        if self.host._backend is None:
            from hermes_cli.inventory import build_models_payload, load_picker_context
            payload = build_models_payload(load_picker_context(), probe_custom_providers=False, probe_current_custom_provider=False, non_blocking_catalogs=True, pricing=True, pricing_cache_only=True, capabilities=True)
            for row in payload.get("providers", []):
                identity = row["slug"]
                providers[identity] = {"id": identity, "name": row.get("name", identity), "limits": row.get("limit"), "metadata": {"usage": row.get("usage")}}
                for model in row.get("models", []):
                    caps = row.get("capabilities", {}).get(model, {})
                    price = row.get("pricing", {}).get(model, {})
                    models[(identity, model)] = {"id": model, "providerID": identity, "capabilities": caps, "limit": {"context": caps.get("context_window")}, "cost": [{"input": price.get("input"), "output": price.get("output")}], "variants": [{"id": effort} for effort in caps.get("reasoning_efforts", [])]}
        for identity, source in entries.items():
            entry = source["entry"]
            provider_protocol = protocol(entry.get("api_mode") or entry.get("transport") or "chat_completions")
            providers[identity] = {"id": identity, "name": entry.get("name") or source["key"], **({"protocol": provider_protocol, "package": "@opencode/ai/providers/openai-compatible"} if provider_protocol else {})}
            cached = self.host.cached_discovery(identity, workspace=source.get("workspace"))
            native = {model["id"]: model for model in cached.get("nativeModels", [])} if cached.get("baseURL") == entry_url(entry) and cached.get("identity") == self.host.discovery_identity(entry) else {}
            for model, model_config in models_dict(entry).items():
                metadata = self.host.cached_metadata(identity, model, workspace=source.get("workspace"), entry=entry)
                native_model = native.get(model, {})
                cost = model_config.get("studio_cost", model_config.get("cost", native_model.get("cost", [])))
                if isinstance(cost, dict):
                    cost = [cost]
                models[(identity, model)] = {**models.get((identity, model), {}), "id": model, "providerID": identity, "name": model_config.get("name") or native_model.get("name") or model, "configuredProtocol": configured_protocol(entry, model, identity), "metadata": metadata, "capabilities": model_config.get("capabilities") or native_model.get("capabilities", {}), "limit": {"context": model_config.get("context_length") or native_model.get("limit", {}).get("context"), "output": model_config.get("max_output_tokens") or native_model.get("limit", {}).get("output")}, "cost": cost, "enabled": entry.get("enabled", True)}
        return list(models.values()), list(providers.values())

    def _generate(self, input, *, session_id, workspace, cancel):
        model = input["model"]
        if model.get("variant") is not None and model["variant"] not in EFFORTS:
            raise StudioError("invalid", "Unsupported reasoning effort.")
        entries = self.host.providers(session_id=session_id, workspace=workspace)
        if model["providerID"] in ("auto", "custom", ""):
            raise StudioError("invalid", "Select an exact provider and model.")
        if model["providerID"] in entries and model["id"] not in models_dict(entries[model["providerID"]]["entry"]):
            raise StudioError("not_found", "Model not found on the selected provider.")
        import hermes_cli
        from agent.secret_scope import current_secret_scope
        from tui_gateway.launch_profile_policy import owner_secret_scope
        secret_scope = current_secret_scope()
        secret_scope = dict(owner_secret_scope(self.host.home()) if secret_scope is None else secret_scope)
        config = self.host.effective_config(workspace=workspace)
        env = process_env()
        env.update({"HERMES_HOME": str(self.host.home()), "PYTHONDONTWRITEBYTECODE": "1"})
        from hermes_cli.config_backend import get_config_backend
        backend = get_config_backend()
        for name in backend.deployment_env_names() | backend.protected_env_names():
            import os
            if name in os.environ:
                env[name] = os.environ[name]
        job = {**input, "home": str(self.host.home()), "workspace": workspace, "config": config, "secretScope": secret_scope, "hermesRoot": str(Path(hermes_cli.__file__).resolve().parent.parent)}
        return run_json_process([sys.executable, str(Path(__file__).resolve().parents[1] / "generate_worker.py")], job, timeout=60, cancel=cancel, env=env, cwd=workspace or str(self.host.home()))
