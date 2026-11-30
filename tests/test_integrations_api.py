import httpx
import pytest
from urllib.parse import parse_qs, urlparse

from app.config import get_settings
from app.integrations.stripe import oauth
from app.integrations.stripe.client import StripeClient, set_client_factory
from app.security.signing import sign_state
from tests import stripe_fixtures as fx
from tests.conftest import make_token


def auth(uid):
    return {"Authorization": f"Bearer {make_token(uid)}"}


def add_member(conn, w, user, role):
    conn.execute("insert into workspace_members(workspace_id,user_id,role) values (%s,%s,%s)", (w["ws"], user, role))


def state_for(ws, uid):
    return sign_state({"ws": str(ws), "uid": str(uid), "n": "x"}, get_settings().state_signing_key)


def fake_stripe(name="Cool Shop"):
    def handler(req):
        if req.url.path == "/v1/account":
            return httpx.Response(200, json={"business_profile": {"name": name}})
        if req.url.path.startswith("/v1/"):
            return httpx.Response(200, json={"data": [], "has_more": False})
        return httpx.Response(404, json={"error": {"message": "x"}})
    set_client_factory(lambda acct: StripeClient("sk", account=acct, transport=httpx.MockTransport(handler)))


def test_list_requires_membership(client, stripe_ws, make_user):
    ok = client.get(f"/workspaces/{stripe_ws['ws']}/integrations", headers=auth(stripe_ws["user"]))
    assert ok.status_code == 200 and ok.json()[0]["provider"] == "stripe" and ok.json()[0]["external_account_id"] == stripe_ws["acct"]
    assert client.get(f"/workspaces/{stripe_ws['ws']}/integrations", headers=auth(make_user())).status_code == 404
    assert client.get(f"/workspaces/{stripe_ws['ws']}/integrations").status_code == 401


def test_connect_returns_authorize_url_with_verifiable_state(client, stripe_ws):
    r = client.post(f"/workspaces/{stripe_ws['ws']}/integrations/stripe/connect", headers=auth(stripe_ws["user"]))
    assert r.status_code == 200
    u = urlparse(r.json()["url"]); q = parse_qs(u.query)
    assert u.netloc == "connect.stripe.com" and q["client_id"] == ["ca_test"] and q["scope"] == ["read_only"]
    assert q["redirect_uri"] == ["http://backend.test/integrations/stripe/callback"]
    from app.security.signing import verify_state
    assert verify_state(q["state"][0], get_settings().state_signing_key)["ws"] == str(stripe_ws["ws"])


def test_connect_needs_admin_and_refuses_demo(client, stripe_ws, make_user, sync_conn):
    viewer = make_user(); add_member(sync_conn, stripe_ws, viewer, "viewer")
    assert client.post(f"/workspaces/{stripe_ws['ws']}/integrations/stripe/connect", headers=auth(viewer)).status_code == 403
    sync_conn.execute("update workspaces set is_demo = true where id=%s", (stripe_ws["ws"],))
    assert client.post(f"/workspaces/{stripe_ws['ws']}/integrations/stripe/connect", headers=auth(stripe_ws["user"])).status_code == 409


def test_callback_connects_account_and_starts_backfill(client, make_user, sync_conn, monkeypatch):
    uid = make_user()
    ws = sync_conn.execute("insert into workspaces(name, owner_id) values ('New', %s) returning id", (uid,)).fetchone()[0]
    async def fake_exchange(settings, code, **kw):
        assert code == "ac_123"
        return {"stripe_user_id": "acct_fresh1", "livemode": False}
    monkeypatch.setattr(oauth, "exchange_code", fake_exchange)
    fake_stripe()
    r = client.get("/integrations/stripe/callback", params={"code": "ac_123", "state": state_for(ws, uid)})
    assert r.status_code == 303 and r.headers["location"] == "http://frontend.test/integrations?stripe=connected"
    status, name, mode = sync_conn.execute("select status, display_name, sync_cursor->>'livemode' from connected_integrations where workspace_id=%s", (ws,)).fetchone()
    assert (status, name, mode) == ("connected", "Cool Shop", "false")
    assert sync_conn.execute("select status from sync_runs where workspace_id=%s", (ws,)).fetchone()[0] == "succeeded"   # backfill ran


@pytest.mark.parametrize("params,reason", [
    ({"error": "access_denied"}, "denied"),
    ({"code": "c"}, "missing_code"),
    ({"code": "c", "state": "forged"}, "invalid_state"),
])
def test_callback_rejects_bad_requests(client, params, reason):
    r = client.get("/integrations/stripe/callback", params=params)
    assert r.status_code == 303 and f"reason={reason}" in r.headers["location"]


def test_callback_rejects_non_admin_exchange_failure_and_already_connected(client, make_stripe_ws, make_user, sync_conn, monkeypatch):
    other = make_stripe_ws()                                     # this Stripe account already feeds another workspace
    uid = make_user()
    ws = sync_conn.execute("insert into workspaces(name, owner_id) values ('Mine', %s) returning id", (uid,)).fetchone()[0]
    viewer = make_user(); sync_conn.execute("insert into workspace_members(workspace_id,user_id,role) values (%s,%s,'viewer')", (ws, viewer))
    async def good(settings, code, **kw): return {"stripe_user_id": other["acct"], "livemode": False}
    monkeypatch.setattr(oauth, "exchange_code", good)
    fake_stripe()
    assert "reason=forbidden" in client.get("/integrations/stripe/callback", params={"code": "c", "state": state_for(ws, viewer)}).headers["location"]
    assert "reason=already_connected" in client.get("/integrations/stripe/callback", params={"code": "c", "state": state_for(ws, uid)}).headers["location"]
    assert sync_conn.execute("select count(*) from connected_integrations where workspace_id=%s", (ws,)).fetchone()[0] == 0
    async def bad(settings, code, **kw):
        from app.integrations.stripe.client import StripeAPIError
        raise StripeAPIError(400, "invalid_grant", "bad code")
    monkeypatch.setattr(oauth, "exchange_code", bad)
    assert "reason=exchange_failed" in client.get("/integrations/stripe/callback", params={"code": "c", "state": state_for(ws, uid)}).headers["location"]


def test_manual_sync_permissions_isolation_and_single_flight(client, make_stripe_ws, make_user, sync_conn):
    a, b = make_stripe_ws(), make_stripe_ws()
    fake_stripe()
    member, viewer = make_user(), make_user()
    add_member(sync_conn, a, member, "member"); add_member(sync_conn, a, viewer, "viewer")
    url = f"/workspaces/{a['ws']}/integrations/{a['integ']}/sync"
    assert client.post(url, headers=auth(viewer)).status_code == 403
    assert client.post(f"/workspaces/{a['ws']}/integrations/{b['integ']}/sync", headers=auth(a["user"])).status_code == 404   # other workspace's integration
    assert client.post(f"/workspaces/{b['ws']}/integrations/{b['integ']}/sync", headers=auth(a["user"])).status_code == 404   # other workspace
    assert client.post(url, headers=auth(member)).status_code == 202
    sync_conn.execute("insert into sync_runs(workspace_id,integration_id,kind) values (%s,%s,'manual')", (a["ws"], a["integ"]))
    assert client.post(url, headers=auth(a["user"])).status_code == 409
    runs = client.get(f"/workspaces/{a['ws']}/integrations/{a['integ']}/sync-runs", headers=auth(viewer)).json()
    assert {r["status"] for r in runs} >= {"running", "succeeded"}


def test_disconnect_keeps_data_by_default_and_can_erase_it(client, make_stripe_ws, make_user, sync_conn, monkeypatch):
    called = []
    async def fake_deauth(settings, account, **kw): called.append(account)
    monkeypatch.setattr(oauth, "deauthorize", fake_deauth)
    keep, wipe = make_stripe_ws(), make_stripe_ws()
    for w in (keep, wipe):
        cid = sync_conn.execute("insert into customers(workspace_id,integration_id,source,external_id) values (%s,%s,'stripe','cus_z') returning id", (w["ws"], w["integ"])).fetchone()[0]
        sync_conn.execute("""insert into revenue_transactions(workspace_id,integration_id,customer_id,source,external_id,type,status,amount_cents,currency,occurred_at)
                             values (%s,%s,%s,'stripe','ch_z','payment','succeeded',100,'usd',now())""", (w["ws"], w["integ"], cid))
    viewer = make_user(); add_member(sync_conn, keep, viewer, "viewer")
    assert client.delete(f"/workspaces/{keep['ws']}/integrations/{keep['integ']}", headers=auth(viewer)).status_code == 403
    assert client.delete(f"/workspaces/{keep['ws']}/integrations/{keep['integ']}", headers=auth(keep["user"])).status_code == 204
    assert client.delete(f"/workspaces/{wipe['ws']}/integrations/{wipe['integ']}?delete_data=true", headers=auth(wipe["user"])).status_code == 204
    assert called == [keep["acct"], wipe["acct"]]
    n = lambda w, t: sync_conn.execute(f"select count(*) from {t} where workspace_id=%s", (w["ws"],)).fetchone()[0]
    assert (n(keep, "customers"), n(keep, "revenue_transactions")) == (1, 1)         # kept
    assert (n(wipe, "customers"), n(wipe, "revenue_transactions")) == (0, 0)         # erased
    assert sync_conn.execute("select status from connected_integrations where id=%s", (keep["integ"],)).fetchone()[0] == "disconnected"
    assert client.get(f"/workspaces/{keep['ws']}/integrations", headers=auth(keep["user"])).json() == []
