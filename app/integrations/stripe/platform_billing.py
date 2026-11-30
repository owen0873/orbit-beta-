"""ORBIT's OWN subscription billing (what workspaces pay ORBIT). Fully separate from the revenue data of
businesses that use ORBIT: different webhook endpoint, signing secret, provider name and database schema."""
from uuid import UUID

from psycopg import AsyncConnection

from ...services.inbox import register_handler
from .mappers import ref_id, ts


async def handle_platform_event(conn: AsyncConnection, event: dict) -> str:
    payload = event["payload"]
    if payload.get("account"):
        return "ignored"                      # connected-account events belong to the other endpoint
    if not str(payload.get("type", "")).startswith("customer.subscription."):
        return "ignored"
    obj = (payload.get("data") or {}).get("object") or {}
    try:
        workspace_id = UUID(str((obj.get("metadata") or {}).get("workspace_id")))
    except ValueError:
        return "ignored"                      # not created through ORBIT's checkout
    cur = await conn.execute("select 1 from workspaces where id = %s", (workspace_id,))
    if await cur.fetchone() is None:
        return "ignored"
    item = ((obj.get("items") or {}).get("data") or [{}])[0]
    plan = (obj.get("metadata") or {}).get("plan") or (item.get("price") or {}).get("nickname") or "pro"
    period_end = ts(obj.get("current_period_end") or item.get("current_period_end"))
    await conn.execute(
        """insert into billing.orbit_subscriptions(workspace_id, stripe_customer_id, stripe_subscription_id, plan, status, current_period_end)
           values (%s, %s, %s, %s, %s, %s)
           on conflict (workspace_id) do update set stripe_customer_id = excluded.stripe_customer_id,
             stripe_subscription_id = excluded.stripe_subscription_id, plan = excluded.plan,
             status = excluded.status, current_period_end = excluded.current_period_end, updated_at = now()""",
        (workspace_id, ref_id(obj.get("customer")), obj.get("id"), plan, obj.get("status"), period_end))
    return "processed"


register_handler("stripe_platform", handle_platform_event)
