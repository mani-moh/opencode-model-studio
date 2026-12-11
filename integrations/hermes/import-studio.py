#!/usr/bin/env python3
"""One stdin import into the installed native Model Studio; no network listener.

Run using the target Hermes environment's Python and an explicit, existing
absolute profile home. Default/--dry-run validates and reports counts only.
"""
import argparse
import asyncio
from contextlib import redirect_stderr, redirect_stdout
import inspect
import json
import os
from pathlib import Path
import re
import sys

MAX_INPUT_BYTES = 32 * 1024 * 1024


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError()
        result[key] = value
    return result


def invalid_constant(_value):
    raise ValueError()


def read_bundle(*, remove_providers=False):
    raw = sys.stdin.buffer.read(MAX_INPUT_BYTES + 1)
    if len(raw) > MAX_INPUT_BYTES:
        raise ValueError()
    payload = json.loads(raw, object_pairs_hook=unique_object, parse_constant=invalid_constant)
    if remove_providers:
        if not isinstance(payload, dict) or set(payload) != {"removeProviders"}:
            raise ValueError()
        providers = payload["removeProviders"]
        if not isinstance(providers, list) or not 1 <= len(providers) <= 1000 or not all(
                isinstance(identity, str) and re.fullmatch(r"(?:custom:)?[A-Za-z0-9][A-Za-z0-9_-]{0,120}", identity) for identity in providers):
            raise ValueError()
        return providers
    if not isinstance(payload, dict) or set(payload) != {"bundle"}:
        raise ValueError()
    bundle = payload["bundle"]
    if not isinstance(bundle, dict) or bundle.get("schema") != "model-studio-migration-v1":
        raise ValueError()
    if not isinstance(bundle.get("source"), dict) or bundle["source"].get("host") != "opencode":
        raise ValueError()
    for key in ("providers", "state", "credentials"):
        if not isinstance(bundle.get(key), dict):
            raise ValueError()
    if not all(isinstance(value, dict) for value in bundle["providers"].values()):
        raise ValueError()
    if not all(isinstance(value, str) and value for value in bundle["credentials"].values()):
        raise ValueError()
    if not isinstance(bundle.get("favorites"), list) or not all(isinstance(item, str) for item in bundle["favorites"]):
        raise ValueError()
    if not isinstance(bundle.get("exportedAt"), str):
        raise ValueError()
    return bundle


def receipt(result):
    if not isinstance(result, dict) or result.get("ok") is not True:
        raise ValueError()
    safe = {"ok": True, **{key: result[key] for key in ("imported", "providers", "providerCount", "unchanged", "deleted")
                           if type(result.get(key)) in (bool, int) and (type(result[key]) is bool or result[key] >= 0)}}
    if isinstance(result.get("warnings"), list):
        safe.update(warningsCount=len(result["warnings"]), requiresReview=bool(result["warnings"]))
    return safe


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--apply", action="store_true")
    mode.add_argument("--dry-run", action="store_true")
    parser.add_argument("--plugin-dir", type=Path)
    parser.add_argument("--profile", type=Path, help="Absolute, existing target Hermes profile home")
    parser.add_argument("--remove-providers", action="store_true", help="Explicit guarded provider removal only")
    args = parser.parse_args(argv)
    sys.dont_write_bytecode = True
    try:
        bundle = read_bundle(remove_providers=args.remove_providers)
        if not args.apply:
            print(json.dumps({"ok": True, "dryRun": True, "providers": len(bundle) if args.remove_providers else len(bundle["providers"]),
                              "stateKeys": 0 if args.remove_providers else len(bundle["state"])}))
            return 0
        if args.plugin_dir is None or args.profile is None or not args.plugin_dir.is_absolute() or not args.profile.is_absolute():
            raise ValueError()
        plugin = args.plugin_dir.resolve(strict=True)
        profile = args.profile.resolve(strict=True)
        if not profile.is_dir() or not (plugin / "studio/service.py").is_file():
            raise ValueError()
        os.environ["HERMES_HOME"] = str(profile)
        sys.path.insert(0, str(plugin))
        # Imported code and failures cannot place credential-bearing diagnostics on either SSH stream.
        with open(os.devnull, "w", encoding="utf-8") as quiet, redirect_stdout(quiet), redirect_stderr(quiet):
            from studio.service import StudioService
            service = StudioService()
            try:
                if args.remove_providers:
                    deleted = 0
                    for identity in bundle:
                        result = service.call("providerRemove", {"providerID": identity, "scope": "global"})
                        if inspect.isawaitable(result):
                            result = asyncio.run(result)
                        if not isinstance(result, dict) or result.get("ok") is not True:
                            break
                        deleted += 1
                    safe = {"ok": deleted == len(bundle), "deleted": deleted, "requiresReview": deleted != len(bundle)}
                else:
                    result = service.call("migrationImport", {"bundle": bundle})
                    if inspect.isawaitable(result):
                        result = asyncio.run(result)
                    safe = receipt(result)
            finally:
                if callable(getattr(service, "close", None)):
                    service.close()
        print(json.dumps(safe, separators=(",", ":")))
        return 0 if safe["ok"] else 1
    except (Exception, SystemExit):
        print('{"ok":false,"code":"migration_failed"}', file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
