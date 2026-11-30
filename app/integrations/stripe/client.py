"""Minimal async Stripe REST client (no SDK): retries, pagination, Connect account header.
Uses the platform secret key plus a Stripe-Account header to read a connected account's data."""
import asyncio
import logging
from typing import AsyncIterator, Awaitable, Callable

import httpx

from ...config import get_settings

logger = logging.getLogger("orbit.stripe")


class StripeAPIError(Exception):
    def __init__(self, status: int, code: str | None, message: str) -> None:
        super().__init__(f"Stripe API {status} {code or ''}: {message}")
        self.status, self.code, self.message = status, code, message

    @property
    def transient(self) -> bool:
        return self.status == 0 or self.status == 429 or self.status >= 500

    @property
    def is_auth_error(self) -> bool:
        return self.status in (401, 403) or self.code in ("account_invalid", "platform_api_key_expired", "oauth_not_supported")


class StripeClient:
    def __init__(self, api_key: str, *, account: str | None = None, api_version: str = "2024-06-20",
                 transport: httpx.AsyncBaseTransport | None = None,
                 sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
                 base_url: str = "https://api.stripe.com", max_retries: int = 4, timeout: float = 20.0) -> None:
        self._headers = {"Authorization": f"Bearer {api_key}", "Stripe-Version": api_version, "User-Agent": "orbit/1.0"}
        if account:
            self._headers["Stripe-Account"] = account
        self._http = httpx.AsyncClient(transport=transport, timeout=timeout, base_url=base_url)
        self._sleep, self._max_retries = sleep, max_retries

    async def __aenter__(self) -> "StripeClient":
        return self

    async def __aexit__(self, *exc) -> None:
        await self.aclose()

    async def aclose(self) -> None:
        await self._http.aclose()

    @staticmethod
    def _error(resp: httpx.Response) -> StripeAPIError:
        try:
            err = resp.json().get("error", {})
        except ValueError:
            err = {}
        return StripeAPIError(resp.status_code, err.get("code") or err.get("type"), err.get("message") or resp.text[:200])

    async def get(self, path: str, params: dict | None = None) -> dict:
        attempt = 0
        while True:
            retry_after = None
            try:
                resp = await self._http.get(path, params=params, headers=self._headers)
            except httpx.TransportError as exc:
                err = StripeAPIError(0, "network_error", str(exc))
            else:
                if resp.status_code < 400:
                    return resp.json()
                err = self._error(resp)
                retry_after = resp.headers.get("Retry-After")
            if not err.transient or attempt >= self._max_retries:
                raise err
            try:
                delay = min(float(retry_after), 30.0) if retry_after else min(2.0 ** attempt, 30.0)
            except ValueError:
                delay = 2.0 ** attempt
            logger.warning("Stripe %s failed (%s); retry %d in %.1fs", path, err.status, attempt + 1, delay)
            await self._sleep(delay)
            attempt += 1

    async def iter_pages(self, path: str, params: dict | None = None, page_size: int = 100) -> AsyncIterator[list[dict]]:
        params = dict(params or {})
        params["limit"] = page_size
        while True:
            page = await self.get(path, params)
            data = page.get("data") or []
            if data:
                yield data
            if not page.get("has_more") or not data:
                return
            params["starting_after"] = data[-1]["id"]


_factory: Callable[[str | None], "StripeClient | None"] | None = None


def set_client_factory(fn) -> None:
    """Tests (or alternative deployments) can swap how clients are built."""
    global _factory
    _factory = fn


def get_client(account: str | None) -> "StripeClient | None":
    """Client for a connected account, or None when STRIPE_SECRET_KEY is not configured."""
    if _factory is not None:
        return _factory(account)
    s = get_settings()
    if not s.stripe_secret_key:
        return None
    return StripeClient(s.stripe_secret_key, account=account, api_version=s.stripe_api_version)
