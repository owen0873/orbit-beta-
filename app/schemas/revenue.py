from datetime import date, datetime
from typing import Annotated
from uuid import UUID

from pydantic import BaseModel, StringConstraints, field_validator

Currency = Annotated[str, StringConstraints(strip_whitespace=True, to_lower=True, pattern=r"^[A-Za-z]{3}$")]


class Span(BaseModel):
    start: date
    end: date


class ComparisonSpan(Span):
    kind: str


class CurrencyOut(BaseModel):
    currency: str
    net_revenue_cents: int


class DataStatus(BaseModel):
    stripe_connected: bool
    has_transactions: bool
    last_synced_at: datetime | None


class Totals(BaseModel):
    gross_revenue: int
    refunds: int
    net_revenue: int
    payments: int
    refund_count: int
    paying_customers: int
    avg_revenue_per_customer: int | None
    expenses: int | None          # null when filtering by source/product
    net_profit: int | None


class Change(BaseModel):
    gross_revenue: float | None
    net_revenue: float | None
    expenses: float | None
    net_profit: float | None
    paying_customers: float | None


class MrrOut(BaseModel):
    mrr_cents: int
    arr_cents: int
    trialing_mrr_cents: int
    past_due_mrr_cents: int
    active_subscriptions: int
    includes_unpriceable_subscriptions: bool
    as_of: datetime


class SummaryOut(BaseModel):
    currency: str
    available_currencies: list[CurrencyOut]
    range: Span
    comparison: ComparisonSpan | None
    filtered: bool
    current: Totals
    previous: Totals | None
    change: Change | None
    mrr: MrrOut
    data_status: DataStatus
    is_demo: bool


class StatusOut(BaseModel):
    currency: str
    available_currencies: list[CurrencyOut]
    data_status: DataStatus
    is_demo: bool


class SeriesPoint(BaseModel):
    period_start: date
    gross_revenue: int
    refunds: int
    net_revenue: int
    payments: int
    expenses: int | None
    net_profit: int | None
    growth_pct: float | None      # net revenue vs the previous bucket


class TimeseriesOut(BaseModel):
    currency: str
    interval: str
    range: Span
    filtered: bool
    points: list[SeriesPoint]
    is_demo: bool


class BreakdownRow(BaseModel):
    label: str
    gross_revenue: int
    refunds: int
    net_revenue: int
    payments: int
    share_pct: float | None


class BreakdownOut(BaseModel):
    currency: str
    by: str
    range: Span
    total_net_revenue: int
    rows: list[BreakdownRow]
    is_demo: bool


class MrrPoint(BaseModel):
    month: date
    mrr_cents: int
    new_mrr_cents: int
    churned_mrr_cents: int
    net_new_mrr_cents: int


class MrrHistoryOut(BaseModel):
    currency: str
    estimated: bool
    basis: str
    points: list[MrrPoint]
    is_demo: bool


class HistoryPoint(BaseModel):
    month: date
    net_revenue_cents: int


class ForecastPoint(BaseModel):
    month: date
    value_cents: int
    low_cents: int
    high_cents: int


class ForecastOut(BaseModel):
    available: bool
    reason: str | None
    currency: str
    method: str
    based_on_months: int
    trend_per_month_cents: int | None
    history: list[HistoryPoint]
    forecast: list[ForecastPoint]
    is_demo: bool


class TxCustomer(BaseModel):
    id: UUID
    name: str | None
    email: str | None


class TransactionOut(BaseModel):
    id: UUID
    external_id: str
    type: str
    status: str
    amount_cents: int
    currency: str
    occurred_at: datetime
    source: str
    product_name: str | None
    description: str | None
    customer: TxCustomer | None


class TransactionDetailOut(TransactionOut):
    metadata: dict
    plan_name: str | None
    subscription_external_id: str | None


class TransactionPage(BaseModel):
    items: list[TransactionOut]
    next_cursor: str | None


class ExpenseCreate(BaseModel):
    category: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)]
    amount_cents: int
    currency: Currency
    incurred_on: date
    note: Annotated[str, StringConstraints(strip_whitespace=True, max_length=200)] | None = None

    @field_validator("amount_cents")
    @classmethod
    def _positive(cls, v: int) -> int:
        if not 0 < v <= 10**12:
            raise ValueError("amount_cents must be between 1 and 1,000,000,000,000")
        return v


class ExpenseOut(BaseModel):
    id: UUID
    category: str
    amount_cents: int
    currency: str
    note: str | None
    incurred_on: date
    created_at: datetime
