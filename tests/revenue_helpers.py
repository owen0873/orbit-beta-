import json
import uuid
from datetime import datetime, timezone


def dt(s: str) -> datetime:
    return datetime.fromisoformat(s).replace(tzinfo=timezone.utc)


def add_customer(conn, w, name="Ann Lee", email=None, ext=None):
    return conn.execute(
        "insert into customers(workspace_id, integration_id, source, external_id, name, email) values (%s,%s,'stripe',%s,%s,%s) returning id",
        (w["ws"], w["integ"], ext or "cus_" + uuid.uuid4().hex[:10], name, email)).fetchone()[0]


def add_tx(conn, w, *, type="payment", amount=1000, at="2026-03-05T12:00:00", status="succeeded", currency="usd",
           customer=None, product=None, source="stripe", sub=None, desc=None, meta=None):
    return conn.execute(
        """insert into revenue_transactions(workspace_id, integration_id, customer_id, subscription_id, source, external_id, type,
             status, amount_cents, currency, product_name, description, occurred_at, metadata)
           values (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) returning id""",
        (w["ws"], w["integ"], customer, sub, source, "tx_" + uuid.uuid4().hex[:12], type, status, amount, currency,
         product, desc, dt(at), json.dumps(meta or {}))).fetchone()[0]


def add_sub(conn, w, *, status="active", unit=4900, interval="month", started="2026-01-10T00:00:00", canceled=None,
            currency="usd", unpriceable=False, customer=None, plan="Pro"):
    return conn.execute(
        """insert into revenue_subscriptions(workspace_id, integration_id, customer_id, source, external_id, status, plan_name,
             billing_interval, interval_count, unit_amount_cents, quantity, currency, started_at, canceled_at, metadata)
           values (%s,%s,%s,'stripe',%s,%s,%s,%s,1,%s,1,%s,%s,%s,%s) returning id""",
        (w["ws"], w["integ"], customer, "sub_" + uuid.uuid4().hex[:12], status, plan, interval, unit, currency,
         dt(started), dt(canceled) if canceled else None, json.dumps({"mrr_is_estimate": not unpriceable}))).fetchone()[0]


def add_expense(conn, w, amount, on, currency="usd", category="Software"):
    conn.execute("insert into expenses(workspace_id, category, amount_cents, currency, incurred_on) values (%s,%s,%s,%s,%s)",
                 (w["ws"], category, amount, currency, on))
