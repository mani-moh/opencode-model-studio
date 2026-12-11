"""Mounted by Hermes at /api/plugins/model-studio under its existing auth/profile gate."""
import json
import sys
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request

_ROOT = str(Path(__file__).resolve().parents[1])
if _ROOT not in sys.path:
    sys.path.insert(0, _ROOT)
from studio.entry import call_params, cancel_params, get_service
from studio.storage import MAX_STATE_BYTES, parse_json

router = APIRouter()


async def _body(request):
    chunks, size = [], 0
    async for chunk in request.stream():
        size += len(chunk)
        if size > MAX_STATE_BYTES:
            raise HTTPException(413, detail="Model Studio request exceeds the size limit.")
        chunks.append(chunk)
    try:
        value = parse_json(b"".join(chunks))
    except (ValueError, UnicodeError, RecursionError):
        raise HTTPException(400, detail="Invalid Model Studio request.") from None
    if not isinstance(value, dict):
        raise HTTPException(400, detail="Invalid Model Studio request.")
    return value


@router.post("/rpc")
async def rpc(request: Request):
    import asyncio
    body = await _body(request)
    if set(body) - {"method", "input", "session_id", "request_id", "workspace"}:
        raise HTTPException(400, detail="Invalid Model Studio request.")
    return await asyncio.to_thread(lambda: call_params(get_service(), body))


@router.post("/cancel")
async def cancel(request: Request):
    import asyncio
    body = await _body(request)
    return await asyncio.to_thread(lambda: cancel_params(get_service(), body))
