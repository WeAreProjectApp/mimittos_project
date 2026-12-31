import hashlib
import hmac
import logging
import time
from datetime import timedelta

import requests
from django.conf import settings
from django.core.cache import cache
from django.db import transaction
from django.utils import timezone

from base_feature_app.models import Order, PaymentAttempt, WompiTransaction

logger = logging.getLogger(__name__)

# Asked when the payment page opens, for each of the two addresses: a slow Wompi must not hold the shop.
ACCEPTANCE_TIMEOUT_SECONDS = 3
# Each of those waits holds one of the few server processes, so an address that did not answer is left alone for a while.
ACCEPTANCE_PAUSE_SECONDS = 30
# What Wompi answered on 2026-12-23 to an empty public key (400 and 401) and to a wrong one (422).
PUBLIC_KEY_REFUSED_STATUSES = (400, 401, 422)
# How long an attempt whose answer got lost holds the order. Measured on 2026-12-23: Wompi closed by itself, in 15 minutes
# or less, every charge that nobody finished. Not measured: whether its search shows a charge that is still open, so this
# counts on it not showing one. After this, a charge that it does not show was never made.
LOST_ATTEMPT_AFTER = timedelta(minutes=30)
# The questions about one order stop once the ones that got no answer add up to this: Wompi is down, each one more waits
# as long again, and the server cuts a request at 30 seconds.
UNANSWERED_WAIT_SECONDS = 10
# How Wompi says that it did not make a charge. Any other error leaves the doubt: too many requests, or a cut on its side.
REFUSED_STATUSES = (400, 401, 403, 404, 422)
# The server cuts any request at 30 seconds. The address of the bank is waited for until this, counted from the start of the
# request, so there is always time to close the attempt and to answer.
BANK_ADDRESS_WAIT_SECONDS = 20
# Plenty for a buyer: whoever needs more makes another order.
MAX_ATTEMPTS = 10
# How a charge ends, as Wompi calls it.
ENDED = (
    WompiTransaction.Status.APPROVED, WompiTransaction.Status.DECLINED,
    WompiTransaction.Status.VOIDED, WompiTransaction.Status.ERROR,
)

# The shop asks about these: nobody has the last word on them yet.
OPEN_ENDED = (WompiTransaction.Status.PENDING, WompiTransaction.Status.ERROR)

ALREADY_PAID = 'Este pedido ya fue pagado.'
NOT_PAYABLE = 'Este pedido ya no admite pagos. Vuelve al carrito para crear uno nuevo.'
PAYMENT_IN_PROGRESS = (
    'Ya hay un pago en curso para este pedido. Termínalo en tu banco o en Nequi. '
    'Si no lo vas a hacer, espera unos minutos e intenta de nuevo. Si sigue igual, escríbenos por WhatsApp.'
)
RESULT_UNKNOWN = (
    'Todavía no sabemos si tu pago anterior entró. Puede tardar hasta media hora en saberse: intenta de nuevo después. '
    'Si no quieres esperar, escríbenos por WhatsApp.'
)


class PaymentRefused(Exception):
    """The shop does not start another charge for the order. The text is for the buyer."""


def _normalize_phone_e164_co(raw: str) -> str:
    """Normalize a Colombian phone number to the 57XXXXXXXXXX format Wompi expects
    in customer_data.phone_number. If the format is not recognized, return the
    digits as-is so legacy data is not broken."""
    if not raw:
        return ''
    digits = ''.join(c for c in raw if c.isdigit())
    if len(digits) == 12 and digits.startswith('57'):
        return digits
    if len(digits) == 10 and digits.startswith('3'):
        return '57' + digits
    return digits


class WompiService:
    @staticmethod
    def find_payment(reference: str) -> WompiTransaction:
        """Return the payment of the order a reference belongs to, whichever attempt carries it."""
        attempt = PaymentAttempt.objects.select_related('payment__order').filter(reference=reference).first()
        if attempt is not None:
            return attempt.payment
        return WompiTransaction.objects.select_related('order').get(reference=reference)

    @staticmethod
    @transaction.atomic
    def apply_transaction_data(reference: str, data: dict, *, cancel_failed: bool = False,
                               notes: str = '', status_override: str | None = None) -> WompiTransaction:
        """Apply provider data using the same lock order as administrative updates."""
        from base_feature_app.services.order_service import OrderService
        from base_feature_app.services.notification_service import NotificationService

        payment = WompiService.find_payment(reference)
        order = Order.objects.select_for_update().get(pk=payment.order_id)
        tx = WompiTransaction.objects.select_for_update().get(pk=payment.pk)
        tx.order = order

        raw_status = (status_override or data.get('status') or '').lower()
        new_status = raw_status if raw_status in WompiTransaction.Status.values else WompiTransaction.Status.PENDING
        provider_id = data.get('id') or tx.wompi_id
        previous_status = tx.status
        is_earlier, was_approved, was_voided = WompiService._record_attempt(tx, reference, data)

        # A voided charge stays voided: an approval of it that arrives later is from before.
        if was_voided and new_status == WompiTransaction.Status.APPROVED:
            return tx
        # The charge that paid the order was voided. Neither the order nor the payment changes here: a
        # person does it. Wompi repeats its events, so the shop is told only the first time.
        if (
            new_status == WompiTransaction.Status.VOIDED and tx.status == WompiTransaction.Status.APPROVED
            and data.get('id') == tx.wompi_id
        ):
            if not was_voided:
                WompiService._flag_voided_payment(order, tx, reference, provider_id)
            return tx

        # Pending/failure updates from an earlier attempt must not replace the
        # current one. An approval pays the order, whichever attempt it is for.
        if is_earlier and new_status != WompiTransaction.Status.APPROVED:
            return tx
        if tx.status == WompiTransaction.Status.APPROVED and new_status != tx.status:
            return tx
        if tx.status == WompiTransaction.Status.APPROVED and provider_id != tx.wompi_id:
            # Another provider transaction charged an order that is already paid. The current payment
            # stays. The second charge needs a person, who is told once: Wompi repeats its events.
            if not was_approved:
                WompiService._flag_approval_for_review(order, tx, reference, provider_id, 'duplicate_approval')
            return tx
        if tx.status != WompiTransaction.Status.PENDING and new_status == WompiTransaction.Status.PENDING:
            return tx

        tx.wompi_id = provider_id
        tx.status = new_status
        tx.payment_method_type = data.get('payment_method_type') or tx.payment_method_type
        tx.raw_response = data
        tx.save(update_fields=['wompi_id', 'status', 'payment_method_type', 'raw_response', 'updated_at'])

        if order.status == Order.Status.PENDING_PAYMENT:
            if new_status == WompiTransaction.Status.APPROVED:
                order = OrderService.update_status(order, Order.Status.PAYMENT_CONFIRMED, notes=notes)
                tx.order = order
                transaction.on_commit(lambda: NotificationService.notify_new_order_admin(order), robust=True)
                if is_earlier:
                    WompiService._flag_approval_for_review(order, tx, reference, provider_id, 'earlier_attempt')
            elif (
                cancel_failed and new_status in ENDED
                and not tx.attempts.filter(status=WompiTransaction.Status.PENDING).exists()
            ):
                tx.order = OrderService.update_status(order, Order.Status.CANCELLED, notes=notes)
        elif new_status == WompiTransaction.Status.APPROVED and previous_status != WompiTransaction.Status.APPROVED:
            # The order no longer awaits payment (e.g. cancelled after a decline
            # or abandonment), so this approval confirms nothing by itself.
            WompiService._flag_approval_for_review(order, tx, reference, provider_id, 'order_not_awaiting_payment')
        return tx

    @staticmethod
    def _record_attempt(tx: WompiTransaction, reference: str, data: dict) -> tuple[bool, bool, bool]:
        """Save in its own row what Wompi says of a charge.

        Tell if a later one took its place, if it was already approved, and if this charge was already voided.
        The order is locked, so no attempt can start meanwhile.
        """
        attempts = list(tx.attempts.select_for_update().order_by('pk'))
        attempt = next((item for item in attempts if item.reference == reference), None)
        final_status = (data.get('status') or '').lower()
        voided = final_status == WompiTransaction.Status.VOIDED
        if attempt is None:
            # From before each attempt had its own reference: only the last id was kept.
            is_earlier = bool(tx.wompi_id) and (data.get('id') or tx.wompi_id) != tx.wompi_id
            if voided and tx.status == WompiTransaction.Status.APPROVED and data.get('id') == tx.wompi_id:
                # The row that keeps the void, so that a repeated event is not taken for news.
                tx.attempts.create(reference=reference, wompi_id=tx.wompi_id, status=WompiTransaction.Status.VOIDED)
            return is_earlier, False, False
        was_approved = attempt.status == WompiTransaction.Status.APPROVED
        same_charge = data.get('id') in (attempt.wompi_id, tx.wompi_id)
        was_voided = attempt.status == WompiTransaction.Status.VOIDED
        if was_voided:
            pass  # The last word on a charge: nothing changes it.
        elif final_status in ENDED and not was_approved:
            attempt.status = final_status
        elif voided and same_charge:
            attempt.status = WompiTransaction.Status.VOIDED
        elif data.get('id') and not attempt.wompi_id:
            # Wompi has it, so it can still go through, even if it had been given up for lost.
            attempt.status = WompiTransaction.Status.PENDING
        attempt.wompi_id = attempt.wompi_id or data.get('id') or ''
        attempt.save(update_fields=['status', 'wompi_id', 'updated_at'])
        return attempt.pk != attempts[-1].pk, was_approved, was_voided and same_charge

    @staticmethod
    def _flag_voided_payment(order: Order, tx: WompiTransaction, reference: str, provider_id: str) -> None:
        """Record that the charge that paid the order was voided, and alert staff once the decision commits."""
        from base_feature_app.services.notification_service import NotificationService

        logger.error(
            'Wompi voided the charge that paid an order (reference=%s provider_id=%s order_status=%s)',
            reference, provider_id, order.status,
        )
        transaction.on_commit(
            lambda: NotificationService.notify_payment_review(order, reference, provider_id, 'payment_voided'),
            robust=True,
        )

    @staticmethod
    def _flag_approval_for_review(order: Order, tx: WompiTransaction, reference: str, provider_id: str, reason: str) -> None:
        """Record an approval that needs a person and alert staff once the decision commits."""
        from base_feature_app.services.notification_service import NotificationService

        logger.error(
            'Wompi approval needs manual review (reason=%s reference=%s provider_id=%s '
            'current_provider_id=%s order_status=%s)',
            reason, reference, provider_id, tx.wompi_id, order.status,
        )
        transaction.on_commit(
            lambda: NotificationService.notify_payment_review(order, reference, provider_id, reason),
            robust=True,
        )

    @staticmethod
    def open_attempt(payment: WompiTransaction) -> PaymentAttempt:
        """Start one more charge for the order, with its own reference, unless another can still go through.

        Wompi is asked first how the earlier ones ended. While it does not say, a new charge could
        be the second one of the same order, so the buyer has to wait.
        """
        answered = WompiService.refresh_attempts(payment)
        with transaction.atomic():
            order = Order.objects.select_for_update().get(pk=payment.order_id)
            tx = WompiTransaction.objects.select_for_update().get(pk=payment.pk)
            attempts = list(tx.attempts.select_for_update().order_by('pk'))
            if tx.status == WompiTransaction.Status.APPROVED:
                raise PaymentRefused(ALREADY_PAID)
            if order.status != Order.Status.PENDING_PAYMENT:
                raise PaymentRefused(NOT_PAYABLE)
            if tx.wompi_id and not attempts:
                # A charge from before each attempt had its own row: there is no telling how many there were.
                raise PaymentRefused(PAYMENT_IN_PROGRESS if tx.status == WompiTransaction.Status.PENDING else NOT_PAYABLE)
            for attempt in attempts:
                if attempt.status == WompiTransaction.Status.PENDING:
                    raise PaymentRefused(PAYMENT_IN_PROGRESS if attempt.wompi_id else RESULT_UNKNOWN)
            if not answered:
                raise PaymentRefused(RESULT_UNKNOWN)
            if len(attempts) >= MAX_ATTEMPTS:
                raise PaymentRefused(NOT_PAYABLE)

            number = len(attempts) + 1
            attempt = tx.attempts.create(reference=tx.reference if number == 1 else f'{tx.reference}-{number}')
            # From here on the payment follows this attempt.
            tx.wompi_id = ''
            tx.status = WompiTransaction.Status.PENDING
            tx.save(update_fields=['wompi_id', 'status', 'updated_at'])
        return attempt

    @staticmethod
    def _close_attempt(attempt: PaymentAttempt, status: str = WompiTransaction.Status.ERROR, *, lost: bool = False) -> None:
        """Let another charge start after this one. In ERROR, the shop keeps asking about it: it counts if it turns up.

        `lost` is for one that the search of Wompi does not show: an event may have given it its number meanwhile, and
        then Wompi has it and it can still go through.
        """
        still_open = PaymentAttempt.objects.filter(pk=attempt.pk, status=WompiTransaction.Status.PENDING)
        if lost:
            still_open = still_open.filter(wompi_id='')
        still_open.update(status=status, updated_at=timezone.now())

    @staticmethod
    def refresh_attempts(payment: WompiTransaction, *, cancel_failed: bool = False) -> bool:
        """Ask Wompi about every charge of the order that can still change, and save what it says.

        Returns False if there is one that Wompi did not answer about: until it does, no other can start and nothing is
        cancelled. What it did answer is saved all the same, so an approval never waits for another charge.
        """
        answers, answered, waited = [], True, 0.0
        for attempt in WompiService._attempts_to_ask(payment, known_end_too=cancel_failed):
            asked = time.monotonic()
            if attempt.wompi_id:
                data = WompiService.fetch_transaction(attempt.wompi_id)
                charges = [data] if data else None
            else:
                charges = WompiService.search_transactions(attempt.reference)
            if charges is None:
                answered = False
                waited += time.monotonic() - asked
                if waited >= UNANSWERED_WAIT_SECONDS:
                    break
                continue
            answers.append((attempt, charges))

        # Saved once every question is over: a decline cancels only if none was left without an answer, and if Wompi
        # did not approve another charge of the order.
        approved = any((data.get('status') or '').upper() == 'APPROVED' for _, charges in answers for data in charges)
        for attempt, charges in answers:
            for data in charges:
                status = (data.get('status') or '').upper()
                if status.lower() in ENDED or not attempt.wompi_id:
                    WompiService.apply_transaction_data(
                        attempt.reference, data, cancel_failed=cancel_failed and answered and not approved,
                        notes=f'Pago Wompi {status}: {data.get("status_message") or "sin detalle"}',
                    )
            if not charges and attempt.pk and attempt.created_at < timezone.now() - LOST_ATTEMPT_AFTER:
                WompiService._close_attempt(attempt, lost=True)
        return answered

    @staticmethod
    def _attempts_to_ask(payment: WompiTransaction, *, known_end_too: bool) -> list:
        """Return the charges that Wompi may still approve.

        `known_end_too` adds the last one even if its end is known, for whoever cancels the order because of it.
        """
        attempts = list(payment.attempts.order_by('pk'))
        if not attempts and payment.wompi_id:
            # From before each attempt had its own reference: the last by its id, and the others by the one they shared.
            return [PaymentAttempt(reference=payment.reference, wompi_id=wompi_id) for wompi_id in (payment.wompi_id, '')]
        # ERROR is also ours: for a bank payment without an address to go to, and for one that Wompi says it does not have.
        return [
            attempt for attempt in attempts
            if attempt.status in OPEN_ENDED
            or (attempt.wompi_id and known_end_too and attempt.pk == attempts[-1].pk)
        ]

    @staticmethod
    @transaction.atomic
    def cancel_abandoned_order(reference: str, *, notes: str, without_provider_id: bool = False,
                               expected_provider_id: str | None = None) -> bool:
        """Recheck a reconciliation decision after obtaining the current rows."""
        from base_feature_app.services.order_service import OrderService

        order_id = WompiTransaction.objects.values_list('order_id', flat=True).get(reference=reference)
        order = Order.objects.select_for_update().get(pk=order_id)
        tx = WompiTransaction.objects.select_for_update().get(reference=reference)
        if order.status != Order.Status.PENDING_PAYMENT or tx.status == WompiTransaction.Status.APPROVED:
            return False
        if without_provider_id and (tx.wompi_id or tx.attempts.filter(status=WompiTransaction.Status.PENDING).exists()):
            # Without an id, a pending attempt is one that has just started or that Wompi has not told about.
            return False
        if not without_provider_id and tx.status != WompiTransaction.Status.PENDING:
            return False
        if expected_provider_id is not None and tx.wompi_id != expected_provider_id:
            return False
        OrderService.update_status(order, Order.Status.CANCELLED, notes=notes)
        return True

    @staticmethod
    def _api_url() -> str:
        return getattr(settings, 'WOMPI_API_URL', 'https://production.wompi.co/v1')

    @staticmethod
    def _private_key() -> str:
        return getattr(settings, 'WOMPI_PRIVATE_KEY', '')

    @staticmethod
    def _public_key() -> str:
        return getattr(settings, 'WOMPI_PUBLIC_KEY', '')

    @staticmethod
    def _events_secret() -> str:
        return getattr(settings, 'WOMPI_EVENTS_SECRET', '')

    @staticmethod
    def _integrity_secret() -> str:
        return getattr(settings, 'WOMPI_INTEGRITY_SECRET', '')

    @staticmethod
    def validate_config() -> list:
        """Return Wompi configuration problems (empty list if everything is OK).

        Detects the two classes of error that cause silent failures in prod:
          - empty keys/secrets
          - environment mismatch between WOMPI_API_URL and the key prefixes
            (e.g. test keys with a production URL, or vice versa). This was
            precisely the root cause of the incident that motivated this check.
        """
        issues = []
        api_url = WompiService._api_url()
        keys = (
            ('WOMPI_PUBLIC_KEY', WompiService._public_key()),
            ('WOMPI_PRIVATE_KEY', WompiService._private_key()),
            ('WOMPI_INTEGRITY_SECRET', WompiService._integrity_secret()),
            ('WOMPI_EVENTS_SECRET', WompiService._events_secret()),
        )

        for name, value in keys:
            if not value:
                issues.append(f'{name} is empty')

        url_env = 'sandbox' if 'sandbox' in api_url else 'production'

        def _key_env(value: str) -> str:
            if value.startswith(('pub_test_', 'prv_test_', 'test_')):
                return 'sandbox'
            if value.startswith(('pub_prod_', 'prv_prod_', 'prod_')):
                return 'production'
            return ''

        for name, value in keys:
            key_env = _key_env(value)
            if value and key_env and key_env != url_env:
                issues.append(
                    f'{name} looks like the "{key_env}" environment but WOMPI_API_URL is "{url_env}" ({api_url})'
                )

        return issues

    @staticmethod
    def _integrity_signature(reference: str, amount_in_cents: int, currency: str = 'COP') -> str:
        secret = WompiService._integrity_secret()
        raw = f'{reference}{amount_in_cents}{currency}{secret}'
        return hashlib.sha256(raw.encode()).hexdigest()

    @staticmethod
    def process_transaction(tx: WompiTransaction, method_data: dict, acceptance_token: str = '', personal_auth_token: str = '') -> dict:
        """Create a direct Wompi transaction (no hosted checkout page).

        Raises PaymentRefused, before asking for anything, if another charge of the order can still go through.
        """
        started = time.monotonic()
        opened = WompiService.open_attempt(tx)
        reference = opened.reference
        order = tx.order
        integrity = WompiService._integrity_signature(reference, tx.amount_in_cents, tx.currency)

        frontend_url = getattr(settings, 'FRONTEND_URL', 'http://localhost:3000')
        payload = {
            'amount_in_cents': tx.amount_in_cents,
            'currency': tx.currency,
            'customer_email': order.customer_email,
            'reference': reference,
            'signature': integrity,
            'acceptance_token': acceptance_token,
            'accept_personal_auth': personal_auth_token,
            'redirect_url': f'{frontend_url}/order-confirmed?order={order.order_number}',
            'customer_data': {
                'phone_number': _normalize_phone_e164_co(order.customer_phone or ''),
                'full_name': order.customer_name,
            },
            'payment_method': method_data,
        }

        # ecommerce_url: for BANCOLOMBIA_TRANSFER it lets the user skip Wompi's
        # summary screen and go straight to the bank app/portal.
        if method_data.get('type') == 'BANCOLOMBIA_TRANSFER':
            method_data.setdefault(
                'ecommerce_url',
                f'{frontend_url}/order-confirmed?order={order.order_number}',
            )

        method_type = method_data.get('type', '')
        api_url = WompiService._api_url()
        logger.debug(
            'Wompi process_transaction → POST %s/transactions ref=%s method=%s amount_in_cents=%s acceptance_token_len=%s personal_auth_len=%s',
            api_url, reference, method_type, tx.amount_in_cents,
            len(acceptance_token or ''), len(personal_auth_token or ''),
        )

        try:
            resp = requests.post(
                f'{api_url}/transactions',
                json=payload,
                headers={
                    'Authorization': f'Bearer {WompiService._private_key()}',
                    'Content-Type': 'application/json',
                },
                timeout=15,
            )
        except requests.RequestException as exc:
            logger.error('Wompi network error ref=%s: %s', reference, exc, exc_info=True)
            if isinstance(exc, requests.ConnectTimeout):
                # The connection was never opened, so Wompi has not heard of this charge.
                WompiService._close_attempt(opened, WompiTransaction.Status.DECLINED)
            raise

        if resp.status_code >= 400:
            body_preview = (resp.text or '')[:2000]
            logger.error(
                'Wompi rejected transaction ref=%s status=%s body=%s',
                reference, resp.status_code, body_preview,
            )
            if WompiService._was_refused(resp):
                WompiService._close_attempt(opened, WompiTransaction.Status.DECLINED)
            resp.raise_for_status()

        data = resp.json().get('data', {})
        logger.info(
            'Wompi accepted transaction ref=%s wompi_id=%s status=%s',
            reference, data.get('id', ''), data.get('status', ''),
        )

        def _extract_redirect(payload: dict) -> str:
            pm = payload.get('payment_method') or {}
            if not isinstance(pm, dict):
                return ''
            extra = pm.get('extra') or {}
            return extra.get('async_payment_url') or extra.get('redirect_url') or ''

        wompi_status_raw = (data.get('status') or 'ERROR').upper()
        status_message = data.get('status_message') or ''
        redirect_url = _extract_redirect(data)
        data.setdefault('payment_method_type', method_data.get('type', ''))
        tx = WompiService.apply_transaction_data(
            reference, data, status_override=wompi_status_raw,
        )
        wompi_status_raw = tx.status.upper()

        needs_async_url = method_type in ('PSE', 'BANCOLOMBIA_TRANSFER')
        should_poll = bool(tx.wompi_id) and needs_async_url and not redirect_url

        if should_poll:
            polls = 0
            while polls < 15 and time.monotonic() - started < BANK_ADDRESS_WAIT_SECONDS:
                polls += 1
                time.sleep(1.0)
                fresh = WompiService.fetch_transaction(tx.wompi_id, timeout=5)
                if not fresh:
                    continue
                fresh_status = (fresh.get('status') or '').upper()
                fresh_url = _extract_redirect(fresh)
                fresh_msg = fresh.get('status_message') or ''
                changed = (
                    fresh_status != wompi_status_raw
                    or fresh_url != redirect_url
                    or fresh_msg != status_message
                )
                if changed:
                    data = fresh
                    wompi_status_raw = fresh_status or wompi_status_raw
                    redirect_url = fresh_url
                    status_message = fresh_msg or status_message
                    tx = WompiService.apply_transaction_data(reference, fresh)
                    wompi_status_raw = tx.status.upper()
                if wompi_status_raw in ('APPROVED', 'DECLINED', 'VOIDED', 'ERROR'):
                    logger.debug(
                        'Wompi terminal status during poll ref=%s status=%s after %s polls',
                        reference, wompi_status_raw, polls,
                    )
                    break
                if redirect_url:
                    logger.debug(
                        'Wompi async_payment_url ready ref=%s after %s polls',
                        reference, polls,
                    )
                    break
            else:
                if needs_async_url and not redirect_url:
                    logger.warning(
                        'Wompi async_payment_url still missing ref=%s after %s polls',
                        reference, polls,
                    )

        if needs_async_url and not redirect_url and wompi_status_raw != 'APPROVED':
            wompi_status_raw = 'ERROR'
            status_message = status_message or 'No se generó URL de redirección. Intenta con otro método de pago.'
            tx = WompiService.apply_transaction_data(reference, data, status_override='ERROR')
            # Nobody got the address of the bank, so nobody can finish this one.
            WompiService._close_attempt(opened)
            wompi_status_raw = tx.status.upper()
            logger.warning(
                'Treating ref=%s as ERROR: %s requires async_payment_url but Wompi never returned one',
                reference, method_type,
            )

        return {
            'status': wompi_status_raw,
            'redirect_url': redirect_url,
            'wompi_id': data.get('id', ''),
            'status_message': status_message,
        }

    @staticmethod
    def fetch_transaction(wompi_id: str, *, timeout: int = 10) -> dict:
        try:
            resp = requests.get(
                f'{WompiService._api_url()}/transactions/{wompi_id}',
                headers={'Authorization': f'Bearer {WompiService._private_key()}'},
                timeout=timeout,
            )
            resp.raise_for_status()
            return resp.json().get('data', {})
        except requests.RequestException as exc:
            logger.warning('fetch_transaction failed for %s: %s', wompi_id, exc)
            return {}

    @staticmethod
    def search_transactions(reference: str) -> list | None:
        """Return the charges that Wompi has under a reference, or None if it did not answer."""
        try:
            resp = requests.get(
                f'{WompiService._api_url()}/transactions',
                params={'reference': reference},
                headers={'Authorization': f'Bearer {WompiService._private_key()}'},
                timeout=10,
            )
            resp.raise_for_status()
            found = resp.json()['data']
        except (requests.RequestException, KeyError, TypeError) as exc:
            logger.warning('search_transactions failed for %s (error_type=%s)', reference, type(exc).__name__)
            return None
        if not isinstance(found, list):
            logger.warning('search_transactions failed for %s: Wompi answered something else', reference)
            return None
        charges = [data for data in found if isinstance(data, dict) and data.get('reference') == reference]
        if found and not charges:
            # It brought something and none says it is of this reference, which is not the same as having none.
            logger.warning('search_transactions failed for %s: Wompi answered with charges of something else', reference)
            return None
        return charges

    @staticmethod
    def _was_refused(resp) -> bool:
        """Tell whether Wompi turned a charge down without creating it, so nothing can go through under its reference."""
        # A reference already used means the opposite: Wompi does have a charge under it.
        return resp.status_code in REFUSED_STATUSES and 'referenc' not in (resp.text or '').lower()

    @staticmethod
    def get_acceptance_tokens() -> dict:
        """Ask Wompi for the two permissions that every charge carries: its terms and the personal data one.

        The address with the key in the path is the previous one, and Wompi announced its end for
        2026-10-31. It stays as the second try, so a problem with the current one does not stop the sales.
        Browsers are not allowed to call the current one, so the payment page asks this server.

        Both tries carry the public key of this server. If that key is the problem, both fail, and the
        page asks the previous address with its own.
        """
        api_url, public_key = WompiService._api_url(), WompiService._public_key()
        tokens = WompiService._request_acceptance(
            'current', f'{api_url}/merchants/info', {'x-merchant-public-key': public_key},
        )
        if tokens:
            return tokens
        tokens = WompiService._request_acceptance('previous', f'{api_url}/merchants/{public_key}', {})
        if tokens:
            logger.warning('WOMPI_MERCHANT_INFO_FALLBACK: only the previous address gave the acceptance tokens')
            return tokens
        logger.error('WOMPI_MERCHANT_INFO_FAILED: no address gave the acceptance tokens to this server')
        return {}

    @staticmethod
    def _request_acceptance(address: str, url: str, headers: dict) -> dict:
        """Return both tokens or nothing: a charge needs the two of them.

        `address` is the name for the log and the cache: the url can carry the key.
        """
        did_not_answer = f'wompi-acceptance-silent-{address}'
        if cache.get(did_not_answer):
            return {}
        try:
            resp = requests.get(url, headers=headers, timeout=ACCEPTANCE_TIMEOUT_SECONDS)
            resp.raise_for_status()
            data = resp.json()['data']
            terms, personal_data = data['presigned_acceptance'], data['presigned_personal_data_auth']
            tokens = {
                'acceptance_token': terms['acceptance_token'],
                'acceptance_permalink': terms.get('permalink') or '',
                'personal_auth_token': personal_data['acceptance_token'],
            }
        except (requests.RequestException, KeyError, TypeError) as exc:
            # KeyError and TypeError: it answered something else. The message can carry the key, so it is not logged.
            status_code = getattr(getattr(exc, 'response', None), 'status_code', None)
            logger.warning(
                'Wompi acceptance request failed (address=%s error_type=%s status=%s)',
                address, type(exc).__name__, status_code,
            )
            if isinstance(exc, requests.Timeout):
                cache.set(did_not_answer, True, ACCEPTANCE_PAUSE_SECONDS)
            if status_code in PUBLIC_KEY_REFUSED_STATUSES:
                logger.error('WOMPI_PUBLIC_KEY_REFUSED: check WOMPI_PUBLIC_KEY on this server, it is empty or wrong')
            return {}
        return tokens if tokens['acceptance_token'] and tokens['personal_auth_token'] else {}

    @staticmethod
    def get_pse_banks() -> list:
        try:
            resp = requests.get(
                f'{WompiService._api_url()}/pse/financial_institutions',
                headers={'Authorization': f'Bearer {WompiService._public_key()}'},
                timeout=10,
            )
            resp.raise_for_status()
            return resp.json().get('data', [])
        except requests.RequestException as exc:
            logger.warning('Could not fetch PSE banks: %s', exc)
            return []

    @staticmethod
    def create_checkout(wompi_transaction: WompiTransaction, new_account: bool = False) -> str:
        order = wompi_transaction.order
        frontend_url = getattr(settings, 'FRONTEND_URL', 'http://localhost:3000')
        redirect_suffix = '&new_account=1' if new_account else ''

        payload = {
            'name': f'Pedido {order.order_number}',
            'description': f'Abono pedido Peluchelandia — {order.order_number}',
            'single_use': True,
            'collect_shipping': False,
            'currency': 'COP',
            'amount_in_cents': wompi_transaction.amount_in_cents,
            'redirect_url': f'{frontend_url}/tracking?order={order.order_number}{redirect_suffix}',
            'reference': wompi_transaction.reference,
            'customer_data': {
                'email': order.customer_email,
                'full_name': order.customer_name,
                'phone_number': order.customer_phone or '',
            },
        }

        try:
            resp = requests.post(
                f'{WompiService._api_url()}/payment_links',
                json=payload,
                headers={
                    'Authorization': f'Bearer {WompiService._private_key()}',
                    'Content-Type': 'application/json',
                },
                timeout=10,
            )
            resp.raise_for_status()
            data = resp.json().get('data', {})
            link_id = data.get('id', '')
            checkout_url = f'https://checkout.wompi.co/l/{link_id}' if link_id else ''

            wompi_transaction.checkout_url = checkout_url
            wompi_transaction.raw_response = data
            wompi_transaction.save(update_fields=['checkout_url', 'raw_response', 'updated_at'])

            return checkout_url

        except requests.RequestException as exc:
            logger.error('Wompi checkout creation failed: %s', exc)
            raise

    @staticmethod
    def verify_signature(event_data: dict) -> bool:
        """Verify Wompi webhook signature using SHA256.

        Wompi embeds the checksum inside the body (not in an HTTP header).
        Algorithm: sha256(prop1 + prop2 + ... + timestamp + events_secret)
        Properties and their order come from event_data['signature']['properties'].

        For the timestamp Wompi has two variants across its products:
          - `timestamp` numeric (current format of Pagos a Terceros and Checkout)
          - `sent_at` ISO 8601 (historical Checkout variant)
        We accept both: we prefer `timestamp` as it comes in the body, and fall
        back to parsing `sent_at` into unix seconds.
        """
        secret = WompiService._events_secret()
        if not secret:
            logger.warning('WOMPI_EVENTS_SECRET not configured')
            return False

        try:
            sig = event_data['signature']
            expected_checksum = sig['checksum']
            properties = sig['properties']
            data = event_data.get('data', {})

            concat = ''
            for prop in properties:
                value = data
                for part in prop.split('.'):
                    value = value[part]
                concat += str(value)

            if 'timestamp' in event_data:
                concat += str(event_data['timestamp'])
            elif 'sent_at' in event_data:
                from datetime import datetime
                dt = datetime.fromisoformat(str(event_data['sent_at']).replace('Z', '+00:00'))
                concat += str(int(dt.timestamp()))
            else:
                raise KeyError('timestamp/sent_at missing')

            concat += secret

            computed = hashlib.sha256(concat.encode()).hexdigest()
            return hmac.compare_digest(computed, expected_checksum)
        except (KeyError, TypeError, ValueError):
            logger.warning('Wompi signature verification failed: malformed event payload')
            return False

    @staticmethod
    def process_event(event_data: dict) -> None:
        event_type = event_data.get('event')
        if event_type != 'transaction.updated':
            return

        data = event_data.get('data', {}).get('transaction', {})
        reference = data.get('reference', '')

        try:
            WompiService.apply_transaction_data(reference, data)
        except WompiTransaction.DoesNotExist:
            logger.warning('WompiTransaction not found for reference: %s', reference)
            return
