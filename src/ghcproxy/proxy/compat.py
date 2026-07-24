"""Narrow protocol compatibility helpers for Claude Code clients."""
from __future__ import annotations

import json
import re
from collections.abc import AsyncIterator

_CANONICAL_CLAUDE_MODELS = frozenset({
    "claude-haiku-4.5",
    "claude-sonnet-4",
    "claude-sonnet-4.5",
    "claude-sonnet-4.6",
    "claude-sonnet-5",
    "claude-opus-4.5",
    "claude-opus-4.6",
    "claude-opus-4.6-1m",
    "claude-opus-4.7",
    "claude-opus-4.7-1m-internal",
    "claude-opus-4.7-high",
    "claude-opus-4.7-xhigh",
    "claude-opus-4.8",
})
_CLAUDE_MODEL_ALIASES = {
    model.replace(".", "-"): model
    for model in _CANONICAL_CLAUDE_MODELS
    if "." in model
}

_INTERLEAVED_THINKING_BETA = "interleaved-thinking-2025-05-14"
_CONTEXT_MANAGEMENT_BETA = "context-management-2025-06-27"
_ADVANCED_TOOL_USE_BETA = "advanced-tool-use-2025-11-20"
_TOKEN_COUNTING_BETA = "token-counting-2024-11-01"
_CONTEXT_1M_BETA = "context-1m-2025-08-07"
_ALLOWED_ANTHROPIC_BETAS = frozenset({
    _INTERLEAVED_THINKING_BETA,
    _CONTEXT_MANAGEMENT_BETA,
    _ADVANCED_TOOL_USE_BETA,
    _TOKEN_COUNTING_BETA,
    _CONTEXT_1M_BETA,
})


def normalize_anthropic_model_id(model: str) -> str:
    """Map only known Claude Code aliases to Copilot's canonical model IDs."""
    candidate = re.sub(r"-\d{8}$", "", model)
    if candidate in _CANONICAL_CLAUDE_MODELS:
        return candidate
    return _CLAUDE_MODEL_ALIASES.get(candidate, model)


def prepare_anthropic_request(
    body: bytes,
    headers: dict[str, str],
    *,
    token_counting: bool = False,
) -> tuple[bytes, dict[str, str]]:
    """Apply non-semantic Messages compatibility fixes."""
    try:
        payload = json.loads(body)
    except (TypeError, ValueError):
        payload = None

    changed = False
    if isinstance(payload, dict):
        model = payload.get("model")
        if isinstance(model, str):
            normalized = normalize_anthropic_model_id(model)
            if normalized != model:
                payload["model"] = normalized
                changed = True
        changed = _strip_cache_control_scope(payload) or changed

    prepared_body = (
        json.dumps(payload, separators=(",", ":")).encode()
        if changed
        else body
    )
    prepared_headers = _replace_anthropic_beta(
        headers, payload if isinstance(payload, dict) else {}, token_counting)
    return prepared_body, prepared_headers


def _strip_cache_control_scope(value: object) -> bool:
    changed = False
    if isinstance(value, list):
        for item in value:
            changed = _strip_cache_control_scope(item) or changed
        return changed
    if not isinstance(value, dict):
        return False

    cache_control = value.get("cache_control")
    if isinstance(cache_control, dict) and "scope" in cache_control:
        del cache_control["scope"]
        changed = True
    for child in value.values():
        changed = _strip_cache_control_scope(child) or changed
    return changed


def _replace_anthropic_beta(
    headers: dict[str, str],
    payload: dict,
    token_counting: bool,
) -> dict[str, str]:
    betas: set[str] = set()
    for key, value in headers.items():
        if key.lower() == "anthropic-beta":
            _add_beta_values(betas, value)
    _add_beta_values(betas, payload.get("anthropic_beta"))

    if "context_management" in payload:
        betas.add(_CONTEXT_MANAGEMENT_BETA)
    if _contains_advanced_tool_use(payload.get("tools")):
        betas.add(_ADVANCED_TOOL_USE_BETA)
    if token_counting:
        betas.add(_TOKEN_COUNTING_BETA)

    filtered = sorted(beta for beta in betas if beta in _ALLOWED_ANTHROPIC_BETAS)
    prepared = {
        key: value for key, value in headers.items()
        if key.lower() != "anthropic-beta"
    }
    if filtered:
        prepared["anthropic-beta"] = ",".join(filtered)
    return prepared


def _add_beta_values(target: set[str], value: object) -> None:
    if isinstance(value, str):
        target.update(part.strip() for part in value.split(",") if part.strip())
    elif isinstance(value, list):
        for item in value:
            _add_beta_values(target, item)


def _contains_advanced_tool_use(tools: object) -> bool:
    if not isinstance(tools, list):
        return False
    for tool in tools:
        if not isinstance(tool, dict):
            continue
        tool_type = tool.get("type")
        if ((isinstance(tool_type, str)
             and tool_type.startswith("tool_search_tool_"))
                or tool.get("defer_loading") is True):
            return True
    return False


async def filter_anthropic_sse(
    chunks: AsyncIterator[bytes],
) -> AsyncIterator[bytes]:
    """Remove only OpenAI-style terminal ``[DONE]`` frames from Anthropic SSE."""
    buffer = b""
    async for chunk in chunks:
        buffer += chunk
        while True:
            boundary = _find_sse_boundary(buffer)
            if boundary is None:
                break
            end, separator_length = boundary
            frame = buffer[:end]
            framed = buffer[:end + separator_length]
            buffer = buffer[end + separator_length:]
            if not _is_openai_done_frame(frame):
                yield framed
    if buffer and not _is_openai_done_frame(buffer):
        yield buffer


def _find_sse_boundary(buffer: bytes) -> tuple[int, int] | None:
    match = re.search(br"\r\n\r\n|\n\n|\r\r", buffer)
    if match is None:
        return None
    return match.start(), match.end() - match.start()


def _is_openai_done_frame(frame: bytes) -> bool:
    event: bytes | None = None
    data: list[bytes] = []
    for line in re.split(br"\r\n|\n|\r", frame):
        if line.startswith(b"event:"):
            event = line[len(b"event:"):].strip()
        elif line.startswith(b"data:"):
            data.append(line[len(b"data:"):].strip())
    return event in (None, b"", b"message") and b"\n".join(data).strip() == b"[DONE]"
