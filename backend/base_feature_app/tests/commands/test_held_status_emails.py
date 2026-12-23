"""A status email that comes too soon waits for its turn instead of being lost."""
from datetime import UTC, datetime, timedelta
from unittest.mock import patch

import pytest
from freezegun import freeze_time

from base_feature_app.models import Order
from base_feature_app.services.order_service import OrderService
from base_feature_app.tests.factories import OrderFactory
from base_feature_project import tasks

PRODUCTION_EMAIL_SENT_AT = datetime(2026, 12, 21, 21, 0, tzinfo=UTC)  # Monday 4 p.m. in Bogotá
SHIPPED_AT = PRODUCTION_EMAIL_SENT_AT + timedelta(hours=17)
NEXT_TURN = PRODUCTION_EMAIL_SENT_AT + timedelta(hours=24)


@pytest.fixture
def shipped_order(db):
    """Create an order that ships 17 hours after its customer got another email."""
    return OrderFactory(
        status=Order.Status.SHIPPED,
        tracking_number='GUIA-7777',
        shipping_carrier='Servientrega',
        last_automated_email_at=PRODUCTION_EMAIL_SENT_AT,
    )


def test_shipping_email_that_comes_too_soon_is_queued_for_its_turn(shipped_order, mailoutbox):
    """The order keeps its one email a day, and the shipping one is not thrown away."""
    with freeze_time(SHIPPED_AT), patch.object(tasks.send_order_shipped_email, 'schedule') as schedule:
        tasks.send_order_shipped_email.call_local(shipped_order.id)

    # Bug it catches: a tracking number that never reaches the customer.
    assert mailoutbox == []
    assert schedule.call_args.args == ((shipped_order.id,), {'held': True})
    assert schedule.call_args.kwargs == {'delay': timedelta(hours=7).total_seconds()}


def test_held_shipping_email_is_sent_when_its_turn_comes(shipped_order, mailoutbox):
    """Exactly a day after the previous email, the customer gets the tracking number."""
    with freeze_time(NEXT_TURN):
        tasks.send_order_shipped_email.call_local(shipped_order.id, held=True)

    # Bug it catches: an email that comes back from the queue and is thrown away at the last step.
    assert [message.to for message in mailoutbox] == [[shipped_order.customer_email]]
    assert 'Guía: GUIA-7777 — Servientrega' in mailoutbox[0].body


def test_held_production_email_is_dropped_once_the_order_shipped(shipped_order, mailoutbox):
    """Nobody is told that a plush is being made when it is already on its way."""
    with freeze_time(NEXT_TURN):
        tasks.send_production_started_email.call_local(shipped_order.id, held=True)

    # Bug it catches: old news that arrives after the order moved on.
    assert mailoutbox == []


def test_choosing_the_same_status_twice_queues_nothing_for_tomorrow(
    db, mailoutbox, django_capture_on_commit_callbacks,
):
    """Picking "Despachado" twice in the panel sends one email, not one today and another tomorrow."""
    order = OrderFactory(status=Order.Status.IN_PRODUCTION)

    with patch.object(tasks.send_order_shipped_email, 'schedule') as schedule:
        with django_capture_on_commit_callbacks(execute=True):
            OrderService.update_status(order, Order.Status.SHIPPED)
        with django_capture_on_commit_callbacks(execute=True):
            OrderService.update_status(order, Order.Status.SHIPPED)

    # Bug it catches: the same shipping email again a day later.
    assert [message.to for message in mailoutbox] == [[order.customer_email]]
    assert schedule.call_args_list == []


def test_first_email_of_an_order_leaves_at_once(db, mailoutbox):
    """An order that has received nothing yet does not wait."""
    order = OrderFactory(status=Order.Status.PAYMENT_CONFIRMED)

    tasks.send_order_confirmation_email.call_local(order.id)

    # Bug it catches: a paid order whose confirmation is held for no reason.
    assert [message.subject for message in mailoutbox] == [f'¡Tu pedido {order.order_number} está confirmado! 🧸']
