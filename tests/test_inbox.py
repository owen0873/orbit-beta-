import asyncio
import uuid

import pytest

from psycopg_pool import AsyncConnectionPool
from psycopg.rows import dict_row

from app.services import inbox


def run_inbox_test(db_url, scenario):
    async def main():
        pool = AsyncConnectionPool(db_url, min_size=1, max_size=3, open=False,
                                   kwargs={"row_factory": dict_row, "prepare_threshold": None})
        await pool.open(wait=True)
        try:
            return await scenario(pool)
        finally:
            await pool.close()
    return asyncio.run(main())


async def _row(pool, provider, event_id):
    async with pool.connection() as c:
        cur = await c.execute("select status, attempts, error from webhook_events where provider=%s and event_id=%s",
                              (provider, event_id))
        return await cur.fetchone()


def test_duplicate_events_are_stored_once(db_url):
    prov, eid = f"p-{uuid.uuid4().hex[:8]}", "evt_1"

    async def scenario(pool):
        async with pool.connection() as c:
            a = await inbox.store_event(c, provider=prov, event_id=eid, event_type="x", payload={"n": 1})
            b = await inbox.store_event(c, provider=prov, event_id=eid, event_type="x", payload={"n": 2})
            cur = await c.execute("select count(*) as n from webhook_events where provider=%s", (prov,))
            return a, b, (await cur.fetchone())["n"]

    (id1, new1), (id2, new2), count = run_inbox_test(db_url, scenario)
    assert new1 is True and new2 is False and id1 == id2 and count == 1


@pytest.mark.parametrize("order", [("ok", "sk", "fl"), ("fl", "sk", "ok"), ("sk", "fl", "ok")])
def test_success_ignored_and_failure_with_rollback_and_retry(db_url, order):
    # Events stored in one transaction share a timestamp, so processing order is not guaranteed;
    # this test must pass whichever order Postgres picks (hence the parametrised orders).
    prov = f"p-{uuid.uuid4().hex[:8]}"
    seen = set()
    types = {"ok": "good", "sk": "skip", "fl": "flaky"}

    async def handler(conn, ev):
        if ev["event_type"] == "skip":
            return "ignored"
        # a write that must roll back when the handler later fails
        await conn.execute("insert into webhook_events(provider,event_id,event_type,payload) values (%s,%s,'side','{}')",
                           (prov + "-side", f"side-{ev['event_id']}-{len(seen)}"))   # different provider: not picked up again
        first_time = ev["event_id"] not in seen
        seen.add(ev["event_id"])
        if ev["event_type"] == "flaky" and first_time:
            raise RuntimeError("boom")
        return "processed"

    inbox.register_handler(prov, handler)

    async def scenario(pool):
        async with pool.connection() as c:
            for eid in order:
                await inbox.store_event(c, provider=prov, event_id=eid, event_type=types[eid], payload={})
        n = await inbox.process_pending(pool, providers=[prov])
        first = {e: await _row(pool, prov, e) for e in ("ok", "sk", "fl")}
        async with pool.connection() as c:
            cur = await c.execute("select count(*) as n from webhook_events where provider=%s and event_type='side'", (prov + "-side",))
            side_after_fail = (await cur.fetchone())["n"]
        # immediately retrying does nothing: backoff has not elapsed
        again = await inbox.process_pending(pool, providers=[prov])
        # pretend the backoff has elapsed
        async with pool.connection() as c:
            await c.execute("update webhook_events set processed_at = now() - interval '1 hour' where provider=%s and event_id='fl'", (prov,))
        retried = await inbox.process_pending(pool, providers=[prov])
        return n, first, side_after_fail, again, retried, await _row(pool, prov, "fl")

    n, first, side_after_fail, again, retried, final = run_inbox_test(db_url, scenario)
    assert n == 3
    assert first["ok"]["status"] == "processed" and first["sk"]["status"] == "ignored"
    assert first["fl"]["status"] == "failed" and "boom" in first["fl"]["error"] and first["fl"]["attempts"] == 1
    assert side_after_fail == 1          # only the 'ok' event's side write survived; the failed one rolled back
    assert again == 0                    # backoff respected
    assert retried == 1 and final["status"] == "processed" and final["attempts"] == 2


def test_dead_letter_after_max_attempts(db_url):
    prov = f"p-{uuid.uuid4().hex[:8]}"

    async def always_fail(conn, ev):
        raise ValueError("nope")

    inbox.register_handler(prov, always_fail)

    async def scenario(pool):
        async with pool.connection() as c:
            await inbox.store_event(c, provider=prov, event_id="e", event_type="t", payload={})
        for _ in range(4):
            await inbox.process_pending(pool, providers=[prov], max_attempts=3)
            async with pool.connection() as c:
                await c.execute("update webhook_events set processed_at = now() - interval '1 day' where provider=%s", (prov,))
        return await _row(pool, prov, "e")

    row = run_inbox_test(db_url, scenario)
    assert row["status"] == "failed" and row["attempts"] == 3   # stopped retrying at the limit
