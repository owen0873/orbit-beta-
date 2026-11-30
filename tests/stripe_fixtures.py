"""Stripe-shaped payloads built from Stripe's documented object shapes (NOT captured live events).
Verify against real events with the Stripe CLI (see README) before trusting production numbers."""
import hashlib
import hmac
import time
import uuid

T0 = 1_700_000_000


def sign(body: bytes, secret: str, t: int | None = None) -> str:
    t = int(time.time()) if t is None else t
    return f"t={t},v1=" + hmac.new(secret.encode(), f"{t}.".encode() + body, hashlib.sha256).hexdigest()


def rid(prefix):
    return f"{prefix}_{uuid.uuid4().hex[:14]}"


def evt(type_, obj, *, account, created=None, id=None, livemode=False):
    return {"id": id or rid("evt"), "object": "event", "type": type_, "account": account,
            "created": created or int(time.time()), "livemode": livemode, "data": {"object": obj}}


def customer(id=None, **kw):
    return {"id": id or rid("cus"), "object": "customer", "name": "Ann Lee", "email": "ann@example.com",
            "created": T0, **kw}


def charge(id=None, customer=None, amount=5000, currency="usd", status="succeeded", created=T0 + 100, **kw):
    return {"id": id or rid("ch"), "object": "charge", "amount": amount, "currency": currency, "status": status,
            "customer": customer, "created": created, "description": None, "invoice": None, "metadata": {}, **kw}


def refund(id=None, charge="ch_x", amount=1000, status="succeeded", created=T0 + 200, currency="usd"):
    return {"id": id or rid("re"), "object": "refund", "amount": amount, "currency": currency, "status": status,
            "charge": charge, "created": created}


def subscription(id=None, customer="cus_x", unit_amount=4900, interval="month", status="active", new_api=False,
                 quantity=1, nickname="Pro", product="prod_1", interval_count=1, extra_items=()):
    item = {"id": rid("si"), "quantity": quantity,
            "price": {"unit_amount": unit_amount, "currency": "usd", "nickname": nickname, "product": product,
                      "recurring": {"interval": interval, "interval_count": interval_count}}}
    period = {"current_period_start": T0, "current_period_end": T0 + 2_592_000}
    if new_api:
        item.update(period)
    sub = {"id": id or rid("sub"), "object": "subscription", "customer": customer, "status": status,
           "start_date": T0, "created": T0, "canceled_at": T0 + 500 if status == "canceled" else None,
           "items": {"data": [item, *extra_items]}}
    if not new_api:
        sub.update(period)
    return sub
