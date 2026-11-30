"""Customer intelligence endpoints (read-only, any workspace member)."""
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query

from ..deps import WorkspaceCtx, get_pool, workspace_ctx
from ..schemas.customers import (CustomerChange, CustomerPage, CustomerProfileOut, CustomerSummaryOut, GrowthOut,
                                 NewReturningOut, RetentionOut, SegmentsOut)
from ..services.metrics import customers as svc
from ..services.metrics import revenue as rev
from ..services.metrics.periods import Compare, DateRange, Interval, comparison_range, date_range, pick_interval

router = APIRouter(prefix="/workspaces/{workspace_id}/customers", tags=["customers"])
CURRENCY = Query(None, pattern=r"^[A-Za-z]{3}$", description="Money figures only; people counts ignore currency")
_CHANGE_KEYS = ("total_customers", "new_customers", "active_customers", "paying_customers", "returning_customers", "avg_spend_per_customer_cents")


@router.get("/summary", response_model=CustomerSummaryOut)
async def customer_summary(rng: DateRange = Depends(date_range), compare: Compare = "previous_period", currency: str | None = CURRENCY,
                           ctx: WorkspaceCtx = Depends(workspace_ctx), pool=Depends(get_pool)):
    async with pool.connection() as conn:
        cur, available = await rev.resolve_currency(conn, ctx.workspace_id, currency)
        current = await svc.customer_totals(conn, ctx.workspace_id, cur, rng)
        prev_rng = comparison_range(rng, compare)
        previous = await svc.customer_totals(conn, ctx.workspace_id, cur, prev_rng) if prev_rng else None
        ltv = await svc.ltv(conn, ctx.workspace_id, cur, rng)
        status = await rev.data_status(conn, ctx.workspace_id)
    change = {k: rev.pct(current[k], previous[k]) for k in _CHANGE_KEYS} if previous else None
    return {"currency": cur, "available_currencies": available, "range": {"start": rng.start, "end": rng.end},
            "comparison": {"kind": compare, "start": prev_rng.start, "end": prev_rng.end} if prev_rng else None,
            "current": current, "previous": previous, "change": change, "ltv": ltv, "data_status": status, "is_demo": ctx.is_demo}


@router.get("/growth", response_model=GrowthOut)
async def customer_growth(rng: DateRange = Depends(date_range), interval: Interval | None = None,
                          ctx: WorkspaceCtx = Depends(workspace_ctx), pool=Depends(get_pool)):
    """New customers, subscribers lost (anyone whose last running subscription ended in that bucket) and the running total."""
    interval = interval or pick_interval(rng)
    async with pool.connection() as conn:
        points = await svc.growth(conn, ctx.workspace_id, rng, interval)
    return {"interval": interval, "range": {"start": rng.start, "end": rng.end}, "points": points, "is_demo": ctx.is_demo}


@router.get("/new-vs-returning", response_model=NewReturningOut)
async def new_vs_returning(rng: DateRange = Depends(date_range), interval: Interval | None = None,
                           ctx: WorkspaceCtx = Depends(workspace_ctx), pool=Depends(get_pool)):
    """Paying customers per bucket, split into people buying for the first time and people who bought before."""
    interval = interval or pick_interval(rng)
    async with pool.connection() as conn:
        points = await svc.new_vs_returning(conn, ctx.workspace_id, rng, interval)
    return {"interval": interval, "range": {"start": rng.start, "end": rng.end}, "points": points, "is_demo": ctx.is_demo}


@router.get("/retention", response_model=RetentionOut)
async def retention(months: int = Query(12, ge=2, le=24), ctx: WorkspaceCtx = Depends(workspace_ctx), pool=Depends(get_pool)):
    async with pool.connection() as conn:
        res = await svc.retention_cohorts(conn, ctx.workspace_id, months)
    return {"note": "Cohort = month of first purchase. Each number counts customers who paid again that many months later. Complete months only.",
            **res, "is_demo": ctx.is_demo}


@router.get("/segments", response_model=SegmentsOut)
async def customer_segments(by: Literal["status", "value"] = "status", currency: str | None = CURRENCY,
                            ctx: WorkspaceCtx = Depends(workspace_ctx), pool=Depends(get_pool)):
    async with pool.connection() as conn:
        cur, _ = await rev.resolve_currency(conn, ctx.workspace_id, currency)
        res = await svc.segments(conn, ctx.workspace_id, cur, by)
    return {"currency": cur, "by": by, **res, "is_demo": ctx.is_demo}


@router.get("", response_model=CustomerPage)
async def list_customers(q: str | None = Query(None, max_length=100),
                         status: Literal["active", "trialing", "past_due", "unpaid", "paused", "incomplete", "canceled", "none"] | None = None,
                         min_spend: int | None = Query(None, ge=0, description="cents, in `currency`"),
                         max_spend: int | None = Query(None, ge=0), inactive_days: int | None = Query(None, ge=1, le=3650),
                         has_purchases: bool | None = None,
                         sort: Literal["name", "email", "first_purchase", "spend", "purchases", "last_activity", "created"] = "created",
                         order: Literal["asc", "desc"] = "desc", currency: str | None = CURRENCY,
                         limit: int = Query(50, ge=1, le=100), offset: int = Query(0, ge=0, le=100000),
                         ctx: WorkspaceCtx = Depends(workspace_ctx), pool=Depends(get_pool)):
    async with pool.connection() as conn:
        cur, _ = await rev.resolve_currency(conn, ctx.workspace_id, currency)
        return await svc.list_customers(conn, ctx.workspace_id, cur, q=q.strip() if q else None, status=status, min_spend=min_spend,
                                        max_spend=max_spend, inactive_days=inactive_days, has_purchases=has_purchases,
                                        sort=sort, order=order, limit=limit, offset=offset)


@router.get("/{customer_id}", response_model=CustomerProfileOut)
async def customer_profile(customer_id: UUID, ctx: WorkspaceCtx = Depends(workspace_ctx), pool=Depends(get_pool)):
    """Profile with subscriptions, the latest 20 transactions (page further with GET /revenue/transactions?customer_id=) and activity."""
    async with pool.connection() as conn:
        profile = await svc.customer_profile(conn, ctx.workspace_id, customer_id)
    if profile is None:
        raise HTTPException(404, "Customer not found")
    return {**profile, "is_demo": ctx.is_demo}
