"""The hourly look at Wompi: it confirms what was paid, and nothing else."""

from datetime import timedelta
from unittest.mock import patch

import pytest
from django.test import override_settings
from django.utils import timezone

from base_feature_app.models import Order, WompiTransaction
from base_feature_app.services.wompi_service import WompiService
from base_feature_app.tests.factories import WompiTransactionFactory
from base_feature_app.tests.fake_wompi import WOMPI_GET, pay
from base_feature_project.tasks import confirm_pending_payments

_REFERENCE = 'MMT-20261130-4C57-0F0F0F0F'


@pytest.fixture
def payment(db):
    """Return the payment of an order that nobody has tried to pay yet."""
    return WompiTransactionFactory(reference=_REFERENCE)


def _order_status(payment):
    return Order.objects.get(pk=payment.order_id).status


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
        WompiService.apply_transaction_data(_REFERENCE, wompi.charges['charge-1'], cancel_failed=True)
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
    """Catches: hundreds of questions to Wompi in a row, or the last buyer left for the next hour."""
    payments = WompiTransactionFactory.create_batch(3)
    for age, payment in enumerate(payments):
        pay(payment)
        WompiTransaction.objects.filter(pk=payment.pk).update(created_at=timezone.now() - timedelta(hours=age))
    for charge_id in wompi.charges:
        wompi.ends(charge_id, 'APPROVED')

    confirm_pending_payments.call_local()

    assert [_order_status(payment) for payment in payments] == [
        Order.Status.PAYMENT_CONFIRMED, Order.Status.PAYMENT_CONFIRMED, Order.Status.PENDING_PAYMENT,
    ]
