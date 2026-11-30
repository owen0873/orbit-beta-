import time

import pytest

from app.integrations.stripe.webhook import InvalidSignature, verify_stripe_signature
from tests.stripe_fixtures import sign

BODY = b'{"id":"evt_1"}'


def test_valid_signature_passes():
    verify_stripe_signature(BODY, sign(BODY, "whsec_x"), "whsec_x")


@pytest.mark.parametrize("make", [
    lambda: None,                                                    # missing header
    lambda: "garbage",
    lambda: sign(BODY, "wrong_secret"),                              # wrong secret
    lambda: sign(b'{"id":"evt_2"}', "whsec_x"),                      # body tampered
    lambda: sign(BODY, "whsec_x", t=int(time.time()) - 3600),        # replay: too old
    lambda: sign(BODY, "whsec_x", t=int(time.time()) + 3600),        # from the future
    lambda: "t=abc,v1=deadbeef",                                     # bad timestamp
    lambda: f"t={int(time.time())}",                                 # no v1 signature
])
def test_invalid_signatures_rejected(make):
    with pytest.raises(InvalidSignature):
        verify_stripe_signature(BODY, make(), "whsec_x")


def test_unset_secret_never_accepts():
    with pytest.raises(InvalidSignature):
        verify_stripe_signature(BODY, sign(BODY, ""), "")


def test_multiple_v1_signatures_any_valid_one_passes():
    good = sign(BODY, "whsec_x")
    t = good.split(",")[0]
    verify_stripe_signature(BODY, f"{t},v1=00ff,{good.split(',')[1]}", "whsec_x")
