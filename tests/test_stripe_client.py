import asyncio

import httpx
import pytest

from app.integrations.stripe.client import StripeAPIError, StripeClient


def make(handler, sleeps, **kw):
    async def sleep(d):
        sleeps.append(d)
    return StripeClient("sk_test", account="acct_1", sleep=sleep, transport=httpx.MockTransport(handler), **kw)


def run(coro):
    return asyncio.run(coro)


def test_sends_auth_version_and_connect_headers():
    seen = {}

    def handler(req):
        seen.update(req.headers)
        return httpx.Response(200, json={"ok": True})

    async def go():
        async with make(handler, []) as c:
            return await c.get("/v1/account")
    assert run(go()) == {"ok": True}
    assert seen["authorization"] == "Bearer sk_test" and seen["stripe-account"] == "acct_1" and "stripe-version" in seen


def test_retries_429_honouring_retry_after_then_succeeds():
    calls, sleeps = [], []

    def handler(req):
        calls.append(1)
        return httpx.Response(429, headers={"Retry-After": "3"}, json={"error": {"message": "slow"}}) if len(calls) < 3 else httpx.Response(200, json={"ok": 1})

    async def go():
        async with make(handler, sleeps) as c:
            return await c.get("/v1/x")
    assert run(go()) == {"ok": 1} and len(calls) == 3 and sleeps == [3.0, 3.0]


def test_retries_5xx_with_backoff_and_gives_up():
    sleeps = []
    handler = lambda req: httpx.Response(503, json={"error": {"message": "down"}})

    async def go():
        async with make(handler, sleeps, max_retries=2) as c:
            await c.get("/v1/x")
    with pytest.raises(StripeAPIError) as e:
        run(go())
    assert e.value.status == 503 and e.value.transient and sleeps == [1.0, 2.0]


def test_client_errors_are_not_retried():
    calls, sleeps = [], []

    def handler(req):
        calls.append(1)
        return httpx.Response(404, json={"error": {"code": "resource_missing", "message": "No such thing"}})

    async def go():
        async with make(handler, sleeps) as c:
            await c.get("/v1/x")
    with pytest.raises(StripeAPIError) as e:
        run(go())
    assert len(calls) == 1 and sleeps == [] and e.value.code == "resource_missing" and not e.value.transient


def test_auth_errors_flagged():
    assert StripeAPIError(401, None, "x").is_auth_error and StripeAPIError(400, "account_invalid", "x").is_auth_error
    assert not StripeAPIError(404, None, "x").is_auth_error


def test_network_errors_are_retried():
    calls = []

    def handler(req):
        calls.append(1)
        if len(calls) == 1:
            raise httpx.ConnectError("boom")
        return httpx.Response(200, json={"ok": 1})

    async def go():
        async with make(handler, []) as c:
            return await c.get("/v1/x")
    assert run(go()) == {"ok": 1} and len(calls) == 2


def test_pagination_follows_starting_after():
    seen = []

    def handler(req):
        seen.append(dict(req.url.params))
        if "starting_after" not in req.url.params:
            return httpx.Response(200, json={"data": [{"id": "a"}, {"id": "b"}], "has_more": True})
        return httpx.Response(200, json={"data": [{"id": "c"}], "has_more": False})

    async def go():
        async with make(handler, []) as c:
            return [x async for page in c.iter_pages("/v1/customers", {"created[gte]": 5}) for x in page]
    assert [o["id"] for o in run(go())] == ["a", "b", "c"]
    assert seen[0]["limit"] == "100" and seen[0]["created[gte]"] == "5" and seen[1]["starting_after"] == "b"
