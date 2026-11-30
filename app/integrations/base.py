"""Provider-neutral records. Each integration (Stripe now; others later) maps its own payloads into these,
and the rest of ORBIT never sees provider-specific shapes."""
from dataclasses import dataclass, field
from datetime import datetime


class MappingError(ValueError):
    """A provider payload was missing something we need. The event is retried, then dead-lettered."""


@dataclass(frozen=True)
class NCustomer:
    external_id: str
    name: str | None
    email: str | None
    created_at: datetime | None
    deleted: bool = False


@dataclass(frozen=True)
class NSubscription:
    external_id: str
    customer_external_id: str
    status: str
    plan_name: str
    interval: str                 # day | week | month | year
    interval_count: int
    unit_amount_cents: int        # combined list price of all licensed items, before discounts
    currency: str
    period_start: datetime | None
    period_end: datetime | None
    started_at: datetime | None
    canceled_at: datetime | None
    mrr_is_estimate: bool = True  # False when metered/tiered prices make the amount unknowable
    cancel_at_period_end: bool = False  # cancellation requested but the subscription is still active


@dataclass(frozen=True)
class NTransaction:
    external_id: str
    kind: str                     # 'payment' | 'refund'
    status: str                   # 'pending' | 'succeeded' | 'failed'
    amount_cents: int             # always positive; kind says the direction
    currency: str
    occurred_at: datetime
    customer_external_id: str | None = None
    description: str | None = None
    product_name: str | None = None
    charge_external_id: str | None = None   # for refunds: the payment being refunded
    metadata: dict = field(default_factory=dict)
