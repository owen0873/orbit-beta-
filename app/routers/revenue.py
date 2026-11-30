"""Revenue intelligence endpoints. Read access for any workspace member; expenses can be written by members and up."""
from datetime import timedelta
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response

from ..deps import WorkspaceCtx, get_pool, require_role, workspace_ctx
from ..schemas.revenue import (BreakdownOut, ExpenseCreate, ExpenseOut, ForecastOut, MrrHistoryOut, MrrOut, StatusOut,
                               SummaryOut, TimeseriesOut, TransactionDetailOut, TransactionPage)
from ..services.metrics import revenue as svc
from ..services.metrics.periods import Compare, DateRange, Interval, date_range, pick_interval, today_utc

router = APIRouter(prefix="/workspaces/{workspace_id}", tags=["revenue"])
CURRENCY = Query(None, pattern=r"^[A-Za-z]{3}$", description="ISO currency. Defaults to the workspace's biggest. Currencies are never mixed.")
SOURCE = Query(None, max_length=40, description="Revenue source, e.g. 'stripe'")
PRODUCT = Query(None, max_length=200, description="Product name; 'Other' matches payments with no product")


@router.get("/revenue/status", response_model=StatusOut)
async def revenue_status(currency: str | None = CURRENCY, ctx: WorkspaceCtx = Depends(workspace_ctx), pool=Depends(get_pool)):
    async with pool.connection() as conn:
        cur, available = await svc.resolve_currency(conn, ctx.workspace_id, currency)
        status = await svc.data_status(conn, ctx.workspace_id)
    return {"currency": cur, "available_currencies": available, "data_status": status, "is_demo": ctx.is_demo}


@router.get("/revenue/summary", response_model=SummaryOut)
async def revenue_summary(rng: DateRange = Depends(date_range), compare: Compare = "previous_period",
                          currency: str | None = CURRENCY, source: str | None = SOURCE, product: str | None = PRODUCT,
                          ctx: WorkspaceCtx = Depends(workspace_ctx), pool=Depends(get_pool)):
    async with pool.connection() as conn:
        cur, available = await svc.resolve_currency(conn, ctx.workspace_id, currency)
        body = await svc.summary(conn, ctx.workspace_id, cur, rng, compare, source, product)
        mrr = await svc.mrr_now(conn, ctx.workspace_id, cur)
        status = await svc.data_status(conn, ctx.workspace_id)
    return {**body, "currency": cur, "available_currencies": available, "mrr": mrr, "data_status": status, "is_demo": ctx.is_demo}


@router.get("/revenue/timeseries", response_model=TimeseriesOut)
async def revenue_timeseries(rng: DateRange = Depends(date_range), interval: Interval | None = None,
                             currency: str | None = CURRENCY, source: str | None = SOURCE, product: str | None = PRODUCT,
                             ctx: WorkspaceCtx = Depends(workspace_ctx), pool=Depends(get_pool)):
    """Zero-filled buckets. Monthly buckets give month-by-month comparison; growth_pct is bucket-over-bucket."""
    interval = interval or pick_interval(rng)
    async with pool.connection() as conn:
        cur, _ = await svc.resolve_currency(conn, ctx.workspace_id, currency)
        points = await svc.timeseries(conn, ctx.workspace_id, cur, rng, interval, source, product)
    return {"currency": cur, "interval": interval, "range": {"start": rng.start, "end": rng.end},
            "filtered": bool(source or product), "points": points, "is_demo": ctx.is_demo}


@router.get("/revenue/breakdown", response_model=BreakdownOut)
async def revenue_breakdown(by: Literal["product", "source", "type"] = "product", limit: int = Query(10, ge=2, le=50),
                            rng: DateRange = Depends(date_range), currency: str | None = CURRENCY,
                            source: str | None = SOURCE, product: str | None = PRODUCT,
                            ctx: WorkspaceCtx = Depends(workspace_ctx), pool=Depends(get_pool)):
    async with pool.connection() as conn:
        cur, _ = await svc.resolve_currency(conn, ctx.workspace_id, currency)
        res = await svc.breakdown(conn, ctx.workspace_id, cur, rng, by, limit, source, product)
    return {"currency": cur, "by": by, "range": {"start": rng.start, "end": rng.end}, **res, "is_demo": ctx.is_demo}


@router.get("/revenue/mrr", response_model=MrrOut)
async def current_mrr(currency: str | None = CURRENCY, ctx: WorkspaceCtx = Depends(workspace_ctx), pool=Depends(get_pool)):
    async with pool.connection() as conn:
        cur, _ = await svc.resolve_currency(conn, ctx.workspace_id, currency)
        return await svc.mrr_now(conn, ctx.workspace_id, cur)


@router.get("/revenue/mrr-history", response_model=MrrHistoryOut)
async def mrr_history(months: int = Query(12, ge=1, le=36), currency: str | None = CURRENCY,
                      ctx: WorkspaceCtx = Depends(workspace_ctx), pool=Depends(get_pool)):
    end = today_utc()
    first = end.replace(day=1)
    for _ in range(months - 1):
        first = (first - timedelta(days=1)).replace(day=1)
    async with pool.connection() as conn:
        cur, _ = await svc.resolve_currency(conn, ctx.workspace_id, currency)
        points = await svc.mrr_history(conn, ctx.workspace_id, cur, DateRange(first, end))
    return {"currency": cur, "estimated": True, "is_demo": ctx.is_demo, "points": points,
            "basis": "Estimated from subscription start and end dates. Upgrades, downgrades, pauses and failed payments are not reflected."}


@router.get("/revenue/forecast", response_model=ForecastOut)
async def revenue_forecast(months: int = Query(3, ge=1, le=12), currency: str | None = CURRENCY,
                           ctx: WorkspaceCtx = Depends(workspace_ctx), pool=Depends(get_pool)):
    async with pool.connection() as conn:
        cur, _ = await svc.resolve_currency(conn, ctx.workspace_id, currency)
        res = await svc.forecast(conn, ctx.workspace_id, cur, months)
    return {**res, "is_demo": ctx.is_demo}


@router.get("/revenue/transactions", response_model=TransactionPage)
async def list_transactions(date_from: str | None = Query(None, alias="from", pattern=r"^\d{4}-\d{2}-\d{2}$"),
                            date_to: str | None = Query(None, alias="to", pattern=r"^\d{4}-\d{2}-\d{2}$"),
                            type: Literal["payment", "refund"] | None = None,
                            status: Literal["pending", "succeeded", "failed"] | None = None,
                            currency: str | None = CURRENCY, source: str | None = SOURCE, product: str | None = PRODUCT,
                            customer_id: UUID | None = None, q: str | None = Query(None, max_length=100),
                            limit: int = Query(50, ge=1, le=100), cursor: str | None = Query(None, max_length=200),
                            ctx: WorkspaceCtx = Depends(workspace_ctx), pool=Depends(get_pool)):
    """Newest first. Pass next_cursor back as `cursor` for the next page."""
    from datetime import date as _date
    rng = None
    if date_from or date_to:
        try:
            end = _date.fromisoformat(date_to) if date_to else today_utc()
            start = _date.fromisoformat(date_from) if date_from else _date(1970, 1, 1)
        except ValueError:
            raise HTTPException(422, "Invalid date")
        if start > end:
            raise HTTPException(422, "'from' must not be after 'to'")
        rng = DateRange(start, end)
    async with pool.connection() as conn:
        return await svc.list_transactions(conn, ctx.workspace_id, rng=rng, type_=type, status=status, source=source,
                                           currency=currency, product=product, customer_id=customer_id, q=q.strip() if q else None,
                                           limit=limit, cursor=cursor)


@router.get("/revenue/transactions/{tx_id}", response_model=TransactionDetailOut)
async def transaction_detail(tx_id: UUID, ctx: WorkspaceCtx = Depends(workspace_ctx), pool=Depends(get_pool)):
    async with pool.connection() as conn:
        row = await svc.get_transaction(conn, ctx.workspace_id, tx_id)
    if row is None:
        raise HTTPException(404, "Transaction not found")
    return row


# ------------------------------------------------------------------ expenses
@router.get("/expenses", response_model=list[ExpenseOut])
async def list_expenses(date_from: str | None = Query(None, alias="from", pattern=r"^\d{4}-\d{2}-\d{2}$"),
                        date_to: str | None = Query(None, alias="to", pattern=r"^\d{4}-\d{2}-\d{2}$"),
                        category: str | None = Query(None, max_length=60), limit: int = Query(100, ge=1, le=500),
                        ctx: WorkspaceCtx = Depends(workspace_ctx), pool=Depends(get_pool)):
    from datetime import date as _date
    rng = None
    if date_from or date_to:
        try:
            rng = DateRange(_date.fromisoformat(date_from) if date_from else _date(1970, 1, 1),
                            _date.fromisoformat(date_to) if date_to else today_utc())
        except ValueError:
            raise HTTPException(422, "Invalid date")
    async with pool.connection() as conn:
        return await svc.list_expenses(conn, ctx.workspace_id, rng, category, limit)


@router.post("/expenses", response_model=ExpenseOut, status_code=201)
async def create_expense(body: ExpenseCreate, ctx: WorkspaceCtx = Depends(require_role("owner", "admin", "member")),
                         pool=Depends(get_pool)):
    if ctx.is_demo:
        raise HTTPException(409, "Demo workspaces can't be edited")
    if body.incurred_on > today_utc() + timedelta(days=1):
        raise HTTPException(422, "The date can't be in the future")
    async with pool.connection() as conn:
        return await svc.add_expense(conn, ctx.workspace_id, ctx.user_id, body.model_dump())


@router.delete("/expenses/{expense_id}", status_code=204)
async def remove_expense(expense_id: UUID, ctx: WorkspaceCtx = Depends(require_role("owner", "admin", "member")),
                         pool=Depends(get_pool)):
    if ctx.is_demo:
        raise HTTPException(409, "Demo workspaces can't be edited")
    async with pool.connection() as conn:
        if not await svc.delete_expense(conn, ctx.workspace_id, expense_id):
            raise HTTPException(404, "Expense not found")
    return Response(status_code=204)
