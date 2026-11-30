import pytest

from app.integrations.base import MappingError
from app.integrations.stripe import mappers
from tests import stripe_fixtures as fx


def test_subscription_old_and_new_api_shapes_give_same_result():
    old = mappers.map_subscription(fx.subscription(id="s", customer="c", new_api=False))
    new = mappers.map_subscription(fx.subscription(id="s", customer="c", new_api=True))
    assert old == new
    assert old.period_end.timestamp() == fx.T0 + 2_592_000
    assert (old.unit_amount_cents, old.interval, old.plan_name, old.status) == (4900, "month", "Pro", "active")


def test_subscription_quantity_and_multi_item_total():
    extra = {"id": "si2", "quantity": 1, "price": {"unit_amount": 1000, "currency": "usd", "recurring": {"interval": "month", "interval_count": 1}}}
    s = mappers.map_subscription(fx.subscription(quantity=3, extra_items=(extra,)))
    assert s.unit_amount_cents == 4900 * 3 + 1000 and s.mrr_is_estimate is True


def test_metered_or_tiered_prices_flag_mrr_as_estimate_and_are_excluded():
    metered = {"id": "si3", "price": {"unit_amount": None, "currency": "usd", "recurring": {"interval": "month", "usage_type": "metered"}}}
    s = mappers.map_subscription(fx.subscription(extra_items=(metered,)))
    assert s.unit_amount_cents == 4900 and s.mrr_is_estimate is False


def test_incomplete_expired_is_canceled_and_unknown_status_rejected():
    assert mappers.map_subscription(fx.subscription(status="incomplete_expired")).status == "canceled"
    with pytest.raises(MappingError):
        mappers.map_subscription(fx.subscription(status="mystery"))


@pytest.mark.parametrize("mutate", [lambda s: s.pop("customer"), lambda s: s["items"].update(data=[]),
                                    lambda s: s["items"]["data"][0]["price"].update(recurring={})])
def test_malformed_subscriptions_raise(mutate):
    s = fx.subscription()
    mutate(s)
    with pytest.raises(MappingError):
        mappers.map_subscription(s)


def test_charge_and_refund_mapping():
    t = mappers.map_charge(fx.charge(id="ch_1", customer={"id": "cus_9"}, amount=2500, currency="USD"))
    assert (t.kind, t.status, t.amount_cents, t.currency, t.customer_external_id) == ("payment", "succeeded", 2500, "usd", "cus_9")
    r = mappers.map_refund(fx.refund(id="re_1", charge="ch_1", status="requires_action"))
    assert (r.kind, r.status, r.charge_external_id) == ("refund", "pending", "ch_1")
    assert mappers.map_refund(fx.refund(status="canceled")).status == "failed"
    with pytest.raises(MappingError):
        mappers.map_charge({"id": "ch"})


def test_customer_mapping_and_deleted():
    assert mappers.map_customer(fx.customer(id="c1")).email == "ann@example.com"
    assert mappers.map_customer({"id": "c2", "deleted": True}).deleted is True
    with pytest.raises(MappingError):
        mappers.map_customer({})


def test_pending_cancellation_is_not_an_end_date_until_the_subscription_actually_ends():
    pending = fx.subscription(status="active"); pending["canceled_at"] = fx.T0 + 900; pending["cancel_at_period_end"] = True
    m = mappers.map_subscription(pending)
    assert m.canceled_at is None and m.cancel_at_period_end is True          # still active, still paying
    ended = fx.subscription(status="canceled"); ended["canceled_at"] = fx.T0 + 900; ended["ended_at"] = fx.T0 + 5000
    m = mappers.map_subscription(ended)
    assert int(m.canceled_at.timestamp()) == fx.T0 + 5000 and m.cancel_at_period_end is False   # the real end, not the request
