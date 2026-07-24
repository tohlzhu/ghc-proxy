import json

from ghcproxy.proxy.compat import (
    filter_anthropic_sse,
    normalize_anthropic_model_id,
    prepare_anthropic_request,
)


def test_normalizes_only_known_claude_model_aliases():
    assert normalize_anthropic_model_id(
        "claude-opus-4-8-20260415") == "claude-opus-4.8"
    assert normalize_anthropic_model_id(
        "claude-sonnet-4-6") == "claude-sonnet-4.6"
    assert normalize_anthropic_model_id(
        "claude-unknown-9-9-20260101") == "claude-unknown-9-9-20260101"


def test_prepares_body_without_semantic_history_rewrites():
    body = json.dumps({
        "model": "claude-opus-4-8-20260415",
        "system": [{
            "type": "text",
            "text": "Keep this exact text",
            "cache_control": {"type": "ephemeral", "scope": "request"},
        }],
        "messages": [{"role": "assistant", "content": "unchanged"}],
    }).encode()
    prepared, _ = prepare_anthropic_request(body, {})
    payload = json.loads(prepared)
    assert payload["model"] == "claude-opus-4.8"
    assert payload["system"][0]["cache_control"] == {"type": "ephemeral"}
    assert payload["messages"] == [{"role": "assistant", "content": "unchanged"}]


def test_filters_beta_extensions_and_derives_supported_betas():
    body = json.dumps({
        "model": "claude-opus-4.8",
        "context_management": {"edits": []},
        "tools": [{"name": "lookup", "defer_loading": True}],
    }).encode()
    _, headers = prepare_anthropic_request(
        body,
        {"Anthropic-Beta": (
            "claude-code-20250219,interleaved-thinking-2025-05-14,"
            "structured-outputs-2025-11-13")},
        token_counting=True,
    )
    assert set(headers["anthropic-beta"].split(",")) == {
        "advanced-tool-use-2025-11-20",
        "context-management-2025-06-27",
        "interleaved-thinking-2025-05-14",
        "token-counting-2024-11-01",
    }


async def test_anthropic_sse_filter_handles_split_crlf_done_frame():
    async def chunks():
        yield b"event: message_start\r\ndata: {\"type\":\"message_"
        yield b"start\"}\r\n\r\ndata: [DO"
        yield b"NE]\r\n\r\nevent: message_stop\r\ndata: {\"type\":\"message_stop\"}\r\n\r\n"

    output = b"".join([chunk async for chunk in filter_anthropic_sse(chunks())])
    assert b"message_start" in output
    assert b"message_stop" in output
    assert b"[DONE]" not in output


async def test_anthropic_sse_filter_preserves_done_for_unknown_named_event():
    async def chunks():
        yield b"event: extension\ndata: [DONE]\n\n"

    output = b"".join([chunk async for chunk in filter_anthropic_sse(chunks())])
    assert output == b"event: extension\ndata: [DONE]\n\n"
