"""Verify Supabase access tokens. Supports legacy HS256 secrets and asymmetric signing keys (JWKS)."""
from dataclasses import dataclass
from uuid import UUID

import jwt
from jwt import PyJWKClient

from ..config import Settings


class AuthError(Exception):
    pass


@dataclass(frozen=True)
class AuthUser:
    id: UUID
    email: str | None


_jwks_clients: dict[str, PyJWKClient] = {}


def _jwks(settings: Settings) -> PyJWKClient:
    url = f"{settings.supabase_url.rstrip('/')}/auth/v1/.well-known/jwks.json"
    if url not in _jwks_clients:
        _jwks_clients[url] = PyJWKClient(url, cache_keys=True)
    return _jwks_clients[url]


def verify_token(token: str, settings: Settings) -> AuthUser:
    try:
        alg = jwt.get_unverified_header(token).get("alg")
        if alg == "HS256" and settings.supabase_jwt_secret:
            key, algorithms = settings.supabase_jwt_secret, ["HS256"]
        elif alg in ("RS256", "ES256") and settings.supabase_url:
            key, algorithms = _jwks(settings).get_signing_key_from_jwt(token).key, [alg]
        else:  # includes alg=none and anything unexpected
            raise AuthError("Unsupported token algorithm")
        claims = jwt.decode(
            token, key, algorithms=algorithms, audience=settings.jwt_audience,
            options={"require": ["exp", "sub"]},
        )
        return AuthUser(id=UUID(claims["sub"]), email=claims.get("email"))
    except AuthError:
        raise
    except (jwt.PyJWTError, ValueError, KeyError) as exc:
        raise AuthError("Invalid token") from exc
