"""Stripe webhook endpoints. They verify the signature on the RAW body, store the event, and return fast.
Two endpoints, two secrets, two providers: customers' data (Connect) is kept apart from ORBIT's own billing."""
import json

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request

from ..config import Settings, get_settings
from ..deps import get_pool
from ..integrations.stripe import events, platform_billing  # noqa: F401  (importing registers the handlers)
from ..integrations.stripe.webhook import InvalidSignature, verify_stripe_signature
from ..services.inbox import process_pending, store_event

router = APIRouter(tags=["webhooks"])
MAX_BODY = 1_000_000


async def _receive(request: Request, background: BackgroundTasks, settings: Settings, pool, *, secret, provider):
    if not secret:
        raise HTTPException(503, "This webhook endpoint is not configured")
    body = await request.body()
    if len(body) > MAX_BODY:
        raise HTTPException(413, "Payload too large")
    try:
        verify_stripe_signature(body, request.headers.get("stripe-signature"), secret)
    except InvalidSignature:
        raise HTTPException(400, "Invalid signature")
    try:
        event = json.loads(body)
        event_id, event_type = event["id"], event["type"]
    except (ValueError, KeyError, TypeError):
        raise HTTPException(400, "Malformed event")
    async with pool.connection() as conn:
        _, is_new = await store_event(conn, provider=provider, event_id=event_id, event_type=event_type, payload=event)
    if is_new:
        background.add_task(process_pending, pool, max_attempts=settings.inbox_max_attempts)
    return {"received": True, "duplicate": not is_new}


@router.post("/webhooks/stripe")
async def stripe_connect_webhook(request: Request, background: BackgroundTasks,
                                 settings: Settings = Depends(get_settings), pool=Depends(get_pool)):
    return await _receive(request, background, settings, pool,
                          secret=settings.stripe_connect_webhook_secret, provider="stripe")


@router.post("/webhooks/stripe-platform")
async def stripe_platform_webhook(request: Request, background: BackgroundTasks,
                                  settings: Settings = Depends(get_settings), pool=Depends(get_pool)):
    return await _receive(request, background, settings, pool,
                          secret=settings.stripe_platform_webhook_secret, provider="stripe_platform")
