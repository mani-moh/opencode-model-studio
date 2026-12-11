"""Cancellation across the gateway and dashboard's separate plugin processes."""
import hashlib
import threading
import time

from .errors import StudioError
from .storage import ProfileStore, file_lock


def _session(value):
    return hashlib.sha256((value or "").encode()).hexdigest()


def _store(directory, request_id):
    filename = hashlib.sha256(request_id.encode()).hexdigest() + ".json"
    return ProfileStore(directory / "requests", filename=filename, lock_timeout=2)


def cancel_request(directory, request_id, session_id=None):
    def cancel(state):
        if not state.get("active") or (session_id is not None and state.get("session") != _session(session_id)):
            return False
        state["cancelled"] = True
        return True
    return _store(directory, request_id).transaction(cancel)


class RequestToken(threading.Event):
    def __init__(self, directory, request_id, session_id=None):
        super().__init__()
        self.store = _store(directory, request_id)
        def start(state):
            if state.get("active") and time.time() - state.get("startedAt", time.time()) < 300:
                raise StudioError("conflict", "This Model Studio request is already running.")
            state.update({"active": True, "cancelled": False, "startedAt": time.time(), "session": _session(session_id)})
        self.store.transaction(start)

    def is_set(self):
        if super().is_set():
            return True
        return self.store.read().get("cancelled", False)

    def set(self):
        super().set()
        self.store.transaction(lambda state: state.update({"cancelled": True}) if state.get("active") else None)

    def wait(self, timeout=None):
        deadline = float("inf") if timeout is None else time.monotonic() + timeout
        while not self.is_set():
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return False
            super().wait(min(remaining, 0.05))
        return True

    def finish(self):
        with file_lock(self.store.directory / (self.store.path.name + ".lock"), timeout=2):
            self.store.path.unlink(missing_ok=True)
