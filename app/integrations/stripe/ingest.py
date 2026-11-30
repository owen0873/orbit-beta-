"""Turns one Stripe object into database rows. Webhooks and backfills both call these functions,
so a record looks identical whichever path delivered it."""
import logging
import time
from dataclasses import replace
from uuid import UUID

from psycopg import AsyncConnection

from ..base import MappingError
from . import store
from .client import StripeAPIError, StripeClient
from .mappers import first_product_id, map_charge, map_customer, map_refund, map_subscription, ref_id
from .store import Ctx

logger = logging.getLogger("orbit.stripe")
_PRODUCT_CACHE: dict[tuple[str, str], str | None] = {}


async def _product_name(client: StripeClient | None, account: str, product_id: str | None) -> str | None:
    if not client or not product_id:
        return None
    key = (account, product_id)
    if key in _PRODUCT_CACHE:
        return _PRODUCT_CACHE[key]
    try:
        name = (await client.get(f"/v1/products/{product_id}")).get("name")
    except StripeAPIError as exc:
        if exc.transient:
            raise                       # let the inbox retry rather than store a wrong name
        name = None
    if len(_PRODUCT_CACHE) > 2000:
        _PRODUCT_CACHE.clear()
    _PRODUCT_CACHE[key] = name
    return name


async def ingest_customer(conn: AsyncConnection, ctx: Ctx, obj: dict, ts: int, *, deleted: bool = False) -> UUID:
    c = map_customer(obj, deleted=deleted)
    cid = await store.upsert_customer(conn, ctx, c, ts)
    if not c.deleted:
        await store.record_activity(conn, ctx, cid, "customer_created", "Customer created", c.external_id, c.created_at)
    return cid


async def ingest_subscription(conn: AsyncConnection, ctx: Ctx, obj: dict, ts: int, client: StripeClient | None) -> UUID:
    price = ((obj.get("items") or {}).get("data") or [{}])[0].get("price") or {}
    plan = price.get("nickname") or await _product_name(client, ctx.account, first_product_id(obj))
    s = map_subscription(obj, plan)
    cust = await store.ensure_customer(conn, ctx, s.customer_external_id)
    sid = await store.upsert_subscription(conn, ctx, cust, s, ts)
    await store.record_activity(conn, ctx, cust, "subscription_started", f"Subscribed to {s.plan_name}",
                                s.external_id, s.started_at, {"plan": s.plan_name})
    if s.status == "canceled":
        await store.record_activity(conn, ctx, cust, "subscription_canceled", f"Canceled {s.plan_name}",
                                    s.external_id, s.canceled_at, {"plan": s.plan_name})
    await store.refresh_rollup(conn, ctx.workspace_id, cust)
    return sid


async def _charge_product(conn: AsyncConnection, ctx: Ctx, client: StripeClient | None, obj: dict):
    """Best-effort product/plan for a charge. Returns (product_name, subscription_external_id)."""
    meta = obj.get("metadata") or {}
    if meta.get("product_name"):
        return meta["product_name"], None
    invoice_id = ref_id(obj.get("invoice"))
    if invoice_id and client:
        try:
            inv = await client.get(f"/v1/invoices/{invoice_id}")
        except StripeAPIError as exc:
            if exc.transient:
                raise
            inv = None
        if inv:
            sub_ext = ref_id(inv.get("subscription")
                             or ((inv.get("parent") or {}).get("subscription_details") or {}).get("subscription"))
            plan = None
            if sub_ext:
                row = await store.find_subscription_plan(conn, ctx, sub_ext)
                plan = row["plan_name"] if row else None
            if not plan:
                lines = (inv.get("lines") or {}).get("data") or []
                plan = lines[0].get("description") if lines else None
            return plan, sub_ext
    desc = obj.get("description")
    if desc and not desc.lower().startswith("subscription"):
        return desc, None
    return None, None


async def ingest_charge(conn: AsyncConnection, ctx: Ctx, obj: dict, ts: int, client: StripeClient | None) -> UUID:
    product, sub_ext = await _charge_product(conn, ctx, client, obj)
    t = map_charge(obj, product)
    cust = await store.ensure_customer(conn, ctx, t.customer_external_id) if t.customer_external_id else None
    sub_id = None
    if sub_ext:
        row = await store.find_subscription_plan(conn, ctx, sub_ext)
        sub_id = row["id"] if row else None
    tid = await store.upsert_transaction(conn, ctx, cust, sub_id, t, ts)
    await store.link_refunds_to_charge(conn, ctx, t.external_id, cust, sub_id, product)
    if cust:
        kind, text = ("payment", f"Payment for {product}" if product else "Payment received")
        if t.status == "failed":
            kind, text = "payment_failed", "Payment failed"
        if t.status != "pending":
            await store.record_activity(conn, ctx, cust, kind, text, t.external_id, t.occurred_at,
                                        {"amount_cents": t.amount_cents, "currency": t.currency})
        await store.refresh_rollup(conn, ctx.workspace_id, cust)
    return tid


async def ingest_refund(conn: AsyncConnection, ctx: Ctx, obj: dict, ts: int) -> UUID:
    t = map_refund(obj)
    cust = sub_id = product = None
    if t.charge_external_id:
        original = await store.find_payment(conn, ctx, t.charge_external_id)
        if original:
            cust, sub_id, product = original["customer_id"], original["subscription_id"], original["product_name"]
    t = replace(t, product_name=product)
    tid = await store.upsert_transaction(conn, ctx, cust, sub_id, t, ts)
    if cust:
        if t.status == "succeeded":
            await store.record_activity(conn, ctx, cust, "refund", "Refund issued", t.external_id, t.occurred_at,
                                        {"amount_cents": t.amount_cents, "currency": t.currency})
        await store.refresh_rollup(conn, ctx.workspace_id, cust)
    return tid


def now_ts() -> int:
    return int(time.time())
