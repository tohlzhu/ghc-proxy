"""Dynamic per-request header derivation for the GHC model API.

Two values must be derived from the request body rather than hardcoded, to
match real editor clients and avoid being flagged / overbilled:

* ``X-Initiator`` — derived from the latest actionable turn: tool output,
  assistant continuation, and Claude Code compaction are ``agent``; a new
  human message is ``user``. The Copilot backend uses this to separate
  human-typed messages from agent loop follow-ups.
* ``Copilot-Vision-Request: true`` — when any message carries image content
  (OpenAI ``image_url`` parts or Anthropic ``image`` blocks).

Both parse defensively: a non-JSON or unexpected body yields the safe default
(``user`` / no vision) rather than raising.
"""
from __future__ import annotations

import json
from typing import Any

_AGENT_ROLES = {"assistant", "tool"}
_AGENT_RESPONSE_TYPES = {"function_call", "function_call_output"}


def _load_message_items(body: bytes) -> list[dict]:
    try:
        obj = json.loads(body)
    except (ValueError, TypeError):
        return []
    if not isinstance(obj, dict):
        return []
    items: list[dict] = []
    msgs = obj.get("messages")
    if isinstance(msgs, list):
        items.extend(msg for msg in msgs if isinstance(msg, dict))
    response_input = obj.get("input")
    if isinstance(response_input, list):
        items.extend(item for item in response_input if isinstance(item, dict))
    return items


def derive_initiator(body: bytes) -> str:
    """Derive attribution from the latest actionable turn."""
    try:
        payload = json.loads(body)
    except (ValueError, TypeError):
        payload = {}
    if isinstance(payload, dict) and _is_compaction(payload):
        return "agent"

    items = _load_message_items(body)
    if not items:
        return "user"
    latest = items[-1]
    if (latest.get("role") in _AGENT_ROLES
            or latest.get("type") in _AGENT_RESPONSE_TYPES):
        return "agent"
    content = latest.get("content")
    blocks = content if isinstance(content, list) else [content]
    if any(isinstance(block, dict) and block.get("type") == "tool_result"
           for block in blocks):
        return "agent"
    return "user"


def _is_compaction(payload: dict) -> bool:
    system_text = _collect_text(payload.get("system")).lstrip()
    messages = payload.get("messages")
    latest_user_text = ""
    if isinstance(messages, list):
        for message in reversed(messages):
            if isinstance(message, dict) and message.get("role") == "user":
                latest_user_text = _collect_text(message.get("content")).lstrip()
                break
    return (system_text.startswith("<compact-summary>")
            or latest_user_text.startswith("<compact-summary>"))


def _collect_text(value: Any) -> str:
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        return "\n".join(filter(None, (_collect_text(item) for item in value)))
    if isinstance(value, dict):
        text = value.get("text")
        return text if isinstance(text, str) else ""
    return ""


def _content_has_image(content: Any) -> bool:
    parts = content if isinstance(content, list) else [content]
    for part in parts:
        if not isinstance(part, dict):
            continue
        ptype = part.get("type")
        # OpenAI: {"type":"image_url", ...}; Anthropic: {"type":"image", ...}
        if ptype in ("image_url", "image", "input_image"):
            return True
    return False


def has_vision_content(body: bytes) -> bool:
    """True if any message carries image content (OpenAI or Anthropic shape)."""
    for msg in _load_message_items(body):
        if _content_has_image(msg) or _content_has_image(msg.get("content")):
            return True
    return False
