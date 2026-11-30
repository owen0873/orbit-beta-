"""Pure functions: Stripe objects -> ORBIT records. Tolerant of API-version differences
(e.g. subscription period dates live on the subscription in older versions, on its items in newer ones)."""
from datetime import datetime, timezone

from ..base import MappingError, NCustomer, NSubscription, NTransaction


def ts(value) -> datetime | None:
    return datetime.fromtimestamp(int(value), tz=timezone.utc) if value else None


def ref_id(value) -> str | None:
    """Stripe fields are either an id string or an expanded object."""
    return value.get("id") if isinstance(value, dict) else value


def map_customer(obj: dict, *, deleted: bool = False) -> NCustomer:
    if not obj.get("id"):
        raise MappingError("customer without id")
    name = obj.get("name") or (obj.get("shipping") or {}).get("name")
    return NCustomer(obj["id"], name or None, obj.get("email") or None, ts(obj.get("created")),
                     deleted or bool(obj.get("deleted")))


_SUB_STATUS = {"incomplete_expired": "canceled"}
_SUB_OK = {"trialing", "active", "past_due", "canceled", "unpaid", "paused", "incomplete"}


def subscription_items(obj: dict) -> list[dict]:
    return (obj.get("items") or {}).get("data") or []


def first_product_id(obj: dict) -> str | None:
    items = subscription_items(obj)
    if not items:
        return None
    price = items[0].get("price") or items[0].get("plan") or {}
    return ref_id(price.get("product"))


def map_subscription(obj: dict, plan_name: str | None = None) -> NSubscription:
    items = subscription_items(obj)
    customer = ref_id(obj.get("customer"))
    if not obj.get("id") or not customer:
        raise MappingError("subscription without id or customer")
    if not items:
        raise MappingError("subscription without items")
    first = items[0]
    price0 = first.get("price") or {}
    recurring = price0.get("recurring") or {}
    plan_legacy = first.get("plan") or {}
    interval = recurring.get("interval") or plan_legacy.get("interval")
    if interval not in ("day", "week", "month", "year"):
        raise MappingError("subscription without a recurring interval")
    interval_count = int(recurring.get("interval_count") or plan_legacy.get("interval_count") or 1)

    total, estimate = 0, True
    for it in items:
        price = it.get("price") or {}
        rec = price.get("recurring") or {}
        if rec.get("usage_type") == "metered" or price.get("unit_amount") is None:
            estimate = False      # usage-based or tiered: amount can't be known from the price alone
            continue
        total += int(price["unit_amount"]) * int(it.get("quantity") or 1)

    currency = (price0.get("currency") or plan_legacy.get("currency") or obj.get("currency") or "").lower()
    if len(currency) != 3:
        raise MappingError("subscription without a currency")
    status = _SUB_STATUS.get(obj.get("status"), obj.get("status"))
    if status not in _SUB_OK:
        raise MappingError(f"unknown subscription status {obj.get('status')!r}")
    return NSubscription(
        external_id=obj["id"], customer_external_id=customer, status=status,
        plan_name=plan_name or price0.get("nickname") or plan_legacy.get("nickname") or "Subscription",
        interval=interval, interval_count=max(interval_count, 1), unit_amount_cents=total, currency=currency,
        period_start=ts(obj.get("current_period_start") or first.get("current_period_start")),
        period_end=ts(obj.get("current_period_end") or first.get("current_period_end")),
        started_at=ts(obj.get("start_date") or obj.get("created")),
        # Stripe sets canceled_at when cancellation is REQUESTED, but a subscription keeps paying until it ends.
        # Only a subscription that has actually ended gets an end date (ended_at is the real end).
        canceled_at=ts(obj.get("ended_at") or obj.get("canceled_at")) if status == "canceled" else None,
        mrr_is_estimate=estimate,
        cancel_at_period_end=bool(obj.get("cancel_at_period_end")) and status != "canceled",
    )


def map_charge(obj: dict, product_name: str | None = None) -> NTransaction:
    for key in ("id", "amount", "currency", "created", "status"):
        if obj.get(key) is None:
            raise MappingError(f"charge missing {key}")
    status = obj["status"] if obj["status"] in ("succeeded", "pending", "failed") else "pending"
    return NTransaction(
        external_id=obj["id"], kind="payment", status=status, amount_cents=int(obj["amount"]),
        currency=obj["currency"].lower(), occurred_at=ts(obj["created"]),
        customer_external_id=ref_id(obj.get("customer")), description=obj.get("description"),
        product_name=product_name,
        metadata={"payment_intent": ref_id(obj.get("payment_intent")), "invoice": ref_id(obj.get("invoice")),
                  "disputed": bool(obj.get("disputed"))},
    )


_REFUND_STATUS = {"succeeded": "succeeded", "pending": "pending", "requires_action": "pending",
                  "failed": "failed", "canceled": "failed"}


def map_refund(obj: dict) -> NTransaction:
    for key in ("id", "amount", "currency", "created"):
        if obj.get(key) is None:
            raise MappingError(f"refund missing {key}")
    return NTransaction(
        external_id=obj["id"], kind="refund", status=_REFUND_STATUS.get(obj.get("status"), "pending"),
        amount_cents=int(obj["amount"]), currency=obj["currency"].lower(), occurred_at=ts(obj["created"]),
        charge_external_id=ref_id(obj.get("charge")),
        metadata={"charge_id": ref_id(obj.get("charge")), "payment_intent": ref_id(obj.get("payment_intent"))},
    )
