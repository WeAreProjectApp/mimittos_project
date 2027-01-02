import logging
from datetime import datetime, timedelta

from django.conf import settings
from django.core.cache import cache
from django.core.mail import send_mail
from django.utils import timezone

from base_feature_app.models import Order
from base_feature_app.services.order_access_service import OrderAccessService
from base_feature_app.utils.email_renderer import render_email_html

logger = logging.getLogger(__name__)

COOLDOWN_HOURS = 24

PAYMENT_REVIEW_SITUATIONS = {
    'duplicate_approval': 'ya estaba pagado con otra transacción',
    'order_not_awaiting_payment': 'ya no esperaba pago',
    'earlier_attempt': 'ya iba por otro intento de pago',
}


def automated_email_wait(order: Order) -> timedelta:
    """Time left until the order can receive another automated email; zero when it already can."""
    if order.last_automated_email_at is None:
        return timedelta(0)
    allowed_at = order.last_automated_email_at + timedelta(hours=COOLDOWN_HOURS)
    return max(allowed_at - timezone.now(), timedelta(0))


def shipping_email_wait(order: Order) -> timedelta:
    """Like any other, unless the email carries the tracking number: that one leaves at once."""
    return timedelta(0) if order.tracking_number else automated_email_wait(order)


def _can_send_automated_email(order: Order) -> bool:
    return not automated_email_wait(order)


def _mark_email_sent(order: Order, read_at: datetime) -> None:
    """Write down how recent the email is: it says what the order held when it was read.

    The mail server can take seconds, and what the shop saves meanwhile is not in the email.
    """
    Order.objects.filter(pk=order.pk).update(last_automated_email_at=read_at)


def _money(value) -> str:
    try:
        return f'${int(value):,} COP'
    except (TypeError, ValueError):
        return f'${value} COP'


def _paid_online(order: Order) -> int:
    """Return what the customer paid online: everything, or the deposit.

    The orders from before `amount_paid_now` existed hold 0 there, and all of them are deposits.
    """
    return order.amount_paid_now if order.payment_mode == Order.PaymentMode.FULL else order.deposit_amount


def _payment_summary(order: Order, *, deposit_label: str) -> tuple[str, str]:
    """Describe the persisted payment without replacing it with the deposit quote."""
    label = 'Pago realizado' if order.payment_mode == Order.PaymentMode.FULL else deposit_label
    return label, _money(_paid_online(order))


class NotificationService:

    @staticmethod
    def notify_order_confirmation(order: Order, *, read_at: datetime | None = None) -> bool:
        if not _can_send_automated_email(order):
            return False

        from django.contrib.auth import get_user_model
        User = get_user_model()
        has_account = User.objects.filter(email=order.customer_email).exists()

        frontend_url = getattr(settings, 'FRONTEND_URL', 'http://localhost:3000')
        tracking_url = OrderAccessService.tracking_url(order)
        register_url = f'{frontend_url}/sign-up'
        payment_label, payment_amount = _payment_summary(order, deposit_label='Abono pagado')

        subject = f'¡Tu pedido {order.order_number} está confirmado! 🧸'
        body = (
            f'Hola {order.customer_name},\n\n'
            f'¡Tu pago fue procesado exitosamente! Tu pedido {order.order_number} está confirmado.\n\n'
            f'{payment_label}: {payment_amount}\n'
            f'Saldo contraentrega: ${order.balance_amount:,} COP\n\n'
            f'Seguimiento de tu pedido:\n{tracking_url}\n\n'
        )

        if not has_account:
            body += (
                f'─────────────────────────────\n'
                f'👤 ¡Crea tu cuenta en MIMITTOS!\n\n'
                f'Regístrate con tu correo {order.customer_email} para ver el historial '
                f'de todos tus pedidos directamente desde tu perfil.\n\n'
                f'Crear cuenta → {register_url}\n'
                f'(Usa el correo: {order.customer_email})\n'
                f'─────────────────────────────\n\n'
            )

        body += '¡Gracias por confiar en MIMITTOS! Tu peluche se está preparando con mucho amor. 🧸\n\n— Equipo MIMITTOS'

        paragraphs = [
            f'Hola {order.customer_name}, tu pago fue procesado exitosamente y tu pedido '
            f'{order.order_number} ya está confirmado.',
            'Comenzaremos a preparar tu peluche con mucho cariño. Te avisaremos en cada etapa.',
        ]
        if not has_account:
            paragraphs.append(
                f'Regístrate con tu correo {order.customer_email} para ver el historial '
                f'de tus pedidos directamente desde tu perfil.'
            )
        details = [
            {'label': 'Número de pedido', 'value': order.order_number},
            {'label': payment_label, 'value': payment_amount},
            {'label': 'Saldo contraentrega', 'value': _money(order.balance_amount)},
        ]
        html = render_email_html(
            heading=f'¡Tu pedido {order.order_number} está confirmado!',
            paragraphs=paragraphs,
            details=details,
            cta={'text': 'Ver seguimiento', 'url': tracking_url},
            footer_note=(
                f'¿Aún no tienes cuenta? Créala en {register_url} para revisar el historial completo de tus pedidos.'
                if not has_account else None
            ),
            preheader=f'Pedido {order.order_number} confirmado · seguimiento incluido.',
            subject=subject,
        )
        return NotificationService._send(order.customer_email, subject, body, order, html_message=html, read_at=read_at)

    @staticmethod
    def notify_production_started(order: Order, *, read_at: datetime | None = None) -> bool:
        if not _can_send_automated_email(order):
            return False
        subject = f'Tu peluche {order.order_number} está en producción 🐻'
        tracking_url = OrderAccessService.tracking_url(order)
        body = (
            f'Hola {order.customer_name},\n\n'
            f'¡Buenas noticias! Tu pedido {order.order_number} ya está en manos de nuestros artesanos.\n'
            f'Tiempo estimado de producción: 4-6 días hábiles.\n\n'
            f'Te avisamos cuando lo despachemos. 💛\n\n'
            f'Seguimiento de tu pedido:\n{tracking_url}'
        )
        html = render_email_html(
            heading='Tu peluche está en producción',
            paragraphs=[
                f'Hola {order.customer_name}, ¡buenas noticias! Tu pedido {order.order_number} '
                f'ya está en manos de nuestros artesanos.',
                'Cada peluche se hace pieza por pieza con cariño y dedicación.',
            ],
            details=[
                {'label': 'Número de pedido', 'value': order.order_number},
                {'label': 'Tiempo estimado', 'value': '4 a 6 días hábiles'},
            ],
            cta={'text': 'Ver seguimiento', 'url': tracking_url},
            footer_note='Te enviaremos otro correo cuando lo despachemos.',
            preheader=f'Pedido {order.order_number} en producción.',
            subject=subject,
        )
        return NotificationService._send(order.customer_email, subject, body, order, html_message=html, read_at=read_at)

    @staticmethod
    def notify_order_shipped(order: Order, *, number_added: bool = False, read_at: datetime | None = None) -> bool:
        """Tell the customer that the order is on its way.

        With the tracking number in it, the email does not wait for the next day. With `number_added`,
        the shop saved that number after shipping the order.
        """
        if shipping_email_wait(order):
            return False
        heading = 'Esta es la guía de tu peluche' if number_added else 'Tu peluche está en camino'
        subject = (
            f'La guía de tu peluche {order.order_number} 🚚' if number_added
            else f'Tu peluche {order.order_number} está en camino 🚚'
        )
        tracking_url = OrderAccessService.tracking_url(order)
        carrier = f' — {order.shipping_carrier}' if order.shipping_carrier else ''
        tracking_info = (
            f'Guía: {order.tracking_number}{carrier}'
            if order.tracking_number else 'La guía estará disponible pronto.'
        )
        if order.balance_amount:
            text_reminder = f'Recuerda que al recibir el pedido pagarás el saldo: ${order.balance_amount:,} COP.'
            html_reminder = 'Recuerda que al recibir el pedido pagarás el saldo restante directamente al mensajero.'
        else:
            text_reminder = html_reminder = 'Ya está todo pagado: no tienes que pagar nada al recibirlo.'
        body = (
            f'Hola {order.customer_name},\n\n'
            f'Tu pedido {order.order_number} ya fue despachado.\n'
            f'{tracking_info}\n\n'
            f'{text_reminder}\n\n'
            f'¡Pronto lo tendrás en tus manos!\n\n'
            f'Seguimiento de tu pedido:\n{tracking_url}'
        )
        details = [
            {'label': 'Número de pedido', 'value': order.order_number},
            {'label': 'Saldo contraentrega', 'value': _money(order.balance_amount)},
        ]
        if order.tracking_number:
            details.insert(1, {'label': 'Guía', 'value': order.tracking_number})
            details.insert(2, {'label': 'Transportadora', 'value': order.shipping_carrier or '—'})
        html = render_email_html(
            heading=heading,
            paragraphs=[
                f'Hola {order.customer_name}, tu pedido {order.order_number} ya fue despachado.',
                (
                    html_reminder
                    if order.tracking_number else
                    'La guía estará disponible muy pronto. Te avisaremos en cuanto tengamos el número.'
                ),
            ],
            details=details,
            cta={'text': 'Ver seguimiento', 'url': tracking_url},
            preheader=f'Pedido {order.order_number} despachado.',
            subject=subject,
        )
        return NotificationService._send(order.customer_email, subject, body, order, html_message=html, read_at=read_at)

    @staticmethod
    def notify_welcome_credentials(customer_name: str, email: str, temp_password: str,
                                   order_number: str, login_url: str) -> bool:
        subject = f'¡Bienvenido a MIMITTOS! Tu cuenta y pedido {order_number} 🧸'
        body = (
            f'Hola {customer_name},\n\n'
            f'Gracias por tu pedido en MIMITTOS. '
            f'Creamos una cuenta para que puedas hacer seguimiento de tus pedidos y revisar tu historial.\n\n'
            f'--- Tus datos de acceso ---\n'
            f'Correo: {email}\n'
            f'Contraseña temporal: {temp_password}\n\n'
            f'Inicia sesión aquí: {login_url}\n\n'
            f'Te recomendamos cambiar tu contraseña desde tu perfil después de iniciar sesión.\n\n'
            f'¡Pronto comenzamos a preparar tu peluche con mucho amor!\n\n'
            f'— Equipo MIMITTOS'
        )
        html = render_email_html(
            heading='¡Bienvenido a MIMITTOS!',
            paragraphs=[
                f'Hola {customer_name}, gracias por tu pedido. Creamos una cuenta para que puedas '
                f'hacer seguimiento y revisar tu historial.',
                'Estos son tus datos de acceso temporales:',
            ],
            details=[
                {'label': 'Correo', 'value': email},
                {'label': 'Contraseña temporal', 'value': temp_password},
                {'label': 'Pedido asociado', 'value': order_number},
            ],
            cta={'text': 'Iniciar sesión', 'url': login_url},
            footer_note='Recomendado: cambia tu contraseña desde tu perfil tan pronto inicies sesión.',
            preheader=f'Tu cuenta MIMITTOS y pedido {order_number}.',
            subject=subject,
        )
        try:
            send_mail(subject, body, settings.DEFAULT_FROM_EMAIL, [email], html_message=html)
            return True
        except Exception as exc:
            logger.error('Error sending welcome credentials: %s', exc)
            return False

    PAID_ORDERS_LISTED = 20

    @staticmethod
    def notify_paid_orders_waiting(orders) -> bool:
        """Remind the shop of the paid orders nobody has started. `orders` is a queryset with `paid_at`."""
        total = orders.count()
        if not total:
            return False
        admin_email = getattr(settings, 'ADMIN_EMAIL', '')
        if not admin_email:
            logger.error('%d paid order(s) are waiting and nobody was told: ADMIN_EMAIL is not set.', total)
            return False

        now = timezone.now()
        details = []
        for order in orders[:NotificationService.PAID_ORDERS_LISTED]:
            days = (now - order.paid_at).days
            # Both are typed by the buyer and can hold line breaks; each order takes one row.
            buyer = ' '.join(f'{order.customer_name} · {order.city}'.split())
            details.append({
                'label': order.order_number,
                'value': f'{buyer} · pagado hace {days} {"día" if days == 1 else "días"}',
            })
        paragraphs = ['Están pagados hace más de 24 horas y siguen en «Pago confirmado».']
        if total > len(details):
            paragraphs.append(
                f'Estos son los {len(details)} que llevan más tiempo; en el panel hay {total - len(details)} más.'
            )
        next_step = (
            'Cuando empieces uno, pásalo a «En producción» en el panel: sale de esta lista '
            'y quien lo compró recibe su aviso.'
        )
        frontend_url = getattr(settings, 'FRONTEND_URL', 'http://localhost:3000')
        panel_url = f'{frontend_url}/backoffice/pedidos'
        subject = f'Pedidos pagados sin empezar: {total}'
        body = '\n\n'.join([
            *paragraphs,
            '\n'.join(f'- {row["label"]} · {row["value"]}' for row in details),
            next_step,
            f'Panel: {panel_url}',
        ])
        html = render_email_html(
            heading=subject,
            paragraphs=paragraphs,
            details=details,
            cta={'text': 'Abrir panel', 'url': panel_url},
            footer_note=next_step,
            subject=subject,
        )
        try:
            send_mail(subject, body, settings.DEFAULT_FROM_EMAIL, [admin_email], html_message=html)
            return True
        except Exception as exc:
            logger.error('paid orders reminder could not be sent (error_type=%s)', type(exc).__name__)
            return False

    @staticmethod
    def notify_new_order_admin(order: Order) -> bool:
        admin_email = getattr(settings, 'ADMIN_EMAIL', '')
        if not admin_email:
            return False
        payment_label, payment_amount = _payment_summary(order, deposit_label='Abono')
        # `total_amount` is only the products: what was paid plus the balance also holds shipping and discount.
        order_total = _money(_paid_online(order) + order.balance_amount)
        subject = f'Nuevo pedido Peluchelandia — {order.order_number}'
        body = (
            f'Nuevo pedido recibido:\n\n'
            f'Número: {order.order_number}\n'
            f'Cliente: {order.customer_name} ({order.customer_email})\n'
            f'Ciudad: {order.city}, {order.department}\n'
            f'Total: {order_total}\n'
            f'{payment_label}: {payment_amount}\n\n'
            f'Ingresa al panel para ver el detalle y comenzar producción.'
        )
        frontend_url = getattr(settings, 'FRONTEND_URL', 'http://localhost:3000')
        html = render_email_html(
            heading=f'Nuevo pedido — {order.order_number}',
            paragraphs=[
                f'Recibiste un nuevo pedido de {order.customer_name}.',
                'Ingresa al panel para revisar el detalle y comenzar producción.',
            ],
            details=[
                {'label': 'Número', 'value': order.order_number},
                {'label': 'Cliente', 'value': f'{order.customer_name} · {order.customer_email}'},
                {'label': 'Ciudad', 'value': f'{order.city}, {order.department}'},
                {'label': 'Total', 'value': order_total},
                {'label': payment_label, 'value': payment_amount},
            ],
            cta={'text': 'Abrir panel', 'url': f'{frontend_url}/backoffice/pedidos'},
            preheader=f'Nuevo pedido {order.order_number} listo para producción.',
            subject=subject,
        )
        try:
            send_mail(subject, body, settings.DEFAULT_FROM_EMAIL, [admin_email], html_message=html)
            return True
        except Exception as exc:
            logger.error('Error sending admin notification: %s', exc)
            return False

    @staticmethod
    def notify_payment_review(order: Order, reference: str, provider_id: str, reason: str) -> bool:
        """Tell staff about a charge that needs a person: an approval that did not fit, or a voided payment."""
        admin_email = getattr(settings, 'ADMIN_EMAIL', '')
        if not admin_email:
            return False
        situation = PAYMENT_REVIEW_SITUATIONS.get(reason, 'requiere revisión manual')
        what_happened = (
            f'Wompi aprobó la transacción {provider_id} (referencia {reference}) del pedido '
            f'{order.order_number}, que {situation}.'
        )
        summary = f'Wompi aprobó un cobro del pedido {order.order_number}, que {situation}.'
        preheader = f'Cobro aprobado del pedido {order.order_number} pendiente de revisión.'
        if reason == 'payment_voided':
            what_happened = (
                f'Wompi anuló el pago del pedido {order.order_number} '
                f'(transacción {provider_id}, referencia {reference}).'
            )
            summary = f'Wompi anuló el pago del pedido {order.order_number}.'
            preheader = f'Pago anulado del pedido {order.order_number} pendiente de revisión.'
            outcome = 'No se modificó el pedido ni el pago.'
            # Not «Pendiente de pago»: its payment stays approved, so nobody could pay it and nothing would close it.
            what_to_do = 'Revísalo en el panel y, si el pedido ya no va, pásalo a «Cancelado».'
        elif reason == 'earlier_attempt':
            outcome = 'El pedido quedó pagado con este cobro.'
            what_to_do = 'Revisa en el panel de Wompi que no haya otro cobro aprobado del mismo pedido.'
        else:
            outcome = 'No se modificó el pedido.'
            what_to_do = (
                'Revisa el cobro en el panel de Wompi y decide si corresponde reembolsarlo o reactivar el pedido.'
            )
        subject = f'Revisar pago Wompi — {order.order_number}'
        body = (
            f'{what_happened}\n\n'
            f'Estado actual del pedido: {order.get_status_display()}. {outcome}\n'
            f'{what_to_do}'
        )
        frontend_url = getattr(settings, 'FRONTEND_URL', 'http://localhost:3000')
        html = render_email_html(
            heading=f'Revisar pago — {order.order_number}',
            paragraphs=[
                summary,
                f'{outcome} {what_to_do}',
            ],
            details=[
                {'label': 'Pedido', 'value': order.order_number},
                {'label': 'Estado del pedido', 'value': order.get_status_display()},
                {'label': 'Referencia', 'value': reference},
                {'label': 'Transacción Wompi', 'value': provider_id},
            ],
            cta={'text': 'Abrir panel', 'url': f'{frontend_url}/backoffice/pedidos'},
            preheader=preheader,
            subject=subject,
        )
        try:
            send_mail(subject, body, settings.DEFAULT_FROM_EMAIL, [admin_email], html_message=html)
            return True
        except Exception as exc:
            logger.warning('payment review email delivery failed (error_type=%s)', type(exc).__name__)
            return False

    PAYMENTS_UNAVAILABLE_PAUSE_SECONDS = 60 * 60

    @staticmethod
    def notify_payments_unavailable() -> None:
        """Queue a notice for the shop: the payments may be down. Once an hour is enough for each server process.

        Somebody is waiting for the payment page, so neither a slow mail server nor a queue that is
        down may reach them.
        """
        from base_feature_project import tasks

        if not cache.add('payments-unavailable-told', True, NotificationService.PAYMENTS_UNAVAILABLE_PAUSE_SECONDS):
            return
        try:
            tasks.send_payments_unavailable_alert()
        except Exception as exc:
            logger.error('payments unavailable notice could not be queued (error_type=%s)', type(exc).__name__)

    @staticmethod
    def send_payments_unavailable() -> bool:
        """Tell the shop that the payments may be down."""
        admin_email = getattr(settings, 'ADMIN_EMAIL', '')
        if not admin_email:
            logger.error('The payments may be down and nobody was told: ADMIN_EMAIL is not set.')
            return False
        subject = 'Puede que nadie esté pudiendo pagar en la tienda'
        paragraphs = [
            'Alguien abrió la página de pago y el servidor no consiguió los permisos de Wompi para cobrar. '
            'La página los pide una vez más por su cuenta, así que puede que haya pagado igual. '
            'Si no pudo, su pedido quedó guardado.',
            'Si Wompi se recupera solo, no hay que hacer nada. Si este correo llega otra vez, '
            'avísale a quien cuida el sitio.',
        ]
        html = render_email_html(heading=subject, paragraphs=paragraphs, subject=subject)
        try:
            send_mail(subject, '\n\n'.join(paragraphs), settings.DEFAULT_FROM_EMAIL, [admin_email], html_message=html)
            return True
        except Exception as exc:
            logger.error('payments unavailable email could not be sent (error_type=%s)', type(exc).__name__)
            return False

    @staticmethod
    def notify_status_change(order: Order, new_status: str) -> None:
        from base_feature_project import tasks
        task_map = {
            Order.Status.PAYMENT_CONFIRMED: tasks.send_order_confirmation_email,
            Order.Status.IN_PRODUCTION: tasks.send_production_started_email,
            Order.Status.SHIPPED: tasks.send_order_shipped_email,
        }
        task_fn = task_map.get(new_status)
        if task_fn:
            task_fn(order.id)

    @staticmethod
    def notify_tracking_saved(order: Order) -> None:
        """Queue the email with the tracking number of an order that had already shipped.

        Call it once the number is saved: any email that reads the order from now on carries it.
        An order that was put back may ship again the same day, and its shipping email is not
        repeated. So the number waits for a day, and goes out if no other email took it by then.
        """
        from base_feature_project import tasks
        order_and_time = (order.id, timezone.now())
        if order.status == Order.Status.SHIPPED:
            tasks.send_tracking_number_email(*order_and_time)
        else:
            tasks.send_tracking_number_email.schedule(order_and_time, delay=COOLDOWN_HOURS * 60 * 60)

    @staticmethod
    def _send(
        to_email: str, subject: str, body: str, order: Order, html_message: str = None,
        *, read_at: datetime | None = None,
    ) -> bool:
        read_at = read_at or timezone.now()  # Before sending, which can take seconds.
        try:
            send_mail(subject, body, settings.DEFAULT_FROM_EMAIL, [to_email], html_message=html_message)
            _mark_email_sent(order, read_at)
            return True
        except Exception as exc:
            logger.warning('automated order email delivery failed (error_type=%s)', type(exc).__name__)
            return False
