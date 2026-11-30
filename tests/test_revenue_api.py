"""Revenue endpoints against a real database. A fixed 'shop' scenario in March 2026 has hand-calculated answers."""
import time
from datetime import date, datetime, timedelta, timezone

import pytest

from app.services.metrics import revenue as svc
from app.services.metrics.periods import DateRange
from tests.conftest import make_token
from tests.helpers import arun
from tests.revenue_helpers import add_customer, add_expense, add_sub, add_tx

MAR = {"from": "2026-03-01", "to": "2026-03-31"}


def auth(uid):
    return {"Authorization": f"Bearer {make_token(uid)}"}


def get(client, w, path, user=None, **params):
    return client.get(f"/workspaces/{w['ws']}/{path}", params=params, headers=auth(user or w["user"]))


@pytest.fixture
def shop(make_stripe_ws, sync_conn):
    """Current period = March 2026. Previous period (31 days before) = 29 Jan - 28 Feb.
    Current usd: gross 17,500, refunds 3,000, net 14,500, expenses 2,500, profit 12,000, 2 paying customers (ARPC 6,000).
    Previous usd: gross 10,000, refunds 1,000, net 9,000, expenses 1,000, profit 8,000, 1 paying customer."""
    w, other = make_stripe_ws(), make_stripe_ws()
    a, b = add_customer(sync_conn, w, "Ann Lee", "ann@example.com"), add_customer(sync_conn, w, "Bo Park", "bo@example.com")
    c = lambda **kw: add_tx(sync_conn, w, **kw)
    c(amount=10000, at="2026-03-01T00:00:00", customer=a, product="Pro")             # first instant of the range: included
    c(amount=5000, at="2026-03-15T12:00:00", customer=b, product="Team")
    c(amount=2500, at="2026-03-31T23:59:59", product=None)                            # last second, guest payment: included
    c(amount=9999, at="2026-04-01T00:00:00")                                          # first instant after: excluded
    c(type="refund", amount=3000, at="2026-03-10T09:00:00", customer=a, product="Pro")
    c(amount=4000, at="2026-03-11T09:00:00", status="failed"); c(amount=4500, at="2026-03-12T09:00:00", status="pending")
    c(type="refund", amount=100, at="2026-03-12T09:00:00", status="failed")           # failed refund must not count
    c(amount=8888, at="2026-03-05T09:00:00", currency="eur")                          # other currency
    c(amount=8000, at="2026-02-10T09:00:00", customer=a, product="Pro")               # previous period
    c(amount=2000, at="2026-02-28T23:59:59", product=None)
    c(type="refund", amount=1000, at="2026-02-20T09:00:00", customer=a, product="Pro")
    c(amount=100, at="2026-01-28T23:59:59")                                           # one second before the previous period
    add_expense(sync_conn, w, 2000, "2026-03-02"); add_expense(sync_conn, w, 500, "2026-03-31")
    add_expense(sync_conn, w, 999, "2026-04-01"); add_expense(sync_conn, w, 300, "2026-03-05", currency="eur")
    add_expense(sync_conn, w, 1000, "2026-02-01")
    add_tx(sync_conn, other, amount=123456, at="2026-03-05T09:00:00")                 # a different workspace
    add_expense(sync_conn, other, 77777, "2026-03-05")
    return w


# ---------------------------------------------------------------- summary
def test_summary_matches_hand_calculation(client, shop):
    r = get(client, shop, "revenue/summary", **MAR).json()
    assert r["currency"] == "usd" and r["is_demo"] is False and r["filtered"] is False
    assert r["current"] == {"gross_revenue": 17500, "refunds": 3000, "net_revenue": 14500, "payments": 3, "refund_count": 1,
                            "paying_customers": 2, "avg_revenue_per_customer": 6000, "expenses": 2500, "net_profit": 12000}
    assert r["previous"] == {"gross_revenue": 10000, "refunds": 1000, "net_revenue": 9000, "payments": 2, "refund_count": 1,
                             "paying_customers": 1, "avg_revenue_per_customer": 7000, "expenses": 1000, "net_profit": 8000}
    assert r["comparison"] == {"kind": "previous_period", "start": "2026-01-29", "end": "2026-02-28"}
    assert r["change"] == {"gross_revenue": 75.0, "net_revenue": 61.11, "expenses": 150.0, "net_profit": 50.0, "paying_customers": 100.0}
    assert r["data_status"]["stripe_connected"] is True and r["data_status"]["has_transactions"] is True


def test_summary_ignores_other_workspaces_and_other_currencies(client, shop):
    r = get(client, shop, "revenue/summary", **MAR).json()
    assert r["current"]["gross_revenue"] == 17500                                      # not +123456 (other workspace) or +8888 (EUR)
    eur = get(client, shop, "revenue/summary", currency="eur", **MAR).json()
    assert eur["currency"] == "eur" and eur["current"]["gross_revenue"] == 8888 and eur["current"]["expenses"] == 300
    assert {c["currency"] for c in r["available_currencies"]} == {"usd", "eur"}


def test_default_currency_is_the_largest_one(client, make_stripe_ws, sync_conn):
    w = make_stripe_ws()
    add_tx(sync_conn, w, amount=500, currency="usd"); add_tx(sync_conn, w, amount=9000, currency="eur")
    r = get(client, w, "revenue/summary", **{"from": "2026-03-01", "to": "2026-03-31"}).json()
    assert r["currency"] == "eur" and [c["currency"] for c in r["available_currencies"]] == ["eur", "usd"]


def test_compare_modes(client, shop):
    none = get(client, shop, "revenue/summary", compare="none", **MAR).json()
    assert none["previous"] is None and none["change"] is None and none["comparison"] is None
    year = get(client, shop, "revenue/summary", compare="previous_year", **MAR).json()
    assert year["comparison"]["start"] == "2025-03-01" and year["previous"]["net_revenue"] == 0
    assert year["change"]["net_revenue"] is None                                       # nothing to compare: no fake percentage
    assert get(client, shop, "revenue/summary", compare="bogus", **MAR).status_code == 422


def test_filtering_by_product_or_source_hides_expenses_and_profit(client, shop):
    pro = get(client, shop, "revenue/summary", product="Pro", **MAR).json()
    assert pro["filtered"] is True and pro["current"]["net_revenue"] == 7000
    assert pro["current"]["expenses"] is None and pro["current"]["net_profit"] is None
    other = get(client, shop, "revenue/summary", product="Other", **MAR).json()
    assert other["current"]["net_revenue"] == 2500                                    # 'Other' = payments with no product
    assert get(client, shop, "revenue/summary", source="stripe", **MAR).json()["current"]["net_revenue"] == 14500
    assert get(client, shop, "revenue/summary", source="paypal", **MAR).json()["current"]["net_revenue"] == 0


def test_empty_workspace_returns_zeros_not_errors(client, stripe_ws):
    r = get(client, stripe_ws, "revenue/summary", **MAR).json()
    assert r["current"]["net_revenue"] == 0 and r["current"]["avg_revenue_per_customer"] is None
    assert r["data_status"] == {"stripe_connected": True, "has_transactions": False, "last_synced_at": None}
    assert r["mrr"]["mrr_cents"] == 0 and r["available_currencies"] == [] and r["currency"] == "usd"


# ---------------------------------------------------------------- timeseries
def test_daily_series_is_zero_filled_and_adds_up(client, shop):
    r = get(client, shop, "revenue/timeseries", **MAR).json()
    assert r["interval"] == "day" and len(r["points"]) == 31
    by_day = {p["period_start"]: p for p in r["points"]}
    assert by_day["2026-03-10"]["refunds"] == 3000 and by_day["2026-03-10"]["net_revenue"] == -3000
    assert by_day["2026-03-31"]["gross_revenue"] == 2500 and by_day["2026-03-02"]["expenses"] == 2000
    assert by_day["2026-03-03"]["gross_revenue"] == 0                                  # empty days are present
    assert sum(p["net_revenue"] for p in r["points"]) == 14500 and sum(p["expenses"] for p in r["points"]) == 2500
    assert sum(p["net_profit"] for p in r["points"]) == 12000


def test_weekly_and_monthly_buckets_and_growth(client, shop):
    weeks = get(client, shop, "revenue/timeseries", interval="week", **MAR).json()["points"]
    assert [p["period_start"] for p in weeks] == ["2026-02-23", "2026-03-02", "2026-03-09", "2026-03-16", "2026-03-23", "2026-03-30"]
    assert weeks[0]["gross_revenue"] == 10000 and weeks[2]["gross_revenue"] == 5000 and weeks[2]["refunds"] == 3000
    months = get(client, shop, "revenue/timeseries", interval="month", **{"from": "2026-01-01", "to": "2026-03-31"}).json()["points"]
    assert [(p["period_start"], p["net_revenue"], p["expenses"]) for p in months] == [
        ("2026-01-01", 100, 0), ("2026-02-01", 9000, 1000), ("2026-03-01", 14500, 2500)]
    assert [p["growth_pct"] for p in months] == [None, 8900.0, 61.11]


def test_auto_interval_and_filtered_series_hide_expenses(client, shop):
    assert get(client, shop, "revenue/timeseries", **{"from": "2026-01-01", "to": "2026-03-31"}).json()["interval"] == "week"
    assert get(client, shop, "revenue/timeseries", **{"from": "2025-01-01", "to": "2026-03-31"}).json()["interval"] == "month"
    f = get(client, shop, "revenue/timeseries", product="Pro", **MAR).json()
    assert f["filtered"] is True and all(p["expenses"] is None and p["net_profit"] is None for p in f["points"])
    assert get(client, shop, "revenue/timeseries", interval="hour", **MAR).status_code == 422


# ---------------------------------------------------------------- breakdown
def test_breakdown_by_product_with_shares_and_rollup(client, shop):
    r = get(client, shop, "revenue/breakdown", **MAR).json()
    assert [(x["label"], x["net_revenue"]) for x in r["rows"]] == [("Pro", 7000), ("Team", 5000), ("Other", 2500)]
    assert [x["share_pct"] for x in r["rows"]] == [48.28, 34.48, 17.24] and r["total_net_revenue"] == 14500
    small = get(client, shop, "revenue/breakdown", limit=2, **MAR).json()["rows"]
    assert [(x["label"], x["net_revenue"]) for x in small] == [("Pro", 7000), ("Everything else (2)", 7500)]


def test_breakdown_by_type_and_source(client, make_stripe_ws, sync_conn):
    w = make_stripe_ws()
    sub = add_sub(sync_conn, w)
    add_tx(sync_conn, w, amount=4900, at="2026-03-05T00:00:00", sub=sub); add_tx(sync_conn, w, amount=1500, at="2026-03-06T00:00:00")
    add_tx(sync_conn, w, amount=700, at="2026-03-07T00:00:00", source="manual")
    by_type = {x["label"]: x["net_revenue"] for x in get(client, w, "revenue/breakdown", by="type", **MAR).json()["rows"]}
    assert by_type == {"Subscriptions": 4900, "One-time": 2200}
    by_source = {x["label"]: x["net_revenue"] for x in get(client, w, "revenue/breakdown", by="source", **MAR).json()["rows"]}
    assert by_source == {"stripe": 6400, "manual": 700}
    assert get(client, w, "revenue/breakdown", by="nonsense", **MAR).status_code == 422


# ---------------------------------------------------------------- MRR
def test_current_mrr_counts_only_active_and_separates_the_rest(client, make_stripe_ws, sync_conn):
    w = make_stripe_ws()
    add_sub(sync_conn, w, status="active", unit=4900)
    add_sub(sync_conn, w, status="active", unit=120000, interval="year")                       # = 10,000 a month
    add_sub(sync_conn, w, status="trialing", unit=3000); add_sub(sync_conn, w, status="past_due", unit=2000)
    add_sub(sync_conn, w, status="canceled", unit=9999, canceled="2026-02-01T00:00:00")
    add_sub(sync_conn, w, status="active", unit=7000, currency="eur")
    r = get(client, w, "revenue/mrr", currency="usd").json()
    assert (r["mrr_cents"], r["arr_cents"], r["trialing_mrr_cents"], r["past_due_mrr_cents"], r["active_subscriptions"]) == (14900, 178800, 3000, 2000, 2)
    assert r["includes_unpriceable_subscriptions"] is False
    add_sub(sync_conn, w, status="active", unit=0, unpriceable=True)
    assert get(client, w, "revenue/mrr", currency="usd").json()["includes_unpriceable_subscriptions"] is True


def test_mrr_history_tracks_new_and_churned(db_url, make_stripe_ws, sync_conn):
    w = make_stripe_ws()
    add_sub(sync_conn, w, unit=10000, started="2026-01-10T00:00:00")
    add_sub(sync_conn, w, unit=6000, started="2026-02-05T00:00:00", status="canceled", canceled="2026-03-20T00:00:00")
    add_sub(sync_conn, w, unit=2000, started="2026-03-01T00:00:00")
    add_sub(sync_conn, w, unit=9999, started="2026-02-01T00:00:00", status="incomplete")        # never really started
    pts = arun(db_url, lambda conn: svc.mrr_history(conn, w["ws"], "usd", DateRange(date(2026, 1, 1), date(2026, 3, 31))))
    assert [(str(p["month"]), p["mrr_cents"], p["new_mrr_cents"], p["churned_mrr_cents"], p["net_new_mrr_cents"]) for p in pts] == [
        ("2026-01-01", 10000, 10000, 0, 10000), ("2026-02-01", 16000, 6000, 0, 6000), ("2026-03-01", 12000, 2000, 6000, -4000)]


def test_mrr_history_endpoint_is_labelled_an_estimate(client, stripe_ws):
    r = get(client, stripe_ws, "revenue/mrr-history", months=6).json()
    assert r["estimated"] is True and len(r["points"]) == 6 and "not reflected" in r["basis"]
    assert get(client, stripe_ws, "revenue/mrr-history", months=99).status_code == 422


# ---------------------------------------------------------------- forecast
def _months_ago(k):
    from app.services.metrics.revenue import _add_months
    from app.services.metrics.periods import today_utc
    return _add_months(today_utc().replace(day=1), -k)


def test_forecast_extends_the_trend_and_ignores_the_current_month(client, make_stripe_ws, sync_conn):
    w = make_stripe_ws()
    for k, amount in zip((4, 3, 2, 1), (1000, 2000, 3000, 4000)):
        add_tx(sync_conn, w, amount=amount, at=f"{_months_ago(k)}T10:00:00")
    add_tx(sync_conn, w, amount=999999, at=f"{_months_ago(0)}T00:00:01")                          # this month is incomplete: ignored
    r = get(client, w, "revenue/forecast", months=3).json()
    assert r["available"] is True and r["based_on_months"] == 4 and r["trend_per_month_cents"] == 1000
    assert [h["net_revenue_cents"] for h in r["history"]] == [1000, 2000, 3000, 4000]
    assert [f["value_cents"] for f in r["forecast"]] == [5000, 6000, 7000]
    assert r["forecast"][0]["month"] == str(_months_ago(0)) and "trend" in r["method"].lower()


def test_forecast_says_so_when_there_is_too_little_history(client, make_stripe_ws, sync_conn):
    w = make_stripe_ws()
    add_tx(sync_conn, w, amount=1000, at=f"{_months_ago(2)}T10:00:00"); add_tx(sync_conn, w, amount=2000, at=f"{_months_ago(1)}T10:00:00")
    r = get(client, w, "revenue/forecast").json()
    assert r["available"] is False and r["forecast"] == [] and "at least 3" in r["reason"]
    assert get(client, make_stripe_ws(), "revenue/forecast").json()["available"] is False       # no data at all


# ---------------------------------------------------------------- transactions
def test_transaction_pages_have_no_duplicates_or_gaps_even_with_identical_timestamps(client, make_stripe_ws, sync_conn):
    w = make_stripe_ws()
    ids = {str(add_tx(sync_conn, w, amount=100 + i, at="2026-03-05T12:00:00")) for i in range(7)}        # 7 rows, same instant
    ids |= {str(add_tx(sync_conn, w, amount=900, at="2026-03-06T12:00:00")), str(add_tx(sync_conn, w, amount=800, at="2026-03-04T12:00:00"))}
    seen, cursor, pages = [], None, 0
    while True:
        params = {"limit": 4, **({"cursor": cursor} if cursor else {})}
        page = get(client, w, "revenue/transactions", **params).json()
        seen += [t["id"] for t in page["items"]]; pages += 1
        cursor = page["next_cursor"]
        if not cursor:
            break
    assert pages == 3 and len(seen) == 9 and set(seen) == ids and len(set(seen)) == 9
    first = get(client, w, "revenue/transactions", limit=1).json()["items"][0]
    assert first["amount_cents"] == 900                                                               # newest first


def test_transaction_filters_and_search(client, make_stripe_ws, sync_conn):
    w = make_stripe_ws()
    ann = add_customer(sync_conn, w, "Ann Lee", "ann@example.com")
    add_tx(sync_conn, w, amount=1, at="2026-03-01T10:00:00", customer=ann, product="Pro")
    add_tx(sync_conn, w, amount=2, at="2026-03-02T10:00:00", type="refund", customer=ann, product="Pro")
    add_tx(sync_conn, w, amount=3, at="2026-03-03T10:00:00", status="failed")
    add_tx(sync_conn, w, amount=4, at="2026-03-04T10:00:00", currency="eur")
    add_tx(sync_conn, w, amount=5, at="2026-03-05T10:00:00", product="Plan 100%")
    add_tx(sync_conn, w, amount=6, at="2026-03-06T10:00:00", product="A_B")
    add_tx(sync_conn, w, amount=7, at="2026-03-07T10:00:00", product="AxB")
    amounts = lambda **kw: sorted(t["amount_cents"] for t in get(client, w, "revenue/transactions", **kw).json()["items"])
    assert amounts(type="refund") == [2] and amounts(status="failed") == [3] and amounts(currency="eur") == [4]
    assert amounts(customer_id=str(ann)) == [1, 2] and amounts(product="Pro") == [1, 2]
    assert amounts(**{"from": "2026-03-03", "to": "2026-03-04"}) == [3, 4]
    assert amounts(q="ann@example") == [1, 2] and amounts(q="LEE") == [1, 2]                        # case-insensitive, matches customer
    assert amounts(q="100%") == [5]                                                                  # '%' is text, not a wildcard
    assert amounts(q="A_B") == [6]                                                                   # '_' is text, not a wildcard
    assert get(client, w, "revenue/transactions", cursor="garbage").status_code == 422
    assert get(client, w, "revenue/transactions", limit=101).status_code == 422


def test_transaction_detail_and_isolation(client, make_stripe_ws, sync_conn, make_user):
    a, b = make_stripe_ws(), make_stripe_ws()
    cust = add_customer(sync_conn, a, "Ann Lee", "ann@example.com")
    sub = add_sub(sync_conn, a, plan="Pro Plan")
    tx = add_tx(sync_conn, a, amount=4900, customer=cust, sub=sub, meta={"invoice": "in_1", "last_event_created": 5})
    d = get(client, a, f"revenue/transactions/{tx}").json()
    assert d["amount_cents"] == 4900 and d["customer"]["email"] == "ann@example.com" and d["plan_name"] == "Pro Plan"
    assert d["metadata"] == {"invoice": "in_1"}                                                      # internal bookkeeping hidden
    assert client.get(f"/workspaces/{b['ws']}/revenue/transactions/{tx}", headers=auth(b["user"])).status_code == 404   # someone else's
    assert client.get(f"/workspaces/{a['ws']}/revenue/transactions/{tx}", headers=auth(make_user())).status_code == 404  # non-member
    assert get(client, a, "revenue/transactions/00000000-0000-0000-0000-000000000000").status_code == 404


# ---------------------------------------------------------------- expenses
def test_expense_lifecycle_and_effect_on_profit(client, make_stripe_ws, make_user, sync_conn):
    w = make_stripe_ws()
    add_tx(sync_conn, w, amount=10000, at="2026-03-05T10:00:00")
    body = {"category": " Hosting ", "amount_cents": 2500, "currency": "USD", "incurred_on": "2026-03-06", "note": "servers"}
    r = client.post(f"/workspaces/{w['ws']}/expenses", json=body, headers=auth(w["user"]))
    assert r.status_code == 201 and r.json()["category"] == "Hosting" and r.json()["currency"] == "usd"
    s = get(client, w, "revenue/summary", **MAR).json()["current"]
    assert (s["expenses"], s["net_profit"]) == (2500, 7500)
    assert [e["id"] for e in get(client, w, "expenses", category="Hosting").json()] == [r.json()["id"]]
    other = make_stripe_ws()
    assert client.delete(f"/workspaces/{other['ws']}/expenses/{r.json()['id']}", headers=auth(other["user"])).status_code == 404   # not theirs
    assert client.delete(f"/workspaces/{w['ws']}/expenses/{r.json()['id']}", headers=auth(w["user"])).status_code == 204
    assert get(client, w, "expenses").json() == []
    assert get(client, w, "revenue/summary", **MAR).json()["current"]["net_profit"] == 10000


@pytest.mark.parametrize("patch", [{"amount_cents": 0}, {"amount_cents": -5}, {"amount_cents": 12.5}, {"amount_cents": 10**13},
                                   {"currency": "US"}, {"currency": "dollars"}, {"category": "  "}, {"incurred_on": "2999-01-01"},
                                   {"incurred_on": "not a date"}])
def test_expense_validation(client, stripe_ws, patch):
    body = {"category": "Software", "amount_cents": 1000, "currency": "usd", "incurred_on": "2026-03-06", **patch}
    assert client.post(f"/workspaces/{stripe_ws['ws']}/expenses", json=body, headers=auth(stripe_ws["user"])).status_code == 422


def test_expense_permissions_and_demo_protection(client, stripe_ws, make_user, sync_conn):
    body = {"category": "Software", "amount_cents": 1000, "currency": "usd", "incurred_on": "2026-03-06"}
    viewer, member = make_user(), make_user()
    sync_conn.execute("insert into workspace_members(workspace_id,user_id,role) values (%s,%s,'viewer'),(%s,%s,'member')", (stripe_ws["ws"], viewer, stripe_ws["ws"], member))
    url = f"/workspaces/{stripe_ws['ws']}/expenses"
    assert client.post(url, json=body, headers=auth(viewer)).status_code == 403
    assert client.get(url, headers=auth(viewer)).status_code == 200                                   # viewers can read
    assert client.post(url, json=body, headers=auth(member)).status_code == 201
    sync_conn.execute("update workspaces set is_demo = true where id = %s", (stripe_ws["ws"],))
    assert client.post(url, json=body, headers=auth(stripe_ws["user"])).status_code == 409
    assert get(client, stripe_ws, "revenue/status").json()["is_demo"] is True


# ---------------------------------------------------------------- access & validation
@pytest.mark.parametrize("path", ["revenue/status", "revenue/summary", "revenue/timeseries", "revenue/breakdown", "revenue/mrr",
                                  "revenue/mrr-history", "revenue/forecast", "revenue/transactions", "expenses"])
def test_every_endpoint_requires_login_and_membership(client, stripe_ws, make_user, path):
    url = f"/workspaces/{stripe_ws['ws']}/{path}"
    assert client.get(url).status_code == 401
    assert client.get(url, headers=auth(make_user())).status_code == 404
    assert client.get(url, headers=auth(stripe_ws["user"])).status_code == 200


@pytest.mark.parametrize("params", [{"from": "2026-03-31", "to": "2026-03-01"}, {"from": "2020-01-01", "to": "2026-01-01"},
                                    {"from": "bad", "to": "2026-01-01"}, {"currency": "dollars"}])
def test_bad_ranges_and_currencies_are_rejected(client, stripe_ws, params):
    assert get(client, stripe_ws, "revenue/summary", **params).status_code == 422


def test_handles_a_large_workspace_quickly(client, make_stripe_ws, sync_conn):
    w = make_stripe_ws()
    sync_conn.execute(
        """insert into revenue_transactions(workspace_id, integration_id, source, external_id, type, status, amount_cents, currency, occurred_at)
           select %s, %s, 'stripe', 'bulk_' || g, 'payment', 'succeeded', 1000, 'usd', timestamptz '2025-01-01' + (g * interval '20 minutes')
           from generate_series(1, 30000) g""", (w["ws"], w["integ"]))
    sync_conn.execute("analyze revenue_transactions")
    rng = {"from": "2025-01-01", "to": "2026-03-31"}
    t0 = time.time()
    s = get(client, w, "revenue/summary", **rng).json()
    ts = get(client, w, "revenue/timeseries", interval="month", **rng).json()
    page = get(client, w, "revenue/transactions", limit=50).json()
    elapsed = time.time() - t0
    assert s["current"]["payments"] == 30000 and s["current"]["gross_revenue"] == 30_000_000
    assert sum(p["gross_revenue"] for p in ts["points"]) == 30_000_000 and len(page["items"]) == 50 and page["next_cursor"]
    assert elapsed < 3.0, f"too slow: {elapsed:.2f}s"
