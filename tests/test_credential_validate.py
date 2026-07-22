"""Tests for the credential validator used by the console's Create Account flow.

``validate_credential`` decides the status a freshly-added backend account
should be persisted with, by probing the supplied long-lived credential exactly
like the refresher's liveness check (resolve the model-API bearer through the
token service, then GET ``/models``). The HTTP call and token service are faked
here; we assert the verdict policy:

  * empty credential        -> quarantined, not valid (awaiting device flow)
  * valid credential (200)  -> idle, valid
  * rejected credential     -> quarantined, not valid (401/403 / auth-expired)
  * transient/5xx/network   -> quarantined, not valid (inconclusive, never idle)
"""
import pytest

from ghcproxy.common.config import UpstreamConfig
from ghcproxy.credential.token_service import (
    CopilotAuthExpired,
    CopilotTokenUnavailable,
)
from ghcproxy.credential.validate import validate_credential


class FakeHttp:
    def __init__(self, status=None, body=b"{}", raise_exc=None):
        self.status = status
        self.body = body
        self.raise_exc = raise_exc
        self.calls = []

    async def get(self, url, headers=None, timeout=None):
        self.calls.append((url, headers))
        if self.raise_exc:
            raise self.raise_exc

        class R:
            status_code = self.status
            content = self.body
        return R()


class FakeTokens:
    """Token service stub: returns a bearer, or raises a chosen exception."""

    def __init__(
        self, bearer="tokB", raise_expired=False, raise_transient=False,
        api_base=None,
    ):
        self.bearer = bearer
        self.raise_expired = raise_expired
        self.raise_transient = raise_transient
        self.api_base = api_base
        self.invalidated = []
        self.forgotten = []

    async def bearer_for(self, account):
        if self.raise_expired:
            raise CopilotAuthExpired("dead")
        if self.raise_transient:
            raise CopilotTokenUnavailable("5xx")
        return self.bearer

    def invalidate(self, account_id):
        self.invalidated.append(account_id)

    def forget(self, account_id):
        self.forgotten.append(account_id)

    def api_base_for(self, account):
        return self.api_base or account.api_base


CFG = UpstreamConfig()


async def _validate(oauth_token, http=None, tokens=None):
    return await validate_credential(
        login="octo-1", oauth_token=oauth_token,
        api_base="https://api.enterprise.githubcopilot.com",
        cfg=CFG, http=http or FakeHttp(status=200, body=b'{"data":[]}'),
        tokens=tokens)


async def test_empty_credential_is_quarantined_and_not_probed():
    http = FakeHttp(status=200, body=b'{"data":[]}')
    v = await _validate("", http=http)
    assert v.valid is False
    assert v.status == "quarantined"
    assert v.detail and "re-login" in v.detail.lower()
    # an empty credential must never hit the upstream
    assert http.calls == []


async def test_whitespace_only_credential_is_treated_as_empty():
    v = await _validate("   ")
    assert v.valid is False
    assert v.status == "quarantined"


async def test_valid_credential_is_idle():
    http = FakeHttp(status=200, body=b'{"data":[{"id":"gpt-5.5"}]}')
    v = await _validate("gho_valid", http=http, tokens=FakeTokens())
    assert v.valid is True
    assert v.status == "idle"
    assert v.detail is None
    assert http.calls and http.calls[0][0].endswith("/models")


async def test_valid_ghu_uses_and_returns_exchange_api_endpoint():
    http = FakeHttp(status=200, body=b'{"data":[]}')
    api_base = "https://api.business.githubcopilot.com"
    v = await _validate(
        "ghu_valid", http=http, tokens=FakeTokens(api_base=api_base))
    assert http.calls[0][0] == f"{api_base}/models"
    assert v.api_base == api_base


async def test_valid_credential_without_token_service_uses_token_directly():
    # No token service wired (e.g. gho_ direct mode): the durable token is the bearer.
    http = FakeHttp(status=200, body=b'{"data":[]}')
    v = await _validate("gho_valid", http=http, tokens=None)
    assert v.valid is True
    assert v.status == "idle"


async def test_invalid_credential_401_is_quarantined():
    http = FakeHttp(status=401, body=b'{"message":"Bad credentials"}')
    v = await _validate("gho_bad", http=http, tokens=FakeTokens())
    assert v.valid is False
    assert v.status == "quarantined"
    assert "401" in v.detail


async def test_token_exchange_auth_expired_is_quarantined_without_probe():
    http = FakeHttp(status=200, body=b'{"data":[]}')
    v = await _validate("ghu_dead", http=http, tokens=FakeTokens(raise_expired=True))
    assert v.valid is False
    assert v.status == "quarantined"
    assert http.calls == []  # never reached the model API


async def test_transient_token_error_is_inconclusive_quarantine():
    v = await _validate("ghu_x", tokens=FakeTokens(raise_transient=True))
    assert v.valid is False
    assert v.status == "quarantined"
    assert "inconclusive" in v.detail.lower()


async def test_network_error_is_inconclusive_quarantine():
    http = FakeHttp(raise_exc=ConnectionError("boom"))
    v = await _validate("gho_x", http=http, tokens=FakeTokens())
    assert v.valid is False
    assert v.status == "quarantined"
    assert "inconclusive" in v.detail.lower()


async def test_server_5xx_is_inconclusive_quarantine_not_idle():
    http = FakeHttp(status=503, body=b"upstream down")
    v = await _validate("gho_x", http=http, tokens=FakeTokens())
    assert v.valid is False
    assert v.status == "quarantined"


async def test_probe_cache_is_forgotten_after_validation():
    # Using a synthetic per-validation probe id must not pollute token cache/locks.
    tokens = FakeTokens()
    await _validate("gho_valid", tokens=tokens)
    assert tokens.forgotten, "validator should forget its synthetic probe id"
