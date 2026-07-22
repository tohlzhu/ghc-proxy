"""Tests for the two-tier Copilot token service.

GHC has two auth shapes decided by which OAuth client minted the credential:

* **Editor client** (``Iv1.*`` GitHub App → ``ghu_``): the durable token MUST be
  exchanged at ``GET api.github.com/copilot_internal/v2/token`` for a short-lived
  (~30 min) Copilot bearer (token B), refreshed before expiry.
* **CLI client** (``Ov23*`` OAuth App → ``gho_``): the durable token is used
  DIRECTLY as the model-API bearer without calling the exchange endpoint.

The service supports BOTH: it classifies known prefixes, preserves a 404
direct-bearer fallback for legacy unprefixed tokens, caches the result, and
refreshes token B before it expires. A 401, or a 403 explicitly identifying
login expiry, means the durable login is
dead and must propagate as ``CopilotAuthExpired`` (so the forwarder quarantines
and rebinds). Other 403 responses are transient and must not quarantine.
"""
import pytest

from ghcproxy.common.config import UpstreamConfig
from ghcproxy.credential.token_service import (
    CopilotAuthExpired,
    CopilotTokenService,
    CopilotTokenUnavailable,
)


class FakeResp:
    def __init__(self, status_code, json_body=None, content=b""):
        self.status_code = status_code
        self._json = json_body
        self.content = content

    def json(self):
        if self._json is None:
            raise ValueError("no json")
        return self._json


class FakeHttp:
    """Records GET calls; returns queued responses in order (or a fixed one).

    A queued item may be an Exception instance, which is raised (simulating a
    network failure).
    """

    def __init__(self, responses):
        self._responses = list(responses)
        self.calls = []

    async def get(self, url, headers=None, timeout=None):
        self.calls.append({"url": url, "headers": headers})
        item = self._responses[0] if len(self._responses) == 1 else self._responses.pop(0)
        if isinstance(item, Exception):
            raise item
        return item


class Clock:
    def __init__(self, t=1000.0):
        self.t = t

    def __call__(self):
        return self.t


class Acct:
    def __init__(
        self, account_id="acc1", oauth_token="ghu_DURABLE",
        api_base="https://api.enterprise.githubcopilot.com",
    ):
        self.id = account_id
        self.oauth_token = oauth_token
        self.api_base = api_base


def _svc(responses, *, clock=None, **kw):
    clock = clock or Clock()
    return CopilotTokenService(UpstreamConfig(), FakeHttp(responses), clock=clock, **kw), clock


async def test_exchange_returns_short_lived_token_b():
    clock = Clock(1000.0)
    svc, _ = _svc([FakeResp(200, {"token": "tokB", "expires_at": 1000 + 1800})], clock=clock)
    bearer = await svc.bearer_for(Acct())
    assert bearer == "tokB"


async def test_exchange_uses_valid_plan_specific_api_endpoint():
    svc, _ = _svc([FakeResp(200, {
        "token": "tokB",
        "expires_at": 9999999999,
        "endpoints": {"api": "https://api.business.githubcopilot.com/"},
    })])
    account = Acct(oauth_token="ghu_DURABLE")
    await svc.bearer_for(account)
    account.api_base = "https://api.enterprise.githubcopilot.com"
    assert svc.api_base_for(account) == "https://api.business.githubcopilot.com"


async def test_exchange_rejects_untrusted_api_endpoint():
    svc, _ = _svc([FakeResp(200, {
        "token": "tokB",
        "expires_at": 9999999999,
        "endpoints": {"api": "https://attacker.example"},
    })])
    account = Acct(oauth_token="ghu_DURABLE")
    account.api_base = "https://api.enterprise.githubcopilot.com"
    await svc.bearer_for(account)
    assert svc.api_base_for(account) == account.api_base


async def test_exchange_uses_token_scheme_not_bearer_for_durable_token():
    # The EXCHANGE call authenticates with `Authorization: token <durable>`,
    # NOT Bearer — verified against litellm / copilot-api / stencila.
    svc, _ = _svc([FakeResp(200, {"token": "tokB", "expires_at": 9999999999})])
    await svc.bearer_for(Acct(oauth_token="ghu_DURABLE"))
    assert svc._http.calls[0]["headers"]["Authorization"] == "token ghu_DURABLE"
    assert "/copilot_internal/v2/token" in svc._http.calls[0]["url"]


async def test_token_b_is_cached_until_near_expiry():
    clock = Clock(1000.0)
    svc, _ = _svc([FakeResp(200, {"token": "tokB", "expires_at": 1000 + 1800})], clock=clock)
    await svc.bearer_for(Acct())
    clock.t = 1000 + 100        # well before expiry
    await svc.bearer_for(Acct())
    assert len(svc._http.calls) == 1   # served from cache, no second exchange


async def test_token_b_refreshes_within_skew_window():
    clock = Clock(1000.0)
    svc, _ = _svc(
        [FakeResp(200, {"token": "tokB1", "expires_at": 1000 + 1800}),
         FakeResp(200, {"token": "tokB2", "expires_at": 1000 + 3600})],
        clock=clock, skew_s=120)
    assert await svc.bearer_for(Acct()) == "tokB1"
    clock.t = 1000 + 1800 - 60   # inside the 120s pre-expiry skew window
    assert await svc.bearer_for(Acct()) == "tokB2"
    assert len(svc._http.calls) == 2


async def test_gho_is_direct_without_calling_exchange():
    # A valid CLI token must never be exposed to or rejected by the editor
    # exchange endpoint. GitHub currently returns 403 for this invalid flow.
    svc, _ = _svc([FakeResp(403, content=b'{"message":"Forbidden"}')])
    bearer = await svc.bearer_for(Acct(oauth_token="gho_CLI"))
    assert bearer == "gho_CLI"
    assert svc._http.calls == []


async def test_404_falls_back_for_legacy_unprefixed_direct_bearer():
    svc, _ = _svc([FakeResp(404, content=b'{"message":"Not Found"}')])
    bearer = await svc.bearer_for(Acct(oauth_token="legacy-token"))
    assert bearer == "legacy-token"


async def test_404_for_editor_token_is_transient_not_direct():
    svc, _ = _svc([FakeResp(404, content=b'{"message":"Not Found"}')])
    with pytest.raises(CopilotTokenUnavailable):
        await svc.bearer_for(Acct(oauth_token="ghu_EDITOR"))


async def test_direct_mode_is_cached_and_not_reprobed_each_call():
    clock = Clock(1000.0)
    svc, _ = _svc([], clock=clock, direct_ttl_s=1800)
    await svc.bearer_for(Acct(oauth_token="gho_CLI"))
    clock.t = 1000 + 100
    await svc.bearer_for(Acct(oauth_token="gho_CLI"))
    assert svc._http.calls == []


async def test_401_on_exchange_raises_auth_expired():
    svc, _ = _svc([FakeResp(401, content=b'{"message":"Bad credentials"}')])
    with pytest.raises(CopilotAuthExpired):
        await svc.bearer_for(Acct(oauth_token="ghu_DEAD"))


async def test_403_on_exchange_raises_auth_expired():
    svc, _ = _svc([FakeResp(403, content=b'{"error":"login_required"}')])
    with pytest.raises(CopilotAuthExpired):
        await svc.bearer_for(Acct(oauth_token="ghu_DEAD"))


async def test_403_rate_limit_on_exchange_is_transient():
    svc, _ = _svc([
        FakeResp(403, content=b'{"message":"API rate limit exceeded"}')
    ])
    with pytest.raises(CopilotTokenUnavailable):
        await svc.bearer_for(Acct())


async def test_500_on_exchange_is_transient_not_auth_expired():
    # A flaky GitHub API must NOT be mistaken for a dead login (no quarantine).
    svc, _ = _svc([FakeResp(500, content=b"server error")])
    with pytest.raises(CopilotTokenUnavailable):
        await svc.bearer_for(Acct())


async def test_429_on_exchange_is_transient():
    svc, _ = _svc([FakeResp(429, content=b"rate limited")])
    with pytest.raises(CopilotTokenUnavailable):
        await svc.bearer_for(Acct())


async def test_network_error_on_exchange_is_transient():
    svc, _ = _svc([ConnectionError("boom")])
    with pytest.raises(CopilotTokenUnavailable):
        await svc.bearer_for(Acct())


async def test_invalid_json_exchange_200_is_transient():
    svc, _ = _svc([FakeResp(200, None, content=b"not json")])
    with pytest.raises(CopilotTokenUnavailable):
        await svc.bearer_for(Acct())


async def test_missing_token_exchange_200_is_transient():
    svc, _ = _svc([FakeResp(200, {"expires_at": 9999999999})])
    with pytest.raises(CopilotTokenUnavailable):
        await svc.bearer_for(Acct())


async def test_empty_token_exchange_200_is_transient():
    svc, _ = _svc([FakeResp(200, {"token": "", "expires_at": 9999999999})])
    with pytest.raises(CopilotTokenUnavailable):
        await svc.bearer_for(Acct())


async def test_transient_error_does_not_poison_cache():
    # After a transient failure, a subsequent success must populate the cache.
    svc, _ = _svc([FakeResp(500), FakeResp(200, {"token": "tokB", "expires_at": 9999999999})])
    with pytest.raises(CopilotTokenUnavailable):
        await svc.bearer_for(Acct())
    assert await svc.bearer_for(Acct()) == "tokB"


async def test_expires_at_missing_falls_back_to_refresh_in():
    clock = Clock(1000.0)
    svc, _ = _svc([FakeResp(200, {"token": "tokB", "refresh_in": 1500})], clock=clock)
    await svc.bearer_for(Acct())
    # next call within refresh_in - skew is cached
    clock.t = 1000 + 100
    await svc.bearer_for(Acct())
    assert len(svc._http.calls) == 1


async def test_locks_do_not_accumulate_after_auth_expiry():
    # After an exchange 401 (CopilotAuthExpired), the per-account lock must not
    # linger in _locks — otherwise it leaks one Lock per dead account.
    svc, _ = _svc([FakeResp(401, content=b"bad")])
    with pytest.raises(CopilotAuthExpired):
        await svc.bearer_for(Acct(oauth_token="ghu_DEAD"))
    assert "acc1" not in svc._locks


async def test_lock_retained_while_bearer_cached():
    # A live cached entry means the lock still guards it; keep it.
    svc, _ = _svc([FakeResp(200, {"token": "tokB", "expires_at": 9999999999})])
    await svc.bearer_for(Acct())
    assert "acc1" in svc._locks   # guards the cached token B


async def test_forget_removes_cached_bearer_and_idle_lock():
    # One-shot probe ids are never reused, so validation must be able to drop
    # both the cached bearer and the otherwise-retained lock after success.
    svc, _ = _svc([FakeResp(200, {"token": "tokB", "expires_at": 9999999999})])
    account = Acct(account_id="probe:octo-1")
    await svc.bearer_for(account)
    assert account.id in svc._cache
    assert account.id in svc._locks
    svc.forget(account.id)
    assert account.id not in svc._cache
    assert account.id not in svc._locks


async def test_invalidate_forces_reexchange():
    clock = Clock(1000.0)
    svc, _ = _svc(
        [FakeResp(200, {"token": "tokB1", "expires_at": 1000 + 1800}),
         FakeResp(200, {"token": "tokB2", "expires_at": 1000 + 1800})],
        clock=clock)
    assert await svc.bearer_for(Acct()) == "tokB1"
    svc.invalidate("acc1")
    assert await svc.bearer_for(Acct()) == "tokB2"
    assert len(svc._http.calls) == 2


async def test_credential_rotation_forces_reexchange_for_same_account_id():
    svc, _ = _svc([
        FakeResp(200, {"token": "tokB-old", "expires_at": 9999999999}),
        FakeResp(200, {"token": "tokB-new", "expires_at": 9999999999}),
    ])
    assert await svc.bearer_for(Acct(oauth_token="ghu_OLD")) == "tokB-old"
    assert await svc.bearer_for(Acct(oauth_token="ghu_NEW")) == "tokB-new"
    assert len(svc._http.calls) == 2


async def test_direct_mode_cache_does_not_survive_credential_rotation():
    svc, _ = _svc([
        FakeResp(200, {"token": "tokB-new", "expires_at": 9999999999}),
    ])
    assert await svc.bearer_for(Acct(oauth_token="gho_OLD")) == "gho_OLD"
    assert await svc.bearer_for(Acct(oauth_token="ghu_NEW")) == "tokB-new"
    assert len(svc._http.calls) == 1
