"""On-demand credential validation for the console's Create Account flow.

When an operator adds backend GHC accounts from the Admin Console, the server
probes each supplied long-lived credential *once* to decide the status the
account should be stored with — so the console can immediately show whether the
credential works or the account needs a device-flow Re-login.

The probe mirrors the refresher's liveness check (``refresher.validate_account``):
resolve the model-API bearer through the token service (which transparently
exchanges an editor ``ghu_`` token for a short-lived token B, or uses a CLI
``gho_`` token directly), then ``GET {api_base}/models``. The difference is that
this runs against an account that is not persisted yet, so it takes the raw
``(login, oauth_token, api_base)`` and a throwaway probe id, and never mutates
the database — the caller persists the returned verdict.

Verdict policy (kept deliberately conservative — only a clean 200 yields idle):

  * empty credential        -> quarantined (awaiting device-flow Re-login); not probed
  * 200 from /models        -> idle (credential is live and ready to be bound)
  * 401/403 (login expired) -> quarantined (credential rejected by upstream)
  * token exchange 401/403  -> quarantined (durable login dead at exchange)
  * 5xx / 429 / network /
    transient token error    -> quarantined (inconclusive; never optimistically idle)
"""
from __future__ import annotations

import uuid
from dataclasses import dataclass

from ghcproxy.common.config import UpstreamConfig
from ghcproxy.credential.client import build_upstream_headers, is_login_expired
from ghcproxy.credential.token_service import (
    CopilotAuthExpired,
    CopilotTokenUnavailable,
)


@dataclass
class CredentialVerdict:
    """Outcome of probing one credential.

    ``status`` is the account status to persist (``idle`` or ``quarantined``);
    ``valid`` is True only for a live credential; ``detail`` is the human-readable
    ``last_error`` to store (``None`` when valid).
    """

    valid: bool
    status: str
    detail: str | None = None
    api_base: str | None = None


@dataclass
class _ProbeAccount:
    """Minimal account shape the token service / header builder need."""

    id: str
    login: str
    oauth_token: str
    api_base: str


def _empty(detail: str) -> CredentialVerdict:
    return CredentialVerdict(valid=False, status="quarantined", detail=detail)


async def validate_credential(
    *, login: str, oauth_token: str | None, api_base: str,
    cfg: UpstreamConfig, http, tokens=None,
) -> CredentialVerdict:
    """Probe a long-lived credential and return the status to persist.

    ``http`` is an httpx-like async client (``get(url, headers, timeout)``).
    ``tokens`` is an optional ``CopilotTokenService``; when absent the durable
    token is used directly as the bearer (CLI/``gho_`` direct mode).
    """
    token = (oauth_token or "").strip()
    if not token:
        return _empty("credential not provided — Re-login via device flow to authorize")

    # A unique probe id per call: keys the token-service cache/lock, so two
    # concurrent validations of the same login never collide on shared state.
    probe = _ProbeAccount(id=f"probe:{login}:{uuid.uuid4()}", login=login,
                          oauth_token=token, api_base=api_base)

    # 1) Resolve the model-API bearer (exchange for token B, or use gho_ directly).
    #    last_error text is shown in the admin console and stored in the DB, so it
    #    is kept to fixed, sanitized strings — never raw exception text (which can
    #    carry URLs/transport detail).
    try:
        if tokens is None:
            bearer = token
            resolved_api_base = api_base
        else:
            bearer = await tokens.bearer_for(probe)
            resolver = getattr(tokens, "api_base_for", None)
            resolved_api_base = resolver(probe) if callable(resolver) else api_base
    except CopilotAuthExpired:
        return _empty("credential rejected at token exchange (401/403) — needs Re-login")
    except CopilotTokenUnavailable:
        return _empty("validation inconclusive (transient token exchange error) — retry or Re-login")
    finally:
        # Never let the one-shot probe pollute the per-account token cache/locks.
        if tokens is not None:
            forget = getattr(tokens, "forget", None)
            if callable(forget):
                forget(probe.id)
            else:
                tokens.invalidate(probe.id)

    # 2) Confirm the credential actually works against the model API.
    headers = build_upstream_headers(cfg, bearer, anthropic=False)
    url = f"{resolved_api_base.rstrip('/')}/models"
    try:
        resp = await http.get(url, headers=headers, timeout=20.0)
    except Exception:  # network/DNS/TLS/timeout: inconclusive, not a dead login
        return _empty("validation inconclusive (could not reach upstream) — retry or Re-login")

    if is_login_expired(resp.status_code, resp.content):
        return _empty(f"credential rejected by model API ({resp.status_code}) — needs Re-login")
    if resp.status_code != 200:
        return _empty(f"validation inconclusive (model API returned {resp.status_code}) — retry or Re-login")

    return CredentialVerdict(
        valid=True, status="idle", detail=None, api_base=resolved_api_base)
