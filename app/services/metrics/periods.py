"""Date ranges for dashboards. Everything is UTC and inclusive of both end dates."""
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone
from typing import Literal

from fastapi import HTTPException, Query

MAX_DAYS = 1096                      # ~3 years: keeps queries and charts a sane size
Compare = Literal["previous_period", "previous_year", "none"]
Interval = Literal["day", "week", "month"]


def today_utc() -> date:
    return datetime.now(timezone.utc).date()


@dataclass(frozen=True)
class DateRange:
    start: date
    end: date                        # inclusive

    @property
    def days(self) -> int:
        return (self.end - self.start).days + 1

    @property
    def lo(self) -> datetime:        # first instant (inclusive)
        return datetime.combine(self.start, time.min, tzinfo=timezone.utc)

    @property
    def hi(self) -> datetime:        # first instant AFTER the range (exclusive)
        return datetime.combine(self.end + timedelta(days=1), time.min, tzinfo=timezone.utc)


def shift_year(d: date, years: int = -1) -> date:
    try:
        return d.replace(year=d.year + years)
    except ValueError:               # 29 Feb in a non-leap year
        return d.replace(year=d.year + years, day=28)


def comparison_range(r: DateRange, kind: Compare) -> DateRange | None:
    if kind == "none":
        return None
    if kind == "previous_year":
        return DateRange(shift_year(r.start), shift_year(r.end))
    end = r.start - timedelta(days=1)
    return DateRange(end - timedelta(days=r.days - 1), end)


def pick_interval(r: DateRange) -> Interval:
    return "day" if r.days <= 31 else "week" if r.days <= 180 else "month"


def date_range(date_from: date | None = Query(None, alias="from", description="First day, YYYY-MM-DD (UTC)"),
               date_to: date | None = Query(None, alias="to", description="Last day, YYYY-MM-DD (UTC), inclusive")) -> DateRange:
    """FastAPI dependency. Defaults to the last 30 days."""
    end = date_to or today_utc()
    start = date_from or (end - timedelta(days=29))
    if start > end:
        raise HTTPException(422, "'from' must not be after 'to'")
    if (end - start).days + 1 > MAX_DAYS:
        raise HTTPException(422, f"Date range too long (maximum {MAX_DAYS} days)")
    if end > today_utc() + timedelta(days=366):
        raise HTTPException(422, "'to' is too far in the future")
    return DateRange(start, end)
