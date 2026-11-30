"""Postgres connection pool. Uses the service-role / owner connection string: the backend,
not the database, is responsible for workspace checks (see deps.workspace_ctx)."""
from psycopg.rows import dict_row
from psycopg_pool import AsyncConnectionPool

from .config import Settings


async def create_pool(settings: Settings) -> AsyncConnectionPool:
    pool = AsyncConnectionPool(
        conninfo=settings.database_url,
        min_size=1,
        max_size=settings.db_pool_max,
        open=False,
        # prepare_threshold=None keeps this working behind Supabase's transaction pooler (pgbouncer).
        kwargs={"row_factory": dict_row, "prepare_threshold": None},
    )
    await pool.open(wait=True, timeout=15)
    return pool
