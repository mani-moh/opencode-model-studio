"""Only fixed, classified messages cross the plugin's public boundary."""
import re


class StudioError(RuntimeError):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


ERROR_DETAILS = {
    "responses_api_required": "Endpoint requires /v1/responses instead of /v1/chat/completions. Check the provider protocol.",
    "reasoning_unsupported": "Provider rejected the reasoning settings. Choose a supported reasoning effort.",
    "instructions_required": "Endpoint requires system instructions; the instructions retry did not complete.",
    "stream_required": "Endpoint requires streaming responses. This generation route could not complete the request.",
    "tools_required": "Model requires tools. Use a model that supports plain text probes.",
    "billing_required": "Provider billing or quota is exhausted. Check the provider account.",
    "rate_limited": "Provider rate limit reached. Wait before retrying.",
    "timeout": "Provider request timed out or was cancelled. Retry when the provider is available.",
    "auth_failed": "Provider authentication failed. Check its local credentials.",
    "not_found": "Model not found on the provider. Refresh models and check the selection.",
    "server_error": "Upstream provider server error. Retry later.",
    "unsupported_parameter": "Unsupported parameter in the generation request. Check the provider's supported settings.",
}
_HINTS = (
    ("responses_api_required", r"/v1/responses|responses api|does not support.*chat/completions|不支持.*chat/completions"),
    ("reasoning_unsupported", r"reasoning.*mandatory|cannot be disabled|unsupported.*effort|reasoning_effort|reasoningEffort|invalid.*reasoning"),
    ("instructions_required", r"instructions.*(required|missing|empty)|missing.*instructions"),
    ("stream_required", r"stream.*must be.*true|streaming.*(required|only)|only.*stream"),
    ("tools_required", r"requires.*tools|non-empty 'tools'|tool choice"),
    ("billing_required", r"insufficient.*(balance|credit|fund|quota)|payment required|billing|余额不足"),
    ("rate_limited", r"rate[- ]?limit|too many requests|quota"),
    ("timeout", r"timeout|timed out|abort|cancel"),
    ("auth_failed", r"unauthoriz|invalid.*key|authentication|forbidden"),
    ("not_found", r"not found|does not exist|unknown model"),
    ("unsupported_parameter", r"unsupported.*parameter|unknown.*parameter|unrecognized.*parameter|parameter.*not supported"),
    ("server_error", r"bad gateway|service unavailable|overloaded"),
)


def generation_failure(error):
    private = " ".join(str(value)[:8192] for value in (
        error, getattr(error, "body", ""), getattr(error, "response_body", ""), getattr(error, "cause", "")
    ))
    hint = next((name for name, pattern in _HINTS if re.search(pattern, private, re.I)), None)
    status = getattr(error, "status_code", None) or getattr(error, "status", None)
    failure = {}
    if isinstance(status, int) and not isinstance(status, bool) and 100 <= status <= 599:
        failure["status"] = status
        if hint is None:
            hint = {401: "auth_failed", 403: "auth_failed", 404: "not_found", 408: "timeout", 429: "rate_limited"}.get(status)
            if status >= 500:
                hint = "server_error"
    if isinstance(error, TimeoutError):
        hint = "timeout"
    if hint:
        failure["hint"] = hint
    failure["detail"] = ERROR_DETAILS.get(hint, "Provider request failed. Check the provider settings and retry.")
    return {"ok": False, "error": failure}
