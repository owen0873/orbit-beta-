"""Low-level, idempotent writes. Every upsert is guarded so an OLDER event can never overwrite NEWER data
(Stripe does not guarantee delivery order): rows remember `last_event_created` in their metadata."""
from dataclasses import dataclass
from datetime import datetime, timezone
from uuid import UUID

from psycopg import AsyncConnection
from psycopg.types.json import Jsonb

from ..base import NCustomer, NSubscription, NTransaction


@dataclass(frozen=True)
class Ctx:
    workspace_id: UUID
    integration_id: UUID
    account: str


def _meta(ts: int, extra: dict | None = None) -> Jsonb:
    return Jsonb({**(extra or {}), "last_event_created": int(ts)})


async def _select_id(conn: AsyncConnection, table: str, ctx: Ctx, external_id: str) -> UUID | None:
    cur = await conn.execute(
        f"select id from {table} where workspace_id = %s and source = 'stripe' and external_id = %s",
        (ctx.workspace_id, external_id))
    row = await cur.fetchone()
    return row["id"] if row else None


async def ensure_customer(conn: AsyncConnection, ctx: Ctx, external_id: str) -> UUID:
    """Make sure a customer row exists (a charge/subscription can arrive before customer.created)."""
    cur = await conn.execute(
        """insert into customers(workspace_id, integration_id, source, external_id)
           values (%s, %s, 'stripe', %s) on conflict (workspace_id, source, external_id) do nothing returning id""",
        (ctx.workspace_id, ctx.integration_id, external_id))
    row = await cur.fetchone()
    return row["id"] if row else await _select_id(conn, "customers", ctx, external_id)


async def upsert_customer(conn: AsyncConnection, ctx: Ctx, c: NCustomer, event_ts: int) -> UUID:
    churned = datetime.now(timezone.utc) if c.deleted else None
    cur = await conn.execute(
        """insert into customers(workspace_id, integration_id, source, external_id, name, email, created_at, churned_at, metadata)
           values (%s, %s, 'stripe', %s, %s, %s, coalesce(%s, now()), %s, %s)
           on conflict (workspace_id, source, external_id) do update set
             name = coalesce(excluded.name, customers.name),
             email = coalesce(excluded.email, customers.email),
             integration_id = excluded.integration_id,
             created_at = least(customers.created_at, excluded.created_at),
             churned_at = coalesce(excluded.churned_at, customers.churned_at),
             metadata = customers.metadata || excluded.metadata
           where coalesce((customers.metadata->>'last_event_created')::bigint, 0)
              <= coalesce((excluded.metadata->>'last_event_created')::bigint, 0)
           returning id""",
        (ctx.workspace_id, ctx.integration_id, c.external_id, c.name, c.email, c.created_at, churned,
         _meta(event_ts, {"deleted": c.deleted})))
    row = await cur.fetchone()
    return row["id"] if row else await _select_id(conn, "customers", ctx, c.external_id)


async def upsert_subscription(conn: AsyncConnection, ctx: Ctx, customer_id: UUID, s: NSubscription, event_ts: int) -> UUID:
    cur = await conn.execute(
        """insert into revenue_subscriptions(workspace_id, integration_id, customer_id, source, external_id, status,
             plan_name, billing_interval, interval_count, unit_amount_cents, quantity, currency,
             current_period_start, current_period_end, started_at, canceled_at, metadata)
           values (%s, %s, %s, 'stripe', %s, %s, %s, %s, %s, %s, 1, %s, %s, %s, %s, %s, %s)
           on conflict (workspace_id, source, external_id) do update set
             customer_id = excluded.customer_id, status = excluded.status, plan_name = excluded.plan_name,
             billing_interval = excluded.billing_interval, interval_count = excluded.interval_count,
             unit_amount_cents = excluded.unit_amount_cents, currency = excluded.currency,
             current_period_start = excluded.current_period_start, current_period_end = excluded.current_period_end,
             started_at = excluded.started_at, canceled_at = excluded.canceled_at,
             metadata = revenue_subscriptions.metadata || excluded.metadata
           where coalesce((revenue_subscriptions.metadata->>'last_event_created')::bigint, 0)
              <= coalesce((excluded.metadata->>'last_event_created')::bigint, 0)
           returning id""",
        (ctx.workspace_id, ctx.integration_id, customer_id, s.external_id, s.status, s.plan_name, s.interval,
         s.interval_count, s.unit_amount_cents, s.currency, s.period_start, s.period_end, s.started_at,
         s.canceled_at, _meta(event_ts, {"mrr_is_estimate": s.mrr_is_estimate, "cancel_at_period_end": s.cancel_at_period_end})))
    row = await cur.fetchone()
    return row["id"] if row else await _select_id(conn, "revenue_subscriptions", ctx, s.external_id)


async def upsert_transaction(conn: AsyncConnection, ctx: Ctx, customer_id: UUID | None, subscription_id: UUID | None,
                             t: NTransaction, event_ts: int) -> UUID:
    cur = await conn.execute(
        """insert into revenue_transactions(workspace_id, integration_id, customer_id, subscription_id, source,
             external_id, type, status, amount_cents, currency, product_name, description, occurred_at, metadata)
           values (%s, %s, %s, %s, 'stripe', %s, %s, %s, %s, %s, %s, %s, %s, %s)
           on conflict (workspace_id, source, external_id) do update set
             status = excluded.status, amount_cents = excluded.amount_cents,
             customer_id = coalesce(excluded.customer_id, revenue_transactions.customer_id),
             subscription_id = coalesce(excluded.subscription_id, revenue_transactions.subscription_id),
             product_name = coalesce(excluded.product_name, revenue_transactions.product_name),
             description = coalesce(excluded.description, revenue_transactions.description),
             metadata = revenue_transactions.metadata || excluded.metadata
           where coalesce((revenue_transactions.metadata->>'last_event_created')::bigint, 0)
              <= coalesce((excluded.metadata->>'last_event_created')::bigint, 0)
           returning id""",
        (ctx.workspace_id, ctx.integration_id, customer_id, subscription_id, t.external_id, t.kind, t.status,
         t.amount_cents, t.currency, t.product_name, t.description, t.occurred_at,
         _meta(event_ts, t.metadata)))
    row = await cur.fetchone()
    return row["id"] if row else await _select_id(conn, "revenue_transactions", ctx, t.external_id)


async def find_payment(conn: AsyncConnection, ctx: Ctx, charge_external_id: str) -> dict | None:
    cur = await conn.execute(
        """select customer_id, subscription_id, product_name from revenue_transactions
           where workspace_id = %s and source = 'stripe' and type = 'payment' and external_id = %s""",
        (ctx.workspace_id, charge_external_id))
    return await cur.fetchone()


async def find_subscription_plan(conn: AsyncConnection, ctx: Ctx, sub_external_id: str) -> dict | None:
    cur = await conn.execute(
        "select id, plan_name from revenue_subscriptions where workspace_id = %s and source = 'stripe' and external_id = %s",
        (ctx.workspace_id, sub_external_id))
    return await cur.fetchone()


async def link_refunds_to_charge(conn: AsyncConnection, ctx: Ctx, charge_external_id: str, customer_id: UUID | None,
                                 subscription_id: UUID | None, product_name: str | None) -> None:
    """A refund can arrive before its charge. When the charge shows up, attach those refunds to its customer."""
    await conn.execute(
        """update revenue_transactions set customer_id = %s, subscription_id = coalesce(subscription_id, %s),
             product_name = coalesce(product_name, %s)
           where workspace_id = %s and source = 'stripe' and type = 'refund'
             and metadata->>'charge_id' = %s and customer_id is null""",
        (customer_id, subscription_id, product_name, ctx.workspace_id, charge_external_id))


async def record_activity(conn: AsyncConnection, ctx: Ctx, customer_id: UUID, type_: str, description: str,
                          external_id: str, occurred_at: datetime | None, metadata: dict | None = None) -> None:
    await conn.execute(
        """insert into customer_activity(workspace_id, customer_id, type, description, external_id, occurred_at, metadata)
           values (%s, %s, %s, %s, %s, coalesce(%s, now()), %s)
           on conflict (workspace_id, customer_id, type, external_id) where external_id is not null do nothing""",
        (ctx.workspace_id, customer_id, type_, description, external_id, occurred_at, Jsonb(metadata or {})))


async def refresh_rollup(conn: AsyncConnection, workspace_id: UUID, customer_id: UUID | None = None) -> None:
    await conn.execute("select public.refresh_customer_rollup(%s, %s)", (workspace_id, customer_id))
