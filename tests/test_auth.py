import uuid

import jwt
import pytest

from app.config import get_settings
from app.security.auth import AuthError, verify_token
from tests.conftest import JWT_SECRET, make_token


def test_valid_token_returns_user():
    uid = uuid.uuid4()
    assert verify_token(make_token(uid), get_settings()).id == uid


@pytest.mark.parametrize("token", [
    make_token(uuid.uuid4(), exp_in=-10),                    # expired
    make_token(uuid.uuid4(), aud="someone-else"),            # wrong audience
    make_token(uuid.uuid4(), secret="x" * 40),               # wrong secret
    "not-a-jwt", "",
    jwt.encode({"sub": str(uuid.uuid4()), "aud": "authenticated", "exp": 9999999999}, None, algorithm="none"),  # alg=none
    jwt.encode({"aud": "authenticated", "exp": 9999999999}, JWT_SECRET, algorithm="HS256"),                      # no sub
    jwt.encode({"sub": "not-a-uuid", "aud": "authenticated", "exp": 9999999999}, JWT_SECRET, algorithm="HS256"),
])
def test_bad_tokens_rejected(token):
    with pytest.raises(AuthError):
        verify_token(token, get_settings())
