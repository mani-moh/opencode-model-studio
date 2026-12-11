"""Bounded one-job processes; private input travels exclusively over stdin."""
from __future__ import annotations

import os
import shutil
import signal
import subprocess
import threading
import time
from pathlib import Path

from .errors import StudioError
from .storage import MAX_STATE_BYTES, json_bytes, parse_json


def process_env():
    allowed = {"PATH", "PATHEXT", "SYSTEMROOT", "WINDIR", "COMSPEC", "TEMP", "TMP", "TMPDIR", "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "LANG", "LC_ALL", "SSL_CERT_FILE", "SSL_CERT_DIR"}
    return {key: value for key, value in os.environ.items() if key.upper() in allowed}


def _stop(process):
    if process.poll() is not None:
        return
    try:
        if os.name == "nt":
            subprocess.run(["taskkill", "/PID", str(process.pid), "/T", "/F"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=3, check=False)
        else:
            os.killpg(process.pid, signal.SIGKILL)
    except (OSError, subprocess.TimeoutExpired):
        process.kill()


def run_json_process(argv, job, *, timeout=60, cancel=None, max_output=MAX_STATE_BYTES, env=None, cwd=None):
    if cancel is not None and cancel.is_set():
        raise StudioError("cancelled", "Model Studio operation cancelled.")
    payload = json_bytes(job) + b"\n"
    options = {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP} if os.name == "nt" else {"start_new_session": True}
    try:
        process = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=process_env() if env is None else env, cwd=cwd, **options)
    except OSError:
        raise StudioError("runtime_unavailable", "Model Studio could not start its local runtime. Check the configured executable.") from None
    chunks = []
    overflow = threading.Event()
    write_failed = threading.Event()

    def write():
        try:
            process.stdin.write(payload)
            process.stdin.close()
        except (OSError, ValueError):
            write_failed.set()

    def read():
        size = 0
        try:
            while True:
                chunk = process.stdout.read(65536)
                if not chunk:
                    return
                size += len(chunk)
                if size > max_output:
                    overflow.set()
                    return
                chunks.append(chunk)
        except (OSError, ValueError):
            overflow.set()

    writer = threading.Thread(target=write, daemon=True)
    reader = threading.Thread(target=read, daemon=True)
    deadline = time.monotonic() + timeout
    writer.start()
    reader.start()
    try:
        while process.poll() is None:
            if cancel is not None and cancel.is_set():
                raise StudioError("cancelled", "Model Studio operation cancelled.")
            if time.monotonic() >= deadline:
                raise StudioError("timeout", "Model Studio operation timed out.")
            if overflow.is_set():
                raise StudioError("invalid_output", "Model Studio runtime exceeded the output limit.")
            time.sleep(0.02)
        reader.join(timeout=1)
        writer.join(timeout=1)
        if reader.is_alive() or writer.is_alive() or overflow.is_set() or write_failed.is_set():
            raise StudioError("invalid_output", "Model Studio runtime returned an invalid response.")
        if cancel is not None and cancel.is_set():
            raise StudioError("cancelled", "Model Studio operation cancelled.")
        try:
            value = parse_json(b"".join(chunks))
        except (ValueError, UnicodeError, RecursionError):
            raise StudioError("invalid_output", "Model Studio runtime returned an invalid response.") from None
        if not isinstance(value, dict):
            raise StudioError("invalid_output", "Model Studio runtime returned an invalid response.")
        if process.returncode and "error" not in value:
            raise StudioError("operation_failed", "Model Studio runtime could not complete the request.")
        return value
    finally:
        _stop(process)
        try:
            process.wait(timeout=4)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=2)
        writer.join(timeout=1)
        reader.join(timeout=1)
        process.stdout.close()
        if not process.stdin.closed:
            process.stdin.close()


def node_executable(ctx=None):
    configured = ctx.get_config("node", "") if ctx is not None else ""
    configured = configured or os.environ.get("HERMES_MODEL_STUDIO_NODE", "")
    candidates = [configured] if configured else [shutil.which("node")]
    if not configured:
        candidates += sorted((Path.home() / ".nvm" / "versions" / "node").glob("*/bin/node"), reverse=True)
    for candidate in candidates:
        if not candidate:
            continue
        resolved = shutil.which(str(candidate)) or str(Path(candidate).expanduser())
        if not Path(resolved).is_file():
            continue
        try:
            version = subprocess.run([resolved, "--version"], env=process_env(), stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=5, check=True).stdout.decode("ascii").strip()
            if version.startswith("v") and int(version[1:].split(".")[0]) >= 20:
                return resolved
        except (OSError, ValueError, UnicodeError, subprocess.SubprocessError):
            pass
    raise StudioError("node_required", "Model Studio requires Node.js 20 or newer. Set HERMES_MODEL_STUDIO_NODE or the plugin node setting to its executable.")


class NodeCore:
    def __init__(self, ctx=None, *, executable=None, directory=None):
        self.ctx = ctx
        self.executable = executable
        self.directory = Path(directory) if directory else Path(__file__).resolve().parents[1] / "dist"

    def contract(self):
        try:
            contract = parse_json((self.directory / "contract.json").read_bytes())
            if not isinstance(contract, dict):
                raise ValueError()
            return contract
        except (OSError, ValueError):
            raise StudioError("runtime_unavailable", "Model Studio contract is missing or invalid. Reinstall the complete plugin package.") from None

    def run(self, job, *, cancel=None):
        node = self.executable or node_executable(self.ctx)
        entry = self.directory / "core.mjs"
        if not entry.is_file():
            raise StudioError("runtime_unavailable", "Model Studio core is missing. Reinstall the complete plugin package.")
        output = run_json_process([node, str(entry)], job, timeout=105 if job["method"] in ("discover", "providerTest") else 60, cancel=cancel)
        if "error" in output:
            code = output["error"].get("code") if isinstance(output["error"], dict) else None
            raise StudioError("invalid" if code == "invalid_input" else "operation_failed", "Model Studio could not complete the request.")
        if "result" not in output or not isinstance(output.get("state"), dict):
            raise StudioError("invalid_output", "Model Studio core returned an invalid response.")
        return output
