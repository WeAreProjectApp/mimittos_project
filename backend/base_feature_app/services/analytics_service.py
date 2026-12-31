import csv
import io
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from django.db.models import (
    Case,
    Count,
    DateTimeField,
    DecimalField,
    Exists,
    ExpressionWrapper,
    F,
    OuterRef,
    Prefetch,
    Q,
    Sum,
    When,
)
from django.db.models.functions import TruncDate
from django.utils import timezone

from base_feature_app.models import Order, OrderItem, OrderStatusHistory, PageView, Peluch, WompiTransaction


EXPORT_ORDER_CHUNK_SIZE = 100

# Where the shop is. The server keeps every date in UTC, and there a day ends at 7 p. m. of Bogota.
SHOP_TIME_ZONE = ZoneInfo('America/Bogota')

# The day of the shop in which something was created, to group by it. Colombia keeps the same hour all year, so
# taking away 5 hours is exact. Asking MySQL for the time zone needs its tables loaded: without them, no day comes out.
SHOP_DAY_OF_CREATION = TruncDate(
    ExpressionWrapper(F('created_at') - timedelta(hours=5), output_field=DateTimeField()),
)

# What the customer paid online for an order: everything, or the deposit. The orders from before
# `amount_paid_now` existed hold 0 there, and all of them are deposits.
PAID_ONLINE = Case(
    When(payment_mode=Order.PaymentMode.FULL, then='amount_paid_now'),
    default='deposit_amount',
)


def _money_came_in(order) -> bool:
    """Tell whether an order was paid. One that is cancelled may have been, and then the shop has to give it back."""
    if order.status == Order.Status.CANCELLED:
        return order.payment_status == WompiTransaction.Status.APPROVED
    return order.status != Order.Status.PENDING_PAYMENT


def _shop_day(day: date) -> tuple[datetime, datetime]:
    """Return the moment when a day of the shop starts and the one when the next day does."""
    start = datetime.combine(day, time.min, tzinfo=SHOP_TIME_ZONE)
    return start, start + timedelta(days=1)


def _shop_days(first: date, last: date) -> tuple[datetime, datetime]:
    """Return the moment when the first day of a period starts and the one when the day after its last does."""
    return _shop_day(first)[0], _shop_day(last)[1]


def shop_today() -> date:
    """Return the day it is in the shop. After 7 p. m. the server is already in the next one."""
    return timezone.localdate(timezone=SHOP_TIME_ZONE)


def _csv_safe_cell(value):
    """Keep untrusted text from becoming a formula when opening an export."""
    if isinstance(value, str) and (
        value.startswith(('\t', '\r', '\n'))
        or value.lstrip().startswith(('=', '+', '-', '@', '＝', '＋', '－', '＠'))
    ):
        return "'" + value
    return value


class AnalyticsService:

    @staticmethod
    def get_kpis(for_date: date = None) -> dict:
        if for_date is None:
            for_date = shop_today()
        start, end = _shop_day(for_date)
        paid_statuses = [
            Order.Status.PAYMENT_CONFIRMED,
            Order.Status.IN_PRODUCTION,
            Order.Status.SHIPPED,
            Order.Status.DELIVERED,
        ]
        # The money came in with the first change to one of those statuses. The date of the order itself moves with
        # every later change, and an order can also go back to a status that it already had.
        became_paid = OrderStatusHistory.objects.filter(order=OuterRef('pk'), new_status__in=paid_statuses)

        kpis = Order.objects.aggregate(
            new_orders=Count('pk', filter=Q(created_at__gte=start, created_at__lt=end)),
            confirmed_deposits=Sum(
                PAID_ONLINE,
                filter=Q(
                    Exists(became_paid.filter(changed_at__gte=start, changed_at__lt=end)),
                    ~Exists(became_paid.filter(changed_at__lt=start)),
                    status__in=paid_statuses,
                ),
            ),
            in_production=Count('pk', filter=Q(status=Order.Status.IN_PRODUCTION)),
            pending_dispatch=Count('pk', filter=Q(status=Order.Status.PAYMENT_CONFIRMED)),
        )
        kpis['confirmed_deposits'] = kpis['confirmed_deposits'] or 0
        return kpis

    @staticmethod
    def get_dashboard_data(date_from: date, date_to: date) -> dict:
        start, end = _shop_days(date_from, date_to)
        confirmed_statuses = [
            Order.Status.PAYMENT_CONFIRMED,
            Order.Status.IN_PRODUCTION,
            Order.Status.SHIPPED,
            Order.Status.DELIVERED,
        ]

        orders_qs = Order.objects.filter(
            created_at__gte=start,
            created_at__lt=end,
        )

        # --- daily_orders: time series aggregated per day ---
        daily_data = (
            orders_qs
            .annotate(day=SHOP_DAY_OF_CREATION)
            .values('day')
            .annotate(
                count=Count('id'),
                revenue=Sum(
                    Case(
                        When(status__in=confirmed_statuses, then=PAID_ONLINE),
                        default=0,
                        output_field=DecimalField(),
                    )
                ),
            )
            .order_by('day')
        )
        daily_orders = [
            {
                'date': d['day'].strftime('%d/%m'),
                'orders': d['count'],
                'revenue': float(d['revenue'] or 0),
            }
            for d in daily_data
        ]

        # --- new_vs_returning ---
        prior_orders = Order.objects.filter(
            customer_id=OuterRef('customer_id'),
            created_at__lt=start,
        )
        customer_counts = orders_qs.aggregate(
            registered=Count('customer_id', distinct=True),
            returning=Count('customer_id', filter=Exists(prior_orders), distinct=True),
            guests=Count('pk', filter=Q(customer__isnull=True)),
        )
        new_vs_returning = {
            'new': customer_counts['registered'] - customer_counts['returning'] + customer_counts['guests'],
            'returning': customer_counts['returning'],
        }

        # --- device_types (mapped from raw device_type values) ---
        devices = dict(
            PageView.objects.filter(
                created_at__gte=start,
                created_at__lt=end,
            )
            .values('device_type')
            .annotate(count=Count('id'))
            .values_list('device_type', 'count')
        )
        device_types = {
            'mobile': devices.get('mobile', 0),
            'desktop': devices.get('desktop', 0),
            'tablet': devices.get('tablet', 0),
        }

        # --- traffic_sources ---
        traffic_sources = dict(
            PageView.objects.filter(
                created_at__gte=start,
                created_at__lt=end,
            )
            .values('traffic_source')
            .annotate(count=Count('id'))
            .values_list('traffic_source', 'count')
        )

        # --- top_peluches ---
        top_peluches = list(
            Peluch.objects.filter(
                order_items__order__created_at__gte=start,
                order_items__order__created_at__lt=end,
            )
            .annotate(total_sold=Sum('order_items__quantity'))
            .order_by('-total_sold')
            .values('id', 'title', 'slug', 'total_sold')[:10]
        )

        # --- confirmed_revenue ---
        # Reuse exact aggregates, before the daily response converts them to floats.
        confirmed_revenue = int(sum(day['revenue'] or 0 for day in daily_data))

        # --- orders_by_status ---
        orders_by_status = dict(
            orders_qs.values('status').annotate(count=Count('id')).values_list('status', 'count')
        )

        return {
            'daily_orders': daily_orders,
            'new_vs_returning': new_vs_returning,
            'device_types': device_types,
            'traffic_sources': traffic_sources,
            'top_peluches': top_peluches,
            'confirmed_revenue': confirmed_revenue,
            'total_orders': sum(day['count'] for day in daily_data),
            'orders_by_status': orders_by_status,
        }

    @staticmethod
    def export_orders_csv(date_from: date, date_to: date) -> bytes:
        start, end = _shop_days(date_from, date_to)
        orders = Order.objects.filter(
            created_at__gte=start,
            created_at__lt=end,
        ).annotate(paid_online=PAID_ONLINE, payment_status=F('payment__status')).prefetch_related(
            Prefetch(
                'items',
                queryset=OrderItem.objects.select_related('peluch', 'size', 'color'),
            ),
        )

        output = io.StringIO()
        writer = csv.writer(output)

        writer.writerow([
            'Número pedido', 'Fecha', 'Cliente', 'Email', 'Ciudad', 'Departamento',
            'Estado', 'Total', 'Pagado en línea', 'Saldo', 'Guía', 'Transportadora',
            'Peluche', 'Tamaño', 'Color', 'Cantidad', 'Precio unitario',
        ])

        for order in orders.iterator(chunk_size=EXPORT_ORDER_CHUNK_SIZE):
            # These are of the whole order: only in its first row, so that adding up a column counts each order once.
            amounts = [
                order.paid_online + order.balance_amount,  # `total_amount` is only the products.
                order.paid_online if _money_came_in(order) else 0,
                order.balance_amount,
            ]
            for position, item in enumerate(order.items.all()):
                row = [
                    order.order_number,
                    timezone.localtime(order.created_at, SHOP_TIME_ZONE).strftime('%Y-%m-%d %H:%M'),
                    order.customer_name,
                    order.customer_email,
                    order.city,
                    order.department,
                    order.get_status_display(),
                    *(amounts if position == 0 else [''] * len(amounts)),
                    order.tracking_number,
                    order.shipping_carrier,
                    item.peluch.title,
                    item.size.label,
                    item.color.name,
                    item.quantity,
                    item.unit_price,
                ]
                writer.writerow([_csv_safe_cell(value) for value in row])

        return output.getvalue().encode('utf-8-sig')
