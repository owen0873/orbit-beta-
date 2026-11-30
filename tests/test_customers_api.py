"""Customer analytics against a real database, using a hand-calculated scenario.

March 2026 is the range; the previous period is 29 Jan - 28 Feb. Nine people (usd unless stated):
  Ann  : pays 100 (Dec 10), 200 (Feb 10), 300 (Mar 10)                    repeat buyer, returning in March
  Bo   : pays 400 (Feb 15)                                                 new in the previous period, did not come back
  Cy   : pays 500 (Mar 5)                                                  new in March
  Di   : subscriber since Jan 10, pays 900 on Jan 10, Feb 10 and Mar 10, subscription ended Mar 20 (churned)
  Ed   : subscriber since Nov 1, pays 700 on Nov 1, Feb 12 and Mar 12, still active
  Fay  : in Stripe but never bought anything (a lead)
  Gus  : started a free trial on Mar 15, never paid
  Hal  : pays 1000 EUR on Mar 8 and 250 usd on Mar 9                       new in March, two currencies
  Ivy  : paid 600 once, back on Sep 1 2025                                 lapsed
"""
from datetime import date, timedelta

import pytest

from app.services.metrics import customers as svc
from app.services.metrics import revenue as rev
from app.services.metrics.periods import DateRange, today_utc
from tests.conftest import make_token
from tests.helpers import arun
from tests.revenue_helpers import add_customer, add_sub, add_tx, dt

MAR = {"from": "2026-03-01", "to": "2026-03-31"}


def auth(uid):
    return {"Authorization": f"Bearer {make_token(uid)}"}


def get(client, w, path, user=None, **params):
    return client.get(f"/workspaces/{w['ws']}/customers{path}", params=params, headers=auth(user or w["user"]))


def rollup(conn, w):
    conn.execute("select public.refresh_customer_rollup(%s, null)", (w["ws"],))


@pytest.fixture
def crm(make_stripe_ws, sync_conn):
    w, other = make_stripe_ws(), make_stripe_ws()
    ids = {n: add_customer(sync_conn, w, f"{n} {s}", f"{n.lower()}@x.io") for n, s in
           [("Ann", "Archer"), ("Bo", "Brown"), ("Cy", "Cole"), ("Di", "Dunn"), ("Ed", "East"), ("Fay", "Fox"), ("Gus", "Gray"), ("Hal", "Hart"), ("Ivy", "Ito")]}
    pay = lambda who, amt, at, **kw: add_tx(sync_conn, w, amount=amt, at=at, customer=ids[who], **kw)
    for amt, at in [(100, "2025-12-10"), (200, "2026-02-10"), (300, "2026-03-10")]: pay("Ann", amt, at + "T10:00:00")
    pay("Bo", 400, "2026-02-15T10:00:00"); pay("Cy", 500, "2026-03-05T10:00:00")
    for at in ("2026-01-10", "2026-02-10", "2026-03-10"): pay("Di", 900, at + "T10:00:00")
    add_sub(sync_conn, w, customer=ids["Di"], unit=900, started="2026-01-10T00:00:00", status="canceled", canceled="2026-03-20T00:00:00")
    for at in ("2025-11-01", "2026-02-12", "2026-03-12"): pay("Ed", 700, at + "T10:00:00")
    add_sub(sync_conn, w, customer=ids["Ed"], unit=700, started="2025-11-01T00:00:00")
    add_sub(sync_conn, w, customer=ids["Gus"], unit=1500, started="2026-03-15T00:00:00", status="trialing")
    pay("Hal", 1000, "2026-03-08T10:00:00", currency="eur"); pay("Hal", 250, "2026-03-09T10:00:00")
    pay("Ivy", 600, "2025-09-01T10:00:00")
    oc = add_customer(sync_conn, other, "Zed Zimmer", "zed@y.io")
    add_tx(sync_conn, other, amount=99999, at="2026-03-05T10:00:00", customer=oc)                  # a different workspace
    rollup(sync_conn, w); rollup(sync_conn, other)
    return {**w, "c": ids, "other": other, "other_customer": oc}


# ---------------------------------------------------------------- summary
def test_summary_matches_hand_calculation(client, crm):
    r = get(client, crm, "/summary", **MAR).json()
    assert r["currency"] == "usd"
    assert r["current"] == {"total_customers": 8, "new_customers": 3, "active_customers": 6, "paying_customers": 5, "returning_customers": 3,
                            "subscribers_at_start": 2, "churned_customers": 1, "churn_rate_pct": 50.0, "retention_rate_pct": 75.0,
                            "lapsed_customers": 1, "avg_spend_per_customer_cents": 530}
    assert r["previous"] == {"total_customers": 5, "new_customers": 1, "active_customers": 4, "paying_customers": 4, "returning_customers": 3,
                             "subscribers_at_start": 2, "churned_customers": 0, "churn_rate_pct": 0.0, "retention_rate_pct": 100.0,
                             "lapsed_customers": 1, "avg_spend_per_customer_cents": 550}
    assert r["change"] == {"total_customers": 60.0, "new_customers": 200.0, "active_customers": 50.0, "paying_customers": 25.0,
                           "returning_customers": 0.0, "avg_spend_per_customer_cents": -3.64}
    assert r["ltv"]["historical_cents"] == 1021 and r["ltv"]["customers_counted"] == 7              # 7,150 net / 7 customers
    assert r["ltv"]["predicted_cents"] is None and "at least 20" in r["ltv"]["predicted_reason"]


def test_leads_other_workspaces_and_other_currencies_are_kept_out(client, crm):
    cur = get(client, crm, "/summary", **MAR).json()["current"]
    assert cur["total_customers"] == 8                                                               # not 9 (lead Fay) and not 10 (other workspace)
    eur = get(client, crm, "/summary", currency="eur", **MAR).json()
    assert eur["currency"] == "eur" and eur["current"]["avg_spend_per_customer_cents"] == 1000 and eur["ltv"]["historical_cents"] == 1000
    assert eur["current"]["total_customers"] == 8                                                    # people counts don't depend on currency


def test_compare_none_and_empty_workspace(client, crm, stripe_ws):
    r = get(client, crm, "/summary", compare="none", **MAR).json()
    assert r["previous"] is None and r["change"] is None
    e = get(client, stripe_ws, "/summary", **MAR).json()
    assert e["current"]["total_customers"] == 0 and e["current"]["churn_rate_pct"] is None and e["current"]["retention_rate_pct"] is None
    assert e["ltv"]["historical_cents"] is None and e["data_status"]["has_transactions"] is False


def test_a_canceled_subscription_with_no_end_date_is_not_counted_as_running_forever(client, make_stripe_ws, sync_conn):
    w = make_stripe_ws()
    cust = add_customer(sync_conn, w, "Pat Poe", "pat@x.io")
    sync_conn.execute(
        """insert into revenue_subscriptions(workspace_id, integration_id, customer_id, source, external_id, status, billing_interval, interval_count,
             unit_amount_cents, quantity, currency, started_at, canceled_at, current_period_end)
           values (%s,%s,%s,'stripe','sub_noend','canceled','month',1,1000,1,'usd','2026-01-01', null, '2026-02-15')""", (w["ws"], w["integ"], cust))
    rollup(sync_conn, w)
    feb = get(client, w, "/summary", compare="none", **{"from": "2026-02-01", "to": "2026-02-28"}).json()["current"]
    assert (feb["subscribers_at_start"], feb["churned_customers"]) == (1, 1)                         # it ended mid-February
    late = get(client, w, "/summary", compare="none", **{"from": "2026-02-20", "to": "2026-03-10"}).json()["current"]
    assert late["subscribers_at_start"] == 0                                                         # already over by Feb 20


def test_predicted_ltv_from_recent_churn(client, make_stripe_ws, sync_conn):
    w, first = make_stripe_ws(), today_utc().replace(day=1)
    cancel_in = {rev._add_months(first, -3): 1, rev._add_months(first, -2): 1, rev._add_months(first, -1): 2}     # Aug/Sep/Oct-style: 4 cancellations
    cancel_at = [m for m, n in cancel_in.items() for _ in range(n)]
    for i in range(40):
        c = add_customer(sync_conn, w, f"Sub {i}")
        if i < 4:
            add_sub(sync_conn, w, customer=c, unit=5000, started="2025-01-01T00:00:00", status="canceled", canceled=f"{cancel_at[i]}T12:00:00")
        else:
            add_sub(sync_conn, w, customer=c, unit=5000, started="2025-01-01T00:00:00")
    rollup(sync_conn, w)
    ltv = get(client, w, "/summary", **MAR).json()["ltv"]
    # subscribers at the start of each of the 3 months: 40 + 39 + 38 = 117; lost: 4; 36 active at 5,000 each
    assert ltv["predicted_reason"] is None and ltv["predicted_cents"] == round(5000 / (4 / 117))


def test_predicted_ltv_explains_when_nobody_has_left(client, make_stripe_ws, sync_conn):
    w = make_stripe_ws()
    for i in range(25):
        add_sub(sync_conn, w, customer=add_customer(sync_conn, w, f"Stay {i}"), unit=5000, started="2025-01-01T00:00:00")
    rollup(sync_conn, w)
    ltv = get(client, w, "/summary", **MAR).json()["ltv"]
    assert ltv["predicted_cents"] is None and "No subscribers have left" in ltv["predicted_reason"]


# ---------------------------------------------------------------- charts
def test_growth_chart(client, crm):
    pts = get(client, crm, "/growth", interval="month", **{"from": "2026-01-01", "to": "2026-03-31"}).json()["points"]
    assert [(p["period_start"], p["new_customers"], p["churned_customers"], p["net_change"], p["total_customers"]) for p in pts] == [
        ("2026-01-01", 1, 0, 1, 4), ("2026-02-01", 1, 0, 1, 5), ("2026-03-01", 3, 1, 2, 8)]
    days = get(client, crm, "/growth", **MAR).json()
    assert days["interval"] == "day" and len(days["points"]) == 31 and days["points"][-1]["total_customers"] == 8


def test_new_vs_returning_chart(client, crm):
    pts = get(client, crm, "/new-vs-returning", interval="month", **{"from": "2026-01-01", "to": "2026-03-31"}).json()["points"]
    assert [(p["period_start"], p["new_paying"], p["returning_paying"]) for p in pts] == [("2026-01-01", 1, 0), ("2026-02-01", 1, 3), ("2026-03-01", 2, 3)]


def test_retention_cohorts(client, make_stripe_ws, sync_conn):
    w = make_stripe_ws()
    m = lambda k: str(rev._add_months(today_utc().replace(day=1), -k)) + "T10:00:00"
    cohort3 = [add_customer(sync_conn, w, f"C3-{i}") for i in range(4)]
    cohort2 = [add_customer(sync_conn, w, f"C2-{i}") for i in range(2)]
    cohort1 = [add_customer(sync_conn, w, f"C1-{i}") for i in range(1)]
    for c in cohort3: add_tx(sync_conn, w, customer=c, at=m(3))
    for c in cohort3[:3]: add_tx(sync_conn, w, customer=c, at=m(2))
    for c in cohort3[:2]: add_tx(sync_conn, w, customer=c, at=m(1))
    for c in cohort2: add_tx(sync_conn, w, customer=c, at=m(2))
    add_tx(sync_conn, w, customer=cohort2[0], at=m(1))
    for c in cohort1: add_tx(sync_conn, w, customer=c, at=m(1))
    add_tx(sync_conn, w, customer=add_customer(sync_conn, w, "This month"), at=str(today_utc().replace(day=1)) + "T00:00:01")   # incomplete month: ignored
    rollup(sync_conn, w)
    r = get(client, w, "/retention", months=6).json()
    assert [(c["cohort_month"], c["size"], c["retained"], c["retained_pct"]) for c in r["cohorts"]] == [
        (str(rev._add_months(today_utc().replace(day=1), -3)), 4, [4, 3, 2], [100.0, 75.0, 50.0]),
        (str(rev._add_months(today_utc().replace(day=1), -2)), 2, [2, 1], [100.0, 50.0]),
        (str(rev._add_months(today_utc().replace(day=1), -1)), 1, [1], [100.0])]
    assert get(client, w, "/retention", months=1).status_code == 422


def test_segments(client, crm):
    s = get(client, crm, "/segments").json()
    assert [(x["label"], x["customers"], x["spend_cents"], x["spend_share_pct"]) for x in s["segments"]] == [
        ("Subscribers", 1, 2100, 29.37), ("On trial", 1, 0, 0.0), ("Former subscribers", 1, 2700, 37.76),
        ("Repeat buyers", 2, 850, 11.89), ("Single purchase", 3, 1500, 20.98)]
    assert s["total_customers"] == 8 and s["total_spend_cents"] == 7150                              # the lead is not a segment
    v = get(client, crm, "/segments", by="value").json()
    assert [(x["label"], x["customers"], x["spend_cents"]) for x in v["segments"]] == [
        ("Top 10% of customers", 1, 2700), ("Next 40%", 4, 3800), ("Bottom 50%", 2, 650)]
    assert get(client, crm, "/segments", by="nonsense").status_code == 422


# ---------------------------------------------------------------- table
def names(r):
    return [c["name"].split()[0] for c in r["items"]]


def test_table_lists_everything_with_the_documented_fields(client, crm):
    r = get(client, crm, "").json()
    assert r["total"] == 9 and len(r["items"]) == 9                                                   # includes the lead: it is a contact
    ann = next(c for c in r["items"] if c["name"] == "Ann Archer")
    assert ann["email"] == "ann@x.io" and ann["customer_id"].startswith("cus_") and ann["purchase_count"] == 3
    assert ann["lifetime_spend_cents"] == 600 and ann["first_purchase_at"].startswith("2025-12-10") and ann["spend_by_currency"] == {"usd": 600}
    hal = next(c for c in r["items"] if c["name"].startswith("Hal"))
    assert hal["spend_by_currency"] == {"eur": 1000, "usd": 250} and hal["lifetime_spend_cents"] == 250   # shown in the selected currency (usd)


def test_table_sorting_including_missing_values_last(client, crm):
    assert names(get(client, crm, "", sort="name", order="asc").json()) == ["Ann", "Bo", "Cy", "Di", "Ed", "Fay", "Gus", "Hal", "Ivy"]
    spend = get(client, crm, "", sort="spend", order="desc").json()["items"]
    assert [c["lifetime_spend_cents"] for c in spend][:2] == [2700, 2100]
    assert [(-c["lifetime_spend_cents"], c["id"]) for c in spend] == sorted((-c["lifetime_spend_cents"], c["id"]) for c in spend)   # ties are stable
    fp = names(get(client, crm, "", sort="first_purchase", order="asc").json())
    assert fp[:2] == ["Ivy", "Ed"] and set(fp[-2:]) == {"Fay", "Gus"}                                  # people who never paid sort last
    assert names(get(client, crm, "", sort="spend", order="desc", currency="eur").json())[0] == "Hal"
    assert get(client, crm, "", sort="bogus").status_code == 422


def test_table_filters(client, crm):
    f = lambda **kw: sorted(names(get(client, crm, "", **kw).json()))
    assert f(status="active") == ["Ed"] and f(status="canceled") == ["Di"] and f(status="trialing") == ["Gus"]
    assert f(status="none") == ["Ann", "Bo", "Cy", "Fay", "Hal", "Ivy"]
    assert f(min_spend=1000) == ["Di", "Ed"] and f(min_spend=400, max_spend=600) == ["Ann", "Bo", "Cy", "Ivy"] and f(max_spend=0) == ["Fay", "Gus"]
    assert f(has_purchases="false") == ["Fay", "Gus"] and len(f(has_purchases="true")) == 7
    assert f(inactive_days=30) == ["Ann", "Bo", "Cy", "Di", "Ed", "Hal", "Ivy"]                      # contacts created just now are not 'inactive'
    assert f(q="ann") == ["Ann"] and f(q="@X.IO") != [] and len(f(q="@x.io")) == 9 and f(q="Dunn") == ["Di"]
    assert get(client, crm, "", status="bogus").status_code == 422


def test_table_search_treats_wildcards_as_text(client, make_stripe_ws, sync_conn):
    w = make_stripe_ws()
    add_customer(sync_conn, w, "A_B Corp", ext="cus_one"); add_customer(sync_conn, w, "AxB Corp", ext="cus_two"); add_customer(sync_conn, w, "100% Pure", ext="cus_three")
    n = lambda q: sorted(c["name"] for c in get(client, w, "", q=q).json()["items"])
    assert n("A_B") == ["A_B Corp"] and n("100%") == ["100% Pure"] and n("%") == ["100% Pure"]


def test_table_paging(client, crm):
    seen, total = [], None
    for off, expected in [(0, 4), (4, 4), (8, 1), (12, 0)]:
        r = get(client, crm, "", limit=4, offset=off, sort="name", order="asc").json()
        assert len(r["items"]) == expected and r["total"] == 9                                        # total stays right even past the end
        seen += [c["id"] for c in r["items"]]
    assert len(seen) == 9 == len(set(seen))
    assert get(client, crm, "", limit=101).status_code == 422 and get(client, crm, "", offset=100001).status_code == 422


# ---------------------------------------------------------------- profile
def test_profile_shows_history_subscriptions_and_activity(client, crm, sync_conn):
    ann, hal, ed = crm["c"]["Ann"], crm["c"]["Hal"], crm["c"]["Ed"]
    add_tx(sync_conn, crm, type="refund", amount=50, at="2026-03-11T10:00:00", customer=ann)
    sync_conn.execute("insert into customer_activity(workspace_id, customer_id, type, description, occurred_at) values (%s,%s,'payment','Payment received','2026-03-10T10:00:00')", (crm["ws"], ann))
    rollup(sync_conn, crm)
    p = client.get(f"/workspaces/{crm['ws']}/customers/{ann}", headers=auth(crm["user"])).json()
    assert p["name"] == "Ann Archer" and p["purchase_count"] == 3 and p["subscriptions"] == [] and p["is_demo"] is False
    assert p["stats_by_currency"] == [{"currency": "usd", "paid_cents": 600, "refunded_cents": 50, "net_cents": 550, "payments": 3, "avg_payment_cents": 200}]
    assert len(p["recent_transactions"]) == 4 and p["recent_transactions"][0]["type"] == "refund" and p["has_more_transactions"] is False
    assert [a["type"] for a in p["activity"]] == ["payment"] and p["days_since_last_activity"] >= 0
    h = client.get(f"/workspaces/{crm['ws']}/customers/{hal}", headers=auth(crm["user"])).json()
    assert [(s["currency"], s["net_cents"]) for s in h["stats_by_currency"]] == [("eur", 1000), ("usd", 250)]
    e = client.get(f"/workspaces/{crm['ws']}/customers/{ed}", headers=auth(crm["user"])).json()
    assert len(e["subscriptions"]) == 1 and e["subscriptions"][0]["mrr_cents"] == 700 and e["subscription_status"] == "active"


def test_profile_is_private_to_its_workspace(client, crm, make_user, sync_conn):
    url = f"/workspaces/{crm['ws']}/customers/{crm['other_customer']}"
    assert client.get(url, headers=auth(crm["user"])).status_code == 404                              # another workspace's customer
    assert client.get(f"/workspaces/{crm['ws']}/customers/{crm['c']['Ann']}", headers=auth(make_user())).status_code == 404
    viewer = make_user()
    sync_conn.execute("insert into workspace_members(workspace_id,user_id,role) values (%s,%s,'viewer')", (crm["ws"], viewer))
    assert client.get(f"/workspaces/{crm['ws']}/customers/{crm['c']['Ann']}", headers=auth(viewer)).status_code == 200
    assert client.get(f"/workspaces/{crm['ws']}/customers/not-a-uuid", headers=auth(crm["user"])).status_code == 422


@pytest.mark.parametrize("path", ["/summary", "/growth", "/new-vs-returning", "/retention", "/segments", ""])
def test_every_customer_endpoint_requires_login_and_membership(client, stripe_ws, make_user, path):
    url = f"/workspaces/{stripe_ws['ws']}/customers{path}"
    assert client.get(url).status_code == 401 and client.get(url, headers=auth(make_user())).status_code == 404
    assert client.get(url, headers=auth(stripe_ws["user"])).status_code == 200


# ---------------------------------------------------------------- the cached totals themselves
def test_rollup_keeps_currencies_apart_and_picks_the_best_subscription_status(crm, sync_conn, make_stripe_ws):
    row = sync_conn.execute("select spend_by_currency, lifetime_spend_cents, purchase_count from customers where id=%s", (crm["c"]["Hal"],)).fetchone()
    assert row[0] == {"eur": 1000, "usd": 250} and row[1] == 1000 and row[2] == 2                    # old column = largest currency, never a sum
    w = make_stripe_ws()
    both, past, gone, only_incomplete = (add_customer(sync_conn, w, n) for n in ("both", "past", "gone", "inc"))
    add_sub(sync_conn, w, customer=both, status="canceled", canceled="2026-02-01T00:00:00"); add_sub(sync_conn, w, customer=both, status="active", started="2026-02-02T00:00:00")
    add_sub(sync_conn, w, customer=past, status="canceled", canceled="2026-02-01T00:00:00"); add_sub(sync_conn, w, customer=past, status="past_due", started="2026-02-02T00:00:00")
    add_sub(sync_conn, w, customer=gone, status="canceled", canceled="2026-02-01T00:00:00")
    add_sub(sync_conn, w, customer=only_incomplete, status="incomplete", started="2026-02-02T00:00:00")
    rollup(sync_conn, w)
    got = dict(sync_conn.execute("select name, subscription_status from customers where workspace_id=%s", (w["ws"],)).fetchall())
    assert got == {"both": "active", "past": "past_due", "gone": "canceled", "inc": "incomplete"}
    acq = dict(sync_conn.execute("select name, acquired_at is not null from customers where workspace_id=%s", (w["ws"],)).fetchall())
    assert acq == {"both": True, "past": True, "gone": True, "inc": False}                            # an incomplete signup is not a customer


def test_rollup_resets_when_records_disappear_and_is_repeatable(sync_conn, make_stripe_ws):
    w = make_stripe_ws()
    c = add_customer(sync_conn, w, "Temp")
    add_tx(sync_conn, w, customer=c, amount=700)
    rollup(sync_conn, w); rollup(sync_conn, w)
    assert sync_conn.execute("select purchase_count, spend_by_currency from customers where id=%s", (c,)).fetchone() == (1, {"usd": 700})
    sync_conn.execute("delete from revenue_transactions where customer_id=%s", (c,))
    rollup(sync_conn, w)
    assert sync_conn.execute("select purchase_count, spend_by_currency, first_purchase_at, acquired_at from customers where id=%s", (c,)).fetchone() == (0, {}, None, None)


# ---------------------------------------------------------------- scale
def test_handles_20000_customers_and_60000_payments(client, make_stripe_ws, sync_conn):
    import time
    w = make_stripe_ws()
    sync_conn.execute(
        """insert into customers(workspace_id, integration_id, source, external_id, name, email, created_at)
           select %s, %s, 'stripe', 'bulk_c_' || g, 'Customer ' || g, 'c' || g || '@bulk.io', timestamptz '2025-01-01' + (g * interval '30 minutes')
           from generate_series(1, 20000) g""", (w["ws"], w["integ"]))
    sync_conn.execute(
        """insert into revenue_transactions(workspace_id, integration_id, customer_id, source, external_id, type, status, amount_cents, currency, occurred_at)
           select %s, %s, c.id, 'stripe', 'bulk_t_' || c.external_id || '_' || k, 'payment', 'succeeded', 1000, 'usd', c.created_at + (k * interval '20 days')
           from customers c cross join generate_series(0, 2) k where c.workspace_id = %s""", (w["ws"], w["integ"], w["ws"]))
    sync_conn.execute("analyze customers"); sync_conn.execute("analyze revenue_transactions")
    t0 = time.time(); rollup(sync_conn, w); t_rollup = time.time() - t0
    rng = {"from": "2025-01-01", "to": "2026-04-30"}
    t0 = time.time()
    s = get(client, w, "/summary", **rng).json()
    g = get(client, w, "/growth", interval="month", **rng).json()
    nr = get(client, w, "/new-vs-returning", interval="month", **rng).json()
    seg = get(client, w, "/segments").json()
    page = get(client, w, "", sort="spend", order="desc", limit=50).json()
    found = get(client, w, "", q="Customer 19999").json()
    elapsed = time.time() - t0
    assert s["current"]["total_customers"] == 20000 and g["points"][-1]["total_customers"] == 20000
    assert sum(p["new_paying"] for p in nr["points"]) == 20000 and seg["total_customers"] == 20000
    assert page["total"] == 20000 and len(page["items"]) == 50 and [c["name"] for c in found["items"]] == ["Customer 19999"]
    print(f"\nrollup of 20,000 customers: {t_rollup:.2f}s; six API calls: {elapsed:.2f}s")
    assert t_rollup < 15 and elapsed < 6, f"too slow: rollup {t_rollup:.1f}s, api {elapsed:.1f}s"
