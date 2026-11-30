from datetime import date

import pytest
from fastapi import HTTPException

from app.services.metrics.forecast import linear_forecast
from app.services.metrics.periods import DateRange, comparison_range, date_range, pick_interval, shift_year
from app.services.metrics.revenue import pct


def test_comparison_previous_period_is_same_length_and_adjacent():
    r = DateRange(date(2026, 3, 1), date(2026, 3, 31))
    p = comparison_range(r, "previous_period")
    assert (p.start, p.end, p.days) == (date(2026, 1, 29), date(2026, 2, 28), 31)
    one_day = comparison_range(DateRange(date(2026, 3, 10), date(2026, 3, 10)), "previous_period")
    assert (one_day.start, one_day.end) == (date(2026, 3, 9), date(2026, 3, 9))


def test_comparison_previous_year_and_leap_day_and_none():
    assert comparison_range(DateRange(date(2026, 3, 1), date(2026, 3, 31)), "previous_year").start == date(2025, 3, 1)
    assert shift_year(date(2024, 2, 29)) == date(2023, 2, 28)
    assert comparison_range(DateRange(date(2026, 3, 1), date(2026, 3, 31)), "none") is None


def test_range_bounds_are_inclusive_utc():
    r = DateRange(date(2026, 3, 1), date(2026, 3, 31))
    assert r.lo.isoformat() == "2026-03-01T00:00:00+00:00" and r.hi.isoformat() == "2026-04-01T00:00:00+00:00"


@pytest.mark.parametrize("days,expected", [(1, "day"), (31, "day"), (32, "week"), (180, "week"), (181, "month")])
def test_auto_interval(days, expected):
    from datetime import timedelta
    assert pick_interval(DateRange(date(2026, 1, 1), date(2026, 1, 1) + timedelta(days=days - 1))) == expected


def test_date_range_dependency_validation():
    with pytest.raises(HTTPException) as e:
        date_range(date(2026, 3, 2), date(2026, 3, 1))
    assert e.value.status_code == 422
    with pytest.raises(HTTPException):
        date_range(date(2020, 1, 1), date(2026, 1, 1))              # longer than ~3 years
    assert date_range(date(2026, 3, 1), date(2026, 3, 31)).days == 31
    assert date_range(None, date(2026, 3, 31)).days == 30             # default window


def test_pct_never_invents_a_number():
    assert pct(150, 100) == 50.0 and pct(50, 100) == -50.0 and pct(10, -10) == 200.0
    assert pct(5, 0) is None and pct(5, None) is None and pct(None, 5) is None


def test_forecast_exact_line_and_floor_at_zero():
    r = linear_forecast([100, 200, 300, 400], 2)
    assert [round(p["value"]) for p in r["points"]] == [500, 600] and round(r["slope"]) == 100
    assert all(abs(p["low"] - p["value"]) < 1e-6 and abs(p["high"] - p["value"]) < 1e-6 for p in r["points"])   # perfect fit: no spread
    down = linear_forecast([300, 200, 100], 3)
    assert [round(p["value"]) for p in down["points"]] == [0, 0, 0]                                           # never negative


def test_forecast_range_widens_with_noise_and_distance():
    r = linear_forecast([100, 260, 180, 340, 280, 420], 4)["points"]
    widths = [p["high"] - p["low"] for p in r]
    assert all(w > 0 for w in widths) and widths == sorted(widths)
    assert all(p["low"] <= p["value"] <= p["high"] for p in r)


def test_forecast_needs_three_months():
    assert linear_forecast([100, 200], 3) is None and linear_forecast([], 3) is None and linear_forecast([1, 2, 3], 0) is None
