"""The narrow Hermes config/credential boundary. No install-time profile is cached."""
from __future__ import annotations

import copy
import hashlib
import json
import os
import re
from contextlib import contextmanager
from pathlib import Path, PureWindowsPath
from types import SimpleNamespace
from urllib.parse import urlsplit

from .errors import StudioError
from .storage import ProfileStore, file_lock

WORKSPACES = "hermes:workspaces:v1"
DISCOVERY = "hermes:discovery:v1"
EFFORTS = ("none", "minimal", "low", "medium", "high", "xhigh", "max")


def provider_key(value):
    if not isinstance(value, str) or len(value) > 128:
        raise StudioError("invalid", "Invalid provider ID.")
    key = value.removeprefix("custom:")
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,120}", key):
        raise StudioError("invalid", "Invalid provider ID.")
    return key


def has_request_headers(entry):
    return bool(entry.get("extra_headers")) or any(has_request_headers(model) for model in models_dict(entry).values()) or any(has_request_headers(variant) for variant in entry.get("studio_variants", {}).values() if isinstance(variant, dict))


def discovered_entry(entry, discovery):
    native = discovery.get("nativeModels")
    if not isinstance(native, list) or not native:
        raise StudioError("discovery_failed", "Provider returned no models. Previous models were retained.")
    models = models_dict(entry)
    was_dynamic = not models or entry.get("models_discovered") is True
    for item in native:
        if not isinstance(item, dict) or not isinstance(item.get("id"), str) or not item["id"] or len(item["id"]) > 1024 or re.search(r"[\x00-\x1f]", item["id"]):
            raise StudioError("discovery_failed", "Provider returned invalid model metadata.")
        models.setdefault(item["id"], {})
    entry["models"] = models
    if was_dynamic:
        entry["models_discovered"] = True
    return entry


def base_url(value):
    try:
        if not isinstance(value, str) or len(value) > 2048 or re.search(r"[\s\x00-\x1f\x7f]", value):
            raise ValueError()
        parsed = urlsplit(value)
        if parsed.scheme not in ("http", "https") or not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment:
            raise ValueError()
        parsed.port
    except (TypeError, ValueError):
        raise StudioError("invalid", "Use an HTTP or HTTPS endpoint without credentials, query, or fragment.") from None
    return value.rstrip("/")


def origin(value):
    parsed = urlsplit(base_url(value))
    return parsed.scheme.lower(), parsed.hostname.lower(), parsed.port or (443 if parsed.scheme == "https" else 80)


def route_url(value):
    parsed = urlsplit(base_url(value))
    return (*origin(value), parsed.path.rstrip("/"))


def entry_url(entry):
    return next((entry[key] for key in ("base_url", "url", "api", "baseUrl") if isinstance(entry.get(key), str) and entry[key]), "")


def display_url(value):
    try:
        url = urlsplit(value)
        if url.scheme not in ("http", "https") or not url.hostname:
            return "[invalid endpoint]"
        host = "[" + url.hostname + "]" if ":" in url.hostname else url.hostname
        return url.scheme + "://" + host + (":" + str(url.port) if url.port else "") + url.path.rstrip("/")
    except (ValueError, TypeError):
        return "[invalid endpoint]"


def canonical_id(key):
    return "custom:" + str(key).strip().lower().replace(" ", "-")


def models_dict(entry):
    raw = entry.get("models", {})
    if isinstance(raw, dict):
        return {str(key): copy.deepcopy(value) if isinstance(value, dict) else {} for key, value in raw.items() if not str(key).startswith("__")}
    if isinstance(raw, list):
        return {item: {} for item in raw if isinstance(item, str)} | {
            str(item["id"]): {k: copy.deepcopy(v) for k, v in item.items() if k != "id"}
            for item in raw if isinstance(item, dict) and isinstance(item.get("id"), str)
        }
    raise StudioError("config_error", "Provider model configuration is not a mapping or list.")


class HermesHost:
    def __init__(self, ctx=None, *, backend=None, home=None, data_dir=None, workspace_lookup=None, secret_lookup=None):
        self.ctx = ctx
        self._backend = backend
        self._home = home
        self._data_dir = data_dir
        self._workspace_lookup = workspace_lookup
        self._secret_lookup = secret_lookup

    def home(self):
        if self._home:
            return Path(self._home()).resolve()
        from hermes_constants import get_hermes_home
        return Path(get_hermes_home()).resolve()

    def data_dir(self):
        if self._data_dir:
            return Path(self._data_dir())
        from plugins.plugin_storage import plugin_data_dir
        return plugin_data_dir("model-studio")

    def store(self):
        return ProfileStore(self.data_dir())

    def backend(self):
        if self._backend is not None:
            return self._backend
        from hermes_cli.config_backend import get_config_backend
        return get_config_backend()

    def config(self):
        try:
            doc = self.backend().read_user_doc(self.home())
        except FileNotFoundError:
            doc = {}
        except (Exception, SystemExit):
            raise StudioError("config_error", "Hermes configuration cannot be read safely.") from None
        if doc is None:
            doc = {}
        if not isinstance(doc, dict) or ("providers" in doc and not isinstance(doc["providers"], dict)) or ("custom_providers" in doc and not isinstance(doc["custom_providers"], list)):
            raise StudioError("config_error", "Hermes provider configuration is corrupt.")
        return copy.deepcopy(doc)

    def _live(self, session_id):
        from gateway.run_api import _ACTIVE_RUNNER
        from gateway.session_authorities import active_authority
        from gateway.session_plugin_rpc import _live
        authority = active_authority(_ACTIVE_RUNNER) if _ACTIVE_RUNNER is not None else None
        if authority is None or Path(authority.profile_id).resolve() != self.home():
            return None
        return _live(authority, session_id)

    def session_workspace(self, session_id):
        if self._workspace_lookup:
            return self._workspace_lookup(session_id)
        try:
            found = self._live(session_id)
            if found is not None:
                live = found[1]
                from gateway.run_api import _ACTIVE_RUNNER
                from gateway.session_policy import policy_for_source
                policy = policy_for_source(_ACTIVE_RUNNER, live.source)
                if policy is not None:
                    return getattr(policy, "cwd", None)
            # Isolated plugin hosts have no in-process authority. Read the owning profile's
            # immutable creation receipt, never a cwd supplied by a browser.
            from persistence_assembly import open_persistence_reader
            with open_persistence_reader(self.home()) as persistence:
                if persistence.scope.profile_dir.resolve() != self.home():
                    return None
                record = persistence.sessions.get(session_id)
                return getattr(record, "cwd", None) if record else None
        except (ImportError, AttributeError, KeyError):
            return None

    def workspace(self, session_id=None, workspace=None, *, required=False):
        if workspace is None and not required:
            return None
        approved = self.session_workspace(session_id) if session_id else None
        if not isinstance(approved, str) or not approved:
            raise StudioError("approval_required", "Project scope requires an authorized session workspace on this host.")
        requested = workspace if workspace is not None else approved
        if not isinstance(requested, str) or (os.name != "nt" and PureWindowsPath(requested).is_absolute()):
            raise StudioError("invalid", "The project workspace does not belong to this host.")
        target, owner = Path(requested), Path(approved)
        if not target.is_absolute() or not owner.is_absolute() or not target.is_dir() or target.resolve() != owner.resolve():
            raise StudioError("approval_required", "The project workspace must match the authorized session exactly.")
        return str(target.resolve())

    def overlay(self, workspace, state=None):
        if workspace is None:
            return {}
        state = self.store().read() if state is None else state
        overlays = state.get(WORKSPACES, {})
        if not isinstance(overlays, dict) or not isinstance(overlays.get(workspace, {}), dict):
            raise StudioError("config_error", "Studio workspace configuration is corrupt.")
        return copy.deepcopy(overlays.get(workspace, {}))

    def effective_config(self, config=None, *, workspace=None):
        if config is None:
            self.config()
            if self._backend is None:
                from hermes_cli.config import load_config
                doc = load_config()
            else:
                doc = self.config()
        else:
            doc = copy.deepcopy(config)
        if workspace:
            overlay = self.overlay(workspace)
            providers = doc.setdefault("providers", {})
            for key, entry in overlay.get("providers", {}).items():
                if entry is None:
                    providers.pop(key, None)
                else:
                    providers[key] = copy.deepcopy(entry)
        if self._backend is None:
            from hermes_cli.config import _expand_env_vars
            doc = _expand_env_vars(doc)
        return doc

    def providers(self, *, session_id=None, workspace=None, config=None, state=None):
        approved = self.workspace(session_id, workspace) if workspace is not None else None
        doc = self.config() if config is None else copy.deepcopy(config)
        overlay = self.overlay(approved, state=state) if approved else {}
        result = {}
        for key, entry in doc.get("providers", {}).items():
            if isinstance(entry, dict) and entry_url(entry):
                result[canonical_id(key)] = {"key": key, "entry": copy.deepcopy(entry), "scope": "global", "path": ("providers", key)}
        for index, entry in enumerate(doc.get("custom_providers", [])):
            if isinstance(entry, dict) and entry_url(entry) and entry.get("name"):
                key = entry.get("provider_key") or entry["name"]
                result.setdefault(canonical_id(key), {"key": key, "entry": copy.deepcopy(entry), "scope": "global", "path": ("custom_providers", index)})
        for key, entry in overlay.get("providers", {}).items():
            identity = canonical_id(key)
            if entry is None:
                result.pop(identity, None)
            elif isinstance(entry, dict):
                result[identity] = {"key": key, "entry": copy.deepcopy(entry), "scope": "project", "path": ("providers", key), "workspace": approved}
        return result

    def config_path(self, workspace=None):
        if workspace:
            return str(self.store().path) + " (workspace " + workspace + ")"
        return str(self.home() / "config.yaml")

    @contextmanager
    def mutation(self):
        try:
            from hermes_cli.config_backend import CONFIG_MUTATION_LOCK
        except ImportError:
            from contextlib import nullcontext
            CONFIG_MUTATION_LOCK = nullcontext()
        with CONFIG_MUTATION_LOCK, file_lock(self.data_dir() / "providers.lock"):
            yield

    def _write(self, updates):
        backend = self.backend()
        for key in updates:
            if backend.locked(self.home(), key):
                raise StudioError("config_error", "This provider configuration is locked by Hermes policy.")
        if self._backend is not None:
            backend.write_changes(self.home(), SimpleNamespace(document=None, set={k: v for k, v in updates.items() if v is not None}, unset=tuple(k for k, v in updates.items() if v is None)))
        else:
            from hermes_cli.config_backend import write_config_keys
            from hermes_cli import config as config_mod
            if config_mod.is_managed():
                raise StudioError("config_error", "Hermes configuration is managed and cannot be edited here.")
            for key in updates:
                if config_mod.managed_scope.is_key_managed(key):
                    raise StudioError("config_error", "This provider configuration is managed by Hermes policy.")
            write_config_keys(self.home() / "config.yaml", updates)

    def _update_entry(self, identity, update, *, workspace=None, expected=None):
        key = provider_key(identity)
        with self.mutation():
            doc = self.config()
            effective = self.effective_config(doc, workspace=workspace)
            found = self.providers(config=effective).get(canonical_id(key))
            previous = found["entry"] if found else None
            if expected is not None and previous != expected["entry"]:
                raise StudioError("conflict", "Provider changed during discovery. Refresh before retrying.")
            next_entry = update(copy.deepcopy(previous))
            if workspace:
                def save(state):
                    overlays = state.setdefault(WORKSPACES, {})
                    entry = overlays.setdefault(workspace, {}).setdefault("providers", {})
                    entry[key] = next_entry
                self.store().transaction(save)
            elif found and found["path"][0] == "custom_providers":
                legacy = copy.deepcopy(doc["custom_providers"])
                index = found["path"][1]
                if next_entry is None:
                    del legacy[index]
                else:
                    legacy[index] = next_entry
                self._write({"custom_providers": legacy})
            else:
                actual_key = found["key"] if found else key
                if "." in str(actual_key):
                    raise StudioError("config_error", "This provider key cannot be edited through keyed configuration.")
                self._write({"providers." + str(actual_key): next_entry})
        return next_entry

    def save_provider(self, input, *, session_id=None, workspace=None, expected=None, discovery=None):
        key = provider_key(input.get("providerID"))
        url = base_url(input.get("baseURL"))
        scope = input.get("scope", "global")
        approved = self.workspace(session_id, workspace, required=True) if scope == "project" else None
        if scope not in ("global", "project"):
            raise StudioError("invalid", "Invalid provider scope.")
        api_key = input.get("apiKey")
        if api_key is not None and (not isinstance(api_key, str) or len(api_key) > 8192 or re.search(r"[\r\n\x00]", api_key) or api_key.startswith("«redacted") or api_key == "***"):
            raise StudioError("invalid", "Enter a complete provider credential.")
        def change(previous):
            if previous is not None and input.get("overwrite") is not True:
                raise StudioError("duplicate", "Provider already exists. Confirm overwrite to edit it.")
            entry = previous or {}
            if previous and origin(entry_url(previous)) != origin(url):
                credentialed = any(previous.get(field) for field in ("api_key", "key_env", "api_key_env", "key_cmd"))
                if has_request_headers(previous) or (credentialed and not api_key):
                    raise StudioError("approval_required", "Changing this provider origin requires explicit credential and header review in Hermes settings.")
                if api_key:
                    for field in ("api_key", "key_env", "api_key_env", "key_cmd"):
                        entry.pop(field, None)
            address_fields = [field for field in ("base_url", "url", "api", "baseUrl") if field in entry]
            for field in address_fields or ["api"]:
                entry[field] = url
            if "name" in input:
                entry["name"] = input["name"]
            if api_key:
                # The config backend owns encryption/reference policy and may refuse a literal.
                for field in ("key_env", "api_key_env", "key_cmd"):
                    entry.pop(field, None)
                entry["api_key"] = api_key
            if "discover" in input:
                entry["discover_models"] = input["discover"]
            return discovered_entry(entry, discovery) if discovery is not None else entry
        saved = self._update_entry(canonical_id(key), change, workspace=approved, expected=expected)
        if discovery is not None:
            self.cache_discovery(canonical_id(key), saved, discovery, workspace=approved)
        return {"ok": True, "message": "Provider saved in the selected Hermes profile.", "configPath": self.config_path(approved), "credentialStored": bool(api_key)}

    def remove_provider(self, input, *, session_id=None, workspace=None):
        key = provider_key(input.get("providerID"))
        approved = self.workspace(session_id, workspace, required=True) if input.get("scope") == "project" else None
        model = self.config().get("model", {})
        if isinstance(model, dict) and str(model.get("provider", "")).removeprefix("custom:").lower() == key.lower():
            raise StudioError("default_model", "Select another default model before removing this provider.")
        def remove(previous):
            if previous is None:
                raise StudioError("not_found", "Provider is not configured in this scope.")
            return None
        self._update_entry(canonical_id(key), remove, workspace=approved)
        return {"ok": True, "message": "Provider removed.", "configPath": self.config_path(approved)}

    def merge_discovery(self, identity, discovery, *, session_id=None, workspace=None, expected=None):
        approved = self.workspace(session_id, workspace) if workspace else None
        def merge(previous):
            if previous is None:
                raise StudioError("conflict", "Provider was removed during discovery.")
            return discovered_entry(previous, discovery)
        entry = self._update_entry(identity, merge, workspace=approved, expected=expected)
        self.cache_discovery(identity, entry, discovery, workspace=approved)

    def cache_discovery(self, identity, entry, discovery, *, workspace=None):
        def cache(state):
            caches = state.setdefault(DISCOVERY, {})
            cache_key = json.dumps([workspace, identity], separators=(",", ":"))
            caches[cache_key] = {"baseURL": entry_url(entry), "identity": self.discovery_identity(entry), "nativeModels": discovery.get("nativeModels", []), "rawById": discovery.get("rawById", {}), "extra": discovery.get("extra", {}), "fetchedAt": discovery.get("fetchedAt")}
        self.store().transaction(cache)

    def cached_discovery(self, identity, *, workspace=None, state=None):
        state = self.store().read() if state is None else state
        cache = state.get(DISCOVERY, {}).get(json.dumps([workspace, identity], separators=(",", ":")), {})
        return cache if isinstance(cache, dict) else {}

    def cached_metadata(self, identity, model, *, workspace=None, state=None, entry=None):
        cached = self.cached_discovery(identity, workspace=workspace, state=state)
        if entry is not None and (cached.get("baseURL") != entry_url(entry) or cached.get("identity") != self.discovery_identity(entry)):
            return None
        return cached.get("rawById", {}).get(model)

    def discovery_identity(self, entry):
        key_env = entry.get("key_env") or entry.get("api_key_env")
        resolved = self.secret(key_env) if isinstance(key_env, str) and key_env else None
        values = [entry_url(entry), {key: entry.get(key) for key in ("api_key", "key_env", "api_key_env", "key_cmd", "extra_headers", "extra_body", "transport", "api_mode")}, resolved]
        return hashlib.sha256(json.dumps(values, ensure_ascii=False, sort_keys=True, separators=(",", ":"), default=str).encode()).hexdigest()

    def secret(self, name):
        if self._secret_lookup:
            return self._secret_lookup(name)
        from agent.secret_scope import get_secret_str
        return get_secret_str(name, "")

    def credential(self, identity, source):
        entry = source["entry"]
        if self._secret_lookup:
            return entry.get("api_key") or self.secret(entry.get("key_env") or entry.get("api_key_env") or "")
        from hermes_cli import runtime_provider as rp
        from hermes_cli.runtime_provider_custom import _named_entry_probe_key
        config = self.effective_config(workspace=source.get("workspace"))
        with rp.frozen_runtime_config(config):
            resolved = rp._get_named_custom_provider(identity)
            if resolved is None:
                raise StudioError("conflict", "Provider is no longer available.")
            if entry.get("key_cmd"):
                raise StudioError("discovery_failed", "Model discovery is unavailable for command-managed credentials.")
            return _named_entry_probe_key(rp, resolved, entry_url(entry)) or ""

    def list_providers(self, *, session_id=None, workspace=None):
        entries = self.providers(session_id=session_id, workspace=workspace)
        doc = self.config()
        main = doc.get("model", {})
        default_provider = main.get("provider", "") if isinstance(main, dict) else ""
        default_model = main.get("default", "") if isinstance(main, dict) else main
        settings = self.store().read().get("studio:settings:v1", {})
        overrides = settings.get("providerDiscoverOverrides", {})
        rows = []
        global_entries = self.providers(config=doc)
        for identity, source in entries.items():
            entry = source["entry"]
            dynamic = self.cached_discovery(identity, workspace=source.get("workspace"))
            explicit = bool(models_dict(entry)) and not entry.get("models_discovered")
            override = overrides.get(identity)
            discovery = override if isinstance(override, bool) else entry.get("discover_models", not explicit)
            auth = "env" if entry.get("key_env") or entry.get("api_key_env") else "settings" if entry.get("api_key") else "credential" if entry.get("key_cmd") else "none"
            rows.append({"id": identity, "name": str(entry.get("name") or source["key"]), "baseURL": display_url(entry_url(entry)), "package": "@opencode/ai/providers/openai-compatible", "scope": source["scope"], "inGlobalConfig": identity in global_entries, "inProjectConfig": source["scope"] == "project", "authSource": auth, "discoveryMode": "auto" if discovery else "disabled", "modelCount": len(models_dict(entry)), "dynamicModelCount": len(dynamic.get("nativeModels", [])), "status": "Hermes profile configuration", "isDefaultModelProvider": str(default_provider).removeprefix("custom:").lower() == str(source["key"]).lower(), **({"discoverOverride": override} if isinstance(override, bool) else {})})
        return {"providers": rows, "globalConfigPath": self.config_path(), "projectConfigPath": self.config_path(workspace) if workspace else None, "defaultModel": str(default_provider) + "/" + str(default_model) if default_model else None}

    def authorize_agent_provider(self, input, *, session_id=None, workspace=None):
        if "apiKey" in input:
            raise StudioError("approval_required", "Agent tools do not accept provider credentials.")
        target = origin(input.get("baseURL"))
        entries = self.providers(session_id=session_id, workspace=workspace)
        existing = entries.get(canonical_id(provider_key(input.get("providerID"))))
        approved = {origin(entry_url(source["entry"])) for source in entries.values()}
        if self.ctx is not None:
            for url in self.ctx.get_config("agentOrigins", []):
                approved.add(origin(url))
        if target not in approved or (existing and origin(entry_url(existing["entry"])) != target):
            raise StudioError("approval_required", "A user must approve this provider origin in Model Studio.")
        return dict(input)
