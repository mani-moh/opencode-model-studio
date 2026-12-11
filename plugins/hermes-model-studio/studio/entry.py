"""Transport validation and profile-local service instances."""
import threading

from .service import StudioService

_instances = {}
_lock = threading.Lock()


def get_service():
    from .host import HermesHost
    home = str(HermesHost().home())
    with _lock:
        service = _instances.get(home)
        if service is None or service._closed:
            service = _instances[home] = StudioService()
        return service


def bind_service(service):
    home = str(service.host.home())
    with _lock:
        _instances[home] = service


def call_params(service, params, *, session_id=None, authorized=False):
    allowed = {"method", "input", "session_id", "request_id", "workspace", "verification"} | ({"profile"} if authorized else set())
    if not isinstance(params, dict) or set(params) - allowed or not isinstance(params.get("method"), str) or not isinstance(params.get("input", {}), dict):
        return {"ok": False, "code": "invalid", "message": "Invalid Model Studio request."}
    requested = params.get("session_id")
    if requested is not None and (not isinstance(requested, str) or not requested or len(requested) > 256):
        return {"ok": False, "code": "invalid", "message": "Invalid Hermes session."}
    if authorized and requested is not None and requested != session_id:
        return {"ok": False, "code": "stale_session", "message": "The authorized Hermes session changed. Reopen Model Studio."}
    return service.call(params["method"], params.get("input", {}), session_id if authorized else requested, request_id=params.get("request_id"), workspace=params.get("workspace"), verification=params.get("verification"))


def cancel_params(service, params, *, session_id=None, authorized=False):
    if not isinstance(params, dict) or set(params) - ({"request_id", "session_id", "profile"} if authorized else {"request_id", "session_id"}):
        return {"ok": False, "cancelled": False}
    requested = params.get("session_id")
    if authorized and requested is not None and requested != session_id:
        return {"ok": False, "cancelled": False}
    return service.cancel(params.get("request_id"), session_id=session_id if authorized else requested)
