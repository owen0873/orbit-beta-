"""Test setup. Database tests need TEST_DATABASE_URL pointing at a THROWAWAY database whose name
contains 'test' (the suite refuses to run otherwise). Migrations are applied automatically."""
import os
import pathlib
import uuid

import jwt
import psycopg
import pytest
from cryptography.fernet import Fernet

JWT_SECRET = "test-secret-test-secret-test-secret-123"
TEST_DB = os.environ.get("TEST_DATABASE_URL")

os.environ["DATABASE_URL"] = TEST_DB or "postgresql://invalid:invalid@127.0.0.1:1/none"
os.environ["SUPABASE_JWT_SECRET"] = JWT_SECRET
os.environ["ENCRYPTION_KEY"] = Fernet.generate_key().decode()
os.environ["STATE_SIGNING_KEY"] = "s" * 48
os.environ["INBOX_POLL_SECONDS"] = "3600"
os.environ["STRIPE_SECRET_KEY"] = "sk_test_platform"
os.environ["STRIPE_CONNECT_CLIENT_ID"] = "ca_test"
os.environ["STRIPE_CONNECT_WEBHOOK_SECRET"] = "whsec_test_connect"
os.environ["STRIPE_PLATFORM_WEBHOOK_SECRET"] = "whsec_test_platform"
os.environ["FRONTEND_ORIGIN"] = "http://frontend.test"
os.environ["BACKEND_PUBLIC_URL"] = "http://backend.test"

MIGRATIONS = sorted((pathlib.Path(__file__).parent.parent / "migrations").glob("*.sql"))
STUB = """
do $$ begin
  if to_regclass('auth.users') is null then
    create schema if not exists auth;
    create table auth.users(id uuid primary key default gen_random_uuid());
    create function auth.uid() returns uuid language sql stable as
      $f$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $f$;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
end $$;
"""


def make_token(user_id, *, secret=JWT_SECRET, aud="authenticated", exp_in=3600, alg="HS256"):
    import time
    return jwt.encode({"sub": str(user_id), "aud": aud, "exp": int(time.time()) + exp_in, "email": "u@example.com"},
                      secret, algorithm=alg)


@pytest.fixture(scope="session")
def db_url():
    if not TEST_DB:
        pytest.skip("Set TEST_DATABASE_URL to a throwaway database to run database tests")
    name = psycopg.conninfo.conninfo_to_dict(TEST_DB).get("dbname", "")
    assert "test" in name, f"Refusing to run tests against database '{name}': name must contain 'test'"
    with psycopg.connect(TEST_DB, autocommit=True) as conn:
        conn.execute(STUB)
        for path in MIGRATIONS:
            conn.execute(path.read_text())
        # Start every run from a clean slate (the database is throwaway by contract; see the name guard above).
        conn.execute("delete from billing.orbit_subscriptions; delete from public.webhook_events; delete from public.workspaces;")
    return TEST_DB


@pytest.fixture
def sync_conn(db_url):
    with psycopg.connect(db_url, autocommit=True) as conn:
        yield conn


@pytest.fixture
def make_user(sync_conn):
    def _make():
        uid = uuid.uuid4()
        sync_conn.execute("insert into auth.users(id) values (%s)", (uid,))
        return uid
    return _make


@pytest.fixture
def client(db_url):
    from fastapi.testclient import TestClient
    from app.main import create_app
    with TestClient(create_app(), follow_redirects=False) as c:
        yield c


@pytest.fixture
def make_stripe_ws(sync_conn, make_user):
    """Factory: a workspace (own user) with a connected Stripe account. Returns a dict of ids."""
    def _make(livemode=False):
        uid = make_user()
        ws = sync_conn.execute("insert into workspaces(name, owner_id) values ('Shop', %s) returning id", (uid,)).fetchone()[0]
        acct = "acct_" + uuid.uuid4().hex[:12]
        integ = sync_conn.execute(
            """insert into connected_integrations(workspace_id, provider, status, external_account_id, display_name, sync_cursor)
               values (%s, 'stripe', 'connected', %s, 'Shop', %s) returning id""",
            (ws, acct, '{"livemode": %s}' % str(livemode).lower())).fetchone()[0]
        return {"user": uid, "ws": ws, "acct": acct, "integ": integ}
    return _make


@pytest.fixture
def stripe_ws(make_stripe_ws):
    return make_stripe_ws()


@pytest.fixture(autouse=True)
def no_real_stripe():
    """Tests must never reach the real Stripe API: default every client to 404s unless a test overrides it."""
    import httpx
    from app.integrations.stripe.client import StripeClient, set_client_factory
    set_client_factory(lambda acct: StripeClient(
        "sk_test", account=acct, sleep=_nosleep,
        transport=httpx.MockTransport(lambda r: httpx.Response(404, json={"error": {"code": "resource_missing", "message": "stub"}}))))
    yield
    set_client_factory(None)


async def _nosleep(_):
    return None
