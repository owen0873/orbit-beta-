import uuid
from datetime import datetime, timedelta, timezone

import httpx
import pytest

from app.config import get_settings
from app.integrations.stripe.backfill import SyncAlreadyRunning, run_stripe_sync, start_sync
from app.integrations.stripe.client import StripeClient, set_client_factory
from tests import stripe_fixtures as fx
from tests.helpers import with_pool


def install(handler, **kw):
    async def nosleep(_):
        return None
    set_client_factory(lambda acct: StripeClient("sk", account=acct, sleep=nosleep, transport=httpx.MockTransport(handler), **kw))


def listing(items, more=False):
    return httpx.Response(200, json={"data": items, "has_more": more})


def stripe_api(requests=None):
    """A tiny fake Stripe account: 2 customers (paged), 1 subscription, 2 charges, 1 refund."""
    def handler(req):
        if requests is not None:
            requests.append((req.url.path, dict(req.url.params)))
        p, q = req.url.path, req.url.params
        if p == "/v1/customers":
            return listing([fx.customer(id="cus_1")], True) if "starting_after" not in q else listing([fx.customer(id="cus_2", name="Bo", email="bo@x.io")])
        if p == "/v1/subscriptions":
            return listing([fx.subscription(id="sub_1", customer="cus_1", unit_amount=4900)])
        if p == "/v1/charges":
            return listing([fx.charge(id="ch_1", customer="cus_1", amount=5000), fx.charge(id="ch_2", customer="cus_2", amount=2000)])
        if p == "/v1/refunds":
            return listing([fx.refund(id="re_1", charge="ch_1", amount=500)])
        return httpx.Response(404, json={"error": {"message": "nope"}})
    return handler


def sync(db_url, w, kind="backfill"):
    async def go(pool):
        run_id = await start_sync(pool, w["ws"], w["integ"], kind)
        await run_stripe_sync(pool, get_settings(), run_id)
        return run_id
    return with_pool(db_url, go)


def counts(conn, w):
    return {t: conn.execute(f"select count(*) from {t} where workspace_id=%s", (w["ws"],)).fetchone()[0]
            for t in ("customers", "revenue_subscriptions", "revenue_transactions")}


def test_backfill_imports_everything_and_is_idempotent(db_url, stripe_ws, sync_conn):
    install(stripe_api())
    run_id = sync(db_url, stripe_ws)
    status, stats = sync_conn.execute("select status, stats from sync_runs where id=%s", (run_id,)).fetchone()
    assert status == "succeeded" and stats == {"customers": 2, "subscriptions": 1, "charges": 2, "refunds": 1, "skipped": 0}
    first = counts(sync_conn, stripe_ws)
    assert first == {"customers": 2, "revenue_subscriptions": 1, "revenue_transactions": 3}
    spend = dict(sync_conn.execute("select external_id, lifetime_spend_cents from customers where workspace_id=%s", (stripe_ws["ws"],)).fetchall())
    assert spend == {"cus_1": 4500, "cus_2": 2000}                                   # 5000 - 500 refund; 2000
    assert sync_conn.execute("select last_synced_at is not null from connected_integrations where id=%s", (stripe_ws["integ"],)).fetchone()[0]
    sync(db_url, stripe_ws, "manual")                                                # run it again
    assert counts(sync_conn, stripe_ws) == first                                     # nothing duplicated
    assert sync_conn.execute("select count(*) from customer_activity where workspace_id=%s", (stripe_ws["ws"],)).fetchone()[0] == \
        sync_conn.execute("select count(distinct (customer_id, type, external_id)) from customer_activity where workspace_id=%s", (stripe_ws["ws"],)).fetchone()[0]


def test_one_bad_record_is_skipped_not_fatal(db_url, stripe_ws, sync_conn):
    base = stripe_api()

    def handler(req):
        if req.url.path == "/v1/charges":
            return listing([{"id": "ch_bad", "object": "charge"}, fx.charge(id="ch_ok", customer="cus_1", amount=700)])
        return base(req)
    install(handler)
    run_id = sync(db_url, stripe_ws)
    status, stats = sync_conn.execute("select status, stats from sync_runs where id=%s", (run_id,)).fetchone()
    assert status == "succeeded" and stats["skipped"] == 1 and stats["charges"] == 1 and "charges:" in stats["first_skip_reason"]
    assert sync_conn.execute("select count(*) from revenue_transactions where external_id='ch_ok' and workspace_id=%s", (stripe_ws["ws"],)).fetchone()[0] == 1


def test_stripe_outage_marks_run_failed_but_keeps_integration_connected(db_url, stripe_ws, sync_conn):
    install(lambda req: httpx.Response(500, json={"error": {"message": "stripe is down"}}), max_retries=1)
    run_id = sync(db_url, stripe_ws)
    status, error = sync_conn.execute("select status, error from sync_runs where id=%s", (run_id,)).fetchone()
    assert status == "failed" and "500" in error
    integ_status, last_error = sync_conn.execute("select status, last_error from connected_integrations where id=%s", (stripe_ws["integ"],)).fetchone()
    assert integ_status == "connected" and "500" in last_error


def test_revoked_access_marks_integration_as_error(db_url, stripe_ws, sync_conn):
    install(lambda req: httpx.Response(403, json={"error": {"code": "account_invalid", "message": "revoked"}}))
    sync(db_url, stripe_ws)
    assert sync_conn.execute("select status from connected_integrations where id=%s", (stripe_ws["integ"],)).fetchone()[0] == "error"


def test_manual_sync_only_asks_for_recent_history(db_url, stripe_ws, sync_conn):
    sync_conn.execute("update connected_integrations set last_synced_at = now() - interval '2 days' where id=%s", (stripe_ws["integ"],))
    seen = []
    install(stripe_api(seen))
    sync(db_url, stripe_ws, "manual")
    since = int(next(q["created[gte]"] for p, q in seen if p == "/v1/charges"))
    expected = (datetime.now(timezone.utc) - timedelta(days=3)).timestamp()      # last sync minus a day of overlap
    assert abs(since - expected) < 120


def test_only_one_sync_runs_at_a_time_and_stale_runs_are_reaped(db_url, stripe_ws, sync_conn):
    async def go(pool):
        await start_sync(pool, stripe_ws["ws"], stripe_ws["integ"], "manual")
        with pytest.raises(SyncAlreadyRunning):
            await start_sync(pool, stripe_ws["ws"], stripe_ws["integ"], "manual")
    with_pool(db_url, go)
    sync_conn.execute("update sync_runs set started_at = now() - interval '2 hours' where integration_id=%s", (stripe_ws["integ"],))

    async def again(pool):
        return await start_sync(pool, stripe_ws["ws"], stripe_ws["integ"], "manual")        # allowed: the old run was crashed/stale
    with_pool(db_url, again)
    statuses = sorted(r[0] for r in sync_conn.execute("select status from sync_runs where integration_id=%s", (stripe_ws["integ"],)).fetchall())
    assert statuses == ["failed", "running"]
