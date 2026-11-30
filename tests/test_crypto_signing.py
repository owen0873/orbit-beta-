import hashlib
import hmac
import time

import pytest
from cryptography.fernet import Fernet

from app.security.crypto import SecretBox, SecretDecryptError
from app.security.signing import InvalidState, sign_state, verify_hmac_sha256, verify_state


def test_encrypt_round_trip_and_ciphertext_differs():
    box = SecretBox(Fernet.generate_key().decode())
    token = box.encrypt("sk_live_secret")
    assert token != "sk_live_secret" and "sk_live" not in token
    assert box.decrypt(token) == "sk_live_secret"


def test_key_rotation_keeps_old_data_readable_then_reencrypts():
    old, new = Fernet.generate_key().decode(), Fernet.generate_key().decode()
    token = SecretBox(old).encrypt("value")
    rotated_box = SecretBox(f"{new},{old}")           # newest first
    assert rotated_box.decrypt(token) == "value"       # old ciphertext still readable
    rotated = rotated_box.rotate(token)
    assert SecretBox(new).decrypt(rotated) == "value"  # now readable with the new key alone


def test_wrong_key_cannot_decrypt():
    token = SecretBox(Fernet.generate_key().decode()).encrypt("x")
    with pytest.raises(SecretDecryptError):
        SecretBox(Fernet.generate_key().decode()).decrypt(token)


def test_state_round_trip_tamper_and_expiry():
    secret = "k" * 40
    token = sign_state({"ws": "abc"}, secret)
    assert verify_state(token, secret)["ws"] == "abc"
    with pytest.raises(InvalidState):
        verify_state(token[:-2] + "xx", secret)
    with pytest.raises(InvalidState):
        verify_state(token, "other" * 10)
    time.sleep(1.1)
    with pytest.raises(InvalidState):
        verify_state(token, secret, max_age=0)


def _sig(secret, body):
    return "sha256=" + hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()


def test_hmac_accepts_good_and_rejects_bad():
    body = b'{"a":1}'
    assert verify_hmac_sha256("s3cret", body, _sig("s3cret", body))
    assert not verify_hmac_sha256("s3cret", body, _sig("wrong", body))
    assert not verify_hmac_sha256("s3cret", b'{"a":2}', _sig("s3cret", body))   # body changed
    assert not verify_hmac_sha256("s3cret", body, None)
    assert not verify_hmac_sha256("s3cret", body, "md5=abc")
    assert not verify_hmac_sha256(None, body, _sig("", body))                   # unset secret never accepts
    assert not verify_hmac_sha256("", body, _sig("", body))
