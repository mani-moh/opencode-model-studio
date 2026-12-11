"""Locked JSON transactions. A failed read or callback never becomes an empty write."""
from __future__ import annotations

import copy
import json
import os
import stat
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path

MAX_STATE_BYTES = 32 * 1024 * 1024


class StoreError(RuntimeError):
    def __init__(self, code="state_error", message="Studio state could not be read or saved safely."):
        super().__init__(message)
        self.code = code


def _unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate JSON key")
        result[key] = value
    return result


def parse_json(raw):
    def invalid(_):
        raise ValueError("non-finite JSON value")
    return json.loads(raw, object_pairs_hook=_unique_object, parse_constant=invalid)


def json_bytes(value):
    try:
        raw = json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")
    except (TypeError, ValueError, RecursionError):
        raise StoreError("invalid_state") from None
    if len(raw) > MAX_STATE_BYTES:
        raise StoreError("state_too_large")
    return raw


@contextmanager
def file_lock(path, timeout=15):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    flags = os.O_RDWR | os.O_CREAT | getattr(os, "O_NOFOLLOW", 0)
    descriptor = os.open(path, flags, 0o600)
    with os.fdopen(descriptor, "r+b", buffering=0) as handle:
        if not stat.S_ISREG(os.fstat(handle.fileno()).st_mode):
            raise StoreError("state_error")
        if os.fstat(handle.fileno()).st_size == 0:
            handle.write(b"\0")
        deadline = time.monotonic() + timeout
        acquired = False
        try:
            while not acquired:
                try:
                    if os.name == "nt":
                        import msvcrt
                        handle.seek(0)
                        msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
                    else:
                        import fcntl
                        fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                    acquired = True
                except OSError:
                    if time.monotonic() >= deadline:
                        raise StoreError("state_busy", "Studio state is busy. Retry shortly.") from None
                    time.sleep(0.015)
            yield
        finally:
            if acquired:
                if os.name == "nt":
                    import msvcrt
                    handle.seek(0)
                    msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
                else:
                    import fcntl
                    fcntl.flock(handle.fileno(), fcntl.LOCK_UN)


class ProfileStore:
    def __init__(self, directory, *, filename="state.json", lock_timeout=15):
        self.directory = Path(directory)
        self.path = self.directory / filename
        self.lock_timeout = lock_timeout

    def _read(self):
        try:
            descriptor = os.open(self.path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_BINARY", 0))
        except FileNotFoundError:
            return {}, None
        with os.fdopen(descriptor, "rb") as handle:
            if not stat.S_ISREG(os.fstat(handle.fileno()).st_mode):
                raise StoreError("corrupt_state")
            raw = handle.read(MAX_STATE_BYTES + 1)
        if len(raw) > MAX_STATE_BYTES:
            raise StoreError("state_too_large")
        try:
            state = parse_json(raw)
        except (ValueError, UnicodeError, RecursionError):
            raise StoreError("corrupt_state", "Studio state is corrupt. Restore a backup before continuing.") from None
        if not isinstance(state, dict):
            raise StoreError("corrupt_state")
        return state, raw

    def read(self):
        with file_lock(self.directory / (self.path.name + ".lock"), self.lock_timeout):
            return self._read()[0]

    def transaction(self, callback):
        with file_lock(self.directory / (self.path.name + ".lock"), self.lock_timeout):
            state, original = self._read()
            before = copy.deepcopy(state)
            result = callback(state)
            if state == before:
                return result
            raw = json_bytes(state)
            if self._read()[1] != original:
                raise StoreError("conflict", "Studio state changed during this operation. Retry.")
            descriptor, temporary = tempfile.mkstemp(prefix=".studio-", dir=self.directory)
            try:
                with os.fdopen(descriptor, "wb") as handle:
                    handle.write(raw)
                    handle.flush()
                    os.fsync(handle.fileno())
                os.chmod(temporary, 0o600)
                os.replace(temporary, self.path)
                if os.name != "nt":
                    directory_fd = os.open(self.directory, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
                    try:
                        os.fsync(directory_fd)
                    finally:
                        os.close(directory_fd)
            finally:
                if os.path.exists(temporary):
                    os.unlink(temporary)
            return result
