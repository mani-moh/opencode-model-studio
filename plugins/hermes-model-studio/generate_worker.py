"""Private stdin entry point, launched by StudioService with the host Python runtime."""
import contextlib
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from studio.storage import MAX_STATE_BYTES, parse_json

try:
    raw = sys.stdin.buffer.read(MAX_STATE_BYTES + 1)
    if len(raw) > MAX_STATE_BYTES:
        raise ValueError()
    job = parse_json(raw)
    sys.path.insert(0, job["hermesRoot"])
    with contextlib.redirect_stdout(sys.stderr):
        from studio.generation import generate_job
        result = generate_job(job)
except BaseException:
    result = {"ok": False, "error": {"detail": "Provider request failed. Check the provider settings and retry."}}
sys.stdout.write(json.dumps(result, allow_nan=False))
