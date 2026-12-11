"""Validate the shipped Studio contract before Python performs host side effects."""
import math

from .errors import StudioError
from .storage import json_bytes

_OBJECT = {"type": "object", "properties": {}, "additionalProperties": False}
_STRING = {"type": "string", "minLength": 1, "maxLength": 2048}
_MODEL = {"type": "object", "properties": {"providerID": _STRING, "id": _STRING, "variant": {"type": "string", "enum": ["none", "minimal", "low", "medium", "high", "xhigh", "max"]}}, "required": ["providerID", "id"], "additionalProperties": False}
VERIFICATION_BINDING = {"type": "object", "properties": {"model": _MODEL, "route": {"type": "string", "minLength": 64, "maxLength": 64}}, "required": ["model", "route"], "additionalProperties": False}
NATIVE_SCHEMAS = {
    "preferencesGet": _OBJECT,
    "preferencesUpdate": {"type": "object", "properties": {"favorites": {"type": "array", "items": _STRING, "maxItems": 2000}}, "required": ["favorites"], "additionalProperties": False},
    "verificationBegin": {"type": "object", "properties": {"model": _MODEL}, "required": ["model"], "additionalProperties": False},
    "sessionModel": _OBJECT,
    "migrationExport": _OBJECT,
    "migrationImport": {"type": "object", "properties": {"bundle": {"type": "object"}, "dryRun": {"type": "boolean"}}, "required": ["bundle"], "additionalProperties": False},
}


def validate(value, schema, depth=0):
    def invalid():
        raise StudioError("invalid", "Invalid Model Studio request.")
    if depth > 24:
        invalid()
    kind = schema.get("type")
    if kind == "object":
        if not isinstance(value, dict):
            invalid()
        if any(name not in value for name in schema.get("required", [])):
            invalid()
        for name, child in value.items():
            if not isinstance(name, str) or name in ("__proto__", "prototype", "constructor"):
                invalid()
            member = schema.get("properties", {}).get(name)
            if member is not None:
                validate(child, member, depth + 1)
            elif schema.get("additionalProperties") is False:
                invalid()
    elif kind == "array":
        if not isinstance(value, list) or len(value) > schema.get("maxItems", 20000):
            invalid()
        for item in value:
            validate(item, schema.get("items", {}), depth + 1)
    elif kind == "string":
        if not isinstance(value, str) or not schema.get("minLength", 0) <= len(value) <= schema.get("maxLength", 48000):
            invalid()
    elif kind == "number":
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
            invalid()
    elif kind == "boolean" and not isinstance(value, bool):
        invalid()
    if "enum" in schema and value not in schema["enum"]:
        invalid()


def validate_request(method, input, contract):
    schema = contract.get("methods", {}).get(method, {}).get("input") or NATIVE_SCHEMAS.get(method)
    if schema is None:
        raise StudioError("invalid", "Unknown Model Studio method.")
    json_bytes(input)
    validate(input, schema)
