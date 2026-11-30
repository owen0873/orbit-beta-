from datetime import date, datetime
from uuid import UUID

from pydantic import BaseModel

from .revenue import ComparisonSpan, CurrencyOut, DataStatus, Span, TransactionOut


class CustomerTotals(BaseModel):
    total_customers: int
    new_customers: int
    active_customers: int
    paying_customers: int
    returning_customers: int
    subscribers_at_start: int
    churned_customers: int
    churn_rate_pct: float | None
    retention_rate_pct: float | None
    lapsed_customers: int
    avg_spend_per_customer_cents: int | None


class CustomerChange(BaseModel):
    total_customers: float | None
    new_customers: float | None
    active_customers: float | None
    paying_customers: float | None
    returning_customers: float | None
    avg_spend_per_customer_cents: float | None


class LtvOut(BaseModel):
    historical_cents: int | None
    customers_counted: int
    predicted_cents: int | None
    predicted_reason: str | None


class CustomerSummaryOut(BaseModel):
    currency: str
    available_currencies: list[CurrencyOut]
    range: Span
    comparison: ComparisonSpan | None
    current: CustomerTotals
    previous: CustomerTotals | None
    change: CustomerChange | None
    ltv: LtvOut
    data_status: DataStatus
    is_demo: bool


class GrowthPoint(BaseModel):
    period_start: date
    new_customers: int
    churned_customers: int
    net_change: int
    total_customers: int


class GrowthOut(BaseModel):
    interval: str
    range: Span
    points: list[GrowthPoint]
    is_demo: bool


class NewReturningPoint(BaseModel):
    period_start: date
    new_paying: int
    returning_paying: int


class NewReturningOut(BaseModel):
    interval: str
    range: Span
    points: list[NewReturningPoint]
    is_demo: bool


class Cohort(BaseModel):
    cohort_month: date
    size: int
    retained: list[int]
    retained_pct: list[float]


class RetentionOut(BaseModel):
    note: str
    cohorts: list[Cohort]
    is_demo: bool


class Segment(BaseModel):
    label: str
    customers: int
    spend_cents: int
    spend_share_pct: float | None


class SegmentsOut(BaseModel):
    currency: str
    by: str
    total_customers: int
    total_spend_cents: int
    segments: list[Segment]
    is_demo: bool


class CustomerRow(BaseModel):
    id: UUID
    customer_id: str                     # the provider's id (e.g. Stripe cus_...)
    name: str | None
    email: str | None
    first_purchase_at: datetime | None
    last_activity_at: datetime | None
    purchase_count: int
    subscription_status: str | None
    created_at: datetime
    lifetime_spend_cents: int            # in the requested currency
    spend_by_currency: dict[str, int]


class CustomerPage(BaseModel):
    items: list[CustomerRow]
    total: int
    limit: int
    offset: int
    currency: str


class CurrencyStats(BaseModel):
    currency: str
    paid_cents: int
    refunded_cents: int
    net_cents: int
    payments: int
    avg_payment_cents: int | None


class ProfileSubscription(BaseModel):
    id: UUID
    external_id: str
    status: str
    plan_name: str | None
    billing_interval: str
    interval_count: int
    unit_amount_cents: int
    currency: str
    mrr_cents: int | None
    started_at: datetime | None
    canceled_at: datetime | None
    current_period_end: datetime | None
    cancel_at_period_end: bool | None


class ProfileActivity(BaseModel):
    id: UUID
    type: str
    description: str | None
    occurred_at: datetime
    metadata: dict


class CustomerProfileOut(BaseModel):
    id: UUID
    customer_id: str
    name: str | None
    email: str | None
    created_at: datetime
    acquired_at: datetime | None
    first_purchase_at: datetime | None
    last_activity_at: datetime | None
    days_since_last_activity: int | None
    purchase_count: int
    subscription_status: str | None
    churned_at: datetime | None
    stats_by_currency: list[CurrencyStats]
    subscriptions: list[ProfileSubscription]
    activity: list[ProfileActivity]
    recent_transactions: list[TransactionOut]
    has_more_transactions: bool
    is_demo: bool
