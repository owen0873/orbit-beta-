import pytest

from scripts import seed_demo
from tests.conftest import make_token


def test_seed_creates_a_flagged_demo_workspace_the_api_can_read(client, sync_conn, make_user):
    user = make_user()
    import psycopg, os
    with psycopg.connect(os.environ["DATABASE_URL"]) as conn:
        ws = seed_demo.seed(conn, user)
        conn.commit()
    h = {"Authorization": f"Bearer {make_token(user)}"}
    assert sync_conn.execute("select is_demo from workspaces where id=%s", (ws,)).fetchone()[0] is True
    s = client.get(f"/workspaces/{ws}/revenue/summary", headers=h).json()
    assert s["is_demo"] is True and s["data_status"]["stripe_connected"] is False and s["data_status"]["has_transactions"] is True
    assert s["current"]["net_revenue"] > 0
    cs = client.get(f"/workspaces/{ws}/customers/summary", params={"from": "2020-01-01", "to": "2099-01-01"}).status_code
    assert cs in (401, 422)                                                                      # no token / bad range, but never a crash
    c = client.get(f"/workspaces/{ws}/customers/summary", headers=h).json()
    assert c["current"]["total_customers"] > 50 and c["is_demo"] is True
    assert client.get(f"/workspaces/{ws}/customers/retention", headers=h).json()["cohorts"]
    e = client.post(f"/workspaces/{ws}/expenses", headers=h, json={"category": "x", "amount_cents": 100, "currency": "usd", "incurred_on": "2026-01-01"})
    assert e.status_code == 409                                                                   # demo data can't be edited
    # example.com only: nothing here can be a real person's address
    assert sync_conn.execute("select count(*) from customers where workspace_id=%s and email not like '%%@example.com'", (ws,)).fetchone()[0] == 0


def test_seed_refuses_remote_databases_unless_asked():
    with pytest.raises(SystemExit):
        seed_demo.guard_database("postgresql://u:p@db.example.supabase.co:5432/postgres", allow_remote=False)
    seed_demo.guard_database("postgresql://u:p@127.0.0.1:5432/x", allow_remote=False)
    seed_demo.guard_database("postgresql://u:p@db.example.supabase.co:5432/postgres", allow_remote=True)
