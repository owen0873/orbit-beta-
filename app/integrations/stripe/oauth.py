"""Stripe Connect OAuth. We ask for read-only access. Data calls then use our platform key with the
Stripe-Account header, so NO per-customer secret needs storing."""
from urllib.parse import urlencode

import httpx

from ...config import Settings
from .client import StripeAPIError

AUTHORIZE_URL = "https://connect.stripe.com/oauth/authorize"
TOKEN_URL = "https://connect.stripe.com/oauth/token"
DEAUTHORIZE_URL = "https://connect.stripe.com/oauth/deauthorize"


class NotConfigured(Exception):
    pass


def redirect_uri(settings: Settings) -> str:
    return f"{settings.backend_public_url.rstrip('/')}/integrations/stripe/callback"


def build_authorize_url(settings: Settings, state: str) -> str:
    if not settings.stripe_connect_client_id or not settings.stripe_secret_key:
        raise NotConfigured("Stripe Connect is not configured")
    return AUTHORIZE_URL + "?" + urlencode({
        "response_type": "code", "client_id": settings.stripe_connect_client_id,
        "scope": "read_only", "state": state, "redirect_uri": redirect_uri(settings),
    })


async def _post(url: str, settings: Settings, data: dict, transport) -> dict:
    async with httpx.AsyncClient(transport=transport, timeout=20.0) as http:
        try:
            r = await http.post(url, data=data, headers={"Authorization": f"Bearer {settings.stripe_secret_key}"})
        except httpx.TransportError as exc:
            raise StripeAPIError(0, "network_error", str(exc))
    if r.status_code >= 400:
        try:
            body = r.json()
        except ValueError:
            body = {}
        raise StripeAPIError(r.status_code, body.get("error"), body.get("error_description") or r.text[:200])
    return r.json()


async def exchange_code(settings: Settings, code: str, *, transport=None) -> dict:
    """Returns the OAuth response; we only keep stripe_user_id and livemode."""
    return await _post(TOKEN_URL, settings, {"grant_type": "authorization_code", "code": code}, transport)


async def deauthorize(settings: Settings, account_id: str, *, transport=None) -> None:
    await _post(DEAUTHORIZE_URL, settings,
                {"client_id": settings.stripe_connect_client_id, "stripe_user_id": account_id}, transport)
