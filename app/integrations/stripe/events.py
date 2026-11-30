"""Dispatches stored Stripe webhook events (inbox handler) for connected accounts."""
import logging

from psycopg import AsyncConnection

from ...services.inbox import register_handler
from . import ingest
from .client import get_client
from .store import Ctx

logger = logging.getLogger("orbit.stripe")

CUSTOMER_EVENTS = {"customer.created", "customer.updated"}
SUBSCRIPTION_EVENTS = {"customer.subscription.created", "customer.subscription.updated",
                       "customer.subscription.deleted", "customer.subscription.paused", "customer.subscription.resumed"}
CHARGE_EVENTS = {"charge.succeeded", "charge.updated", "charge.failed", "charge.pending", "charge.captured"}
REFUND_EVENTS = {"refund.created", "refund.updated", "refund.failed", "charge.refund.updated"}


async def handle_stripe_event(conn: AsyncConnection, event: dict) -> str:
    payload = event["payload"]
    etype, account = payload.get("type"), payload.get("account")
    if not account:
        return "ignored"                      # not a connected-account event
    cur = await conn.execute(
        """select id, workspace_id, sync_cursor from connected_integrations
           where provider = 'stripe' and external_account_id = %s and status = 'connected'""", (account,))
    integ = await cur.fetchone()
    if integ is None:
        return "ignored"                      # account not (or no longer) connected to any workspace
    await conn.execute("update webhook_events set workspace_id = %s where id = %s", (integ["workspace_id"], event["id"]))

    recorded_mode = (integ["sync_cursor"] or {}).get("livemode")
    if recorded_mode is not None and bool(payload.get("livemode")) != bool(recorded_mode):
        return "ignored"                      # never mix test-mode events into a live workspace (or the reverse)

    if etype == "account.application.deauthorized":
        await conn.execute("update connected_integrations set status = 'disconnected', last_error = %s where id = %s",
                           ("Disconnected from the Stripe dashboard", integ["id"]))
        return "processed"

    obj = (payload.get("data") or {}).get("object") or {}
    ts = int(payload.get("created") or ingest.now_ts())
    ctx = Ctx(integ["workspace_id"], integ["id"], account)

    if etype in CUSTOMER_EVENTS:
        await ingest.ingest_customer(conn, ctx, obj, ts)
    elif etype == "customer.deleted":
        await ingest.ingest_customer(conn, ctx, obj, ts, deleted=True)
    elif etype in SUBSCRIPTION_EVENTS:
        client = get_client(account)
        try:
            await ingest.ingest_subscription(conn, ctx, obj, ts, client)
        finally:
            if client:
                await client.aclose()
    elif etype in CHARGE_EVENTS:
        client = get_client(account)
        try:
            await ingest.ingest_charge(conn, ctx, obj, ts, client)
        finally:
            if client:
                await client.aclose()
    elif etype in REFUND_EVENTS:
        await ingest.ingest_refund(conn, ctx, obj, ts)
    else:
        return "ignored"
    return "processed"


register_handler("stripe", handle_stripe_event)
