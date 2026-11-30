import asyncio

import psycopg
from psycopg.rows import dict_row

from app.integrations.stripe.store import Ctx


def arun(db_url, fn):
    """Run `await fn(conn)` on a fresh connection and commit."""
    async def main():
        async with await psycopg.AsyncConnection.connect(db_url, row_factory=dict_row, prepare_threshold=None) as conn:
            result = await fn(conn)
            await conn.commit()
            return result
    return asyncio.run(main())


def ctx_of(w):
    return Ctx(w["ws"], w["integ"], w["acct"])


def with_pool(db_url, scenario):
    """Run `await scenario(pool)` with an async pool (for code that needs a pool, like the backfill)."""
    from psycopg_pool import AsyncConnectionPool

    async def main():
        pool = AsyncConnectionPool(db_url, min_size=1, max_size=4, open=False,
                                   kwargs={"row_factory": dict_row, "prepare_threshold": None})
        await pool.open(wait=True)
        try:
            return await scenario(pool)
        finally:
            await pool.close()
    return asyncio.run(main())
