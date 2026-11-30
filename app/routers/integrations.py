"""Integration management: list, connect Stripe (OAuth), manual sync, disconnect."""
import logging
import secrets
from urllib.parse import urlencode
from uuid import UUID

import psycopg.errors
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query
from fastapi.responses import RedirectResponse

from ..config import Settings, get_settings
from ..deps import WorkspaceCtx, current_user, get_pool, require_role, workspace_ctx
from ..integrations.stripe import oauth
from ..integrations.stripe.backfill import SyncAlreadyRunning, run_stripe_sync, start_sync
from ..integrations.stripe.client import StripeAPIError, get_client
from ..schemas.integrations import ConnectOut, IntegrationOut, SyncRunOut
from ..security.auth import AuthUser
from ..security.signing import InvalidState, sign_state, verify_state

logger = logging.getLogger("orbit.integrations")
router = APIRouter(tags=["integrations"])
_COLS = "id, provider, status, display_name, external_account_id, last_synced_at, last_error"


@router.get("/workspaces/{workspace_id}/integrations", response_model=list[IntegrationOut])
async def list_integrations(ctx: WorkspaceCtx = Depends(workspace_ctx), pool=Depends(get_pool)):
    async with pool.connection() as conn:
        cur = await conn.execute(
            f"select {_COLS} from connected_integrations where workspace_id = %s and status <> 'disconnected' order by created_at",
            (ctx.workspace_id,))
        return await cur.fetchall()


@router.post("/workspaces/{workspace_id}/integrations/stripe/connect", response_model=ConnectOut)
async def start_stripe_connect(ctx: WorkspaceCtx = Depends(require_role("owner", "admin")),
                               settings: Settings = Depends(get_settings)):
    if ctx.is_demo:
        raise HTTPException(409, "Demo workspaces can't connect real integrations")
    state = sign_state({"ws": str(ctx.workspace_id), "uid": str(ctx.user_id), "n": secrets.token_urlsafe(8)},
                       settings.state_signing_key)
    try:
        return {"url": oauth.build_authorize_url(settings, state)}
    except oauth.NotConfigured:
        raise HTTPException(503, "Stripe Connect is not configured on this server")


def _back(settings: Settings, **params) -> RedirectResponse:
    return RedirectResponse(f"{settings.frontend_origin.rstrip('/')}{settings.frontend_integrations_path}?{urlencode(params)}",
                            status_code=303)


@router.get("/integrations/stripe/callback", include_in_schema=False)
async def stripe_callback(background: BackgroundTasks, code: str | None = None, state: str | None = None,
                          error: str | None = None, settings: Settings = Depends(get_settings), pool=Depends(get_pool)):
    """Browser redirect from Stripe. No bearer token here, so the signed state proves who started the flow."""
    if error or not code or not state:
        return _back(settings, stripe="error", reason="denied" if error else "missing_code")
    try:
        st = verify_state(state, settings.state_signing_key, max_age=600)
        ws_id, user_id = UUID(st["ws"]), UUID(st["uid"])
    except (InvalidState, KeyError, ValueError):
        return _back(settings, stripe="error", reason="invalid_state")
    async with pool.connection() as conn:
        cur = await conn.execute("select role from workspace_members where workspace_id = %s and user_id = %s", (ws_id, user_id))
        member = await cur.fetchone()
    if member is None or member["role"] not in ("owner", "admin"):
        return _back(settings, stripe="error", reason="forbidden")
    try:
        token = await oauth.exchange_code(settings, code)
        account = token["stripe_user_id"]
    except (StripeAPIError, KeyError):
        return _back(settings, stripe="error", reason="exchange_failed")

    display = account
    client = get_client(account)
    if client is not None:
        try:
            async with client:
                acct = await client.get("/v1/account")
            display = (acct.get("business_profile") or {}).get("name") or (acct.get("settings") or {}).get("dashboard", {}).get("display_name") or acct.get("email") or account
        except StripeAPIError:
            pass                                   # the name is cosmetic

    from psycopg.types.json import Jsonb
    try:
        async with pool.connection() as conn:
            async with conn.transaction():
                cur = await conn.execute(
                    """insert into connected_integrations(workspace_id, provider, status, external_account_id, display_name, sync_cursor)
                       values (%s, 'stripe', 'connected', %s, %s, %s)
                       on conflict (workspace_id, provider, external_account_id) do update
                         set status = 'connected', display_name = excluded.display_name, last_error = null,
                             sync_cursor = connected_integrations.sync_cursor || excluded.sync_cursor
                       returning id""",
                    (ws_id, account, display, Jsonb({"livemode": bool(token.get("livemode"))})))
                integration_id = (await cur.fetchone())["id"]
    except psycopg.errors.UniqueViolation:
        return _back(settings, stripe="error", reason="already_connected")   # connected to another workspace
    try:
        run_id = await start_sync(pool, ws_id, integration_id, "backfill")
        background.add_task(run_stripe_sync, pool, settings, run_id)
    except SyncAlreadyRunning:
        pass
    return _back(settings, stripe="connected")


async def _integration(pool, ctx: WorkspaceCtx, integration_id: UUID) -> dict:
    async with pool.connection() as conn:
        cur = await conn.execute(
            "select id, provider, status, external_account_id from connected_integrations where id = %s and workspace_id = %s",
            (integration_id, ctx.workspace_id))
        row = await cur.fetchone()
    if row is None:
        raise HTTPException(404, "Integration not found")
    return row


@router.post("/workspaces/{workspace_id}/integrations/{integration_id}/sync", status_code=202)
async def manual_sync(integration_id: UUID, background: BackgroundTasks,
                      ctx: WorkspaceCtx = Depends(require_role("owner", "admin", "member")),
                      settings: Settings = Depends(get_settings), pool=Depends(get_pool)):
    integ = await _integration(pool, ctx, integration_id)
    if integ["provider"] != "stripe" or integ["status"] not in ("connected", "error"):
        raise HTTPException(409, "This integration can't be synced right now")
    try:
        run_id = await start_sync(pool, ctx.workspace_id, integration_id, "manual")
    except SyncAlreadyRunning:
        raise HTTPException(409, "A sync is already running")
    background.add_task(run_stripe_sync, pool, settings, run_id)
    return {"sync_run_id": str(run_id)}


@router.get("/workspaces/{workspace_id}/integrations/{integration_id}/sync-runs", response_model=list[SyncRunOut])
async def list_sync_runs(integration_id: UUID, ctx: WorkspaceCtx = Depends(workspace_ctx), pool=Depends(get_pool)):
    await _integration(pool, ctx, integration_id)
    async with pool.connection() as conn:
        cur = await conn.execute(
            "select id, kind, status, started_at, finished_at, stats, error from sync_runs where integration_id = %s order by started_at desc limit 20",
            (integration_id,))
        return await cur.fetchall()


@router.delete("/workspaces/{workspace_id}/integrations/{integration_id}", status_code=204)
async def disconnect(integration_id: UUID, delete_data: bool = Query(False),
                     ctx: WorkspaceCtx = Depends(require_role("owner", "admin")),
                     settings: Settings = Depends(get_settings), pool=Depends(get_pool)):
    """Disconnects (stops syncing). With ?delete_data=true, also erases everything imported from this account."""
    integ = await _integration(pool, ctx, integration_id)
    if integ["provider"] == "stripe" and integ["status"] == "connected" and settings.stripe_connect_client_id and settings.stripe_secret_key:
        try:
            await oauth.deauthorize(settings, integ["external_account_id"])
        except StripeAPIError as exc:               # best effort: the user may already have revoked access
            logger.info("Stripe deauthorize failed (continuing): %s", exc)
    async with pool.connection() as conn:
        async with conn.transaction():
            await conn.execute("update connected_integrations set status = 'disconnected' where id = %s", (integration_id,))
            if delete_data:
                for table in ("revenue_transactions", "revenue_subscriptions", "customers"):
                    await conn.execute(f"delete from {table} where workspace_id = %s and integration_id = %s",
                                       (ctx.workspace_id, integration_id))   # customer_activity cascades from customers
