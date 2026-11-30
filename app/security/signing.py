"""Signed OAuth state and webhook signature helpers."""
import hashlib
import hmac

from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer


class InvalidState(Exception):
    pass


def sign_state(payload: dict, secret: str, salt: str = "orbit-oauth-state") -> str:
    return URLSafeTimedSerializer(secret, salt=salt).dumps(payload)


def verify_state(token: str, secret: str, max_age: int = 600, salt: str = "orbit-oauth-state") -> dict:
    try:
        return URLSafeTimedSerializer(secret, salt=salt).loads(token, max_age=max_age)
    except (BadSignature, SignatureExpired) as exc:  # SignatureExpired subclasses BadSignature
        raise InvalidState("Invalid or expired state") from exc


def verify_hmac_sha256(secret: str | bytes | None, body: bytes, header: str | None, prefix: str = "sha256=") -> bool:
    """GitHub-style signature check (X-Hub-Signature-256). Compares in constant time.
    Always False when the secret is not configured, so an unset secret can never accept traffic."""
    if not secret or not header or not header.startswith(prefix):
        return False
    key = secret.encode() if isinstance(secret, str) else secret
    expected = hmac.new(key, body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, header[len(prefix):])
