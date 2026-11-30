import json
import time

import httpx
import pytest

from app.integrations.stripe.client import StripeClient, set_client_factory
from tests import stripe_fixtures as fx

CONNECT, PLATFORM = "whsec_test_connect", "whsec_test_platform"


def post(client, event, *, secret=CONNECT, path="/webhooks/stripe", t=None):
    body = json.dumps(event).encode()
    return client.post(path, content=body, headers={"stripe-signature": fx.sign(body, secret, t), "content-type": "application/json"})


def q1(conn, sql, *a):
    row = conn.execute(sql, a).fetchone()
    return row


def test_bad_signature_rejected_and_nothing_stored(client, stripe_ws, sync_conn):
    e = fx.evt("customer.created", fx.customer(), account=stripe_ws["acct"])
    assert post(client, e, secret="wrong").status_code == 400
    assert post(client, e, t=int(time.time()) - 4000).status_code == 400          # replayed old delivery
    assert client.post("/webhooks/stripe", content=b"{}").status_code == 400      # no signature at all
    assert q1(sync_conn, "select count(*) from webhook_events where event_id=%s", e["id"])[0] == 0


def test_signed_but_malformed_body_is_400(client):
    body = b"not json"
    r = client.post("/webhooks/stripe", content=body, headers={"stripe-signature": fx.sign(body, CONNECT)})
    assert r.status_code == 400


def test_customer_and_charge_build_customer_totals(client, stripe_ws, sync_conn):
    w = stripe_ws
    assert post(client, fx.evt("customer.created", fx.customer(id="cus_a"), account=w["acct"])).json() == {"received": True, "duplicate": False}
    post(client, fx.evt("charge.succeeded", fx.charge(id="ch_a", customer="cus_a", amount=5000), account=w["acct"]))
    spend, purchases, name, email, first, cid = q1(
        sync_conn, """select lifetime_spend_cents, purchase_count, name, email, first_purchase_at, id
                      from customers where workspace_id=%s and external_id='cus_a'""", w["ws"])
    assert (spend, purchases, name, email) == (5000, 1, "Ann Lee", "ann@example.com") and first is not None
    assert q1(sync_conn, "select count(*) from customer_activity where customer_id=%s", cid)[0] == 2   # created + payment


def test_duplicate_delivery_counts_once(client, stripe_ws, sync_conn):
    w = stripe_ws
    e = fx.evt("charge.succeeded", fx.charge(id="ch_d", customer="cus_d", amount=5000), account=w["acct"])
    assert post(client, e).json()["duplicate"] is False
    assert post(client, e).json()["duplicate"] is True
    assert q1(sync_conn, "select count(*) from revenue_transactions where workspace_id=%s", w["ws"])[0] == 1
    assert q1(sync_conn, "select lifetime_spend_cents, purchase_count from customers where workspace_id=%s", w["ws"]) == (5000, 1)


def test_refund_reduces_spend_and_refund_before_charge_is_linked(client, stripe_ws, sync_conn):
    w, re_id, ch_id, cus = stripe_ws, fx.rid("re"), fx.rid("ch"), fx.rid("cus")
    post(client, fx.evt("refund.created", fx.refund(id=re_id, charge=ch_id, amount=1500), account=w["acct"]))   # arrives FIRST
    linked = "select customer_id is not null from revenue_transactions where workspace_id=%s and external_id=%s"
    assert q1(sync_conn, linked, w["ws"], re_id)[0] is False                          # no customer known yet
    post(client, fx.evt("charge.succeeded", fx.charge(id=ch_id, customer=cus, amount=5000), account=w["acct"]))
    assert q1(sync_conn, linked, w["ws"], re_id)[0] is True                           # linked once the charge arrived
    post(client, fx.evt("refund.updated", fx.refund(id=re_id, charge=ch_id, amount=1500), account=w["acct"]))   # triggers rollup
    assert q1(sync_conn, "select lifetime_spend_cents from customers where workspace_id=%s and external_id=%s", w["ws"], cus)[0] == 3500


def test_older_event_cannot_overwrite_newer(client, stripe_ws, sync_conn):
    w, now = stripe_ws, int(time.time())
    post(client, fx.evt("customer.updated", fx.customer(id="cus_o", name="Newer Name"), account=w["acct"], created=now))
    post(client, fx.evt("customer.updated", fx.customer(id="cus_o", name="Older Name"), account=w["acct"], created=now - 500))
    assert q1(sync_conn, "select name from customers where workspace_id=%s and external_id='cus_o'", w["ws"])[0] == "Newer Name"


def test_subscription_mrr_and_cancellation(client, stripe_ws, sync_conn):
    w, now = stripe_ws, int(time.time())
    post(client, fx.evt("customer.subscription.created", fx.subscription(id="sub_m", customer="cus_s", unit_amount=4900), account=w["acct"], created=now))
    post(client, fx.evt("customer.subscription.created", fx.subscription(id="sub_y", customer="cus_s", unit_amount=120000, interval="year", nickname="Annual"), account=w["acct"], created=now))
    rows = dict(sync_conn.execute("select external_id, mrr_cents from revenue_subscriptions where workspace_id=%s", (w["ws"],)).fetchall())
    assert rows == {"sub_m": 4900, "sub_y": 10000}
    post(client, fx.evt("customer.subscription.deleted", fx.subscription(id="sub_m", customer="cus_s", status="canceled"), account=w["acct"], created=now + 10))
    assert q1(sync_conn, "select status from revenue_subscriptions where external_id='sub_m' and workspace_id=%s", w["ws"])[0] == "canceled"
    assert q1(sync_conn, "select count(*) from customer_activity where type='subscription_canceled' and workspace_id=%s", w["ws"])[0] == 1


def test_unknown_account_is_ignored_and_stores_no_data(client, stripe_ws, sync_conn):
    e = fx.evt("charge.succeeded", fx.charge(id="ch_u", customer="cus_u"), account="acct_nobody")
    post(client, e)
    assert q1(sync_conn, "select status from webhook_events where event_id=%s", e["id"])[0] == "ignored"
    assert q1(sync_conn, "select count(*) from revenue_transactions where workspace_id=%s", stripe_ws["ws"])[0] == 0


def test_workspaces_are_isolated(client, make_stripe_ws, sync_conn):
    a, b = make_stripe_ws(), make_stripe_ws()
    post(client, fx.evt("charge.succeeded", fx.charge(id="ch_iso_a", customer="cus_iso", amount=111), account=a["acct"]))
    post(client, fx.evt("charge.succeeded", fx.charge(id="ch_iso_b", customer="cus_iso", amount=222), account=b["acct"]))
    got = dict(sync_conn.execute("select workspace_id::text, sum(amount_cents) from revenue_transactions where external_id in ('ch_iso_a','ch_iso_b') group by 1").fetchall())
    assert got == {str(a["ws"]): 111, str(b["ws"]): 222}
    # same Stripe customer id in both workspaces -> two separate customer rows
    assert q1(sync_conn, "select count(*) from customers where external_id='cus_iso'")[0] == 2


def test_livemode_mismatch_is_ignored(client, make_stripe_ws, sync_conn):
    w = make_stripe_ws(livemode=False)
    e = fx.evt("charge.succeeded", fx.charge(id="ch_live"), account=w["acct"], livemode=True)
    post(client, e)
    assert q1(sync_conn, "select status from webhook_events where event_id=%s", e["id"])[0] == "ignored"
    assert q1(sync_conn, "select count(*) from revenue_transactions where workspace_id=%s", w["ws"])[0] == 0


def test_deauthorized_event_disconnects(client, stripe_ws, sync_conn):
    post(client, fx.evt("account.application.deauthorized", {"id": "ca_x", "object": "application"}, account=stripe_ws["acct"]))
    assert q1(sync_conn, "select status from connected_integrations where id=%s", stripe_ws["integ"])[0] == "disconnected"


def test_handler_failure_is_recorded_for_retry(client, stripe_ws, sync_conn):
    e = fx.evt("charge.succeeded", {"id": "ch_bad", "object": "charge"}, account=stripe_ws["acct"])   # missing fields
    post(client, e)
    status, attempts, error = q1(sync_conn, "select status, attempts, error from webhook_events where event_id=%s", e["id"])
    assert status == "failed" and attempts == 1 and "MappingError" in error


def test_charge_product_resolved_from_invoice_and_subscription(client, stripe_ws, sync_conn):
    w, now = stripe_ws, int(time.time())

    def api(req):
        if req.url.path == "/v1/invoices/in_1":
            return httpx.Response(200, json={"id": "in_1", "subscription": "sub_p", "lines": {"data": [{"description": "ignored"}]}})
        return httpx.Response(404, json={"error": {"message": "x"}})
    set_client_factory(lambda acct: StripeClient("sk", account=acct, transport=httpx.MockTransport(api)))
    post(client, fx.evt("customer.subscription.created", fx.subscription(id="sub_p", customer="cus_p", nickname="Pro Plan"), account=w["acct"], created=now))
    post(client, fx.evt("charge.succeeded", fx.charge(id="ch_p", customer="cus_p", invoice="in_1"), account=w["acct"], created=now))
    assert q1(sync_conn, "select product_name, subscription_id is not null from revenue_transactions where workspace_id=%s and external_id='ch_p'", w["ws"]) == ("Pro Plan", True)


def test_platform_and_connect_data_never_mix(client, stripe_ws, sync_conn):
    w = stripe_ws
    sub = fx.subscription(id="sub_orbit", customer="cus_orbit"); sub["metadata"] = {"workspace_id": str(w["ws"]), "plan": "team"}
    # right endpoint, right secret: ORBIT's own billing
    assert post(client, {**fx.evt("customer.subscription.created", sub, account=None), "account": None}, secret=PLATFORM, path="/webhooks/stripe-platform").status_code == 200
    assert q1(sync_conn, "select plan, status from billing.orbit_subscriptions where workspace_id=%s", w["ws"]) == ("team", "active")
    assert q1(sync_conn, "select count(*) from revenue_subscriptions where workspace_id=%s", w["ws"])[0] == 0   # NOT customer revenue
    # secrets are not interchangeable
    assert post(client, fx.evt("customer.created", fx.customer(), account="x"), secret=CONNECT, path="/webhooks/stripe-platform").status_code == 400
    assert post(client, fx.evt("customer.created", fx.customer(), account="x"), secret=PLATFORM, path="/webhooks/stripe").status_code == 400
    # a connected-account event sent to the platform endpoint is ignored
    e = fx.evt("charge.succeeded", fx.charge(id="ch_wrong_endpoint", customer="cus_w"), account=w["acct"])
    post(client, e, secret=PLATFORM, path="/webhooks/stripe-platform")
    assert q1(sync_conn, "select count(*) from revenue_transactions where workspace_id=%s", w["ws"])[0] == 0
    # an event with no connected account sent to the Connect endpoint never touches customer data
    e2 = fx.evt("charge.succeeded", fx.charge(id="ch_platform_own", customer="cus_po"), account=None)
    post(client, e2)
    assert q1(sync_conn, "select count(*) from revenue_transactions where workspace_id=%s", w["ws"])[0] == 0
