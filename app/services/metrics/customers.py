"""Customer analytics. Counts of PEOPLE ignore currency; every MONEY figure is per currency and never mixed.

Definitions
- customer          a person with at least one successful payment or one (non-incomplete) subscription. Stripe contacts
                    who never bought are leads and are not counted. acquired_at is when they became a customer.
- new customers     acquired_at falls in the range
- active customers  paid in the range, OR held a subscription that was running at any point in the range
- returning         paid in the range and became a customer before the range started
- churned           subscribed when the range STARTED and have no running subscription when it ENDED
                    (so someone who joined and left inside the same range is not counted; the growth chart does count them)
- churn rate        churned / subscribed at the start of the range
- retention rate    of customers who paid in the previous period (same length, just before), the share who paid again in this one
- lapsed            became a customer, no running subscription, and last paid more than 90 days before the end of the range
- LTV (historical)  net spend (payments - refunds) of customers who paid in this currency / how many of them
"""
from datetime import date, datetime, timedelta, timezone
from uuid import UUID

from fastapi import HTTPException

from . import revenue as rev
from .periods import DateRange, comparison_range, today_utc
from .sqlfrag import live_at, sub_end

LAPSED_DAYS = 90
MIN_SUBSCRIBERS_FOR_PREDICTION = 20
SUB_STATUSES = {"active", "trialing", "past_due", "unpaid", "paused", "incomplete", "canceled"}


def _i(v) -> int:
    return int(v or 0)


def _p(ws, rng: DateRange, cur=None) -> dict:
    return {"ws": ws, "lo": rng.lo, "hi": rng.hi, "start": rng.start, "end": rng.end, "cur": cur, "lapsed": LAPSED_DAYS}


# ------------------------------------------------------------------ summary
async def churn_counts(conn, p: dict) -> tuple[int, int]:
    """(subscribed at start, of those: no running subscription at end)."""
    r = await (await conn.execute(
        f"""with start_subs as (select distinct s.customer_id from revenue_subscriptions s
                                where s.workspace_id = %(ws)s and s.customer_id is not null and {live_at('s', '%(lo)s')}),
                 end_live as (select distinct s.customer_id from revenue_subscriptions s
                              where s.workspace_id = %(ws)s and s.customer_id is not null and {live_at('s', '%(hi)s')})
            select (select count(*) from start_subs) as at_start,
                   (select count(*) from start_subs where customer_id not in (select customer_id from end_live)) as churned""", p)).fetchone()
    return _i(r["at_start"]), _i(r["churned"])


async def customer_totals(conn, ws, cur_code, rng: DateRange) -> dict:
    p = _p(ws, rng, cur_code)
    c = await (await conn.execute(
        """select count(*) filter (where acquired_at < %(hi)s) as total,
                  count(*) filter (where acquired_at >= %(lo)s and acquired_at < %(hi)s) as new
           from customers where workspace_id = %(ws)s""", p)).fetchone()
    a = await (await conn.execute(
        f"""with paid as (select distinct customer_id from revenue_transactions
                          where workspace_id = %(ws)s and type = 'payment' and status = 'succeeded' and customer_id is not null
                            and occurred_at >= %(lo)s and occurred_at < %(hi)s),
                 live as (select distinct s.customer_id from revenue_subscriptions s
                          where s.workspace_id = %(ws)s and s.customer_id is not null and s.status <> 'incomplete'
                            and s.started_at < %(hi)s and ({sub_end('s')} is null or {sub_end('s')} >= %(lo)s))
            select (select count(*) from (select customer_id from paid union select customer_id from live) u) as active,
                   (select count(*) from paid) as paying,
                   (select count(*) from paid x join customers c on c.id = x.customer_id where c.acquired_at < %(lo)s) as returning""", p)).fetchone()
    at_start, churned = await churn_counts(conn, p)

    prev = comparison_range(rng, "previous_period")
    pp = {**p, "plo": prev.lo, "phi": prev.hi}
    k = await (await conn.execute(
        """with prev as (select distinct customer_id from revenue_transactions where workspace_id = %(ws)s and type = 'payment'
                           and status = 'succeeded' and customer_id is not null and occurred_at >= %(plo)s and occurred_at < %(phi)s),
                cur as (select distinct customer_id from revenue_transactions where workspace_id = %(ws)s and type = 'payment'
                           and status = 'succeeded' and customer_id is not null and occurred_at >= %(lo)s and occurred_at < %(hi)s)
           select (select count(*) from prev) as base,
                  (select count(*) from prev where customer_id in (select customer_id from cur)) as kept""", pp)).fetchone()
    lapsed = await (await conn.execute(
        f"""select count(*) as n from customers c
            where c.workspace_id = %(ws)s and c.acquired_at < %(hi)s
              and not exists (select 1 from revenue_subscriptions s where s.customer_id = c.id and {live_at('s', '%(hi)s')})
              and coalesce((select max(t.occurred_at) from revenue_transactions t where t.customer_id = c.id and t.type = 'payment'
                              and t.status = 'succeeded' and t.occurred_at < %(hi)s), c.acquired_at) < %(hi)s - make_interval(days => %(lapsed)s)""", p)).fetchone()
    money = await rev.totals(conn, rev._params(ws, cur_code, rng), source=None, product=None, with_expenses=False)
    base, kept = _i(k["base"]), _i(k["kept"])
    return {"total_customers": _i(c["total"]), "new_customers": _i(c["new"]), "active_customers": _i(a["active"]),
            "paying_customers": _i(a["paying"]), "returning_customers": _i(a["returning"]),
            "subscribers_at_start": at_start, "churned_customers": churned,
            "churn_rate_pct": round(churned / at_start * 100, 2) if at_start else None,
            "retention_rate_pct": round(kept / base * 100, 2) if base else None,
            "lapsed_customers": _i(lapsed["n"]),
            "avg_spend_per_customer_cents": money["avg_revenue_per_customer"]}


async def ltv(conn, ws, cur_code, rng: DateRange) -> dict:
    r = await (await conn.execute(
        """select coalesce(sum(case when type = 'payment' and status = 'succeeded' then amount_cents
                                                   when type = 'refund' and status = 'succeeded' then -amount_cents else 0 end), 0) as net,
                                 count(distinct customer_id) filter (where type = 'payment' and status = 'succeeded') as payers
                          from revenue_transactions where workspace_id = %(ws)s and currency = %(cur)s
                            and customer_id is not null and occurred_at < %(hi)s""", _p(ws, rng, cur_code))).fetchone()
    payers = _i(r["payers"])
    out = {"historical_cents": round(_i(r["net"]) / payers) if payers else None, "customers_counted": payers,
           "predicted_cents": None, "predicted_reason": None}

    # Predicted LTV = average monthly revenue per subscriber / monthly churn, from the last 3 complete months.
    at_start = churned = 0
    first = today_utc().replace(day=1)
    for i in range(1, 4):
        ms, me = rev._add_months(first, -i), rev._add_months(first, -i + 1)
        a, c = await churn_counts(conn, _p(ws, DateRange(ms, me - timedelta(days=1)), cur_code))
        at_start, churned = at_start + a, churned + c
    mrr = await rev.mrr_now(conn, ws, cur_code)
    if at_start < MIN_SUBSCRIBERS_FOR_PREDICTION:
        out["predicted_reason"] = f"Needs at least {MIN_SUBSCRIBERS_FOR_PREDICTION} subscriber-months of history; there are {at_start}."
    elif churned == 0:
        out["predicted_reason"] = "No subscribers have left recently, so a lifetime can't be estimated."
    elif mrr["active_subscriptions"] == 0:
        out["predicted_reason"] = "There are no active subscriptions in this currency."
    else:
        out["predicted_cents"] = round(mrr["mrr_cents"] / mrr["active_subscriptions"] / (churned / at_start))
    return out


# ------------------------------------------------------------------ charts
async def growth(conn, ws, rng: DateRange, interval: str) -> list[dict]:
    assert interval in ("day", "week", "month")
    p = _p(ws, rng)
    opening = _i((await (await conn.execute("select count(*) as n from customers where workspace_id = %(ws)s and acquired_at < %(lo)s", p)).fetchone())["n"])
    ended, live = sub_end("x"), live_at("l", "b.be_ts")
    rows = await (await conn.execute(
        f"""with b as (
              select s::date as d,
                     greatest(s::timestamp at time zone 'UTC', %(lo)s) as bs_ts,
                     least((s + interval '1 {interval}')::timestamp at time zone 'UTC', %(hi)s) as be_ts
              from generate_series(date_trunc('{interval}', (%(start)s::date)::timestamp), (%(end)s::date)::timestamp, interval '1 {interval}') s)
            select b.d,
              (select count(*) from customers c where c.workspace_id = %(ws)s and c.acquired_at >= b.bs_ts and c.acquired_at < b.be_ts) as new_customers,
              (select count(distinct x.customer_id) from revenue_subscriptions x
                where x.workspace_id = %(ws)s and x.customer_id is not null and x.status = 'canceled'
                  and {ended} >= b.bs_ts and {ended} < b.be_ts
                  and not exists (select 1 from revenue_subscriptions l where l.workspace_id = %(ws)s and l.customer_id = x.customer_id and {live})) as churned
            from b order by b.d""", p)).fetchall()
    out, total = [], opening
    for r in rows:
        new, lost = _i(r["new_customers"]), _i(r["churned"])
        total += new
        out.append({"period_start": r["d"], "new_customers": new, "churned_customers": lost, "net_change": new - lost, "total_customers": total})
    return out


async def new_vs_returning(conn, ws, rng: DateRange, interval: str) -> list[dict]:
    assert interval in ("day", "week", "month")
    rows = await (await conn.execute(
        f"""with b as (select generate_series(date_trunc('{interval}', (%(start)s::date)::timestamp), (%(end)s::date)::timestamp, interval '1 {interval}')::date as d),
                 paid as (select distinct t.customer_id, date_trunc('{interval}', t.occurred_at at time zone 'UTC')::date as d, c.first_purchase_at
                          from revenue_transactions t join customers c on c.id = t.customer_id
                          where t.workspace_id = %(ws)s and t.type = 'payment' and t.status = 'succeeded' and t.customer_id is not null
                            and t.occurred_at >= %(lo)s and t.occurred_at < %(hi)s)
            select b.d,
                   count(p.customer_id) filter (where date_trunc('{interval}', p.first_purchase_at at time zone 'UTC')::date = b.d) as new_paying,
                   count(p.customer_id) filter (where date_trunc('{interval}', p.first_purchase_at at time zone 'UTC')::date <> b.d) as returning_paying
            from b left join paid p on p.d = b.d group by b.d order by b.d""", _p(ws, rng))).fetchall()
    return [{"period_start": r["d"], "new_paying": _i(r["new_paying"]), "returning_paying": _i(r["returning_paying"])} for r in rows]


async def retention_cohorts(conn, ws, months: int) -> dict:
    """Customers grouped by the month of their first purchase; for each later month, how many paid again.
    Complete months only. Row i of `retained` is month i after the first purchase (0 = the first month itself)."""
    first_this = today_utc().replace(day=1)
    start = rev._add_months(first_this, -months)
    ts = lambda d: datetime(d.year, d.month, d.day, tzinfo=timezone.utc)
    rows = await (await conn.execute(
        """with cohort as (select id, date_trunc('month', first_purchase_at at time zone 'UTC')::date as cm from customers
                           where workspace_id = %(ws)s and first_purchase_at >= %(lo)s and first_purchase_at < %(hi)s),
                pay as (select distinct customer_id, date_trunc('month', occurred_at at time zone 'UTC')::date as pm from revenue_transactions
                        where workspace_id = %(ws)s and type = 'payment' and status = 'succeeded' and customer_id is not null
                          and occurred_at >= %(lo)s and occurred_at < %(hi)s)
           select c.cm, (extract(year from age(p.pm, c.cm)) * 12 + extract(month from age(p.pm, c.cm)))::int as k, count(distinct c.id) as n
           from cohort c join pay p on p.customer_id = c.id and p.pm >= c.cm group by 1, 2""",
        {"ws": ws, "lo": ts(start), "hi": ts(first_this)})).fetchall()
    sizes = {r["cm"]: r["n"] for r in rows if r["k"] == 0}
    cells = {(r["cm"], r["k"]): r["n"] for r in rows}
    out = []
    for i in range(months):
        cm = rev._add_months(start, i)
        if cm not in sizes:
            continue
        horizon = months - i                                  # complete months available since this cohort began
        counts = [cells.get((cm, k), 0) for k in range(horizon)]
        out.append({"cohort_month": cm, "size": sizes[cm], "retained": counts,
                    "retained_pct": [round(n / sizes[cm] * 100, 1) for n in counts]})
    return {"cohorts": out}


async def segments(conn, ws, cur_code, by: str) -> dict:
    p = {"ws": ws, "cur": cur_code}
    if by == "status":
        rows = await (await conn.execute(
            """select case when subscription_status = 'active' then 'Subscribers'
                           when subscription_status = 'trialing' then 'On trial'
                           when subscription_status in ('past_due', 'unpaid', 'paused') then 'Payment problems or paused'
                           when subscription_status = 'canceled' then 'Former subscribers'
                           when purchase_count >= 2 then 'Repeat buyers'
                           when purchase_count = 1 then 'Single purchase' end as label,
                  count(*) as n, coalesce(sum((spend_by_currency->>%(cur)s)::bigint), 0) as spend
               from customers where workspace_id = %(ws)s and acquired_at is not null group by 1""", p)).fetchall()
        order = ["Subscribers", "On trial", "Payment problems or paused", "Former subscribers", "Repeat buyers", "Single purchase"]
        data = {r["label"]: r for r in rows if r["label"]}
        items = [{"label": l, "customers": _i(data[l]["n"]), "spend_cents": _i(data[l]["spend"])} for l in order if l in data]
    else:
        rows = await (await conn.execute(
            """with s as (select (spend_by_currency->>%(cur)s)::bigint as spend from customers
                          where workspace_id = %(ws)s and coalesce((spend_by_currency->>%(cur)s)::bigint, 0) > 0),
                    t as (select spend, ntile(10) over (order by spend desc) as tile from s)
               select case when tile = 1 then 'Top 10%% of customers' when tile <= 5 then 'Next 40%%' else 'Bottom 50%%' end as label,
                      count(*) as n, sum(spend) as spend from t group by 1""", p)).fetchall()
        data = {r["label"]: r for r in rows}
        items = [{"label": l, "customers": _i(data[l]["n"]), "spend_cents": _i(data[l]["spend"])}
                 for l in ("Top 10% of customers", "Next 40%", "Bottom 50%") if l in data]
    total = sum(i["spend_cents"] for i in items)
    for i in items:
        i["spend_share_pct"] = round(i["spend_cents"] / total * 100, 2) if total > 0 else None
    return {"segments": items, "total_customers": sum(i["customers"] for i in items), "total_spend_cents": total}


# ------------------------------------------------------------------ table and profile
_SORTS = {"name": "lower(c.name)", "email": "lower(c.email)", "first_purchase": "c.first_purchase_at", "spend": "spend_in_cur",
          "purchases": "c.purchase_count", "last_activity": "c.last_activity_at", "created": "c.created_at"}
_SPEND = "coalesce((c.spend_by_currency->>%(cur)s)::bigint, 0)"


async def list_customers(conn, ws, cur_code, *, q=None, status=None, min_spend=None, max_spend=None, inactive_days=None,
                         has_purchases=None, sort="created", order="desc", limit=50, offset=0) -> dict:
    where, p = ["c.workspace_id = %(ws)s"], {"ws": ws, "cur": cur_code, "n": limit, "o": offset}
    if q:
        where.append("(c.name ilike %(q)s escape '!' or c.email ilike %(q)s escape '!' or c.external_id ilike %(q)s escape '!')")
        p["q"] = rev._like(q)
    if status:
        if status == "none":
            where.append("c.subscription_status is null")
        else:
            where.append("c.subscription_status = %(status)s"); p["status"] = status
    if min_spend is not None:
        where.append(f"{_SPEND} >= %(min)s"); p["min"] = min_spend
    if max_spend is not None:
        where.append(f"{_SPEND} <= %(max)s"); p["max"] = max_spend
    if inactive_days is not None:
        where.append("coalesce(c.last_activity_at, c.created_at) < now() - make_interval(days => %(idle)s)"); p["idle"] = inactive_days
    if has_purchases is True:
        where.append("c.purchase_count > 0")
    elif has_purchases is False:
        where.append("c.purchase_count = 0")
    direction = "asc" if order == "asc" else "desc"
    rows = await (await conn.execute(
        f"""select c.id, c.external_id, c.name, c.email, c.first_purchase_at, c.last_activity_at, c.purchase_count,
                   c.subscription_status, c.created_at, c.acquired_at, c.churned_at, c.spend_by_currency,
                   {_SPEND} as spend_in_cur, count(*) over () as total
            from customers c where {' and '.join(where)}
            order by {_SORTS[sort]} {direction} nulls last, c.id limit %(n)s offset %(o)s""", p)).fetchall()
    total = _i(rows[0]["total"]) if rows else 0
    if not rows and offset:
        total = _i((await (await conn.execute(f"select count(*) as n from customers c where {' and '.join(where)}", p)).fetchone())["n"])
    items = [{"id": r["id"], "customer_id": r["external_id"], "name": r["name"], "email": r["email"],
              "first_purchase_at": r["first_purchase_at"], "last_activity_at": r["last_activity_at"],
              "purchase_count": r["purchase_count"], "subscription_status": r["subscription_status"],
              "created_at": r["created_at"], "lifetime_spend_cents": _i(r["spend_in_cur"]),
              "spend_by_currency": {k: int(v) for k, v in (r["spend_by_currency"] or {}).items()}} for r in rows]
    return {"items": items, "total": total, "limit": limit, "offset": offset, "currency": cur_code}


async def customer_profile(conn, ws, customer_id: UUID) -> dict | None:
    c = await (await conn.execute(
        """select id, external_id, name, email, created_at, acquired_at, first_purchase_at, last_activity_at, purchase_count,
                  subscription_status, churned_at, spend_by_currency from customers where workspace_id = %s and id = %s""", (ws, customer_id))).fetchone()
    if c is None:
        return None
    money = await (await conn.execute(
        """select currency,
             coalesce(sum(amount_cents) filter (where type = 'payment' and status = 'succeeded'), 0) as paid,
             coalesce(sum(amount_cents) filter (where type = 'refund' and status = 'succeeded'), 0) as refunded,
             count(*) filter (where type = 'payment' and status = 'succeeded') as payments
           from revenue_transactions where workspace_id = %s and customer_id = %s group by currency order by currency""", (ws, customer_id))).fetchall()
    stats = [{"currency": m["currency"], "paid_cents": _i(m["paid"]), "refunded_cents": _i(m["refunded"]),
              "net_cents": _i(m["paid"]) - _i(m["refunded"]), "payments": _i(m["payments"]),
              "avg_payment_cents": round(_i(m["paid"]) / m["payments"]) if m["payments"] else None} for m in money]
    subs = await (await conn.execute(
        """select id, external_id, status, plan_name, billing_interval, interval_count, unit_amount_cents, currency, mrr_cents,
                  started_at, canceled_at, current_period_end, (metadata->>'cancel_at_period_end')::boolean as cancel_at_period_end
           from revenue_subscriptions where workspace_id = %s and customer_id = %s order by started_at desc nulls last""", (ws, customer_id))).fetchall()
    activity = await (await conn.execute(
        """select id, type, description, occurred_at, metadata from customer_activity
           where workspace_id = %s and customer_id = %s order by occurred_at desc, id desc limit 50""", (ws, customer_id))).fetchall()
    tx = await rev.list_transactions(conn, ws, rng=None, customer_id=customer_id, limit=20)
    last = c["last_activity_at"]
    return {"id": c["id"], "customer_id": c["external_id"], "name": c["name"], "email": c["email"], "created_at": c["created_at"],
            "acquired_at": c["acquired_at"], "first_purchase_at": c["first_purchase_at"], "last_activity_at": last,
            "days_since_last_activity": (datetime.now(timezone.utc) - last).days if last else None,
            "purchase_count": c["purchase_count"], "subscription_status": c["subscription_status"], "churned_at": c["churned_at"],
            "stats_by_currency": stats, "subscriptions": subs, "activity": activity,
            "recent_transactions": tx["items"], "has_more_transactions": tx["next_cursor"] is not None}
