# ruff: noqa: D100, D103

import re
from datetime import timedelta
from unittest.mock import patch

import pytest
from django.core import signing
from django.test import override_settings
from django.utils import timezone
from django.utils.html import strip_tags

from base_feature_app.models import Order
from base_feature_app.services.notification_service import NotificationService
from base_feature_app.services.order_access_service import ORDER_ACCESS_SALT
from base_feature_app.tests.factories import UserFactory

# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------

@pytest.fixture
def base_order(db):
    return Order.objects.create(
        order_number='MMT-20260420-N001',
        customer_email='client@example.com',
        customer_name='María López',
        customer_phone='3001112233',
        address='Calle 45',
        city='Medellín',
        department='Antioquia',
        total_amount=120000,
        deposit_amount=60000,
        amount_paid_now=60000,
        balance_amount=60000,
        tracking_number='',
        shipping_carrier='',
    )


@pytest.fixture(params=[
    (Order.PaymentMode.FULL, 154000, 0, 'Pago realizado', 'Pago realizado', '$154,000 COP'),
    (Order.PaymentMode.DEPOSIT, 80000, 90000, 'Abono pagado', 'Abono', '$80,000 COP'),
    (Order.PaymentMode.DEPOSIT, 0, 90000, 'Abono pagado', 'Abono', '$80,000 COP'),
], ids=['full', 'deposit', 'order-older-than-the-paid-amount'])
def paid_order(base_order, request):
    mode, amount, balance, customer_label, admin_label, expected_amount = request.param
    base_order.payment_mode = mode
    base_order.total_amount = 160000
    base_order.deposit_amount = 80000
    base_order.shipping_amount = 10000
    base_order.discount_amount = 16000
    base_order.amount_paid_now = amount
    base_order.balance_amount = balance
    base_order.status = Order.Status.PAYMENT_CONFIRMED
    base_order.save()
    return base_order, customer_label, admin_label, expected_amount


@pytest.fixture
def order_with_recent_email(base_order):
    base_order.last_automated_email_at = timezone.now() - timedelta(hours=1)
    base_order.save(update_fields=['last_automated_email_at'])
    return base_order


@pytest.fixture
def order_with_old_email(base_order):
    base_order.last_automated_email_at = timezone.now() - timedelta(hours=25)
    base_order.save(update_fields=['last_automated_email_at'])
    return base_order


def _visible_html(message):
    """Return what the HTML version of an email shows, on a single line."""
    return ' '.join(strip_tags(message.alternatives[0].content).split())


# ---------------------------------------------------------------------------
# notify_order_confirmation
# ---------------------------------------------------------------------------

@pytest.mark.django_db
def test_confirmation_text_reports_paid_amount(paid_order, mailoutbox):
    order, label, _admin_label, expected_amount = paid_order

    NotificationService.notify_order_confirmation(order)

    assert f'{label}: {expected_amount}' in mailoutbox[0].body
    assert f'Saldo contraentrega: ${order.balance_amount:,} COP' in mailoutbox[0].body


@pytest.mark.django_db
def test_confirmation_html_reports_paid_amount(paid_order, mailoutbox):
    order, label, _admin_label, expected_amount = paid_order

    NotificationService.notify_order_confirmation(order)

    html = mailoutbox[0].alternatives[0].content
    assert re.search(rf'{re.escape(label)}.*?{re.escape(expected_amount)}', html, re.DOTALL)
    assert re.search(rf'Saldo contraentrega.*?\${order.balance_amount:,} COP', html, re.DOTALL)


@pytest.mark.django_db
@override_settings(FRONTEND_URL='https://shop.example.com')
@pytest.mark.parametrize('has_account', [False, True])
def test_confirmation_invites_only_who_has_no_account_to_create_one(base_order, mailoutbox, has_account):
    if has_account:
        UserFactory(email=base_order.customer_email)

    NotificationService.notify_order_confirmation(base_order)

    text, html = mailoutbox[0].body, mailoutbox[0].alternatives[0].content
    # Bug it catches: an invitation that leads to a missing page, or that shows the code of its own link.
    assert ['https://shop.example.com/sign-up' in version for version in (text, html)] == [not has_account] * 2
    assert ['Regístrate con tu correo' in version for version in (text, html)] == [not has_account] * 2
    assert '/auth/register' not in text + html
    assert '&lt;a' not in html


@pytest.mark.django_db
@patch('base_feature_app.services.notification_service.send_mail')
def test_notify_order_confirmation_sends_email(mock_mail, base_order):
    result = NotificationService.notify_order_confirmation(base_order)
    assert result is True
    mock_mail.assert_called_once()


@pytest.mark.django_db
@patch('base_feature_app.services.notification_service.send_mail')
def test_notify_order_confirmation_respects_cooldown(mock_mail, order_with_recent_email):
    result = NotificationService.notify_order_confirmation(order_with_recent_email)
    assert result is False
    mock_mail.assert_not_called()


@pytest.mark.django_db
@patch('base_feature_app.services.notification_service.send_mail')
def test_notify_order_confirmation_sends_after_cooldown_expires(mock_mail, order_with_old_email):
    result = NotificationService.notify_order_confirmation(order_with_old_email)
    assert result is True
    mock_mail.assert_called_once()


@pytest.mark.django_db
@patch('base_feature_app.services.notification_service.send_mail')
def test_notify_order_confirmation_updates_last_sent_at(mock_mail, base_order):
    NotificationService.notify_order_confirmation(base_order)
    base_order.refresh_from_db()
    assert base_order.last_automated_email_at is not None


@pytest.mark.django_db
@patch('base_feature_app.services.notification_service.send_mail', side_effect=Exception('SMTP error'))
def test_notify_order_confirmation_returns_false_on_smtp_error(mock_mail, base_order):
    result = NotificationService.notify_order_confirmation(base_order)
    assert result is False


@pytest.mark.django_db
@patch('base_feature_app.services.notification_service.send_mail', side_effect=RuntimeError('secret-code'))
def test_notification_smtp_log_omits_delivery_exception_content(mock_mail, base_order, caplog):
    """Falla si un error SMTP copia códigos o secretos en el log de entrega."""
    result = NotificationService.notify_order_confirmation(base_order)

    assert result is False
    assert 'error_type=RuntimeError' in caplog.text
    assert 'secret-code' not in caplog.text


@pytest.mark.django_db
@patch('base_feature_app.services.notification_service.send_mail')
@pytest.mark.parametrize(
    'notification_method',
    [
        NotificationService.notify_order_confirmation,
        NotificationService.notify_production_started,
        NotificationService.notify_order_shipped,
    ],
)
def test_order_status_email_embeds_scoped_tracking_capability(mock_mail, base_order, notification_method):
    """Falla si cada aviso de pedido deja un enlace sin capacidad para ese pedido."""
    notification_method(base_order)
    body = mock_mail.call_args.args[1]
    token = re.search(r'#access=([^\s]+)', body).group(1)

    assert f'?order={base_order.order_number}#access=' in body
    assert signing.loads(token, salt=ORDER_ACCESS_SALT) == {'order_id': base_order.pk}


# ---------------------------------------------------------------------------
# notify_production_started
# ---------------------------------------------------------------------------

@pytest.mark.django_db
@patch('base_feature_app.services.notification_service.send_mail')
def test_notify_production_started_sends_email(mock_mail, base_order):
    result = NotificationService.notify_production_started(base_order)
    assert result is True
    mock_mail.assert_called_once()


@pytest.mark.django_db
@patch('base_feature_app.services.notification_service.send_mail')
def test_notify_production_started_respects_cooldown(mock_mail, order_with_recent_email):
    result = NotificationService.notify_production_started(order_with_recent_email)
    assert result is False


# ---------------------------------------------------------------------------
# notify_order_shipped
# ---------------------------------------------------------------------------

@pytest.mark.django_db
@patch('base_feature_app.services.notification_service.send_mail')
def test_notify_order_shipped_sends_email_without_tracking(mock_mail, base_order):
    result = NotificationService.notify_order_shipped(base_order)
    assert result is True
    call_args = mock_mail.call_args
    assert 'La guía estará disponible pronto' in call_args[0][1]


@pytest.mark.django_db
@patch('base_feature_app.services.notification_service.send_mail')
def test_notify_order_shipped_includes_tracking_number_when_available(mock_mail, base_order):
    base_order.tracking_number = 'TRACK-12345'
    base_order.shipping_carrier = 'Servientrega'
    base_order.save()
    NotificationService.notify_order_shipped(base_order)
    call_args = mock_mail.call_args
    assert 'TRACK-12345' in call_args[0][1]


ALL_PAID = 'Ya está todo pagado: no tienes que pagar nada al recibirlo.'


@pytest.mark.django_db
@pytest.mark.parametrize(('balance', 'text_reminder', 'html_reminder'), [
    pytest.param(
        60000,
        'Recuerda que al recibir el pedido pagarás el saldo: $60,000 COP.',
        'Recuerda que al recibir el pedido pagarás el saldo restante directamente al mensajero.',
        id='deposit',
    ),
    pytest.param(0, ALL_PAID, ALL_PAID, id='everything-paid'),
])
def test_shipped_email_asks_only_for_what_is_owed(base_order, mailoutbox, balance, text_reminder, html_reminder):
    """Whoever paid everything online is not asked to pay the courier."""
    base_order.balance_amount = balance
    base_order.tracking_number = 'TRACK-12345'

    NotificationService.notify_order_shipped(base_order)

    # Bug it catches: a customer who already paid and is told to pay again on delivery.
    assert f'\n\n{text_reminder}\n\n' in mailoutbox[0].body
    assert html_reminder in _visible_html(mailoutbox[0])
    assert f'Saldo contraentrega ${balance:,} COP' in _visible_html(mailoutbox[0])


@pytest.mark.django_db
@patch('base_feature_app.services.notification_service.send_mail')
def test_notify_order_shipped_shows_the_number_alone_without_a_carrier(mock_mail, base_order):
    """Falla si el correo deja una raya suelta cuando la tienda no cargó la transportadora."""
    base_order.tracking_number = 'TRACK-12345'

    NotificationService.notify_order_shipped(base_order)

    assert '\nGuía: TRACK-12345\n' in mock_mail.call_args.args[1]


@pytest.mark.django_db
@patch('base_feature_app.services.notification_service.send_mail')
def test_notify_order_shipped_respects_cooldown(mock_mail, order_with_recent_email):
    result = NotificationService.notify_order_shipped(order_with_recent_email)
    assert result is False


# ---------------------------------------------------------------------------
# notify_new_order_admin
# ---------------------------------------------------------------------------

@pytest.mark.django_db
@override_settings(ADMIN_EMAIL='admin@example.com')
def test_admin_notification_text_reports_paid_amount(paid_order, mailoutbox):
    order, _customer_label, label, expected_amount = paid_order

    NotificationService.notify_new_order_admin(order)

    assert f'{label}: {expected_amount}' in mailoutbox[0].body


@pytest.mark.django_db
@override_settings(ADMIN_EMAIL='admin@example.com')
def test_admin_notification_html_reports_paid_amount(paid_order, mailoutbox):
    order, _customer_label, label, expected_amount = paid_order

    NotificationService.notify_new_order_admin(order)

    html = mailoutbox[0].alternatives[0].content
    assert re.search(rf'{re.escape(label)}.*?{re.escape(expected_amount)}', html, re.DOTALL)


@pytest.mark.django_db
@override_settings(ADMIN_EMAIL='admin@example.com')
@pytest.mark.parametrize(('payment_mode', 'paid', 'balance', 'total'), [
    pytest.param(Order.PaymentMode.DEPOSIT, 60000, 70000, '$130,000 COP', id='deposit-with-shipping'),
    pytest.param(Order.PaymentMode.FULL, 118000, 0, '$118,000 COP', id='full-payment-with-discount'),
    pytest.param(Order.PaymentMode.DEPOSIT, 0, 60000, '$120,000 COP', id='order-older-than-the-paid-amount'),
])
def test_admin_notification_total_is_what_the_order_costs(base_order, mailoutbox, payment_mode, paid, balance, total):
    """The shop takes the payment off this total to know what the courier has to collect."""
    base_order.payment_mode = payment_mode
    base_order.amount_paid_now = paid
    base_order.balance_amount = balance

    NotificationService.notify_new_order_admin(base_order)

    # Bug it catches: a courier who is told to collect the balance without the shipping.
    assert f'\nTotal: {total}\n' in mailoutbox[0].body
    assert f' Total {total} ' in _visible_html(mailoutbox[0])


@pytest.mark.django_db
@patch('base_feature_app.services.notification_service.send_mail')
@override_settings(ADMIN_EMAIL='admin@peluchelandia.com')
def test_notify_new_order_admin_sends_email_when_configured(mock_mail, base_order):
    result = NotificationService.notify_new_order_admin(base_order)
    assert result is True
    mock_mail.assert_called_once()


@pytest.mark.django_db
@patch('base_feature_app.services.notification_service.send_mail')
@override_settings(ADMIN_EMAIL='')
def test_notify_new_order_admin_skips_when_no_email_configured(mock_mail, base_order):
    result = NotificationService.notify_new_order_admin(base_order)
    assert result is False
    mock_mail.assert_not_called()


@pytest.mark.django_db
@patch('base_feature_app.services.notification_service.send_mail', side_effect=Exception('SMTP error'))
@override_settings(ADMIN_EMAIL='admin@peluchelandia.com')
def test_notify_new_order_admin_returns_false_on_smtp_error(mock_mail, base_order):
    result = NotificationService.notify_new_order_admin(base_order)
    assert result is False


# ---------------------------------------------------------------------------
# notify_payment_review
# ---------------------------------------------------------------------------

@pytest.mark.django_db
@patch('base_feature_app.services.notification_service.send_mail')
@override_settings(ADMIN_EMAIL='admin@peluchelandia.com')
def test_notify_payment_review_sends_admin_email_when_configured(mock_mail, base_order):
    result = NotificationService.notify_payment_review(base_order, 'MMT-REF-1', 'second-id', 'duplicate_approval')

    subject, body, _sender, recipients = mock_mail.call_args.args
    assert result is True
    assert recipients == ['admin@peluchelandia.com']
    assert subject == 'Revisar pago Wompi — MMT-20260420-N001'
    assert 'Wompi aprobó la transacción second-id (referencia MMT-REF-1)' in body


@pytest.mark.django_db
@patch('base_feature_app.services.notification_service.send_mail')
@override_settings(ADMIN_EMAIL='admin@peluchelandia.com')
@pytest.mark.parametrize(('reason', 'situation'), [
    ('duplicate_approval', 'que ya estaba pagado con otra transacción'),
    ('order_not_awaiting_payment', 'que ya no esperaba pago'),
    ('earlier_attempt', 'que ya iba por otro intento de pago'),
], ids=['duplicate_approval', 'order_not_awaiting_payment', 'earlier_attempt'])
def test_notify_payment_review_explains_the_reason(mock_mail, base_order, reason, situation):
    NotificationService.notify_payment_review(base_order, 'MMT-REF-1', 'second-id', reason)

    assert situation in mock_mail.call_args.args[1]


@pytest.mark.django_db
@patch('base_feature_app.services.notification_service.send_mail')
@override_settings(ADMIN_EMAIL='admin@peluchelandia.com')
@pytest.mark.parametrize(('reason', 'what_happened', 'what_to_do'), [
    ('duplicate_approval', 'No se modificó el pedido.', 'decide si corresponde reembolsarlo o reactivar el pedido.'),
    ('earlier_attempt', 'El pedido quedó pagado con este cobro.', 'que no haya otro cobro aprobado del mismo pedido.'),
])
def test_payment_review_says_what_happened_and_what_to_do(mock_mail, base_order, reason, what_happened, what_to_do):
    """Catches: staff told that the order did not change when this charge has just paid it."""
    NotificationService.notify_payment_review(base_order, 'MMT-REF-1', 'second-id', reason)

    body, html = mock_mail.call_args.args[1], mock_mail.call_args.kwargs['html_message']
    assert what_happened in body
    assert body.endswith(what_to_do)
    assert what_happened in html


@pytest.mark.django_db
@patch('base_feature_app.services.notification_service.send_mail')
@override_settings(ADMIN_EMAIL='admin@peluchelandia.com')
def test_payment_review_of_a_voided_payment_does_not_say_it_was_approved(mock_mail, base_order):
    """Catches: staff told of an approval when what happened is that the payment was voided."""
    NotificationService.notify_payment_review(base_order, 'MMT-REF-1', 'paid-id', 'payment_voided')

    body, html = mock_mail.call_args.args[1], mock_mail.call_args.kwargs['html_message']
    assert body.startswith(
        'Wompi anuló el pago del pedido MMT-20260420-N001 (transacción paid-id, referencia MMT-REF-1).'
    )
    assert body.endswith('Revísalo en el panel y, si el pedido ya no va, pásalo a «Cancelado».')
    assert 'aprobó' not in body + html
    assert 'Cobro aprobado' not in html


@pytest.mark.django_db
@patch('base_feature_app.services.notification_service.send_mail')
@override_settings(ADMIN_EMAIL='')
def test_notify_payment_review_skips_without_admin_email(mock_mail, base_order):
    result = NotificationService.notify_payment_review(base_order, 'MMT-REF-1', 'second-id', 'duplicate_approval')

    assert result is False
    mock_mail.assert_not_called()


@pytest.mark.django_db
@patch('base_feature_app.services.notification_service.send_mail', side_effect=RuntimeError('smtp-secret'))
@override_settings(ADMIN_EMAIL='admin@peluchelandia.com')
def test_payment_review_smtp_failure_logs_only_the_error_type(mock_mail, base_order, caplog):
    result = NotificationService.notify_payment_review(base_order, 'MMT-REF-1', 'second-id', 'duplicate_approval')

    assert result is False
    assert 'payment review email delivery failed (error_type=RuntimeError)' in caplog.text
    assert 'smtp-secret' not in caplog.text


# ---------------------------------------------------------------------------
# notify_status_change
# ---------------------------------------------------------------------------

@pytest.mark.django_db
@patch('base_feature_project.tasks.send_order_confirmation_email')
def test_notify_status_change_dispatches_task_for_payment_confirmed(mock_task, base_order):
    NotificationService.notify_status_change(base_order, Order.Status.PAYMENT_CONFIRMED)
    mock_task.assert_called_once_with(base_order.id)
    assert mock_task.call_count == 1


@pytest.mark.django_db
@patch('base_feature_project.tasks.send_production_started_email')
def test_notify_status_change_dispatches_task_for_in_production(mock_task, base_order):
    NotificationService.notify_status_change(base_order, Order.Status.IN_PRODUCTION)
    mock_task.assert_called_once_with(base_order.id)
    assert mock_task.call_count == 1


@pytest.mark.django_db
@patch('base_feature_project.tasks.send_order_shipped_email')
def test_notify_status_change_dispatches_task_for_shipped(mock_task, base_order):
    NotificationService.notify_status_change(base_order, Order.Status.SHIPPED)
    mock_task.assert_called_once_with(base_order.id)
    assert mock_task.call_count == 1


@pytest.mark.django_db
@patch('base_feature_project.tasks.send_order_confirmation_email')
@patch('base_feature_project.tasks.send_production_started_email')
@patch('base_feature_project.tasks.send_order_shipped_email')
def test_notify_status_change_does_nothing_for_unmapped_status(mock_shipped, mock_prod, mock_confirm, base_order):
    NotificationService.notify_status_change(base_order, Order.Status.CANCELLED)
    assert mock_confirm.call_count == 0
    assert mock_prod.call_count == 0
    assert mock_shipped.call_count == 0
