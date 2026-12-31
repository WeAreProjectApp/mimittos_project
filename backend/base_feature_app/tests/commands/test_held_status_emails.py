"""A status email that comes too soon waits for its turn instead of being lost."""
from datetime import UTC, datetime, timedelta
from functools import partial
from unittest.mock import Mock, patch

import pytest
from django.core.mail import send_mail
from freezegun import freeze_time
from huey.contrib.djhuey import HUEY
from huey.storage import MemoryStorage

from base_feature_app.models import Order, WompiTransaction
from base_feature_app.services import notification_service
from base_feature_app.services.order_service import OrderService
from base_feature_app.services.wompi_service import WompiService
from base_feature_app.tests.factories import OrderFactory, WompiTransactionFactory
from base_feature_project import tasks

PRODUCTION_EMAIL_SENT_AT = datetime(2026, 12, 21, 21, 0, tzinfo=UTC)  # Monday 4 p.m. in Bogotá
SHIPPED_AT = PRODUCTION_EMAIL_SENT_AT + timedelta(hours=17)
NEXT_TURN = PRODUCTION_EMAIL_SENT_AT + timedelta(hours=24)

# What the subject of each email says, without the number of the order.
PAYMENT_EMAIL = '¡Tu pedido {} está confirmado! 🧸'
PRODUCTION_EMAIL = 'Tu peluche {} está en producción 🐻'
SHIPPING_EMAIL = 'Tu peluche {} está en camino 🚚'
NUMBER_EMAIL = 'La guía de tu peluche {} 🚚'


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
def shipped_without_number(shipped_order):
    """Return the same order, shipped before the shop has its tracking number."""
    Order.objects.filter(pk=shipped_order.pk).update(tracking_number='', shipping_carrier='')
    shipped_order.refresh_from_db()
    return shipped_order


@pytest.fixture
def choose_status(admin_user, django_capture_on_commit_callbacks):
    """Return what the panel does when someone chooses a status at a given moment."""
    def choose(order, status, at):
        with freeze_time(at), django_capture_on_commit_callbacks(execute=True):
            OrderService.update_status(order, status, changed_by=admin_user)
    return choose


@pytest.fixture
def pay_online(db, django_capture_on_commit_callbacks):
    """Return what happens when Wompi says, once or again, that it approved the payment of an order."""
    def pay(order, at):
        payment = WompiTransaction.objects.filter(order=order).first() or WompiTransactionFactory(order=order)
        with freeze_time(at), django_capture_on_commit_callbacks(execute=True):
            WompiService.apply_transaction_data(payment.reference, {'id': 'tx-001', 'status': 'APPROVED'})
    return pay


@pytest.fixture
def save_tracking_number(admin_client, django_capture_on_commit_callbacks):
    """Return what the panel does when someone saves a tracking number at a given moment."""
    def save(order, number, at):
        with freeze_time(at), django_capture_on_commit_callbacks(execute=True):
            response = admin_client.patch(
                f'/api/orders/{order.order_number}/tracking/',
                {'tracking_number': number, 'shipping_carrier': 'Servientrega'},
            )
        assert response.status_code == 200
    return save


def run_due_emails(queue, at):
    """Run the emails whose turn has come at that moment, as the huey consumer does.

    Huey keeps the error of a task that breaks. Asking for the result raises it here.
    """
    with freeze_time(at):
        for task in queue.read_schedule():
            queue.enqueue(task).get()


def run_two_days(queue, after):
    """Run what is due at that moment, a day later and two days later."""
    for hours in (0, 24, 48):
        run_due_emails(queue, at=after + timedelta(hours=hours))


def emails_to_the_customer(mailoutbox, order):
    """List the subjects of what the customer got, without the number of the order."""
    return [
        message.subject.replace(order.order_number, '{}')
        for message in mailoutbox if message.to == [order.customer_email]
    ]


def test_shipping_email_with_the_number_leaves_at_once(shipped_order, email_queue, mailoutbox):
    """The customer gets the tracking number when the parcel leaves, even if another email went out that day."""
    with freeze_time(SHIPPED_AT):
        tasks.send_order_shipped_email(shipped_order.id)

    # Bug it catches: a tracking number that arrives a day later, perhaps after the parcel.
    assert [message.to for message in mailoutbox] == [[shipped_order.customer_email]]
    assert 'Guía: GUIA-7777 — Servientrega' in mailoutbox[0].body
    assert email_queue.scheduled() == []


def test_shipping_email_that_comes_too_soon_is_queued_for_its_turn(shipped_without_number, email_queue, mailoutbox):
    """Without a tracking number to tell, the order keeps its one email a day, and this one is not thrown away."""
    with freeze_time(SHIPPED_AT):
        tasks.send_order_shipped_email(shipped_without_number.id)

    # Bug it catches: a customer who never hears that the parcel left.
    assert mailoutbox == []
    assert [(task.name, task.args, task.eta) for task in email_queue.scheduled()] == [
        ('send_order_shipped_email', (shipped_without_number.id,), NEXT_TURN.replace(tzinfo=None)),
    ]


def test_held_shipping_email_is_sent_when_its_turn_comes(shipped_without_number, email_queue, mailoutbox):
    """Exactly a day after the previous email, the customer hears that the parcel left."""
    with freeze_time(SHIPPED_AT):
        tasks.send_order_shipped_email(shipped_without_number.id)

    run_due_emails(email_queue, at=NEXT_TURN)

    # Bug it catches: an email that comes back from the queue and is thrown away at the last step.
    assert [message.to for message in mailoutbox] == [[shipped_without_number.customer_email]]
    assert 'La guía estará disponible pronto.' in mailoutbox[0].body


def test_held_email_waits_again_when_its_task_wakes_up_early(shipped_without_number, email_queue, mailoutbox):
    """A second of difference between two clocks does not cost the customer the email."""
    with freeze_time(NEXT_TURN - timedelta(seconds=1)):
        tasks.send_order_shipped_email.call_local(
            shipped_without_number.id, previous_email_at=PRODUCTION_EMAIL_SENT_AT,
        )

    run_due_emails(email_queue, at=NEXT_TURN)

    # Bug it catches: an email taken for a repeated one only because it woke up a moment too soon.
    assert [message.to for message in mailoutbox] == [[shipped_without_number.customer_email]]


@pytest.mark.parametrize('time_after_the_save', [
    pytest.param(PRODUCTION_EMAIL_SENT_AT, id='without-its-microseconds'),
    pytest.param(None, id='emptied-by-hand'),
])
def test_held_email_survives_a_save_in_the_django_admin(
    shipped_without_number, email_queue, mailoutbox, time_after_the_save,
):
    """The form of the Django admin writes back the time of the previous email, and nobody sent one."""
    order = Order.objects.filter(pk=shipped_without_number.pk)
    order.update(last_automated_email_at=PRODUCTION_EMAIL_SENT_AT + timedelta(microseconds=654321))
    with freeze_time(SHIPPED_AT):
        tasks.send_order_shipped_email(shipped_without_number.id)
    order.update(last_automated_email_at=time_after_the_save)

    run_due_emails(email_queue, at=NEXT_TURN + timedelta(seconds=1))

    # Bug it catches: an email lost because someone added the carrier in the Django admin.
    assert [message.to for message in mailoutbox] == [[shipped_without_number.customer_email]]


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


@pytest.mark.parametrize('mistake', [
    Order.Status.IN_PRODUCTION, Order.Status.PENDING_PAYMENT, Order.Status.CANCELLED,
])
def test_payment_email_is_not_repeated_when_the_order_is_put_back(
    choose_status, pay_online, email_queue, mailoutbox, mistake,
):
    """Someone chooses the wrong status for an order that was just paid, and puts it back."""
    order = OrderFactory()
    put_back_at = SHIPPED_AT + timedelta(hours=1, minutes=5)
    pay_online(order, at=SHIPPED_AT)
    choose_status(order, mistake, at=SHIPPED_AT + timedelta(hours=1))
    choose_status(order, Order.Status.PAYMENT_CONFIRMED, at=put_back_at)

    run_two_days(email_queue, after=put_back_at)

    # Bug it catches: "tu pago fue procesado" read twice, which looks like a second charge.
    assert emails_to_the_customer(mailoutbox, order) == [PAYMENT_EMAIL]


@pytest.mark.parametrize(('mistake', 'told_at_once'), [
    pytest.param(Order.Status.IN_PRODUCTION, [PRODUCTION_EMAIL], id='in_production'),
    pytest.param(Order.Status.SHIPPED, [SHIPPING_EMAIL], id='shipped'),
    pytest.param(Order.Status.DELIVERED, [], id='delivered'),
    pytest.param(Order.Status.CANCELLED, [], id='cancelled'),
])
def test_payment_email_is_not_repeated_days_after_the_payment(
    choose_status, pay_online, email_queue, mailoutbox, mistake, told_at_once,
):
    """The mistake comes when the order can already receive another email, so nothing holds it."""
    order = OrderFactory()
    put_back_at = SHIPPED_AT + timedelta(minutes=5)
    pay_online(order, at=SHIPPED_AT - timedelta(days=2))
    choose_status(order, mistake, at=SHIPPED_AT)
    choose_status(order, Order.Status.PAYMENT_CONFIRMED, at=put_back_at)

    run_two_days(email_queue, after=put_back_at)

    # Bug it catches: the payment told again at that very moment, or the next day.
    assert emails_to_the_customer(mailoutbox, order) == [PAYMENT_EMAIL, *told_at_once]


@pytest.mark.parametrize(('undone', 'told'), [
    pytest.param(Order.Status.IN_PRODUCTION, [PRODUCTION_EMAIL], id='in_production'),
    pytest.param(Order.Status.SHIPPED, [SHIPPING_EMAIL], id='shipped'),
    pytest.param(Order.Status.DELIVERED, [], id='delivered'),
])
def test_payment_email_is_not_repeated_when_days_of_work_are_undone(
    choose_status, pay_online, email_queue, mailoutbox, undone, told,
):
    """The order goes back to paid two days after leaving it, and that is not another payment."""
    order = OrderFactory()
    pay_online(order, at=SHIPPED_AT - timedelta(days=4))
    choose_status(order, undone, at=SHIPPED_AT - timedelta(days=2))
    choose_status(order, Order.Status.PAYMENT_CONFIRMED, at=SHIPPED_AT)

    run_two_days(email_queue, after=SHIPPED_AT)

    # Bug it catches: a correction that comes late, taken for a payment.
    assert emails_to_the_customer(mailoutbox, order) == [PAYMENT_EMAIL, *told]


@pytest.mark.parametrize('paid_after', [
    pytest.param(timedelta(hours=2), id='the-same-day'),
    pytest.param(timedelta(days=3), id='days-later'),
])
def test_payment_that_comes_in_after_a_mistake_is_confirmed(
    choose_status, pay_online, email_queue, mailoutbox, paid_after,
):
    """Marked as paid by mistake and put back to pending: then the customer pays for real."""
    order = OrderFactory()
    choose_status(order, Order.Status.PAYMENT_CONFIRMED, at=SHIPPED_AT)
    choose_status(order, Order.Status.PENDING_PAYMENT, at=SHIPPED_AT + timedelta(minutes=5))
    pay_online(order, at=SHIPPED_AT + paid_after)

    run_two_days(email_queue, after=SHIPPED_AT + paid_after)

    # Bug it catches: a real payment taken for a correction, and a customer left without its confirmation.
    assert emails_to_the_customer(mailoutbox, order) == [PAYMENT_EMAIL, PAYMENT_EMAIL]


@pytest.mark.parametrize('paid_before', [
    pytest.param(timedelta(hours=1), id='the-same-day'),
    pytest.param(timedelta(days=2), id='days-later'),
])
def test_payment_that_wompi_confirms_again_is_not_repeated(
    choose_status, pay_online, email_queue, mailoutbox, paid_before,
):
    """A paid order is put in pending by mistake, and the site finds the same payment again by itself."""
    order = OrderFactory()
    found_again_at = SHIPPED_AT + timedelta(minutes=20)
    pay_online(order, at=SHIPPED_AT - paid_before)
    choose_status(order, Order.Status.PENDING_PAYMENT, at=SHIPPED_AT)
    pay_online(order, at=found_again_at)

    run_two_days(email_queue, after=found_again_at)

    # Bug it catches: a single charge that is told twice because nobody put the status back by hand.
    assert Order.objects.get(pk=order.pk).status == Order.Status.PAYMENT_CONFIRMED
    assert emails_to_the_customer(mailoutbox, order) == [PAYMENT_EMAIL]


def test_payment_registered_by_hand_days_after_a_mistake_is_confirmed(choose_status, email_queue, mailoutbox):
    """The customer paid by transfer, so it is the shop that chooses "Pago confirmado"."""
    order = OrderFactory()
    paid_at = SHIPPED_AT + timedelta(days=3)
    choose_status(order, Order.Status.PAYMENT_CONFIRMED, at=SHIPPED_AT)
    choose_status(order, Order.Status.PENDING_PAYMENT, at=SHIPPED_AT + timedelta(minutes=5))
    choose_status(order, Order.Status.PAYMENT_CONFIRMED, at=paid_at)

    run_two_days(email_queue, after=paid_at)

    # Bug it catches: every payment that a person registers taken for a correction.
    assert emails_to_the_customer(mailoutbox, order) == [PAYMENT_EMAIL, PAYMENT_EMAIL]


def test_payment_email_that_never_left_goes_out_when_the_order_is_put_back(
    choose_status, pay_online, email_queue, mailoutbox,
):
    """The mail server was down at the payment. Later someone chooses the wrong status and puts it back."""
    order = OrderFactory()
    put_back_at = SHIPPED_AT + timedelta(hours=1, minutes=5)
    with patch.object(notification_service, 'send_mail', side_effect=TimeoutError):
        pay_online(order, at=SHIPPED_AT)
    choose_status(order, Order.Status.PENDING_PAYMENT, at=SHIPPED_AT + timedelta(hours=1))
    choose_status(order, Order.Status.PAYMENT_CONFIRMED, at=put_back_at)

    run_two_days(email_queue, after=put_back_at)

    # Bug it catches: an email that nobody got, taken for a repeated one.
    assert emails_to_the_customer(mailoutbox, order) == [PAYMENT_EMAIL]


def test_late_email_of_an_online_payment_is_not_taken_for_a_correction(choose_status, pay_online, mailoutbox):
    """With a slow queue, the order is already in production when the email of its real payment leaves."""
    order = OrderFactory()
    choose_status(order, Order.Status.PAYMENT_CONFIRMED, at=SHIPPED_AT - timedelta(days=2))
    choose_status(order, Order.Status.PENDING_PAYMENT, at=SHIPPED_AT)
    with patch.object(notification_service.NotificationService, 'notify_status_change'):
        pay_online(order, at=SHIPPED_AT + timedelta(minutes=30))
        choose_status(order, Order.Status.IN_PRODUCTION, at=SHIPPED_AT + timedelta(minutes=40))

    with freeze_time(SHIPPED_AT + timedelta(hours=1)):
        tasks.send_order_confirmation_email.call_local(order.id)

    # Bug it catches: the email judged by the last change of the order, and not by its own payment.
    assert emails_to_the_customer(mailoutbox, order) == [PAYMENT_EMAIL, PAYMENT_EMAIL]


def test_late_email_of_a_payment_registered_by_hand_is_not_taken_for_a_correction(choose_status, mailoutbox):
    """The same slow queue, days after the mistake, with a payment that the shop registered itself."""
    order = OrderFactory()
    choose_status(order, Order.Status.PAYMENT_CONFIRMED, at=SHIPPED_AT - timedelta(days=3))
    choose_status(order, Order.Status.PENDING_PAYMENT, at=SHIPPED_AT - timedelta(days=2))
    with patch.object(notification_service.NotificationService, 'notify_status_change'):
        choose_status(order, Order.Status.PAYMENT_CONFIRMED, at=SHIPPED_AT + timedelta(minutes=30))
        choose_status(order, Order.Status.IN_PRODUCTION, at=SHIPPED_AT + timedelta(minutes=40))

    with freeze_time(SHIPPED_AT + timedelta(hours=1)):
        tasks.send_order_confirmation_email.call_local(order.id)

    # Bug it catches: the way into production taken for the day when the mistake was put right.
    assert emails_to_the_customer(mailoutbox, order) == [PAYMENT_EMAIL, PAYMENT_EMAIL]


@pytest.mark.parametrize(('right', 'mistake', 'number', 'told'), [
    pytest.param(
        Order.Status.SHIPPED, Order.Status.DELIVERED, 'GUIA-7777', SHIPPING_EMAIL, id='shipped-then-delivered',
    ),
    pytest.param(
        Order.Status.SHIPPED, Order.Status.CANCELLED, 'GUIA-7777', SHIPPING_EMAIL, id='shipped-then-cancelled',
    ),
    pytest.param(
        Order.Status.SHIPPED, Order.Status.IN_PRODUCTION, 'GUIA-7777', SHIPPING_EMAIL, id='shipped-then-in_production',
    ),
    # Only without a number: with it the shipping email does not wait, and the customer reads the mistake.
    pytest.param(
        Order.Status.IN_PRODUCTION, Order.Status.SHIPPED, '', PRODUCTION_EMAIL, id='in_production-then-shipped',
    ),
])
def test_putting_the_right_status_back_does_not_repeat_its_email(
    choose_status, email_queue, mailoutbox, right, mistake, number, told,
):
    """Its email had already gone out when someone chose the wrong status and put it back."""
    order = OrderFactory(tracking_number=number)
    put_back_at = SHIPPED_AT + timedelta(hours=1, minutes=5)
    choose_status(order, right, at=SHIPPED_AT)
    choose_status(order, mistake, at=SHIPPED_AT + timedelta(hours=1))
    choose_status(order, right, at=put_back_at)

    run_two_days(email_queue, after=put_back_at)

    # Bug it catches: the same news again the next day.
    assert emails_to_the_customer(mailoutbox, order) == [told]


@pytest.mark.parametrize('mistake', [
    Order.Status.IN_PRODUCTION, Order.Status.DELIVERED, Order.Status.CANCELLED,
])
def test_number_saved_while_the_order_was_put_back_reaches_the_customer_once(
    choose_status, save_tracking_number, email_queue, mailoutbox, mistake,
):
    """Shipped without its number, put back by mistake, and shipped again at the end of the day."""
    order = OrderFactory(status=Order.Status.IN_PRODUCTION)
    shipped_again_at = SHIPPED_AT + timedelta(hours=20)
    choose_status(order, Order.Status.SHIPPED, at=SHIPPED_AT)
    choose_status(order, mistake, at=SHIPPED_AT + timedelta(minutes=5))
    save_tracking_number(order, 'GUIA-8888', at=SHIPPED_AT + timedelta(minutes=10))
    run_due_emails(email_queue, at=shipped_again_at)
    choose_status(order, Order.Status.SHIPPED, at=shipped_again_at)

    run_two_days(email_queue, after=shipped_again_at)

    # Bug it catches: a customer who reads "te avisaremos" and never hears about the number.
    assert emails_to_the_customer(mailoutbox, order) == [SHIPPING_EMAIL, NUMBER_EMAIL]
    assert [message.subject for message in mailoutbox if 'Guía: GUIA-8888 — Servientrega' in message.body] == [
        NUMBER_EMAIL.format(order.order_number),
    ]


def test_shipping_for_real_after_a_corrected_mistake_is_told_once(
    choose_status, pay_online, save_tracking_number, email_queue, mailoutbox,
):
    """Shipped by mistake just after the payment. The next day it goes into production and ships, with its number."""
    order = OrderFactory()
    shipped_at = SHIPPED_AT + timedelta(hours=27)
    pay_online(order, at=SHIPPED_AT)
    choose_status(order, Order.Status.SHIPPED, at=SHIPPED_AT + timedelta(hours=1))
    choose_status(order, Order.Status.PAYMENT_CONFIRMED, at=SHIPPED_AT + timedelta(hours=1, minutes=5))
    run_due_emails(email_queue, at=SHIPPED_AT + timedelta(hours=24))
    choose_status(order, Order.Status.IN_PRODUCTION, at=SHIPPED_AT + timedelta(hours=25))
    save_tracking_number(order, 'GUIA-7777', at=shipped_at - timedelta(minutes=1))
    choose_status(order, Order.Status.SHIPPED, at=shipped_at)

    run_two_days(email_queue, after=shipped_at)

    # Bug it catches: a shipping email lost, or sent twice, because of the mistake of the day before.
    assert emails_to_the_customer(mailoutbox, order) == [PAYMENT_EMAIL, PRODUCTION_EMAIL, SHIPPING_EMAIL]
    assert [message.subject for message in mailoutbox if 'Guía: GUIA-7777' in message.body] == [
        SHIPPING_EMAIL.format(order.order_number),
    ]


def test_customer_told_the_wrong_status_gets_the_right_one(choose_status, email_queue, mailoutbox):
    """The email saying that the order was on its way had already gone out when it was put back."""
    order = OrderFactory()
    put_back_at = SHIPPED_AT + timedelta(minutes=5)
    choose_status(order, Order.Status.IN_PRODUCTION, at=SHIPPED_AT - timedelta(days=3))
    choose_status(order, Order.Status.SHIPPED, at=SHIPPED_AT)
    choose_status(order, Order.Status.IN_PRODUCTION, at=put_back_at)

    run_two_days(email_queue, after=put_back_at)

    # Bug it catches: a customer left waiting for a parcel that has not left the shop.
    assert emails_to_the_customer(mailoutbox, order) == [PRODUCTION_EMAIL, SHIPPING_EMAIL, PRODUCTION_EMAIL]


def test_mistake_told_with_a_number_is_corrected_the_next_day(choose_status, email_queue, mailoutbox):
    """The shipping email that carries a number does not wait, so one sent by mistake cannot be stopped."""
    order = OrderFactory(tracking_number='GUIA-7777')
    put_back_at = SHIPPED_AT + timedelta(hours=1, minutes=5)
    choose_status(order, Order.Status.IN_PRODUCTION, at=SHIPPED_AT)
    choose_status(order, Order.Status.SHIPPED, at=SHIPPED_AT + timedelta(hours=1))
    choose_status(order, Order.Status.IN_PRODUCTION, at=put_back_at)

    run_two_days(email_queue, after=put_back_at)

    # Bug it catches: the correction dropped as a repeated email, and a customer left waiting for the parcel.
    assert emails_to_the_customer(mailoutbox, order) == [PRODUCTION_EMAIL, SHIPPING_EMAIL, PRODUCTION_EMAIL]


def test_production_that_starts_days_after_a_mistake_is_told(choose_status, email_queue, mailoutbox):
    """In production by mistake, put back, and in production for real three days later."""
    order = OrderFactory(status=Order.Status.PAYMENT_CONFIRMED)
    started_at = SHIPPED_AT + timedelta(days=3)
    choose_status(order, Order.Status.IN_PRODUCTION, at=SHIPPED_AT)
    choose_status(order, Order.Status.PAYMENT_CONFIRMED, at=SHIPPED_AT + timedelta(minutes=5))
    choose_status(order, Order.Status.IN_PRODUCTION, at=started_at)

    run_two_days(email_queue, after=started_at)

    # Bug it catches: a mistake that keeps the customer from hearing when the work really starts.
    assert emails_to_the_customer(mailoutbox, order) == [PRODUCTION_EMAIL, PRODUCTION_EMAIL]


def test_first_production_email_is_kept_when_the_payment_one_left_late(choose_status, email_queue, mailoutbox):
    """With a slow queue, the order is already in production when its payment email goes out."""
    order = OrderFactory()
    late = SHIPPED_AT + timedelta(minutes=10)
    with patch.object(notification_service.NotificationService, 'notify_status_change'):
        choose_status(order, Order.Status.PAYMENT_CONFIRMED, at=SHIPPED_AT)
        choose_status(order, Order.Status.IN_PRODUCTION, at=SHIPPED_AT + timedelta(minutes=1))
    with freeze_time(late):
        tasks.send_order_confirmation_email.call_local(order.id)
        tasks.send_production_started_email.call_local(order.id)

    run_two_days(email_queue, after=late)

    # Bug it catches: news that never went out, taken for something that the customer already knew.
    assert emails_to_the_customer(mailoutbox, order) == [PAYMENT_EMAIL, PRODUCTION_EMAIL]


def test_choosing_the_same_status_twice_queues_nothing_for_tomorrow(choose_status, email_queue, mailoutbox):
    """Picking "Despachado" twice in the panel sends one email, not one today and another tomorrow."""
    order = OrderFactory(status=Order.Status.IN_PRODUCTION)

    choose_status(order, Order.Status.SHIPPED, at=SHIPPED_AT)
    choose_status(order, Order.Status.SHIPPED, at=SHIPPED_AT + timedelta(minutes=1))

    # Bug it catches: the same shipping email again a day later.
    assert [message.to for message in mailoutbox] == [[order.customer_email]]
    assert email_queue.scheduled() == []


def test_number_saved_after_shipping_leaves_at_once(choose_status, save_tracking_number, email_queue, mailoutbox):
    """The shipping email promised the number, so it does not wait for the next day."""
    order = OrderFactory(status=Order.Status.IN_PRODUCTION)
    choose_status(order, Order.Status.SHIPPED, at=SHIPPED_AT)

    save_tracking_number(order, 'GUIA-8888', at=SHIPPED_AT + timedelta(minutes=2))

    # Bug it catches: a customer who reads "te avisaremos" and never hears about the number.
    assert [message.subject for message in mailoutbox] == [
        f'Tu peluche {order.order_number} está en camino 🚚',
        f'La guía de tu peluche {order.order_number} 🚚',
    ]
    assert mailoutbox[1].to == [order.customer_email]
    assert 'Guía: GUIA-8888 — Servientrega' in mailoutbox[1].body
    assert email_queue.scheduled() == []


def test_corrected_number_reaches_the_customer(shipped_order, save_tracking_number, email_queue, mailoutbox):
    """Someone with the wrong number gets the right one."""
    save_tracking_number(shipped_order, 'GUIA-8888', at=SHIPPED_AT)

    # Bug it catches: a customer who keeps following a parcel that is not theirs.
    assert [message.subject for message in mailoutbox] == [f'La guía de tu peluche {shipped_order.order_number} 🚚']
    assert 'Guía: GUIA-8888 — Servientrega' in mailoutbox[0].body


@pytest.mark.parametrize(('start_email', 'number_in_it'), [
    pytest.param(tasks.send_order_shipped_email.call_local, '', id='it-promises-the-number'),
    pytest.param(
        partial(tasks.send_tracking_number_email.call_local, saved_at=SHIPPED_AT), 'GUIA-7777', id='it-has-a-wrong-one',
    ),
])
def test_number_saved_while_an_email_is_leaving_goes_in_the_next_one(
    save_tracking_number, mailoutbox, monkeypatch, start_email, number_in_it,
):
    """The mail server can take seconds, and the email that is leaving says what the order held before."""
    order = OrderFactory(status=Order.Status.SHIPPED, tracking_number=number_in_it)
    send_tracking_number = tasks.send_tracking_number_email.call_local
    waiting = []  # The site has a single worker, so the next email waits until this one has left.
    monkeypatch.setattr(tasks, 'send_tracking_number_email', lambda *args: waiting.append(args))

    with freeze_time(SHIPPED_AT) as clock:
        def slow_send_mail(*args, **kwargs):
            save_tracking_number(order, 'GUIA-8888', at=SHIPPED_AT + timedelta(seconds=2))
            clock.tick(timedelta(seconds=3))
            return send_mail(*args, **kwargs)

        with patch.object(notification_service, 'send_mail', slow_send_mail):
            start_email(order.id)
        send_tracking_number(*waiting.pop())

    # Bug it catches: a number taken for sent because the email before it finished later.
    assert ['GUIA-8888' in message.body for message in mailoutbox] == [False, True]


@pytest.mark.django_db(transaction=True)
def test_number_stays_saved_when_the_queue_is_down(shipped_order, save_tracking_number, monkeypatch):
    """Only the email is lost: the panel gets its usual answer."""
    monkeypatch.setattr(tasks, 'send_tracking_number_email', Mock(side_effect=ConnectionError))

    save_tracking_number(shipped_order, 'GUIA-8888', at=SHIPPED_AT)

    # Bug it catches: the panel saying "No se pudo actualizar la guía" about a number that was saved.
    shipped_order.refresh_from_db()
    assert shipped_order.tracking_number == 'GUIA-8888'


def test_number_saved_before_shipping_travels_in_the_shipping_email(
    choose_status, save_tracking_number, email_queue, mailoutbox,
):
    """Saving the number first, the customer gets a single email."""
    order = OrderFactory(status=Order.Status.IN_PRODUCTION)
    save_tracking_number(order, 'GUIA-8888', at=SHIPPED_AT)
    choose_status(order, Order.Status.SHIPPED, at=SHIPPED_AT + timedelta(minutes=2))
    assert email_queue.scheduled() == []

    run_two_days(email_queue, after=SHIPPED_AT + timedelta(minutes=2))

    # Bug it catches: a tracking number sent for a parcel that has not left yet, or sent twice.
    assert [message.subject for message in mailoutbox] == [f'Tu peluche {order.order_number} está en camino 🚚']
    assert 'Guía: GUIA-8888 — Servientrega' in mailoutbox[0].body


def test_held_shipping_email_does_not_repeat_the_number(choose_status, save_tracking_number, email_queue, mailoutbox):
    """The shipping email that was waiting for its turn says nothing new once the number has left."""
    order = OrderFactory(status=Order.Status.IN_PRODUCTION, last_automated_email_at=PRODUCTION_EMAIL_SENT_AT)
    choose_status(order, Order.Status.SHIPPED, at=SHIPPED_AT)
    save_tracking_number(order, 'GUIA-8888', at=SHIPPED_AT + timedelta(minutes=2))

    run_due_emails(email_queue, at=NEXT_TURN)

    # Bug it catches: the same number twice, the second time hours later.
    assert [message.subject for message in mailoutbox] == [f'La guía de tu peluche {order.order_number} 🚚']


def test_held_shipping_email_says_the_number_whose_own_email_failed(
    choose_status, save_tracking_number, email_queue, mailoutbox,
):
    """The mail server was down when the number was saved, so the email that waits for its turn tells it."""
    order = OrderFactory(status=Order.Status.IN_PRODUCTION, last_automated_email_at=PRODUCTION_EMAIL_SENT_AT)
    choose_status(order, Order.Status.SHIPPED, at=SHIPPED_AT)
    with patch.object(notification_service, 'send_mail', side_effect=TimeoutError):
        save_tracking_number(order, 'GUIA-8888', at=SHIPPED_AT + timedelta(minutes=2))

    run_due_emails(email_queue, at=NEXT_TURN)

    # Bug it catches: the email that was waiting thrown away because of another one that never left.
    assert [message.subject for message in mailoutbox] == [f'Tu peluche {order.order_number} está en camino 🚚']
    assert 'Guía: GUIA-8888 — Servientrega' in mailoutbox[0].body


@pytest.mark.parametrize(('status', 'number'), [
    pytest.param(Order.Status.SHIPPED, 'GUIA-7777', id='same-number-again'),
    pytest.param(Order.Status.DELIVERED, 'GUIA-8888', id='already-delivered'),
])
def test_number_that_tells_nothing_new_is_not_sent(
    shipped_order, save_tracking_number, email_queue, mailoutbox, status, number,
):
    """Saving again what was there, or the number of a parcel that already arrived, sends nothing."""
    Order.objects.filter(pk=shipped_order.pk).update(status=status)

    save_tracking_number(shipped_order, number, at=SHIPPED_AT)

    # Bug it catches: an email for every click on the button.
    assert mailoutbox == []


def test_number_already_carried_by_another_email_is_not_repeated(shipped_order, mailoutbox):
    """With a slow queue the shipping email leaves after the number was saved, and already says it."""
    with freeze_time(SHIPPED_AT):
        tasks.send_tracking_number_email.call_local(
            shipped_order.id, saved_at=PRODUCTION_EMAIL_SENT_AT - timedelta(seconds=1),
        )

    # Bug it catches: two emails with the same number, one after the other.
    assert mailoutbox == []


def test_number_is_not_sent_once_the_order_was_cancelled(db, mailoutbox):
    """A cancelled order has nothing on its way, even if the email was already in the queue."""
    order = OrderFactory(status=Order.Status.CANCELLED, tracking_number='GUIA-7777')

    tasks.send_tracking_number_email.call_local(order.id, saved_at=order.updated_at)

    # Bug it catches: a customer who waits for a parcel that nobody sent.
    assert mailoutbox == []


def test_first_email_of_an_order_leaves_at_once(db, mailoutbox):
    """An order that has received nothing yet does not wait."""
    order = OrderFactory(status=Order.Status.PAYMENT_CONFIRMED)

    tasks.send_order_confirmation_email.call_local(order.id)

    # Bug it catches: a paid order whose confirmation is held for no reason.
    assert [message.subject for message in mailoutbox] == [f'¡Tu pedido {order.order_number} está confirmado! 🧸']
