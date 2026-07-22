"""Upstream credential helpers.

Builds the request headers the GHC model API expects and classifies upstream
responses that mean "this account's login is no longer valid" (so the router
can quarantine the account and re-route the user).

The bearer passed in is whatever the token service resolved: either a
short-lived Copilot token B (editor/``ghu_`` accounts, exchanged at
``copilot_internal/v2/token``) or the durable token used directly (CLI/``gho_``
accounts, which never call the exchange endpoint). Header *identity* is
independent of which.

The header set mirrors a real editor client (cross-checked against litellm's
``get_copilot_default_headers`` and the live Copilot CLI) to keep prompt-cache
hit-rate high and avoid anomaly flagging — see ghc-proxy-design.md §2.5.
"""
from __future__ import annotations

import uuid

from ghcproxy.common.config import UpstreamConfig

# Durable-login expiry signals seen in GHC upstream error bodies. Keep these
# specific: model-bearer expiry and malformed-request errors can also be 401/403
# but do not mean the account's OAuth credential is dead.
_LOGIN_EXPIRED_MARKERS = (
    b"login_required",
    b"bad credentials",
    b"bad creds",
    b"login expired",
)


def build_upstream_headers(
    cfg: UpstreamConfig, token: str, *, anthropic: bool,
    initiator: str = "user", vision: bool = False,
    request_id: str | None = None,
) -> dict[str, str]:
    """Return the headers to send upstream for a given bearer token.

    ``anthropic`` selects the Anthropic Messages dialect (adds
    ``anthropic-version``). ``initiator`` (``user``/``agent``) and ``vision``
    are derived per-request from the body (see ``headers.py``). ``request_id``
    defaults to a fresh UUID. Hop-by-hop headers (Host, Content-Length,
    Connection) are intentionally left for the HTTP client to set.
    """
    headers = {
        "Authorization": f"Bearer {token}",
        "Copilot-Integration-Id": cfg.integration_id,
        "Editor-Version": cfg.editor_version,
        "Editor-Plugin-Version": cfg.editor_plugin_version,
        "X-GitHub-Api-Version": cfg.api_version,
        "OpenAI-Intent": cfg.openai_intent,
        "X-Initiator": initiator,
        "X-Request-Id": request_id or str(uuid.uuid4()),
        "User-Agent": cfg.user_agent,
        "Content-Type": "application/json",
    }
    if vision:
        headers["Copilot-Vision-Request"] = "true"
    if anthropic:
        headers["anthropic-version"] = cfg.anthropic_version
    return headers


def is_login_expired(status: int, body: bytes) -> bool:
    """True iff the upstream response means the account login is dead.

    Only a 401/403 carrying a durable-login marker counts. In particular, an
    unqualified 401 or ``token_expired`` can describe an expired short-lived
    model bearer; the upstream client invalidates that bearer so it can be
    refreshed, and the account must not be quarantined.
    """
    if status not in (401, 403):
        return False
    low = body.lower()
    return any(marker in low for marker in _LOGIN_EXPIRED_MARKERS)
