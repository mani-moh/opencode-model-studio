"""Model Studio's native Hermes tools, RPC methods and runtime compatibility hooks."""
from pathlib import Path
import json
import os
import sys

_ROOT = str(Path(__file__).resolve().parent)
if _ROOT not in sys.path:
    sys.path.insert(0, _ROOT)

from studio.service import StudioService
from studio.routing import install_routing
from studio.entry import bind_service, call_params, cancel_params


def register(ctx):
    if os.environ.get("HERMES_PLUGIN_HOST_PROCESS") == "1":
        raise RuntimeError("Model Studio chat routing requires plugins.isolation: in_process; separate plugin hosts cannot modify the gateway resolver.")
    service = StudioService(ctx)
    dispose_routing = install_routing(ctx, host=service.host)
    # The dashboard and native RPC use the same instance when hosted in one process.
    bind_service(service)
    ctx.on_unload(dispose_routing)
    ctx.on_unload(service.close)
    ctx.register_skill("opencode-local", Path(_ROOT) / "skills" / "opencode-local" / "SKILL.md")

    def call(params, *, session_id=None, **kwargs):
        return call_params(service, params, session_id=session_id, authorized=True)

    def cancel(params, *, session_id=None, **kwargs):
        return cancel_params(service, params, session_id=session_id, authorized=True)

    ctx.register_rpc("call", call)
    ctx.register_rpc("cancel", cancel)

    refresh_schema = {"type": "object", "properties": {"providerID": {"type": "string", "maxLength": 128}}, "additionalProperties": False}
    add_schema = {"type": "object", "properties": {"providerID": {"type": "string", "maxLength": 128}, "baseURL": {"type": "string", "maxLength": 2048}, "name": {"type": "string", "maxLength": 256}, "overwrite": {"type": "boolean"}}, "required": ["providerID", "baseURL"], "additionalProperties": False}

    def refresh(input, **kwargs):
        result = service.call("providerRefresh", input)
        return json.dumps(result, ensure_ascii=False)

    def add(input, **kwargs):
        from studio.errors import StudioError
        from studio.validation import validate
        try:
            validate(input, add_schema)
            approved = service.host.authorize_agent_provider(input)
            result = service.call("providerSave", approved)
        except StudioError as error:
            result = {"ok": False, "code": error.code, "message": str(error)}
        except Exception:
            result = {"ok": False, "code": "operation_failed", "message": "Provider could not be saved. Use Model Studio to review the endpoint."}
        return json.dumps(result, ensure_ascii=False)

    for name, schema, handler, description in (
        ("refresh-models", refresh_schema, refresh, "Refresh configured dynamic providers. Failed discovery retains their previous models."),
        ("add-provider", add_schema, add, "Add an OpenAI-compatible provider only on an already approved origin. Does not accept API keys; use Model Studio for new origins or credential changes."),
    ):
        ctx.register_tool(name=name, toolset="model-studio", schema={"name": name, "description": description, "parameters": schema}, handler=handler, description=description)

    def refresh_command(raw_args="", **kwargs):
        identity = raw_args.strip()
        return refresh({"providerID": identity} if identity else {})
    ctx.register_command("refresh-models", refresh_command, description="Refresh dynamic provider models", args_hint="[provider ID]")
    ctx.register_command("reload-models", refresh_command, description="Refresh dynamic provider models", args_hint="[provider ID]")
