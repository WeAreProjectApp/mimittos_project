"""The scheduled looks at Wompi: every hour to confirm, and once a day to close what nobody paid."""

from datetime import timedelta
from unittest.mock import patch

import pytest
import requests
from django.test import override_settings
from django.utils import timezone

from base_feature_app.models import Order, PaymentAttempt, WompiTransaction
from base_feature_app.services.wompi_service import WompiService
from base_feature_app.tests.factories import WompiTransactionFactory
from base_feature_app.tests.fake_wompi import WOMPI_GET, outcome, pay
from base_feature_project.tasks import confirm_pending_payments, reconcile_pending_payments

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
# Every hour
# ---------------------------------------------------------------------------

@pytest.mark.parametrize(('status', 'order_status'), [
    ('APPROVED', Order.Status.PAYMENT_CONFIRMED),
    ('DECLINED', Order.Status.PENDING_PAYMENT),
    ('PENDING', Order.Status.PENDING_PAYMENT),
])
def test_the_hourly_look_confirms_and_never_cancels(payment, wompi, status, order_status):
    """Catches: a paid order that waits until midnight, or a declined buyer who loses the order within the hour."""
    pay(payment)
    wompi.ends('charge-1', status)

    confirm_pending_payments.call_local()

    assert _order_status(payment) == order_status


@override_settings(ADMIN_EMAIL='shop@example.com')
def test_the_shop_hears_once_about_a_payment_seen_twice(
    payment, wompi, mailoutbox, django_capture_on_commit_callbacks,
):
    """Catches: two emails about one sale when the buyer and the hourly look find the approval together."""
    pay(payment)
    wompi.ends('charge-1', 'APPROVED')

    def while_the_buyer_looks_too(*args, **options):
        with patch(WOMPI_GET, side_effect=wompi.get):
            WompiService.refresh_attempts(payment, cancel_failed=True)
        return wompi.get(*args, **options)

    with django_capture_on_commit_callbacks(execute=True):
        with patch(WOMPI_GET, side_effect=while_the_buyer_looks_too):
            confirm_pending_payments.call_local()

    to_the_shop = [message.subject for message in mailoutbox if message.to == ['shop@example.com']]
    assert to_the_shop == [f'Nuevo pedido Peluchelandia — {payment.order.order_number}']
    assert payment.order.status_history.count() == 1


def test_the_hourly_look_does_not_ask_about_an_order_that_nobody_tried_to_pay(payment, wompi):
    """Catches: a question to Wompi, every hour, for each cart that was left halfway."""
    confirm_pending_payments.call_local()

    assert wompi.questions == 0


def test_the_hourly_look_gives_up_when_wompi_is_down(db, wompi):
    """Catches: the emails of the shop waiting minutes behind questions that nobody answers."""
    for payment in WompiTransactionFactory.create_batch(5):
        pay(payment)
    wompi.is_silent = True

    confirm_pending_payments.call_local()

    assert wompi.questions == 3


@patch('base_feature_project.tasks.HOURLY_PAYMENTS_LIMIT', 2)
def test_the_hourly_look_starts_with_the_newest_and_has_a_limit(db, wompi):
    """Catches: hundreds of questions to Wompi in a row, or a paid order left out by carts that nobody tried to pay."""
    WompiTransactionFactory.create_batch(2)
    payments = WompiTransactionFactory.create_batch(3)
    for age, payment in enumerate(payments, start=1):
        pay(payment)
        _make_older(payment, age)
    for charge_id in wompi.charges:
        wompi.ends(charge_id, 'APPROVED')

    confirm_pending_payments.call_local()

    assert [_order_status(payment) for payment in payments] == [
        Order.Status.PAYMENT_CONFIRMED, Order.Status.PAYMENT_CONFIRMED, Order.Status.PENDING_PAYMENT,
    ]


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
@pytest.mark.parametrize(('last', 'hours'), [
    pytest.param('PENDING', 2, id='while-the-last-one-is-open'),
    pytest.param('DECLINED', 25, id='when-the-last-one-would-close-the-order'),
])
def test_the_daily_look_finds_it_too_when_the_tries_shared_a_reference(
    payment, wompi, mailoutbox, django_capture_on_commit_callbacks, last, hours,
):
    """Catches: the same loss in the orders from before, which kept only the id of the last try."""
    for charge_id, status in (('first', 'APPROVED'), ('second', 'DECLINED'), ('third', last)):
        wompi.add(charge_id, _REFERENCE, status)
    WompiTransaction.objects.filter(pk=payment.pk).update(wompi_id='third')
    _make_older(payment, hours)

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


@pytest.mark.parametrize('status', ['DECLINED', 'VOIDED', 'ERROR'])
def test_the_daily_look_leaves_a_rejected_buyer_a_day_to_pay(payment, wompi, status):
    """Catches: a buyer rejected at night who comes back with another card, and finds the order cancelled."""
    pay(payment)
    wompi.ends('charge-1', status)
    _make_older(payment, 2)

    reconcile_pending_payments.call_local()
    pay(payment, 'CARD')

    assert outcome(payment) == (
        ('charge-2', 'pending', Order.Status.PENDING_PAYMENT),
        [('charge-1', status.lower()), ('charge-2', 'pending')],
    )


def test_the_daily_look_cancels_the_order_of_a_known_decline(payment, wompi):
    """Catches: an order that stays open for ever because its decline arrived in an event."""
    pay(payment)
    wompi.tells('charge-1', 'DECLINED')
    _make_older(payment, 25)

    reconcile_pending_payments.call_local()

    assert _order_status(payment) == Order.Status.CANCELLED
    assert payment.order.status_history.get().notes == 'Pago Wompi DECLINED: sin detalle'


@override_settings(ADMIN_EMAIL='shop@example.com')
@pytest.mark.parametrize('order_status', [Order.Status.PAYMENT_CONFIRMED, Order.Status.CANCELLED])
def test_the_daily_look_hears_of_a_charge_that_goes_through_after_its_order_closed(
    payment, wompi, mailoutbox, django_capture_on_commit_callbacks, order_status,
):
    """Catches: money received for an order that was already paid or cancelled, and nobody at the shop knows."""
    pay(payment, 'PSE')
    pay(payment, 'NEQUI')
    if order_status == Order.Status.PAYMENT_CONFIRMED:
        wompi.tells('charge-2', 'APPROVED')
    else:
        Order.objects.filter(pk=payment.order_id).update(status=order_status)
    wompi.ends('charge-1', 'APPROVED')

    for _day in range(2):
        with django_capture_on_commit_callbacks(execute=True):
            reconcile_pending_payments.call_local()

    assert _order_status(payment) == order_status
    assert [message.subject for message in mailoutbox if message.subject.startswith('Revisar pago')] == [
        f'Revisar pago Wompi — {payment.order.order_number}',
    ]
