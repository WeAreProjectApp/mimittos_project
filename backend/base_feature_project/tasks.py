"""
Scheduled operational tasks with Huey.

Tasks:
- scheduled_backup: DB + media backup weekly (Sunday at 3:00 AM UTC)
- silk_garbage_collection: Daily cleanup of Silk profiling data (4:00 AM)
- weekly_slow_queries_report: Weekly performance report (Mondays 8:00 AM)
- silk_reports_cleanup: Monthly cleanup of Silk report files older than 6 months
- send_order_confirmation_email: Email al cliente al confirmar pago
- send_production_started_email: Email al cliente al iniciar producción
- send_order_shipped_email: Email al cliente al despachar
- send_tracking_number_email: Email al cliente con la guía cargada o corregida después de despachar
- send_new_order_admin_alert: Email a Jimmy con nuevo pedido
- send_payments_unavailable_alert: Email a la tienda si quizá no se puede pagar
- check_unattended_orders: Alerta pedidos sin atender >24h
- send_paid_orders_reminder: Email diario a la tienda con pedidos pagados sin empezar >24h (1:00 PM UTC)
- cleanup_unused_media_files: Limpia archivos de personalización sin usar >48h
- confirm_pending_payments: Cada hora confirma los pedidos que Wompi ya aprobó
- reconcile_pending_payments: Cada día concilia con Wompi los pedidos sin pagar
"""

import logging
from datetime import datetime, timedelta
from io import StringIO
from pathlib import Path

from django.conf import settings
from django.db import transaction
from django.db.models import Q
from django.utils import timezone
from huey import crontab
from huey.contrib.djhuey import db_periodic_task, db_task

logger = logging.getLogger('backups')
order_logger = logging.getLogger(__name__)


@db_periodic_task(crontab(day_of_week='0', hour='3', minute='45'))
def scheduled_backup():
    """
    Automated weekly backup of database and media files (Sunday 03:45 UTC).
    Storage: configured via BACKUP_STORAGE_PATH env var.
    Retention: 4 weeks (~1 month).
    """
    if not getattr(settings, 'BACKUPS_ENABLED', True):
        logger.info("scheduled_backup skipped: BACKUPS_ENABLED=False")
        return

    from django.core.management import call_command

    timestamp = timezone.now().strftime('%Y-%m-%d_%H%M%S')

    logger.info('=== Starting scheduled backup %s ===', timestamp)

    try:
        logger.info('Running database backup...')
        output = StringIO()
        call_command('dbbackup', '--compress', '--clean', stdout=output)
        logger.info(output.getvalue())

        logger.info('Running media backup...')
        output = StringIO()
        call_command('mediabackup', '--compress', '--clean', stdout=output)
        logger.info(output.getvalue())

        logger.info('=== Backup completed successfully ===')
        return True

    except Exception:
        logger.exception('Backup failed')
        raise


@db_periodic_task(crontab(hour='4', minute='20'))
def silk_garbage_collection():
    """
    Daily cleanup of Silk profiling data older than 7 days.
    Only runs if Silk is enabled.
    """
    if not getattr(settings, 'ENABLE_SILK', False):
        return

    from django.core.management import call_command

    logger.info('Running Silk garbage collection...')
    output = StringIO()
    call_command('silk_garbage_collect', '--days=7', stdout=output)
    logger.info(output.getvalue())


@db_periodic_task(crontab(day_of_week='1', hour='8', minute='0'))
def weekly_slow_queries_report():
    """
    Weekly report of slow queries and potential N+1 patterns.
    Output: backend/logs/silk-reports/silk-report-YYYY-MM-DD.log
    Only runs if Silk is enabled.
    """
    if not getattr(settings, 'ENABLE_SILK', False):
        return
    if not getattr(settings, 'ENABLE_SLOW_QUERIES_REPORT', True):
        logger.info("weekly_slow_queries_report skipped: ENABLE_SLOW_QUERIES_REPORT=False")
        return

    from django.db.models import Count

    try:
        from silk.models import Request, SQLQuery
    except (ImportError, RuntimeError):
        logger.warning('django-silk is not installed or not enabled; skipping report.')
        return

    week_ago = timezone.now() - timedelta(days=7)
    threshold_ms = getattr(settings, 'SLOW_QUERY_THRESHOLD_MS', 500)
    n_plus_one_threshold = getattr(settings, 'N_PLUS_ONE_THRESHOLD', 10)

    slow_queries = SQLQuery.objects.filter(
        request__start_time__gte=week_ago,
        time_taken__gte=threshold_ms,
    ).select_related('request').order_by('-time_taken')[:50]

    n_plus_one_suspects = Request.objects.filter(
        start_time__gte=week_ago,
    ).annotate(
        query_count=Count('queries'),
    ).filter(
        query_count__gte=n_plus_one_threshold,
    ).order_by('-query_count')[:20]

    from .monitoring_export import export_report_safely
    export_report_safely(slow_queries, n_plus_one_suspects)

    report_lines = [
        '=' * 60,
        f'WEEKLY QUERY REPORT - {timezone.now().strftime("%Y-%m-%d")}',
        '=' * 60,
        '',
        f'## SLOW QUERIES (>{threshold_ms}ms)',
        '-' * 40,
    ]

    if slow_queries:
        for sq in slow_queries:
            report_lines.append(
                f'[{sq.time_taken:.0f}ms] {sq.request.path} - {sq.query[:100]}...'
            )
    else:
        report_lines.append('No slow queries found this week')

    report_lines.extend([
        '',
        f'## POTENTIAL N+1 (>{n_plus_one_threshold} queries/request)',
        '-' * 40,
    ])

    if n_plus_one_suspects:
        for req in n_plus_one_suspects:
            report_lines.append(
                f'[{req.query_count} queries] {req.path}'
            )
    else:
        report_lines.append('No N+1 patterns detected this week')

    report_lines.extend(['', '=' * 60])
    report = '\n'.join(report_lines)

    reports_dir = Path(settings.BASE_DIR) / 'logs' / 'silk-reports'
    reports_dir.mkdir(parents=True, exist_ok=True)
    report_date = timezone.now().strftime('%Y-%m-%d')
    log_path = reports_dir / f'silk-report-{report_date}.log'

    with open(log_path, 'w') as f:
        f.write(report + '\n')

    logger.info(
        'Weekly report generated. Slow queries: %d, N+1 suspects: %d',
        slow_queries.count(),
        n_plus_one_suspects.count(),
    )

    return report


@db_periodic_task(crontab(day='1', hour='5', minute='20'))
def silk_reports_cleanup():
    """
    Monthly cleanup of Silk report files older than 6 months.
    Runs on the 1st of each month at 5:00 AM.
    Only runs when Silk is enabled.
    """
    if not getattr(settings, 'ENABLE_SILK', False):
        return

    from datetime import datetime

    reports_dir = Path(settings.BASE_DIR) / 'logs' / 'silk-reports'
    if not reports_dir.exists():
        return

    cutoff = timezone.now().date() - timedelta(days=180)
    deleted = 0

    for report_file in reports_dir.glob('silk-report-*.log'):
        try:
            date_str = report_file.stem.replace('silk-report-', '')
            file_date = datetime.strptime(date_str, '%Y-%m-%d').date()
        except ValueError:
            continue

        if file_date < cutoff:
            report_file.unlink()
            deleted += 1

    if deleted:
        logger.info('Silk reports cleanup: deleted %d file(s) older than %s.', deleted, cutoff)


# ============================================================================
# PELUCHELANDIA — EMAIL NOTIFICATION TASKS
# ============================================================================

def _was_put_back(order, status: str) -> bool:
    """Say if the order only went back to a status after a mistake, so its email has nothing new to tell."""
    from base_feature_app.models import Order
    from base_feature_app.services.notification_service import COOLDOWN_HOURS, automated_email_wait

    if order.last_automated_email_at is None:
        return False
    changes = order.status_history.order_by('-pk')
    back = changes.filter(new_status=status).first()
    left = back and changes.filter(previous_status=status, pk__lt=back.pk).first()
    if not left:
        return False  # The order is here for the first time.
    if status == Order.Status.PAYMENT_CONFIRMED:
        # Read twice, this email looks like a second charge.
        if back.changed_by_id is None:
            # Nobody chose it: Wompi confirmed the order. It is news, unless it had already confirmed it before.
            return changes.filter(new_status=status, changed_by=None, pk__lt=back.pk).exists()
        was_paid = back.previous_status in (Order.Status.IN_PRODUCTION, Order.Status.SHIPPED, Order.Status.DELIVERED)
        soon = back.changed_at - left.changed_at < timedelta(hours=COOLDOWN_HOURS)
        return was_paid or soon
    if not automated_email_wait(order):
        return False  # A day later it is news again.
    # The last email said the status that the order had when it went out.
    told = changes.filter(changed_at__lte=order.last_automated_email_at).values_list('new_status', flat=True).first()
    return told == status


def _send_or_hold(
    task, order_id: int, *, status: str, previous_email_at: datetime | None, notify, label: str, email_wait=None,
) -> None:
    """Send a status email, or queue it again for when the order can receive it.

    An order gets at most one automated email a day. The one that comes too soon waits
    for its turn, and keeps when the email before it went out: `email_wait` says for how
    long, for an email with a rule of its own. A held email is dropped in
    two cases: the order has moved on, so what it says is no longer true, or another email
    went out while it waited. That one said the same, or the newer status has its own task.
    The email of a status that was only put back is not even held.
    """
    from base_feature_app.models import Order
    from base_feature_app.services.notification_service import automated_email_wait

    read_at = timezone.now()  # Before reading it: what is saved from here on may not be in the email.
    order = Order.objects.filter(id=order_id).first()
    if order is None:
        order_logger.warning('Order %s not found for %s email.', order_id, label)
        return
    if previous_email_at is not None:
        if order.status != status:
            order_logger.info('Order %s moved on: its held %s email was dropped.', order_id, label)
            return
        # Later, not just different: saving the order in the Django admin writes this time back
        # without its microseconds, and no email went out then.
        if order.last_automated_email_at and order.last_automated_email_at > previous_email_at:
            order_logger.info('Order %s got another email: its held %s one was dropped.', order_id, label)
            return
    elif _was_put_back(order, status):
        order_logger.info('Order %s is back where it was: its %s email was dropped.', order_id, label)
        return
    wait = (email_wait or automated_email_wait)(order)
    if wait:
        task.schedule((order_id,), {'previous_email_at': order.last_automated_email_at}, delay=wait.total_seconds())
        order_logger.info('Order %s: its %s email was held for %s.', order_id, label, wait)
        return
    notify(order, read_at=read_at)


@db_task()
def send_order_confirmation_email(order_id: int, previous_email_at: datetime | None = None):
    from base_feature_app.models import Order
    from base_feature_app.services.notification_service import NotificationService
    _send_or_hold(
        send_order_confirmation_email, order_id, status=Order.Status.PAYMENT_CONFIRMED,
        previous_email_at=previous_email_at, notify=NotificationService.notify_order_confirmation,
        label='confirmation',
    )


@db_task()
def send_production_started_email(order_id: int, previous_email_at: datetime | None = None):
    from base_feature_app.models import Order
    from base_feature_app.services.notification_service import NotificationService
    _send_or_hold(
        send_production_started_email, order_id, status=Order.Status.IN_PRODUCTION,
        previous_email_at=previous_email_at, notify=NotificationService.notify_production_started,
        label='production',
    )


@db_task()
def send_order_shipped_email(order_id: int, previous_email_at: datetime | None = None):
    from base_feature_app.models import Order
    from base_feature_app.services.notification_service import NotificationService, shipping_email_wait
    _send_or_hold(
        send_order_shipped_email, order_id, status=Order.Status.SHIPPED,
        previous_email_at=previous_email_at, notify=NotificationService.notify_order_shipped,
        label='shipped', email_wait=shipping_email_wait,
    )


@db_task()
def send_tracking_number_email(order_id: int, saved_at: datetime):
    """Send the tracking number that the shop saved, or corrected, after shipping the order.

    An email that read the order after the number was saved already carries it, so it is not repeated.
    """
    from base_feature_app.models import Order
    from base_feature_app.services.notification_service import NotificationService
    read_at = timezone.now()  # Before reading it: a correction saved from here on may not be in the email.
    order = Order.objects.filter(id=order_id, status=Order.Status.SHIPPED).first()
    if order is None:
        order_logger.info('Order %s is no longer on its way: its tracking email was dropped.', order_id)
        return
    if order.last_automated_email_at and order.last_automated_email_at > saved_at:
        order_logger.info('Order %s: another email already carried its tracking number.', order_id)
        return
    NotificationService.notify_order_shipped(order, number_added=True, read_at=read_at)


@db_task()
def send_new_order_admin_alert(order_id: int):
    from base_feature_app.models import Order
    from base_feature_app.services.notification_service import NotificationService
    try:
        order = Order.objects.get(id=order_id)
        NotificationService.notify_new_order_admin(order)
    except Order.DoesNotExist:
        order_logger.warning('Order %s not found for admin alert.', order_id)


@db_task()
def send_payments_unavailable_alert():
    from base_feature_app.services.notification_service import NotificationService
    NotificationService.send_payments_unavailable()


@db_periodic_task(crontab(hour='*', minute='0'))
def check_unattended_orders():
    """
    Hourly check: log warning for orders pending >24h without status change.
    """
    from base_feature_app.models import Order
    cutoff = timezone.now() - timedelta(hours=24)
    unattended = Order.objects.filter(
        status__in=[Order.Status.PENDING_PAYMENT, Order.Status.PAYMENT_CONFIRMED],
        updated_at__lt=cutoff,
    )
    count = unattended.count()
    if count:
        order_logger.warning(
            'ALERT: %d order(s) have been unattended for >24h. '
            'Order numbers: %s',
            count,
            list(unattended.values_list('order_number', flat=True)[:10]),
        )


@db_periodic_task(crontab(hour='13', minute='0'))
def send_paid_orders_reminder():
    """
    Daily at 13:00 UTC (8:00 AM in Bogotá): email the shop the paid orders nobody started in >24h.
    """
    from django.db.models import Min, Q
    from django.db.models.functions import Coalesce

    from base_feature_app.models import Order
    from base_feature_app.services.notification_service import NotificationService
    paid = Order.Status.PAYMENT_CONFIRMED
    waiting = Order.objects.filter(status=paid).annotate(
        # An order set as paid by hand in the Django admin has no history: it counts from its creation.
        paid_at=Coalesce(
            Min('status_history__changed_at', filter=Q(status_history__new_status=paid)), 'created_at',
        ),
    ).filter(paid_at__lt=timezone.now() - timedelta(hours=24)).order_by('paid_at', 'pk')
    NotificationService.notify_paid_orders_waiting(waiting)


@db_periodic_task(crontab(hour='8', minute='45'))
def cleanup_unused_media_files():
    """
    Daily cleanup of PersonalizationMedia files not linked to any order (>48h old).
    """
    from base_feature_app.models import PersonalizationMedia
    cutoff = timezone.now() - timedelta(hours=48)
    old_unused = PersonalizationMedia.objects.filter(
        is_used=False, created_at__lt=cutoff,
    ).order_by('pk').values_list('pk', flat=True)
    deleted = 0
    failed = 0
    for media_id in old_unused:
        with transaction.atomic():
            media = PersonalizationMedia.objects.select_for_update().filter(pk=media_id).first()
            if media is None or media.is_used or media.created_at >= cutoff:
                continue
            if media.huella_items.exists() or media.audio_items.exists():
                continue
            try:
                media.file.delete(save=False)
            except Exception:
                # Keep the durable reference so the next scheduled run can retry.
                failed += 1
                continue
            media.delete()
            deleted += 1
    if failed:
        order_logger.warning(
            'Unused personalization media cleanup incomplete: removed=%d failed=%d.',
            deleted, failed,
        )
    if deleted:
        order_logger.info('Cleaned up %d unused personalization media file(s).', deleted)


HOURLY_PAYMENTS_LIMIT = 30


@db_periodic_task(crontab(minute='20'))
def confirm_pending_payments():
    """
    Hourly: confirm the orders whose charge Wompi has already approved.

    Whoever pays and closes the page never reaches /api/payment/check, and the
    shop only hears from Wompi if its events address is set there. Nothing is
    cancelled here: a buyer whose charge was declined can still try again until
    the daily run.
    """
    from base_feature_app.models import Order, PaymentAttempt, WompiTransaction
    from base_feature_app.services.wompi_service import WompiService

    # An order that nobody tried to pay has nothing to ask about, and must not take the place of one that was paid.
    tried = Q(pk__in=PaymentAttempt.objects.values('payment')) | ~Q(wompi_id='')
    txs = WompiTransaction.objects.filter(
        tried, order__status=Order.Status.PENDING_PAYMENT,
    ).order_by('-created_at')[:HOURLY_PAYMENTS_LIMIT]

    confirmed = 0
    unanswered = 0
    for tx in txs:
        unanswered += int(not WompiService.refresh_attempts(tx))
        confirmed += Order.objects.filter(pk=tx.order_id, status=Order.Status.PAYMENT_CONFIRMED).count()
        if unanswered == 3:
            # Wompi is down. Each question waits 10 seconds, and other tasks need this worker.
            break

    if confirmed or unanswered:
        order_logger.info('confirm_pending_payments: confirmed=%s unanswered=%s', confirmed, unanswered)


@db_periodic_task(crontab(hour='5', minute='0'))
def reconcile_pending_payments():
    """
    Daily at 05:00 UTC: reconcile orders stuck in PENDING_PAYMENT against Wompi.

    The /api/payment/check endpoint already syncs DECLINED/APPROVED in real
    time when the user lands on /order-confirmed. This task is a safety net
    for cases where the user never returned to the confirmation page, and the
    one that closes the orders that nobody paid.

    Rules:
    - Only evaluates transactions with created_at > 1h ago (no fresh ones).
    - Asks about every attempt that Wompi can still approve, not only the last.
    - If Wompi reports any of them APPROVED → confirm payment.
    - Until the last try is >24h old, nothing is cancelled: a buyer whose charge
      was declined can pay the same order again.
    - After that, if Wompi reports it DECLINED/VOIDED/ERROR → cancel the order.
    - And if Wompi gave no terminal status → cancel as ABANDONED. If Wompi does
      not answer, the next run asks again.
    - An attempt can stay open after its order was paid by another one, or
      cancelled. It is asked about for a week: if it goes through, the shop
      gets an email.
    """
    from base_feature_app.models import Order, PaymentAttempt, WompiTransaction
    from base_feature_app.services.wompi_service import OPEN_ENDED, WompiService

    cutoff_recent = timezone.now() - timedelta(hours=1)
    cutoff_stale = timezone.now() - timedelta(hours=24)

    txs = WompiTransaction.objects.select_related('order').filter(
        order__status=Order.Status.PENDING_PAYMENT,
        created_at__lt=cutoff_recent,
    )

    def had_its_day(tx):
        last_attempt = tx.attempts.first()
        return (last_attempt.created_at if last_attempt else tx.created_at) < cutoff_stale

    cancelled_decline = 0
    confirmed = 0
    cancelled_stale = 0
    unanswered = 0

    for tx in txs:
        answered = WompiService.refresh_attempts(tx, cancel_failed=had_its_day(tx))
        tx = WompiTransaction.objects.select_related('order').get(pk=tx.pk)

        if tx.order.status == Order.Status.PAYMENT_CONFIRMED:
            confirmed += 1
        elif tx.order.status == Order.Status.CANCELLED:
            cancelled_decline += 1
        elif not answered:
            unanswered += 1
        elif had_its_day(tx):  # Looked at again: the buyer may have tried once more meanwhile.
            cancelled = WompiService.cancel_abandoned_order(
                tx.reference, without_provider_id=not tx.wompi_id, expected_provider_id=tx.wompi_id or None,
                notes=(
                    'Pago abandonado: PENDING en Wompi tras 24h.' if tx.wompi_id
                    else 'Pago abandonado: sin transacción Wompi tras 24h.'
                ),
            )
            cancelled_stale += int(cancelled)

    left_open = PaymentAttempt.objects.filter(
        status__in=OPEN_ENDED, created_at__gte=timezone.now() - timedelta(days=7),
    ).exclude(payment__order__status=Order.Status.PENDING_PAYMENT)
    for tx in WompiTransaction.objects.filter(pk__in=left_open.values('payment')):
        unanswered += int(not WompiService.refresh_attempts(tx))

    if confirmed or cancelled_decline or cancelled_stale or unanswered:
        order_logger.info(
            'reconcile_pending_payments: confirmed=%s cancelled_decline=%s cancelled_stale=%s unanswered=%s',
            confirmed, cancelled_decline, cancelled_stale, unanswered,
        )
