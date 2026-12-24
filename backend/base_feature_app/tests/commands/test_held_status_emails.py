"""A status email that comes too soon waits for its turn instead of being lost."""
from datetime import UTC, datetime, timedelta

import pytest
from freezegun import freeze_time
from huey.contrib.djhuey import HUEY
from huey.storage import MemoryStorage

from base_feature_app.models import Order
from base_feature_app.services.order_service import OrderService
from base_feature_app.tests.factories import OrderFactory
from base_feature_project import tasks

PRODUCTION_EMAIL_SENT_AT = datetime(2026, 12, 21, 21, 0, tzinfo=UTC)  # Monday 4 p.m. in Bogotá
SHIPPED_AT = PRODUCTION_EMAIL_SENT_AT + timedelta(hours=17)
NEXT_TURN = PRODUCTION_EMAIL_SENT_AT + timedelta(hours=24)


@pytest.fixture
def email_queue(monkeypatch):
    """Give the test a huey queue of its own, in memory, so it never touches the one of the site."""
    monkeypatch.setattr(HUEY, 'storage', MemoryStorage(HUEY.name))
    return HUEY


@pytest.fixture
def shipped_order(db):
    """Create an order that ships 17 hours after its customer got another email."""
    return OrderFactory(
        status=Order.Status.SHIPPED,
        tracking_number='GUIA-7777',
        shipping_carrier='Servientrega',
        last_automated_email_at=PRODUCTION_EMAIL_SENT_AT,
    )


@pytest.fixture
def choose_status(db, django_capture_on_commit_callbacks):
    """Return what the panel does when someone chooses a status at a given moment."""
    def choose(order, status, at):
        with freeze_time(at), django_capture_on_commit_callbacks(execute=True):
            OrderService.update_status(order, status)
    return choose


def run_due_emails(queue, at):
    """Run the emails whose turn has come at that moment, as the huey consumer does.

    Huey keeps the error of a task that breaks. Asking for the result raises it here.
    """
    with freeze_time(at):
        for task in queue.read_schedule():
            queue.enqueue(task).get()


def test_shipping_email_that_comes_too_soon_is_queued_for_its_turn(shipped_order, email_queue, mailoutbox):
    """The order keeps its one email a day, and the shipping one is not thrown away."""
    with freeze_time(SHIPPED_AT):
        tasks.send_order_shipped_email(shipped_order.id)

    # Bug it catches: a tracking number that never reaches the customer.
    assert mailoutbox == []
    assert [(task.name, task.args, task.eta) for task in email_queue.scheduled()] == [
        ('send_order_shipped_email', (shipped_order.id,), NEXT_TURN.replace(tzinfo=None)),
    ]


def test_held_shipping_email_is_sent_when_its_turn_comes(shipped_order, email_queue, mailoutbox):
    """Exactly a day after the previous email, the customer gets the tracking number."""
    with freeze_time(SHIPPED_AT):
        tasks.send_order_shipped_email(shipped_order.id)

    run_due_emails(email_queue, at=NEXT_TURN)

    # Bug it catches: an email that comes back from the queue and is thrown away at the last step.
    assert [message.to for message in mailoutbox] == [[shipped_order.customer_email]]
    assert 'Guía: GUIA-7777 — Servientrega' in mailoutbox[0].body


def test_held_email_waits_again_when_its_task_wakes_up_early(shipped_order, email_queue, mailoutbox):
    """A second of difference between two clocks does not cost the customer the tracking number."""
    with freeze_time(NEXT_TURN - timedelta(seconds=1)):
        tasks.send_order_shipped_email.call_local(shipped_order.id, previous_email_at=PRODUCTION_EMAIL_SENT_AT)

    run_due_emails(email_queue, at=NEXT_TURN)

    # Bug it catches: an email taken for a repeated one only because it woke up a moment too soon.
    assert [message.to for message in mailoutbox] == [[shipped_order.customer_email]]


@pytest.mark.parametrize('time_after_the_save', [
    pytest.param(PRODUCTION_EMAIL_SENT_AT, id='without-its-microseconds'),
    pytest.param(None, id='emptied-by-hand'),
])
def test_held_email_survives_a_save_in_the_django_admin(
    shipped_order, email_queue, mailoutbox, time_after_the_save,
):
    """The form of the Django admin writes back the time of the previous email, and nobody sent one."""
    order = Order.objects.filter(pk=shipped_order.pk)
    order.update(last_automated_email_at=PRODUCTION_EMAIL_SENT_AT + timedelta(microseconds=654321))
    with freeze_time(SHIPPED_AT):
        tasks.send_order_shipped_email(shipped_order.id)
    order.update(last_automated_email_at=time_after_the_save)

    run_due_emails(email_queue, at=NEXT_TURN + timedelta(seconds=1))

    # Bug it catches: a tracking number lost because someone added the carrier in the Django admin.
    assert [message.to for message in mailoutbox] == [[shipped_order.customer_email]]


@pytest.mark.parametrize('new_status', [Order.Status.SHIPPED, Order.Status.CANCELLED])
def test_held_production_email_is_dropped_once_the_order_moves_on(db, mailoutbox, new_status):
    """Nobody is told that a plush is being made when it is already on its way or was cancelled."""
    order = OrderFactory(status=new_status, last_automated_email_at=PRODUCTION_EMAIL_SENT_AT)

    with freeze_time(NEXT_TURN):
        tasks.send_production_started_email.call_local(order.id, previous_email_at=PRODUCTION_EMAIL_SENT_AT)

    # Bug it catches: old news that arrives after the order moved on.
    assert mailoutbox == []


def test_correcting_a_status_does_not_repeat_the_shipping_email(choose_status, email_queue, mailoutbox):
    """Shipped by mistake, put back, then shipped for real the next day: one shipping email."""
    order = OrderFactory(status=Order.Status.IN_PRODUCTION, last_automated_email_at=PRODUCTION_EMAIL_SENT_AT)
    mistake_at = PRODUCTION_EMAIL_SENT_AT + timedelta(hours=1)
    choose_status(order, Order.Status.SHIPPED, at=mistake_at)
    choose_status(order, Order.Status.IN_PRODUCTION, at=mistake_at + timedelta(minutes=5))
    choose_status(order, Order.Status.SHIPPED, at=SHIPPED_AT)

    run_due_emails(email_queue, at=NEXT_TURN)
    run_due_emails(email_queue, at=NEXT_TURN + timedelta(hours=24))

    # Bug it catches: the same tracking email again a day later.
    assert [message.subject for message in mailoutbox] == [f'Tu peluche {order.order_number} está en camino 🚚']


def test_choosing_the_same_status_twice_queues_nothing_for_tomorrow(choose_status, email_queue, mailoutbox):
    """Picking "Despachado" twice in the panel sends one email, not one today and another tomorrow."""
    order = OrderFactory(status=Order.Status.IN_PRODUCTION)

    choose_status(order, Order.Status.SHIPPED, at=SHIPPED_AT)
    choose_status(order, Order.Status.SHIPPED, at=SHIPPED_AT + timedelta(minutes=1))

    # Bug it catches: the same shipping email again a day later.
    assert [message.to for message in mailoutbox] == [[order.customer_email]]
    assert email_queue.scheduled() == []


def test_first_email_of_an_order_leaves_at_once(db, mailoutbox):
    """An order that has received nothing yet does not wait."""
    order = OrderFactory(status=Order.Status.PAYMENT_CONFIRMED)

    tasks.send_order_confirmation_email.call_local(order.id)

    # Bug it catches: a paid order whose confirmation is held for no reason.
    assert [message.subject for message in mailoutbox] == [f'¡Tu pedido {order.order_number} está confirmado! 🧸']
