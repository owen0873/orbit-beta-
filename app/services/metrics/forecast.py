"""Revenue projection: an ordinary least-squares line through monthly net revenue.
Deliberately simple and transparent. It is a trend extrapolation, not a prediction of events."""
import math

Z_80 = 1.2816                        # normal quantile for an approximate 80% range
MIN_MONTHS = 3


def linear_forecast(values: list[float], horizon: int) -> dict | None:
    """values: one number per consecutive month, oldest first. Returns None when there is too little history."""
    n = len(values)
    if n < MIN_MONTHS or horizon < 1:
        return None
    xs = list(range(n))
    mean_x, mean_y = sum(xs) / n, sum(values) / n
    sxx = sum((x - mean_x) ** 2 for x in xs)
    slope = sum((x - mean_x) * (y - mean_y) for x, y in zip(xs, values)) / sxx
    intercept = mean_y - slope * mean_x
    sse = sum((y - (intercept + slope * x)) ** 2 for x, y in zip(xs, values))
    sigma = math.sqrt(sse / (n - 2)) if n > 2 else 0.0
    out = []
    for k in range(1, horizon + 1):
        x0 = n - 1 + k
        yhat = intercept + slope * x0
        se = sigma * math.sqrt(1 + 1 / n + (x0 - mean_x) ** 2 / sxx)
        out.append({"step": k, "value": max(0.0, yhat), "low": max(0.0, yhat - Z_80 * se), "high": max(0.0, yhat + Z_80 * se)})
    return {"slope": slope, "points": out}
