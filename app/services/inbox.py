"""Webhook inbox. Webhook routes verify a signature, call store_event(), and return immediately.
process_pending() later applies stored events one at a time, so a failure never loses an event.

Delivery guarantees
- Duplicates: unique (provider, event_id); store_event() reports whether the event was new.
- Failures: the handler runs inside a savepoint, so its partial writes roll back; the event is marked
  'failed', attempts increases, and it is retried with exponential backoff until max_attempts.
  After that it stays 'failed' (a dead letter) for you to inspect in webhook_events.
- Concurrency: rows are claimed with FOR UPDATE SKIP LOCKED, so several workers can run safely.
- processed_at doubles as 'last attempt time' for backoff purposes."""
import logging
from typing import Awaitable, Callable
from uuid import UUID

from psycopg import AsyncConnection
from psycopg.types.json import Jsonb

logger = logging.getLogger("orbit.inbox")

# A handler receives the open connection and the event row, and returns "processed" or "ignored".
Handler = Callable[[AsyncConnection, dict], Awaitable[str | None]]
HANDLERS: dict[str, Handler] = {}


def register_handler(provider: str, fn: Handler) -> None:
    HANDLERS[provider] = fn


async def store_event(
    conn: AsyncConnection, *, provider: str, event_id: str, event_type: str, payload: dict,
    workspace_id: UUID | None = None,
) -> tuple[UUID, bool]:
    """Returns (row id, is_new). is_new is False when this provider event was already received."""
    cur = await conn.execute(
        """insert into webhook_events(provider, event_id, event_type, payload, workspace_id)
           values (%s, %s, %s, %s, %s) on conflict (provider, event_id) do nothing returning id""",
        (provider, event_id, event_type, Jsonb(payload), workspace_id),
    )
    row = await cur.fetchone()
    if row:
        return row["id"], True
    cur = await conn.execute(
        "select id from webhook_events where provider = %s and event_id = %s", (provider, event_id)
    )
    return (await cur.fetchone())["id"], False


_CLAIM = """
select id, workspace_id, provider, event_id, event_type, payload, attempts
from webhook_events
where provider = any(%(providers)s)
  and (status = 'received'
       or (status = 'failed' and attempts < %(max)s
           and coalesce(processed_at, received_at) + (interval '30 seconds' * power(2, attempts)) < now()))
order by received_at
limit 1
for update skip locked
"""

_FINISH = """update webhook_events
             set status = %s, attempts = attempts + 1, error = %s, processed_at = now()
             where id = %s"""


async def process_pending(pool, *, max_attempts: int = 5, providers: list[str] | None = None, limit: int = 50) -> int:
    """Process up to `limit` events. Returns how many were attempted."""
    providers = providers if providers is not None else list(HANDLERS)
    if not providers:
        return 0
    attempted = 0
    for _ in range(limit):
        async with pool.connection() as conn:
            async with conn.transaction():
                cur = await conn.execute(_CLAIM, {"providers": providers, "max": max_attempts})
                event = await cur.fetchone()
                if event is None:
                    return attempted
                status, error = "processed", None
                try:
                    async with conn.transaction():  # savepoint: handler writes roll back on error
                        outcome = await HANDLERS[event["provider"]](conn, event)
                    if outcome == "ignored":
                        status = "ignored"
                except Exception as exc:  # noqa: BLE001 - any handler failure is recorded and retried
                    logger.exception("webhook %s/%s failed", event["provider"], event["event_id"])
                    status, error = "failed", f"{type(exc).__name__}: {exc}"[:500]
                await conn.execute(_FINISH, (status, error, event["id"]))
        attempted += 1
    return attempted
