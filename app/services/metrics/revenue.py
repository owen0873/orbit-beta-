"""Revenue queries. Every figure is calculated from stored records (revenue_transactions, revenue_subscriptions,
expenses). Amounts are integers in the currency's minor unit (cents) and are NEVER mixed across currencies.

Definitions
- gross revenue  = succeeded payments in the range
- refunds        = succeeded refunds, counted on the day the refund happened
- net revenue    = gross - refunds
- net profit     = net revenue - expenses (expenses are manual entries; null when filtering by source/product,
                   because expenses can't be attributed to a source or product)
- avg revenue per customer = net revenue from identified customers / customers who paid in the range
- MRR            = monthly value of ACTIVE subscriptions at list price, before discounts
"""
import base64
from datetime import date, datetime, timedelta, timezone
from uuid import UUID

from fastapi import HTTPException

from .forecast import MIN_MONTHS, linear_forecast
from .periods import DateRange, comparison_range, today_utc
from .sqlfrag import sub_end

OTHER = "Other"
_NET = "case when type = 'payment' and status = 'succeeded' then amount_cents when type = 'refund' and status = 'succeeded' then -amount_cents else 0 end"


def _i(v) -> int:
    return int(v or 0)


def pct(cur, prev) -> float | None:
    """Percent change; None when there is nothing to compare against (never a fake 100% or infinity)."""
    if cur is None or prev in (None, 0):
        return None
    return round((cur - prev) / abs(prev) * 100, 2)


def _params(ws, cur, rng: DateRange, source=None, product=None) -> dict:
    return {"ws": ws, "cur": cur, "lo": rng.lo, "hi": rng.hi, "start": rng.start, "end": rng.end,
            "source": source, "product": product}


def _tx_where(source, product, alias="") -> str:
    a = alias + "." if alias else ""
    sql = f"{a}workspace_id = %(ws)s and {a}currency = %(cur)s and {a}occurred_at >= %(lo)s and {a}occurred_at < %(hi)s"
    if source:
        sql += f" and {a}source = %(source)s"
    if product == OTHER:
        sql += f" and {a}product_name is null"
    elif product:
        sql += f" and {a}product_name = %(product)s"
    return sql


# ------------------------------------------------------------------ currencies & status
async def currencies(conn, ws) -> list[dict]:
    cur = await conn.execute(
        f"""select currency, sum(net) as net from (
              select currency, {_NET} as net from revenue_transactions where workspace_id = %(ws)s
              union all select currency, 0 from expenses where workspace_id = %(ws)s
              union all select currency, 0 from revenue_subscriptions where workspace_id = %(ws)s) t
            group by currency order by net desc, currency""", {"ws": ws})
    return [{"currency": r["currency"], "net_revenue_cents": _i(r["net"])} for r in await cur.fetchall()]


async def resolve_currency(conn, ws, requested: str | None) -> tuple[str, list[dict]]:
    available = await currencies(conn, ws)
    if requested:
        return requested.lower(), available
    return (available[0]["currency"] if available else "usd"), available


async def data_status(conn, ws) -> dict:
    cur = await conn.execute(
        """select (select count(*) from connected_integrations where workspace_id = %(ws)s and provider = 'stripe' and status = 'connected') as connected,
                  (select max(last_synced_at) from connected_integrations where workspace_id = %(ws)s and provider = 'stripe' and status = 'connected') as synced,
                  exists(select 1 from revenue_transactions where workspace_id = %(ws)s) as has_tx""", {"ws": ws})
    r = await cur.fetchone()
    return {"stripe_connected": r["connected"] > 0, "has_transactions": r["has_tx"], "last_synced_at": r["synced"]}


# ------------------------------------------------------------------ summary
async def totals(conn, p: dict, *, source, product, with_expenses: bool) -> dict:
    where = _tx_where(source, product)
    cur = await conn.execute(
        f"""select
              coalesce(sum(amount_cents) filter (where type = 'payment' and status = 'succeeded'), 0) as gross,
              coalesce(sum(amount_cents) filter (where type = 'refund' and status = 'succeeded'), 0) as refunds,
              count(*) filter (where type = 'payment' and status = 'succeeded') as payments,
              count(*) filter (where type = 'refund' and status = 'succeeded') as refund_count,
              count(distinct customer_id) filter (where type = 'payment' and status = 'succeeded' and customer_id is not null) as paying,
              coalesce(sum(amount_cents) filter (where type = 'payment' and status = 'succeeded' and customer_id is not null), 0)
              - coalesce(sum(amount_cents) filter (where type = 'refund' and status = 'succeeded' and customer_id is not null), 0) as customer_net
            from revenue_transactions where {where}""", p)
    r = await cur.fetchone()
    gross, refunds = _i(r["gross"]), _i(r["refunds"])
    net = gross - refunds
    expenses = profit = None
    if with_expenses:
        e = await (await conn.execute(
            """select coalesce(sum(amount_cents), 0) as e from expenses
               where workspace_id = %(ws)s and currency = %(cur)s and incurred_on >= %(start)s and incurred_on <= %(end)s""", p)).fetchone()
        expenses = _i(e["e"])
        profit = net - expenses
    paying = _i(r["paying"])
    return {"gross_revenue": gross, "refunds": refunds, "net_revenue": net, "payments": _i(r["payments"]),
            "refund_count": _i(r["refund_count"]), "paying_customers": paying,
            "avg_revenue_per_customer": round(_i(r["customer_net"]) / paying) if paying else None,
            "expenses": expenses, "net_profit": profit}


async def summary(conn, ws, cur_code, rng: DateRange, compare, source=None, product=None) -> dict:
    filtered = bool(source or product)
    current = await totals(conn, _params(ws, cur_code, rng, source, product), source=source, product=product, with_expenses=not filtered)
    prev_rng = comparison_range(rng, compare)
    previous = change = comparison = None
    if prev_rng:
        previous = await totals(conn, _params(ws, cur_code, prev_rng, source, product), source=source, product=product, with_expenses=not filtered)
        comparison = {"kind": compare, "start": prev_rng.start, "end": prev_rng.end}
        change = {k: pct(current[k], previous[k]) for k in ("gross_revenue", "net_revenue", "expenses", "net_profit", "paying_customers")}
    return {"range": {"start": rng.start, "end": rng.end}, "comparison": comparison, "filtered": filtered,
            "current": current, "previous": previous, "change": change}


# ------------------------------------------------------------------ time series
async def timeseries(conn, ws, cur_code, rng: DateRange, interval: str, source=None, product=None) -> list[dict]:
    assert interval in ("day", "week", "month")          # inlined into SQL below: must stay whitelisted
    filtered = bool(source or product)
    where = _tx_where(source, product)
    cur = await conn.execute(
        f"""with b as (
              select generate_series(date_trunc('{interval}', (%(start)s::date)::timestamp)::date, %(end)s::date, interval '1 {interval}')::date as s),
            tx as (
              select date_trunc('{interval}', occurred_at at time zone 'UTC')::date as s,
                     sum(amount_cents) filter (where type = 'payment' and status = 'succeeded') as gross,
                     sum(amount_cents) filter (where type = 'refund' and status = 'succeeded') as refunds,
                     count(*) filter (where type = 'payment' and status = 'succeeded') as payments
              from revenue_transactions where {where} group by 1),
            ex as (
              select date_trunc('{interval}', incurred_on::timestamp)::date as s, sum(amount_cents) as e
              from expenses where workspace_id = %(ws)s and currency = %(cur)s and incurred_on >= %(start)s and incurred_on <= %(end)s group by 1)
            select b.s as period_start, tx.gross, tx.refunds, tx.payments, ex.e as expenses
            from b left join tx on tx.s = b.s left join ex on ex.s = b.s order by b.s""",
        _params(ws, cur_code, rng, source, product))
    points, prev_net = [], None
    for r in await cur.fetchall():
        gross, refunds = _i(r["gross"]), _i(r["refunds"])
        net = gross - refunds
        exp = None if filtered else _i(r["expenses"])
        points.append({"period_start": r["period_start"], "gross_revenue": gross, "refunds": refunds, "net_revenue": net,
                       "payments": _i(r["payments"]), "expenses": exp, "net_profit": None if filtered else net - exp,
                       "growth_pct": pct(net, prev_net)})
        prev_net = net
    return points


# ------------------------------------------------------------------ breakdown
_GROUPS = {"product": "coalesce(product_name, 'Other')", "source": "source",
           "type": "case when subscription_id is not null then 'Subscriptions' else 'One-time' end"}


async def breakdown(conn, ws, cur_code, rng: DateRange, by: str, limit: int = 10, source=None, product=None) -> dict:
    expr = _GROUPS[by]                                   # whitelisted key -> fixed SQL, never user text
    cur = await conn.execute(
        f"""select {expr} as label,
              coalesce(sum(amount_cents) filter (where type = 'payment' and status = 'succeeded'), 0) as gross,
              coalesce(sum(amount_cents) filter (where type = 'refund' and status = 'succeeded'), 0) as refunds,
              count(*) filter (where type = 'payment' and status = 'succeeded') as payments
            from revenue_transactions where {_tx_where(source, product)} group by 1""", _params(ws, cur_code, rng, source, product))
    rows = [{"label": r["label"], "gross_revenue": _i(r["gross"]), "refunds": _i(r["refunds"]),
             "net_revenue": _i(r["gross"]) - _i(r["refunds"]), "payments": _i(r["payments"])} for r in await cur.fetchall()]
    rows = [r for r in rows if r["gross_revenue"] or r["refunds"]]
    rows.sort(key=lambda r: (-r["net_revenue"], r["label"]))
    if len(rows) > limit:
        head, tail = rows[: limit - 1], rows[limit - 1:]
        rows = head + [{"label": f"Everything else ({len(tail)})", "gross_revenue": sum(r["gross_revenue"] for r in tail),
                        "refunds": sum(r["refunds"] for r in tail), "net_revenue": sum(r["net_revenue"] for r in tail),
                        "payments": sum(r["payments"] for r in tail)}]
    total = sum(r["net_revenue"] for r in rows)
    for r in rows:
        r["share_pct"] = round(r["net_revenue"] / total * 100, 2) if total > 0 else None
    return {"rows": rows, "total_net_revenue": total}


# ------------------------------------------------------------------ MRR
async def mrr_now(conn, ws, cur_code) -> dict:
    r = await (await conn.execute(
        """select coalesce(sum(mrr_cents) filter (where status = 'active'), 0) as active,
                  coalesce(sum(mrr_cents) filter (where status = 'trialing'), 0) as trialing,
                  coalesce(sum(mrr_cents) filter (where status in ('past_due', 'unpaid')), 0) as past_due,
                  count(*) filter (where status = 'active') as active_n,
                  coalesce(bool_or(metadata->>'mrr_is_estimate' = 'false') filter (where status in ('active', 'trialing', 'past_due', 'unpaid')), false) as unpriceable
           from revenue_subscriptions where workspace_id = %s and currency = %s""", (ws, cur_code))).fetchone()
    mrr = _i(r["active"])
    return {"mrr_cents": mrr, "arr_cents": mrr * 12, "trialing_mrr_cents": _i(r["trialing"]),
            "past_due_mrr_cents": _i(r["past_due"]), "active_subscriptions": r["active_n"],
            "includes_unpriceable_subscriptions": bool(r["unpriceable"]), "as_of": datetime.now(timezone.utc)}


async def mrr_history(conn, ws, cur_code, rng: DateRange) -> list[dict]:
    """Month-by-month ESTIMATE from subscription start/end dates. Upgrades, downgrades, pauses and failed payments
    are not visible in history (only each subscription's current price and its start/end are stored)."""
    xe = sub_end("x")
    cur = await conn.execute(
        f"""with m as (select s::date as ms, (s + interval '1 month')::date as me
                      from generate_series(date_trunc('month', (%(start)s::date)::timestamp), date_trunc('month', (%(end)s::date)::timestamp), interval '1 month') s)
           select m.ms as month,
             coalesce(sum(x.mrr_cents) filter (where x.started_at < (m.me::timestamp at time zone 'UTC') and ({xe} is null or {xe} >= (m.me::timestamp at time zone 'UTC'))), 0) as mrr,
             coalesce(sum(x.mrr_cents) filter (where x.started_at >= (m.ms::timestamp at time zone 'UTC') and x.started_at < (m.me::timestamp at time zone 'UTC')), 0) as new_mrr,
             coalesce(sum(x.mrr_cents) filter (where {xe} >= (m.ms::timestamp at time zone 'UTC') and {xe} < (m.me::timestamp at time zone 'UTC')), 0) as churned
           from m left join revenue_subscriptions x
             on x.workspace_id = %(ws)s and x.currency = %(cur)s and x.status <> 'incomplete' and x.started_at is not null
           group by m.ms order by m.ms""", {"ws": ws, "cur": cur_code, "start": rng.start, "end": rng.end})
    return [{"month": r["month"], "mrr_cents": _i(r["mrr"]), "new_mrr_cents": _i(r["new_mrr"]),
             "churned_mrr_cents": _i(r["churned"]), "net_new_mrr_cents": _i(r["new_mrr"]) - _i(r["churned"])}
            for r in await cur.fetchall()]


# ------------------------------------------------------------------ forecast
def _add_months(d: date, n: int) -> date:
    y, m = divmod(d.year * 12 + d.month - 1 + n, 12)
    return date(y, m + 1, 1)


async def forecast(conn, ws, cur_code, months_ahead: int, lookback: int = 24) -> dict:
    first_of_this_month = today_utc().replace(day=1)
    first = _add_months(first_of_this_month, -lookback)
    cur = await conn.execute(
        f"""select date_trunc('month', occurred_at at time zone 'UTC')::date as m, sum({_NET}) as net
            from revenue_transactions where workspace_id = %s and currency = %s
              and occurred_at >= %s and occurred_at < %s group by 1""",
        (ws, cur_code, datetime.combine(first, datetime.min.time(), tzinfo=timezone.utc),
         datetime.combine(first_of_this_month, datetime.min.time(), tzinfo=timezone.utc)))     # complete months only
    got = {r["m"]: _i(r["net"]) for r in await cur.fetchall()}
    months = [_add_months(first, i) for i in range(lookback)]
    while months and months[0] not in got:                # ignore months before the first revenue
        months.pop(0)
    history = [{"month": m, "net_revenue_cents": got.get(m, 0)} for m in months]
    base = {"currency": cur_code, "history": history, "forecast": [], "based_on_months": len(history),
            "method": "Straight-line trend through monthly net revenue; range is an approximate 80% interval.",
            "trend_per_month_cents": None, "available": False, "reason": None}
    result = linear_forecast([h["net_revenue_cents"] for h in history], months_ahead)
    if result is None:
        base["reason"] = f"Needs at least {MIN_MONTHS} complete months of revenue; there are {len(history)}."
        return base
    base.update(available=True, trend_per_month_cents=round(result["slope"]))
    base["forecast"] = [{"month": _add_months(first_of_this_month, p["step"] - 1), "value_cents": round(p["value"]),
                         "low_cents": round(p["low"]), "high_cents": round(p["high"])} for p in result["points"]]
    return base


# ------------------------------------------------------------------ transactions
def _encode_cursor(ts: datetime, id_: UUID) -> str:
    return base64.urlsafe_b64encode(f"{ts.isoformat()}|{id_}".encode()).decode()


def _decode_cursor(c: str) -> tuple[datetime, UUID]:
    try:
        ts, id_ = base64.urlsafe_b64decode(c.encode()).decode().split("|")
        return datetime.fromisoformat(ts), UUID(id_)
    except Exception:
        raise HTTPException(422, "Invalid cursor")


def _like(q: str) -> str:
    return "%" + q.replace("!", "!!").replace("%", "!%").replace("_", "!_") + "%"


_TX_COLS = """t.id, t.external_id, t.type, t.status, t.amount_cents, t.currency, t.occurred_at, t.source, t.product_name,
              t.description, t.subscription_id, c.id as cust_id, c.name as cust_name, c.email as cust_email"""


def _tx_item(r: dict) -> dict:
    return {"id": r["id"], "external_id": r["external_id"], "type": r["type"], "status": r["status"],
            "amount_cents": r["amount_cents"], "currency": r["currency"], "occurred_at": r["occurred_at"],
            "source": r["source"], "product_name": r["product_name"], "description": r["description"],
            "customer": {"id": r["cust_id"], "name": r["cust_name"], "email": r["cust_email"]} if r["cust_id"] else None}


async def list_transactions(conn, ws, *, rng: DateRange | None, type_=None, status=None, source=None, currency=None,
                            product=None, customer_id=None, q=None, limit=50, cursor=None) -> dict:
    where, p = ["t.workspace_id = %(ws)s"], {"ws": ws, "n": limit + 1}
    if rng:
        where += ["t.occurred_at >= %(lo)s", "t.occurred_at < %(hi)s"]; p.update(lo=rng.lo, hi=rng.hi)
    for col, val in (("type", type_), ("status", status), ("source", source), ("currency", currency and currency.lower())):
        if val:
            where.append(f"t.{col} = %({col})s"); p[col] = val
    if product == OTHER:
        where.append("t.product_name is null")
    elif product:
        where.append("t.product_name = %(product)s"); p["product"] = product
    if customer_id:
        where.append("t.customer_id = %(cust)s"); p["cust"] = customer_id
    if q:
        where.append("(c.name ilike %(q)s escape '!' or c.email ilike %(q)s escape '!' or t.external_id ilike %(q)s escape '!' "
                     "or t.product_name ilike %(q)s escape '!' or t.description ilike %(q)s escape '!')")
        p["q"] = _like(q)
    if cursor:
        ts, id_ = _decode_cursor(cursor)
        where.append("(t.occurred_at, t.id) < (%(c_ts)s, %(c_id)s)"); p.update(c_ts=ts, c_id=id_)
    rows = await (await conn.execute(
        f"""select {_TX_COLS} from revenue_transactions t left join customers c on c.id = t.customer_id
            where {' and '.join(where)} order by t.occurred_at desc, t.id desc limit %(n)s""", p)).fetchall()
    more = len(rows) > limit
    rows = rows[:limit]
    return {"items": [_tx_item(r) for r in rows],
            "next_cursor": _encode_cursor(rows[-1]["occurred_at"], rows[-1]["id"]) if more else None}


async def get_transaction(conn, ws, tx_id: UUID) -> dict | None:
    r = await (await conn.execute(
        f"""select {_TX_COLS}, t.metadata, s.plan_name as plan_name, s.external_id as subscription_external_id
            from revenue_transactions t left join customers c on c.id = t.customer_id
            left join revenue_subscriptions s on s.id = t.subscription_id
            where t.workspace_id = %s and t.id = %s""", (ws, tx_id))).fetchone()
    if r is None:
        return None
    meta = {k: v for k, v in (r["metadata"] or {}).items() if k != "last_event_created"}
    return {**_tx_item(r), "metadata": meta, "plan_name": r["plan_name"], "subscription_external_id": r["subscription_external_id"]}


# ------------------------------------------------------------------ expenses
async def add_expense(conn, ws, user_id, e: dict) -> dict:
    r = await (await conn.execute(
        """insert into expenses(workspace_id, category, amount_cents, currency, note, incurred_on, created_by)
           values (%s, %s, %s, %s, %s, %s, %s)
           returning id, category, amount_cents, currency, note, incurred_on, created_at""",
        (ws, e["category"], e["amount_cents"], e["currency"], e["note"], e["incurred_on"], user_id))).fetchone()
    return r


async def list_expenses(conn, ws, rng: DateRange | None, category: str | None, limit: int) -> list[dict]:
    where, p = ["workspace_id = %(ws)s"], {"ws": ws, "n": limit}
    if rng:
        where += ["incurred_on >= %(s)s", "incurred_on <= %(e)s"]; p.update(s=rng.start, e=rng.end)
    if category:
        where.append("category = %(cat)s"); p["cat"] = category
    return await (await conn.execute(
        f"""select id, category, amount_cents, currency, note, incurred_on, created_at from expenses
            where {' and '.join(where)} order by incurred_on desc, created_at desc limit %(n)s""", p)).fetchall()


async def delete_expense(conn, ws, expense_id: UUID) -> bool:
    r = await conn.execute("delete from expenses where workspace_id = %s and id = %s", (ws, expense_id))
    return r.rowcount > 0
