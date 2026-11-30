"""Shared SQL fragments (fixed strings, never built from user input)."""

# When a subscription really ended. Normally canceled_at; if Stripe gave no date for a canceled subscription,
# fall back to the end of its last paid period rather than counting it as live forever.
def sub_end(alias: str = "s") -> str:
    a = alias
    return (f"coalesce({a}.canceled_at, case when {a}.status = 'canceled' "
            f"then coalesce({a}.current_period_end, {a}.updated_at) end)")


def live_at(alias: str, ts: str) -> str:
    """Subscription was running at instant `ts` (a SQL expression or %(param)s)."""
    a = alias
    return f"{a}.status <> 'incomplete' and {a}.started_at is not null and {a}.started_at < {ts} and ({sub_end(a)} is null or {sub_end(a)} >= {ts})"
