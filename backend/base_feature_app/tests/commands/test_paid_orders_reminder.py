"""The daily email that tells the shop which paid orders nobody has started."""
from datetime import UTC, datetime, timedelta
from unittest.mock import patch

import pytest
from django.test import override_settings
from freezegun import freeze_time

from base_feature_app.models import Order, OrderStatusHistory
from base_feature_app.tests.factories import OrderFactory
from base_feature_project.tasks import send_paid_orders_reminder

NOW = datetime(2026, 12, 23, 13, 0, tzinfo=UTC)  # 8 a.m. in Bogotá
SHOP = 'tienda@example.com'


def _paid_order(hours_ago, **fields):
    """Create an order whose payment was confirmed that many hours before the daily email."""
    with freeze_time(NOW - timedelta(hours=hours_ago)):
        order = OrderFactory(**{'status': Order.Status.PAYMENT_CONFIRMED, **fields})
        OrderStatusHistory.objects.create(
            order=order,
            previous_status=Order.Status.PENDING_PAYMENT,
            new_status=Order.Status.PAYMENT_CONFIRMED,
        )
    return order


def _run_daily_reminder():
    with freeze_time(NOW):
        send_paid_orders_reminder.call_local()


@override_settings(ADMIN_EMAIL=SHOP)
def test_shop_is_told_which_paid_orders_are_waiting(db, mailoutbox):
    """One email lists them all, the one that has waited the longest first."""
    _paid_order(30, order_number='MMT-20261222-0002', customer_name='Luis Pérez', city='Cali')
    _paid_order(75, order_number='MMT-20261220-0001', customer_name='Ana García', city='Bogotá')

    _run_daily_reminder()

    # Bug it catches: a paid order that nobody starts because nobody was told.
    assert [(message.to, message.subject) for message in mailoutbox] == [([SHOP], 'Pedidos pagados sin empezar: 2')]
    assert (
        '- MMT-20261220-0001 · Ana García · Bogotá · pagado hace 3 días\n'
        '- MMT-20261222-0002 · Luis Pérez · Cali · pagado hace 1 día\n'
    ) in mailoutbox[0].body


@override_settings(ADMIN_EMAIL=SHOP)
@pytest.mark.parametrize(('hours_ago', 'status'), [
    pytest.param(23, Order.Status.PAYMENT_CONFIRMED, id='paid-less-than-a-day-ago'),
    pytest.param(48, Order.Status.IN_PRODUCTION, id='already-started'),
    pytest.param(48, Order.Status.CANCELLED, id='cancelled-after-paying'),
])
def test_shop_gets_no_email_when_no_paid_order_is_waiting(db, mailoutbox, hours_ago, status):
    """An empty reminder every morning would teach the shop to ignore it."""
    _paid_order(hours_ago, status=status)

    _run_daily_reminder()

    # Bug it catches: a daily email about orders that need nothing.
    assert mailoutbox == []


@override_settings(ADMIN_EMAIL=SHOP)
def test_order_set_as_paid_by_hand_counts_from_its_creation(db, mailoutbox):
    """An order whose status was set in the Django admin has no history to look at."""
    with freeze_time(NOW - timedelta(hours=50)):
        OrderFactory(status=Order.Status.PAYMENT_CONFIRMED, order_number='MMT-20261221-0003')

    _run_daily_reminder()

    # Bug it catches: a paid order left out of the reminder because its history is empty.
    assert 'MMT-20261221-0003' in mailoutbox[0].body
    assert 'pagado hace 2 días' in mailoutbox[0].body


@override_settings(ADMIN_EMAIL=SHOP)
def test_order_put_back_by_mistake_counts_from_its_payment(db, mailoutbox):
    """Going back to "Pago confirmado" today does not make a three-day-old payment look new."""
    order = _paid_order(75)
    with freeze_time(NOW - timedelta(hours=2)):
        order.save(update_fields=['status', 'updated_at'])  # as the panel does with every change of status
        OrderStatusHistory.objects.create(
            order=order,
            previous_status=Order.Status.IN_PRODUCTION,
            new_status=Order.Status.PAYMENT_CONFIRMED,
        )

    _run_daily_reminder()

    # Bug it catches: a customer who paid days ago and drops off the reminder.
    assert 'pagado hace 3 días' in mailoutbox[0].body


@override_settings(ADMIN_EMAIL=SHOP)
def test_long_list_shows_the_twenty_that_have_waited_the_longest(db, mailoutbox):
    """Twenty orders are listed, and the email says how many more there are."""
    for number in range(1, 24):
        _paid_order(24 + number, order_number=f'MMT-20261201-{number:04d}')

    _run_daily_reminder()

    # Bug it catches: an endless email, or one that hides that there are more orders.
    body = mailoutbox[0].body
    assert body.count('\n- MMT-') == 20
    assert 'MMT-20261201-0003' not in body
    assert 'Estos son los 20 que llevan más tiempo; en el panel hay 3 más.' in body


@override_settings(ADMIN_EMAIL=SHOP)
def test_customer_name_is_shown_as_plain_text(db, mailoutbox):
    """Whatever a buyer writes as their name is text in the email, never markup."""
    _paid_order(30, customer_name='<b>Ana</b>')

    _run_daily_reminder()

    # Bug it catches: a buyer who can change what the shop sees in its own email.
    assert '&lt;b&gt;Ana&lt;/b&gt;' in mailoutbox[0].alternatives[0][0]


@override_settings(ADMIN_EMAIL=SHOP)
def test_each_order_takes_one_row(db, mailoutbox):
    """A name or a city written on two lines still takes a single row of the list."""
    _paid_order(30, order_number='MMT-20261222-0004', customer_name='Ana\nGarcía', city='Bogotá\r\nD.C.')

    _run_daily_reminder()

    # Bug it catches: a list with more rows than orders.
    assert '- MMT-20261222-0004 · Ana García · Bogotá D.C. · pagado hace 1 día\n' in mailoutbox[0].body


@override_settings(ADMIN_EMAIL='')
def test_missing_shop_address_is_written_in_the_log(db, mailoutbox, caplog):
    """Without an address nobody can be told, so the log says it."""
    _paid_order(30)

    _run_daily_reminder()

    # Bug it catches: a reminder that never leaves and nobody knows why.
    assert mailoutbox == []
    assert '1 paid order(s) are waiting and nobody was told: ADMIN_EMAIL is not set.' in caplog.messages


@override_settings(ADMIN_EMAIL=SHOP)
def test_failed_delivery_is_written_in_the_log_without_its_content(db, caplog):
    """The mail server's answer can carry addresses, so only the kind of error is kept."""
    _paid_order(30)

    with patch('base_feature_app.services.notification_service.send_mail', side_effect=OSError('secret detail')):
        _run_daily_reminder()

    # Bug it catches: a failure that leaves no trace, or one that copies private data to the log.
    assert 'paid orders reminder could not be sent (error_type=OSError)' in caplog.messages
    assert 'secret detail' not in caplog.text
