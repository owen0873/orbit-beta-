"""Create a DEMO workspace full of clearly labelled sample data, for local development and screenshots.

    python scripts/seed_demo.py --user-id <uuid of an existing user>          # your own Supabase user
    python scripts/seed_demo.py --create-local-user                           # local test database only

The workspace is flagged is_demo = true, so the app shows a "Demo data" banner on every screen and refuses edits.
Nothing here is real: names are invented, e-mails use example.com. Re-running makes a fresh, separate demo workspace.
"""
import argparse
import os
import random
import sys
import uuid
from datetime import date, datetime, timedelta, timezone
from urllib.parse import urlparse

import psycopg
from psycopg.types.json import Jsonb

FIRST = ["Ada", "Ben", "Cleo", "Dev", "Esme", "Finn", "Gita", "Hugo", "Ines", "Jonah", "Kira", "Leo", "Maya", "Noor", "Omar", "Pia", "Quinn", "Rafa", "Sana", "Theo"]
LAST = ["Archer", "Bose", "Cole", "Duarte", "Ellis", "Fraser", "Gupta", "Hale", "Ito", "Jain", "Khan", "Lund", "Mora", "Nash", "Ortiz", "Park", "Reyes", "Silva", "Tran", "Voss"]
PLANS = [("Starter", 1900, 5), ("Pro", 4900, 3), ("Team", 14900, 1)]            # name, monthly price in cents, weight
ONE_TIME = [("Setup package", 29900), ("Template pack", 4900), ("Workshop seat", 9900)]
MONTHS = 14


def months_ago(first_of_month: date, k: int) -> date:
    y, m = divmod(first_of_month.year * 12 + first_of_month.month - 1 - k, 12)
    return date(y, m + 1, 1)


def add_months(d: date, n: int) -> date:
    y, m = divmod(d.year * 12 + d.month - 1 + n, 12)
    return date(y, m + 1, min(d.day, 28))


def ts(d: date, hour: int = 10) -> datetime:
    return datetime(d.year, d.month, d.day, hour, tzinfo=timezone.utc)


def seed(conn, user_id: uuid.UUID, name: str = "Demo company (sample data)", rng_seed: int = 42) -> uuid.UUID:
    rng = random.Random(rng_seed)
    today = datetime.now(timezone.utc).date()
    first = today.replace(day=1)
    ws = conn.execute("insert into workspaces(name, owner_id, is_demo) values (%s, %s, true) returning id", (name, user_id)).fetchone()[0]
    uid = lambda p: f"demo_{p}_{uuid.uuid4().hex[:10]}"
    customers, subs, txs, acts = [], [], [], []

    def tx(customer, kind, amount, when, cur, product=None, sub=None, status="succeeded", ref=None):
        if ts(when) > datetime.now(timezone.utc):
            return None
        row = (ws, customer["id"], sub, uid("ch" if kind == "payment" else "re"), kind, status, amount, cur, product, when, ref)
        txs.append(row)
        return row

    n = 0
    for i in range(MONTHS, 0, -1):                                   # signups grow month by month
        month = months_ago(first, i - 1)
        for _ in range(8 + (MONTHS - i) * 2):
            n += 1
            joined = month + timedelta(days=rng.randint(0, 27))
            if ts(joined) > datetime.now(timezone.utc):
                continue
            cur = "eur" if rng.random() < 0.08 else "usd"
            c = {"id": uuid.uuid4(), "name": f"{rng.choice(FIRST)} {rng.choice(LAST)}", "joined": joined, "cur": cur}
            c["email"] = f"{c['name'].lower().replace(' ', '.')}.{n}@example.com"
            customers.append(c)
            acts.append((ws, c["id"], "customer_created", "Customer created (demo)", f"demo_cc_{c['id']}", ts(joined)))
            if rng.random() < 0.7:                                    # subscriber
                plan, price, _ = rng.choices(PLANS, weights=[p[2] for p in PLANS])[0]
                sub_id, canceled, d = uuid.uuid4(), None, joined
                cursor_date, alive = joined, True
                while alive and ts(cursor_date) <= datetime.now(timezone.utc):
                    failed = rng.random() < 0.02
                    row = tx(c, "payment", price, cursor_date, cur, plan, sub_id, status="failed" if failed else "succeeded")
                    if row and not failed and rng.random() < 0.015:
                        tx(c, "refund", price, cursor_date + timedelta(days=3), cur, plan, sub_id, ref=row[3])
                    cursor_date = add_months(cursor_date, 1)
                    if rng.random() < 0.035:
                        alive, canceled = False, min(cursor_date, today)
                status = "active" if alive else "canceled"
                subs.append((ws, c["id"], sub_id, status, plan, price, cur, joined, canceled))
                acts.append((ws, c["id"], "subscription_started", f"Subscribed to {plan} (demo)", f"demo_ss_{sub_id}", ts(joined)))
            else:                                                     # one-time buyer
                for _ in range(rng.choice([1, 1, 1, 2, 3])):
                    prod, price = rng.choice(ONE_TIME)
                    when = joined + timedelta(days=rng.randint(0, 120))
                    row = tx(c, "payment", price, when, cur, prod)
                    if row and rng.random() < 0.03:
                        tx(c, "refund", price, when + timedelta(days=5), cur, prod, ref=row[3])

    for c in customers:
        conn.execute("""insert into customers(id, workspace_id, source, external_id, name, email, created_at, metadata)
                        values (%s, %s, 'demo', %s, %s, %s, %s, %s)""",
                     (c["id"], ws, f"demo_cus_{c['id']}", c["name"], c["email"], ts(c["joined"]), Jsonb({"demo": True})))
    for (w, cust, sid, status, plan, price, cur, started, canceled) in subs:
        conn.execute("""insert into revenue_subscriptions(id, workspace_id, customer_id, source, external_id, status, plan_name, billing_interval,
                          interval_count, unit_amount_cents, quantity, currency, started_at, canceled_at, current_period_end, metadata)
                        values (%s, %s, %s, 'demo', %s, %s, %s, 'month', 1, %s, 1, %s, %s, %s, %s, %s)""",
                     (sid, w, cust, f"demo_sub_{sid}", status, plan, price, cur, ts(started), ts(canceled) if canceled else None,
                      ts(add_months(today, 1)) if status == "active" else None, Jsonb({"demo": True})))
    ext_to_row = {}
    for (w, cust, sub, ext, kind, status, amount, cur, product, when, ref) in txs:
        ext_to_row[ext] = (cust, sub)
        conn.execute("""insert into revenue_transactions(workspace_id, customer_id, subscription_id, source, external_id, type, status,
                          amount_cents, currency, product_name, occurred_at, metadata)
                        values (%s, %s, %s, 'demo', %s, %s, %s, %s, %s, %s, %s, %s)""",
                     (w, cust, sub, ext, kind, status, amount, cur, product, ts(when), Jsonb({"demo": True, "charge_id": ref} if ref else {"demo": True})))
    for a in acts:
        conn.execute("""insert into customer_activity(workspace_id, customer_id, type, description, external_id, occurred_at, metadata)
                        values (%s, %s, %s, %s, %s, %s, '{"demo": true}')""", a)
    for i in range(MONTHS, 0, -1):                                   # monthly costs that grow a little
        month = months_ago(first, i - 1)
        if month > today:
            continue
        for cat, base, grow in [("Hosting", 18000, 900), ("Software", 25000, 400), ("Payroll", 400000, 0), ("Ads", 60000, 3500)]:
            conn.execute("insert into expenses(workspace_id, category, amount_cents, currency, note, incurred_on, created_by) values (%s,%s,%s,'usd','Demo data',%s,%s)",
                         (ws, cat, base + grow * (MONTHS - i) + rng.randint(-2000, 2000), month + timedelta(days=rng.randint(0, 20)), user_id))
    conn.execute("select public.refresh_customer_rollup(%s, null)", (ws,))
    return ws


def guard_database(url: str, allow_remote: bool) -> None:
    host = (urlparse(url).hostname or "").lower()
    if host not in ("localhost", "127.0.0.1", "::1") and not allow_remote:
        raise SystemExit(f"Refusing to write demo data to '{host}'. Pass --allow-remote if you really mean it (it only ever creates a flagged demo workspace).")


def main() -> None:
    from dotenv import load_dotenv
    load_dotenv()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--user-id", type=uuid.UUID, help="owner of the demo workspace (must exist in auth.users)")
    ap.add_argument("--create-local-user", action="store_true", help="insert a bare user row (local stub database only)")
    ap.add_argument("--allow-remote", action="store_true")
    a = ap.parse_args()
    url = os.environ.get("DATABASE_URL")
    if not url:
        sys.exit("Set DATABASE_URL (or put it in .env)")
    guard_database(url, a.allow_remote)
    if not a.user_id and not a.create_local_user:
        sys.exit("Give --user-id <uuid>, or --create-local-user on a local test database")
    with psycopg.connect(url, autocommit=False) as conn:
        user = a.user_id
        if a.create_local_user:
            user = conn.execute("insert into auth.users(id) values (gen_random_uuid()) returning id").fetchone()[0]
        ws = seed(conn, user)
        conn.commit()
        n = conn.execute("select (select count(*) from customers where workspace_id=%s), (select count(*) from revenue_transactions where workspace_id=%s)", (ws, ws)).fetchone()
    print(f"Created demo workspace {ws} for user {user}: {n[0]} customers, {n[1]} transactions (all sample data).")
    print(f"Mint a local login token with:  python scripts/dev_token.py {user}")


if __name__ == "__main__":
    main()
