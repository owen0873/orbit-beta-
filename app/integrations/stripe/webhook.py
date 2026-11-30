"""Stripe webhook signature verification (the documented v1 scheme): HMAC-SHA256 over '<timestamp>.<raw body>'."""
import hashlib
import hmac
import time


class InvalidSignature(Exception):
    pass


def verify_stripe_signature(payload: bytes, header: str | None, secret: str, *, tolerance: int = 300,
                            now: float | None = None) -> None:
    """Raises InvalidSignature unless the header is a valid, recent signature of `payload`.
    Must be given the RAW request body, exactly as received."""
    if not secret:
        raise InvalidSignature("Webhook secret not configured")
    if not header:
        raise InvalidSignature("Missing Stripe-Signature header")
    parts = [p.split("=", 1) for p in header.split(",") if "=" in p]
    timestamps = [v for k, v in parts if k.strip() == "t"]
    signatures = [v for k, v in parts if k.strip() == "v1"]
    if len(timestamps) != 1 or not signatures:
        raise InvalidSignature("Malformed signature header")
    try:
        ts = int(timestamps[0])
    except ValueError:
        raise InvalidSignature("Malformed timestamp")
    if abs((time.time() if now is None else now) - ts) > tolerance:
        raise InvalidSignature("Timestamp outside tolerance (possible replay)")
    expected = hmac.new(secret.encode(), f"{ts}.".encode() + payload, hashlib.sha256).hexdigest()
    if not any(hmac.compare_digest(expected, s) for s in signatures):
        raise InvalidSignature("Signature mismatch")
