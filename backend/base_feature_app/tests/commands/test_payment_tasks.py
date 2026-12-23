"""The daily look at Wompi: it confirms what was paid and closes what nobody paid."""

from datetime import timedelta

import pytest
import requests
from django.test import override_settings
from django.utils import timezone

from base_feature_app.models import Order, PaymentAttempt, WompiTransaction
from base_feature_app.tests.factories import WompiTransactionFactory
from base_feature_app.tests.fake_wompi import outcome, pay
from base_feature_project.tasks import reconcile_pending_payments

_REFERENCE = 'MMT-20261130-4C57-0F0F0F0F'


@pytest.fixture
def payment(db):
    """Return the payment of an order that nobody has tried to pay yet."""
    return WompiTransactionFactory(reference=_REFERENCE)


def _order_status(payment):
    return Order.objects.get(pk=payment.order_id).status


def _make_older(payment, hours, *, with_attempts=True):
    """Move an order to the past, with the tries to pay it or without them."""
    then = timezone.now() - timedelta(hours=hours)
    WompiTransaction.objects.filter(pk=payment.pk).update(created_at=then)
    if with_attempts:
        PaymentAttempt.objects.filter(payment=payment).update(created_at=then)


# ---------------------------------------------------------------------------
# Once a day
# ---------------------------------------------------------------------------

def test_the_daily_look_finds_an_approval_that_was_not_the_last(payment, wompi):
    """Catches: a buyer who paid and lost the order because the shop looked only at the last try."""
    pay(payment, 'PSE')
    pay(payment, 'NEQUI')
    wompi.ends('charge-1', 'APPROVED')
    _make_older(payment, 2)

    reconcile_pending_payments.call_local()

    assert outcome(payment) == (
        ('charge-1', 'approved', Order.Status.PAYMENT_CONFIRMED),
        [('charge-1', 'approved'), ('charge-2', 'pending')],
    )


@override_settings(ADMIN_EMAIL='shop@example.com')
def test_the_daily_look_finds_it_too_when_the_tries_shared_a_reference(
    payment, wompi, mailoutbox, django_capture_on_commit_callbacks,
):
    """Catches: the same loss in the orders from before, which kept only the id of the last try."""
    for charge_id, status in (('first', 'APPROVED'), ('second', 'DECLINED'), ('third', 'PENDING')):
        wompi.add(charge_id, _REFERENCE, status)
    WompiTransaction.objects.filter(pk=payment.pk).update(wompi_id='third')
    _make_older(payment, 2)

    with django_capture_on_commit_callbacks(execute=True):
        reconcile_pending_payments.call_local()

    assert outcome(payment) == (('first', 'approved', Order.Status.PAYMENT_CONFIRMED), [])
    assert [message.subject for message in mailoutbox if message.subject.startswith('Revisar pago')] == [
        f'Revisar pago Wompi — {payment.order.order_number}',
    ]


@pytest.mark.parametrize(('is_silent', 'order_status'), [
    pytest.param(True, Order.Status.PENDING_PAYMENT, id='wompi-does-not-answer'),
    pytest.param(False, Order.Status.CANCELLED, id='wompi-has-no-such-charge'),
])
def test_an_order_whose_charge_got_lost_is_closed_only_if_wompi_has_none(payment, wompi, is_silent, order_status):
    """Catches: an order cancelled as abandoned when its buyer may have paid."""
    wompi.next_answer = requests.ConnectionError('no route')
    with pytest.raises(requests.ConnectionError):
        pay(payment)
    _make_older(payment, 25)
    wompi.is_silent = is_silent

    reconcile_pending_payments.call_local()

    assert _order_status(payment) == order_status


@pytest.mark.parametrize(('with_attempts', 'order_status'), [
    pytest.param(True, Order.Status.CANCELLED, id='the-last-try-is-a-day-old'),
    pytest.param(False, Order.Status.PENDING_PAYMENT, id='the-last-try-has-just-started'),
])
def test_a_day_is_counted_from_the_last_try(payment, wompi, with_attempts, order_status):
    """Catches: an old order cancelled while its buyer is paying it again."""
    pay(payment)
    _make_older(payment, 25, with_attempts=with_attempts)

    reconcile_pending_payments.call_local()

    assert _order_status(payment) == order_status


def test_the_daily_look_cancels_the_order_of_a_known_decline(payment, wompi):
    """Catches: an order that stays open for ever because its decline arrived in an event."""
    pay(payment)
    wompi.tells('charge-1', 'DECLINED')
    _make_older(payment, 2)

    reconcile_pending_payments.call_local()

    assert _order_status(payment) == Order.Status.CANCELLED
    assert payment.order.status_history.get().notes == 'Pago Wompi DECLINED: sin detalle'
