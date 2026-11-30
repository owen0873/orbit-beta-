"""History import and manual refresh. Idempotent: running it twice leaves the same data."""
import logging
import time
from uuid import UUID

import psycopg.errors

from ...config import Settings
from ..base import MappingError
from . import ingest, store
from .client import StripeAPIError, get_client
from .store import Ctx

logger = logging.getLogger("orbit.stripe")
STALE_RUN_MINUTES = 30


class SyncAlreadyRunning(Exception):
    pass


async def start_sync(pool, workspace_id: UUID, integration_id: UUID, kind: str) -> UUID:
    """Creates a 'running' sync_run. At most one may run per integration (enforced by a unique index)."""
    async with pool.connection() as conn:
        async with conn.transaction():
            # A crashed/restarted server would otherwise leave a run 'running' forever and block new syncs.
            await conn.execute(
                """update sync_runs set status = 'failed', finished_at = now(), error = 'Interrupted (server restarted?)'
                   where integration_id = %s and status = 'running' and started_at < now() - make_interval(mins => %s)""",
                (integration_id, STALE_RUN_MINUTES))
            try:
                async with conn.transaction():
                    cur = await conn.execute(
                        "insert into sync_runs(workspace_id, integration_id, kind) values (%s, %s, %s) returning id",
                        (workspace_id, integration_id, kind))
                    return (await cur.fetchone())["id"]
            except psycopg.errors.UniqueViolation:
                raise SyncAlreadyRunning()


async def _finish(pool, run_id, integration_id, *, ok: bool, stats: dict, error: str | None, auth_error: bool = False):
    from psycopg.types.json import Jsonb
    async with pool.connection() as conn:
        async with conn.transaction():
            await conn.execute(
                "update sync_runs set status = %s, finished_at = now(), stats = %s, error = %s where id = %s",
                ("succeeded" if ok else "failed", Jsonb(stats), error, run_id))
            if ok:
                await conn.execute(
                    "update connected_integrations set last_synced_at = now(), last_error = null where id = %s",
                    (integration_id,))
            else:
                await conn.execute(
                    "update connected_integrations set last_error = %s, status = case when %s then 'error' else status end where id = %s",
                    (error, auth_error, integration_id))


async def run_stripe_sync(pool, settings: Settings, run_id: UUID) -> None:
    async with pool.connection() as conn:
        cur = await conn.execute(
            """select r.workspace_id, r.integration_id, r.kind, i.external_account_id, i.last_synced_at
               from sync_runs r join connected_integrations i on i.id = r.integration_id where r.id = %s""", (run_id,))
        run = await cur.fetchone()
    if run is None:
        return
    stats = {"customers": 0, "subscriptions": 0, "charges": 0, "refunds": 0, "skipped": 0}
    ctx = Ctx(run["workspace_id"], run["integration_id"], run["external_account_id"])
    client = get_client(ctx.account)
    if client is None:
        await _finish(pool, run_id, ctx.integration_id, ok=False, stats=stats, error="STRIPE_SECRET_KEY is not configured")
        return
    window_start = int(time.time()) - settings.stripe_backfill_days * 86400
    since = window_start
    if run["kind"] != "backfill" and run["last_synced_at"] is not None:
        since = max(window_start, int(run["last_synced_at"].timestamp()) - 86400)   # a day of overlap for safety
    first_error = None
    try:
        async with client:
            plan = [
                ("customers", "/v1/customers", {"created[gte]": since}, lambda c, o, ts: ingest.ingest_customer(c, ctx, o, ts)),
                ("subscriptions", "/v1/subscriptions", {"status": "all"}, lambda c, o, ts: ingest.ingest_subscription(c, ctx, o, ts, client)),
                ("charges", "/v1/charges", {"created[gte]": since}, lambda c, o, ts: ingest.ingest_charge(c, ctx, o, ts, client)),
                ("refunds", "/v1/refunds", {"created[gte]": since}, lambda c, o, ts: ingest.ingest_refund(c, ctx, o, ts)),
            ]
            for name, path, params, fn in plan:
                async for page in client.iter_pages(path, params):
                    snapshot_ts = ingest.now_ts()
                    async with pool.connection() as conn:
                        async with conn.transaction():
                            for obj in page:
                                try:
                                    async with conn.transaction():      # one bad record must not lose the page
                                        await fn(conn, obj, snapshot_ts)
                                    stats[name] += 1
                                except MappingError as exc:
                                    stats["skipped"] += 1
                                    first_error = first_error or f"{name}: {exc}"
        async with pool.connection() as conn:
            await store.refresh_rollup(conn, ctx.workspace_id)
        if first_error:
            stats["first_skip_reason"] = first_error
        await _finish(pool, run_id, ctx.integration_id, ok=True, stats=stats, error=None)
    except StripeAPIError as exc:
        logger.warning("Stripe sync failed: %s", exc)
        await _finish(pool, run_id, ctx.integration_id, ok=False, stats=stats, error=str(exc)[:500], auth_error=exc.is_auth_error)
    except Exception as exc:  # noqa: BLE001
        logger.exception("Stripe sync crashed")
        await _finish(pool, run_id, ctx.integration_id, ok=False, stats=stats, error=f"{type(exc).__name__}: {exc}"[:500])
