"""Behavioral tests for analytics service results and query budgets."""

import csv
from datetime import date, datetime
from io import StringIO

import pytest
from django.contrib.auth import get_user_model
from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from django_attachments.models import Library
from freezegun import freeze_time

from base_feature_app.models import (
    Category,
    GlobalColor,
    GlobalSize,
    Order,
    OrderItem,
    OrderStatusHistory,
    PageView,
    Peluch,
    PeluchSizePrice,
)
from base_feature_app.services.analytics_service import AnalyticsService
from base_feature_app.services.order_service import OrderService

MAX_KPI_QUERIES = 1
MAX_DASHBOARD_QUERIES = 6

# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------

@pytest.fixture
def category(db):
    """Provide a category for analytics catalogue fixtures."""
    return Category.objects.create(name='Analytics Cat', slug='analytics-cat', is_active=True)


@pytest.fixture
def color(db):
    """Provide a color for analytics catalogue fixtures."""
    return GlobalColor.objects.create(name='Blanco', slug='blanco-analytics', hex_code='#FFFFFF')


@pytest.fixture
def size(db):
    """Provide a size for analytics catalogue fixtures."""
    return GlobalSize.objects.create(label='Analítico', slug='analitico', cm='25cm')


@pytest.fixture
def peluch(db, category, color):
    """Provide a peluch with an image gallery for analytics fixtures."""
    library = Library.objects.create(title='Analytics Gallery')
    p = Peluch.objects.create(
        title='Peluche Analytics',
        slug='peluche-analytics',
        category=category,
        lead_description='Test',
        gallery=library,
    )
    p.available_colors.add(color)
    return p


@pytest.fixture
def peluch_with_price(peluch, size):
    """Provide a sellable peluch for analytics order items."""
    PeluchSizePrice.objects.create(peluch=peluch, size=size, price=60000)
    return peluch


def _make_order(status=Order.Status.PENDING_PAYMENT, deposit=0, user=None, **kwargs):
    defaults = {
        'customer': user,
        'customer_email': 'analytics@example.com',
        'customer_name': 'Test Client',
        'address': 'Calle A',
        'city': 'Cali',
        'department': 'Valle',
        'total_amount': 60000,
        'deposit_amount': deposit,
        'balance_amount': 60000 - deposit,
        'status': status,
    }
    defaults.update(kwargs)
    order = Order.objects.create(**defaults)
    if order.status != Order.Status.PENDING_PAYMENT:
        # The trace that the shop leaves when an order becomes a paid one. The panel reads there when the money came in.
        OrderStatusHistory.objects.create(
            order=order,
            previous_status=Order.Status.PENDING_PAYMENT,
            new_status=Order.Status.PAYMENT_CONFIRMED,
        )
    return order


def _make_pending_orders(count):
    return Order.objects.bulk_create(
        [
            Order(
                order_number=f'MMT-KPI-{index}',
                customer_email=f'kpi-{index}@example.com',
                customer_name=f'KPI Client {index}',
                address='Calle A',
                city='Cali',
                department='Valle',
                total_amount=60000,
                deposit_amount=0,
                balance_amount=60000,
            )
            for index in range(count)
        ]
    )


def _get_kpis_with_query_count(for_date):
    with CaptureQueriesContext(connection) as captured:
        result = AnalyticsService.get_kpis(for_date=for_date)
    return result, len(captured)


def _create_orders(count, **kwargs):
    """Create dashboard orders before measuring the service query budget."""
    # The model draws 4 characters at random, and 50 orders of one day do repeat a number now and then.
    first = Order.objects.count()
    for index in range(first, first + count):
        _make_order(order_number=f'MMT-TEST-{index}', **kwargs)


# ---------------------------------------------------------------------------
# get_kpis
# ---------------------------------------------------------------------------

@pytest.mark.django_db
def test_get_kpis_returns_zero_for_empty_db():
    """Falla si un catálogo vacío devuelve valores no nulos o no cero."""
    today = date(2026, 4, 22)
    result = AnalyticsService.get_kpis(for_date=today)
    assert result['new_orders'] == 0
    assert result['confirmed_deposits'] == 0
    assert result['in_production'] == 0
    assert result['pending_dispatch'] == 0


@pytest.mark.django_db
@freeze_time('2026-04-22 12:00:00')
def test_get_kpis_counts_new_orders_for_given_date():
    """Falla si los pedidos creados en la fecha dejan de contarse."""
    _make_order()
    result = AnalyticsService.get_kpis(for_date=date(2026, 4, 22))
    assert result['new_orders'] == 1


@pytest.mark.django_db
@freeze_time('2026-04-22 12:00:00')
@pytest.mark.parametrize(
    'eligible_status',
    [
        Order.Status.PAYMENT_CONFIRMED,
        Order.Status.IN_PRODUCTION,
        Order.Status.SHIPPED,
        Order.Status.DELIVERED,
    ],
)
def test_get_kpis_sums_deposits_for_each_eligible_status(eligible_status):
    """Falla si un estado elegible deja de aportar su anticipo al KPI diario."""
    _make_order(status=eligible_status, deposit=30000)
    result = AnalyticsService.get_kpis(for_date=date(2026, 4, 22))
    assert result['confirmed_deposits'] == 30000


@pytest.mark.django_db
@freeze_time('2026-04-22 12:00:00')
@pytest.mark.parametrize(('amounts', 'income'), [
    pytest.param({'payment_mode': Order.PaymentMode.FULL, 'amount_paid_now': 55000}, 55000, id='full-payment'),
    pytest.param({'payment_mode': Order.PaymentMode.DEPOSIT, 'amount_paid_now': 30000}, 30000, id='deposit'),
    pytest.param({'amount_paid_now': 0}, 30000, id='order-older-than-the-paid-amount'),
])
def test_panel_income_is_what_the_customer_paid_online(amounts, income):
    """An order paid in full counts whole, and an old one never counts as zero."""
    _make_order(status=Order.Status.PAYMENT_CONFIRMED, deposit=30000, **amounts)

    kpis = AnalyticsService.get_kpis(for_date=date(2026, 4, 22))
    dashboard = AnalyticsService.get_dashboard_data(date(2026, 4, 1), date(2026, 4, 30))

    # Bug it catches: a panel that shows less money than what came in.
    assert kpis['confirmed_deposits'] == income
    assert dashboard['confirmed_revenue'] == income
    assert dashboard['daily_orders'] == [{'date': '22/04', 'orders': 1, 'revenue': income}]


@pytest.mark.django_db
@freeze_time('2026-04-22 12:00:00')
def test_panel_income_adds_every_way_of_paying():
    """A full payment, a deposit and an old order on the same day add what came in with each one."""
    paid = {'status': Order.Status.PAYMENT_CONFIRMED, 'deposit': 30000}
    _make_order(**paid, payment_mode=Order.PaymentMode.FULL, amount_paid_now=55000)
    _make_order(**paid, amount_paid_now=30000)
    _make_order(**paid, amount_paid_now=0)

    kpis = AnalyticsService.get_kpis(for_date=date(2026, 4, 22))
    dashboard = AnalyticsService.get_dashboard_data(date(2026, 4, 1), date(2026, 4, 30))

    # Bug it catches: a sum that applies the rule of one order to the whole day.
    assert kpis['confirmed_deposits'] == 115000
    assert dashboard['confirmed_revenue'] == 115000
    assert dashboard['daily_orders'] == [{'date': '22/04', 'orders': 3, 'revenue': 115000}]


@pytest.mark.django_db
@freeze_time('2026-04-22 12:00:00')
def test_get_kpis_counts_in_production_orders():
    """Falla si los pedidos en producción dejan de contarse globalmente."""
    _make_order(status=Order.Status.IN_PRODUCTION, deposit=20000)
    result = AnalyticsService.get_kpis(for_date=date(2026, 4, 22))
    assert result['in_production'] == 1


@pytest.mark.django_db
@freeze_time('2026-04-22 12:00:00')
def test_get_kpis_counts_pending_dispatch():
    """Falla si los pagos confirmados dejan de contarse para despacho."""
    _make_order(status=Order.Status.PAYMENT_CONFIRMED, deposit=15000)
    result = AnalyticsService.get_kpis(for_date=date(2026, 4, 22))
    assert result['pending_dispatch'] == 1


@pytest.mark.django_db
@freeze_time('2026-04-22 10:00:00')
def test_get_kpis_defaults_to_today_when_no_date_given():
    """Falla si el KPI sin fecha no usa el día actual del negocio."""
    _make_order()
    result = AnalyticsService.get_kpis()
    assert result['new_orders'] == 1


@pytest.mark.django_db
def test_today_goes_on_until_midnight_in_bogota():
    """Falla si a las 7 de la noche el panel vuelve a cero con lo vendido esa tarde."""
    with freeze_time('2026-04-22 20:00:00'):  # 3 p. m. in Bogota
        _make_order(status=Order.Status.PAYMENT_CONFIRMED, deposit=30000)

    with freeze_time('2026-04-23 01:30:00'):  # 8:30 p. m. of the same day
        result = AnalyticsService.get_kpis()

    assert result['new_orders'] == 1
    assert result['confirmed_deposits'] == 30000


@pytest.mark.django_db
@pytest.mark.parametrize(('moment', 'counted'), [
    pytest.param('2026-04-22 04:59:59', 0, id='last-second-of-the-day-before'),
    pytest.param('2026-04-22 05:00:00', 1, id='first-second-of-the-day'),
    pytest.param('2026-04-23 04:59:59', 1, id='last-second-of-the-day'),
    pytest.param('2026-04-23 05:00:00', 0, id='first-second-of-the-day-after'),
])
def test_a_day_of_the_panel_is_a_day_in_bogota(moment, counted):
    """Falla si un día del panel no va de medianoche a medianoche de Bogotá."""
    with freeze_time(moment):
        _make_order(status=Order.Status.PAYMENT_CONFIRMED, deposit=30000)

    result = AnalyticsService.get_kpis(for_date=date(2026, 4, 22))

    assert result['new_orders'] == counted
    assert result['confirmed_deposits'] == 30000 * counted


@pytest.mark.django_db
@pytest.mark.parametrize('later_statuses', [
    pytest.param([Order.Status.IN_PRODUCTION], id='the-order-moves-on'),
    pytest.param([Order.Status.IN_PRODUCTION, Order.Status.PAYMENT_CONFIRMED], id='the-order-goes-back'),
])
def test_a_payment_counts_only_on_the_day_it_came_in(later_statuses):
    """Falla si cambiarle el estado a un pedido suma otra vez un pago de otro día."""
    with freeze_time('2026-04-20 15:00:00'):
        order = _make_order(deposit=30000)
        OrderService.update_status(order, Order.Status.PAYMENT_CONFIRMED)
    with freeze_time('2026-04-22 15:00:00'):
        for status in later_statuses:
            OrderService.update_status(order, status)

    income = {day: AnalyticsService.get_kpis(for_date=date(2026, 4, day))['confirmed_deposits'] for day in (20, 22)}

    assert income == {20: 30000, 22: 0}


@pytest.mark.django_db
def test_an_order_taken_straight_to_production_counts_that_day():
    """Falla si deja de sumar un pedido que el equipo pasa a producción sin confirmar antes el pago."""
    with freeze_time('2026-04-22 15:00:00'):
        OrderService.update_status(_make_order(deposit=30000), Order.Status.IN_PRODUCTION)

    result = AnalyticsService.get_kpis(for_date=date(2026, 4, 22))

    assert result['confirmed_deposits'] == 30000


@pytest.mark.django_db
def test_get_kpis_keeps_each_metric_filter_independent():
    """Falla si los KPIs mezclan la fecha o los estados de métricas distintas."""
    requested_date = date(2026, 4, 22)
    current_timezone = timezone.get_current_timezone()
    previous_day = datetime(2026, 4, 21, 12, 0, tzinfo=current_timezone)
    requested_day = datetime(2026, 4, 22, 12, 0, tzinfo=current_timezone)
    following_day = datetime(2026, 4, 23, 12, 0, tzinfo=current_timezone)

    new_order = _make_order(status=Order.Status.PENDING_PAYMENT, deposit=10)
    confirmed_order = _make_order(status=Order.Status.PAYMENT_CONFIRMED, deposit=110)
    production_order = _make_order(status=Order.Status.IN_PRODUCTION, deposit=120)
    shipped_order = _make_order(status=Order.Status.SHIPPED, deposit=130)
    pending_order = _make_order(status=Order.Status.PENDING_PAYMENT, deposit=140)
    delivered_order = _make_order(status=Order.Status.DELIVERED, deposit=150)

    # When each one was created, paid (the two that are pending were not) and touched for the last time.
    for order, created_at, paid_at, updated_at in (
        (new_order, requested_day, None, previous_day),
        (confirmed_order, previous_day, requested_day, following_day),
        (production_order, previous_day, requested_day, following_day),
        (shipped_order, following_day, requested_day, following_day),
        (pending_order, previous_day, None, requested_day),
        (delivered_order, previous_day, following_day, requested_day),
    ):
        Order.objects.filter(pk=order.pk).update(created_at=created_at, updated_at=updated_at)
        if paid_at:
            order.status_history.update(changed_at=paid_at)

    result = AnalyticsService.get_kpis(for_date=requested_date)

    assert result == {
        'new_orders': 1,
        'confirmed_deposits': 360,
        'in_production': 1,
        'pending_dispatch': 1,
    }


@pytest.mark.django_db
@freeze_time('2026-04-22 12:00:00')
def test_get_kpis_query_budget_stays_constant_for_fifty_orders():
    """Falla si calcular KPIs vuelve a emitir consultas por métrica o por pedido."""
    requested_date = date(2026, 4, 22)
    _make_order()

    single_result, single_query_count = _get_kpis_with_query_count(requested_date)

    _make_pending_orders(49)
    fifty_result, fifty_query_count = _get_kpis_with_query_count(requested_date)

    assert single_result['new_orders'] == 1
    assert fifty_result['new_orders'] == 50
    assert single_query_count == fifty_query_count
    assert fifty_query_count <= MAX_KPI_QUERIES


@pytest.mark.django_db
@pytest.mark.parametrize(
    ('status', 'metric'),
    [
        (Order.Status.IN_PRODUCTION, 'in_production'),
        (Order.Status.PAYMENT_CONFIRMED, 'pending_dispatch'),
    ],
)
def test_get_kpis_counts_global_statuses_outside_requested_date(status, metric):
    """Falla si las métricas globales pasan a filtrarse por la fecha solicitada."""
    requested_date = date(2026, 4, 22)
    outside_requested_date = datetime(
        2026,
        4,
        21,
        12,
        0,
        tzinfo=timezone.get_current_timezone(),
    )
    order = _make_order(status=status)
    Order.objects.filter(pk=order.pk).update(
        created_at=outside_requested_date,
        updated_at=outside_requested_date,
    )

    result = AnalyticsService.get_kpis(for_date=requested_date)

    assert result[metric] == 1


# ---------------------------------------------------------------------------
# get_dashboard_data
# ---------------------------------------------------------------------------

@pytest.mark.django_db
def test_get_dashboard_data_returns_expected_keys():
    """Falla si el dashboard deja de exponer una sección pública esperada."""
    result = AnalyticsService.get_dashboard_data(date(2026, 4, 1), date(2026, 4, 22))
    assert set(result.keys()) == {
        'daily_orders', 'new_vs_returning', 'device_types',
        'traffic_sources', 'top_peluches', 'confirmed_revenue',
        'total_orders', 'orders_by_status',
    }


@pytest.mark.django_db
@freeze_time('2026-04-15 09:00:00')
def test_get_dashboard_data_total_orders_within_range():
    """Falla si el total de pedidos omite pedidos dentro del rango."""
    _make_order()
    _make_order()
    result = AnalyticsService.get_dashboard_data(date(2026, 4, 1), date(2026, 4, 30))
    assert result['total_orders'] == 2


@pytest.mark.django_db
@freeze_time('2026-04-15 09:00:00')
def test_get_dashboard_data_device_types_count():
    """Falla si el dashboard deja de agrupar visitas por dispositivo."""
    PageView.objects.create(
        url_path='/catalog/', session_id='s1', device_type=PageView.DeviceType.MOBILE,
    )
    PageView.objects.create(
        url_path='/catalog/', session_id='s2', device_type=PageView.DeviceType.DESKTOP,
    )
    result = AnalyticsService.get_dashboard_data(date(2026, 4, 1), date(2026, 4, 30))
    assert result['device_types']['mobile'] == 1
    assert result['device_types']['desktop'] == 1


@pytest.mark.django_db
@freeze_time('2026-04-15 09:00:00')
def test_get_dashboard_data_top_peluches_ranking(peluch_with_price, size, color):
    """Falla si un peluch vendido deja de aparecer entre los más vendidos."""
    order = _make_order(status=Order.Status.DELIVERED, deposit=60000)
    OrderItem.objects.create(
        order=order, peluch=peluch_with_price, size=size, color=color,
        quantity=3, unit_price=60000,
    )
    result = AnalyticsService.get_dashboard_data(date(2026, 4, 1), date(2026, 4, 30))
    assert len(result['top_peluches']) >= 1
    assert result['top_peluches'][0]['slug'] == peluch_with_price.slug


@pytest.mark.django_db
@freeze_time('2026-04-15 09:00:00')
def test_get_dashboard_data_new_vs_returning_counts_guest_as_new():
    """Falla si un pedido invitado deja de contarse como cliente nuevo."""
    _make_order()  # no customer → guest
    result = AnalyticsService.get_dashboard_data(date(2026, 4, 1), date(2026, 4, 30))
    assert result['new_vs_returning']['new'] >= 1


@pytest.mark.django_db
def test_dashboard_calculates_customer_segments():
    """Fails if dashboard counts repeat customers as orders or merges guest orders."""
    user_model = get_user_model()
    returning_customer = user_model.objects.create_user(
        email='returning@example.com', password='pass',
    )
    new_customer = user_model.objects.create_user(email='new@example.com', password='pass')
    with freeze_time('2026-04-01 09:00:00'):
        _make_order(user=returning_customer)
    with freeze_time('2026-04-15 09:00:00'):
        _create_orders(2, user=returning_customer)
        _create_orders(2, user=new_customer)
        _create_orders(2)

    result = AnalyticsService.get_dashboard_data(date(2026, 4, 2), date(2026, 4, 30))

    assert result['new_vs_returning'] == {'new': 3, 'returning': 1}


@pytest.mark.django_db
def test_dashboard_returns_zeros_for_empty_range():
    """Fails if an empty dashboard range returns residual or non-zero aggregates."""
    result = AnalyticsService.get_dashboard_data(date(2026, 4, 1), date(2026, 4, 30))

    assert result['daily_orders'] == []
    assert result['total_orders'] == 0
    assert result['confirmed_revenue'] == 0
    assert result['new_vs_returning'] == {'new': 0, 'returning': 0}


@pytest.mark.django_db
def test_dashboard_returns_confirmed_revenue_by_status():
    """Fails if inclusive dates or confirmed revenue status aggregation changes."""
    with freeze_time('2026-04-01 09:00:00'):
        _make_order(status=Order.Status.PAYMENT_CONFIRMED, deposit=10000)
    with freeze_time('2026-04-30 09:00:00'):
        _make_order(status=Order.Status.DELIVERED, deposit=20000)
        _make_order(status=Order.Status.PENDING_PAYMENT, deposit=999)

    result = AnalyticsService.get_dashboard_data(date(2026, 4, 1), date(2026, 4, 30))

    assert result['confirmed_revenue'] == 30000
    assert type(result['confirmed_revenue']) is int
    assert result['total_orders'] == 3
    assert result['orders_by_status'] == {
        Order.Status.PAYMENT_CONFIRMED: 1,
        Order.Status.DELIVERED: 1,
        Order.Status.PENDING_PAYMENT: 1,
    }


@pytest.mark.django_db
@pytest.mark.parametrize(('moment', 'orders'), [
    pytest.param('2026-04-22 04:59:59', 0, id='last-second-of-the-day-before'),
    pytest.param('2026-04-22 05:00:00', 1, id='first-second-of-the-day'),
    pytest.param('2026-04-23 04:59:59', 1, id='last-second-of-the-day'),
    pytest.param('2026-04-23 05:00:00', 0, id='first-second-of-the-day-after'),
])
def test_a_day_of_the_chart_is_a_day_in_bogota(moment, orders):
    """Falla si el gráfico pone lo de la noche en el día siguiente, cuando la tarjeta de arriba lo suma en hoy."""
    with freeze_time(moment):
        _make_order(status=Order.Status.PAYMENT_CONFIRMED, deposit=30000)

    result = AnalyticsService.get_dashboard_data(date(2026, 4, 22), date(2026, 4, 22))

    assert [day['date'] for day in result['daily_orders']] == ['22/04'] * orders
    assert result['total_orders'] == orders
    assert result['confirmed_revenue'] == 30000 * orders


@pytest.mark.django_db
def test_the_rest_of_the_period_counts_the_same_days_as_the_chart(peluch_with_price, size, color):
    """Falla si las visitas, lo más vendido o quién ya había comprado se cuentan con otro día que el gráfico."""
    customer = get_user_model().objects.create_user(email='night@example.com', password='pass')
    with freeze_time('2026-04-22 01:30:00'):  # 8:30 p. m. of the 21st in Bogota
        _make_order(user=customer)
    with freeze_time('2026-04-23 01:30:00'):  # 8:30 p. m. of the 22nd
        order = _make_order(user=customer)
        OrderItem.objects.create(
            order=order, peluch=peluch_with_price, size=size, color=color, quantity=3, unit_price=60000,
        )
        PageView.objects.create(url_path='/catalog/', session_id='night', device_type=PageView.DeviceType.MOBILE)

    result = AnalyticsService.get_dashboard_data(date(2026, 4, 22), date(2026, 4, 22))

    assert result['new_vs_returning'] == {'new': 0, 'returning': 1}
    assert [peluch['total_sold'] for peluch in result['top_peluches']] == [3]
    assert result['device_types']['mobile'] == 1
    assert sum(result['traffic_sources'].values()) == 1


@pytest.mark.django_db
@freeze_time('2026-04-15 09:00:00')
def test_dashboard_query_budget_is_constant():
    """Fails if dashboard restores per-order work or loses its material result."""
    _create_orders(1)

    with CaptureQueriesContext(connection) as one_order_queries:
        one_order_result = AnalyticsService.get_dashboard_data(date(2026, 4, 1), date(2026, 4, 30))

    _create_orders(49)
    with CaptureQueriesContext(connection) as fifty_order_queries:
        fifty_order_result = AnalyticsService.get_dashboard_data(date(2026, 4, 1), date(2026, 4, 30))

    assert one_order_result['total_orders'] == 1
    assert fifty_order_result['total_orders'] == 50
    assert len(one_order_queries) == len(fifty_order_queries)
    assert len(fifty_order_queries) <= MAX_DASHBOARD_QUERIES


# ---------------------------------------------------------------------------
# export_orders_csv
# ---------------------------------------------------------------------------

@pytest.mark.django_db
@freeze_time('2026-04-15 09:00:00')
def test_export_orders_csv_returns_bytes_with_utf8_bom():
    """Falla si la exportación deja de ser bytes UTF-8 con BOM."""
    result = AnalyticsService.export_orders_csv(date(2026, 4, 1), date(2026, 4, 30))
    assert isinstance(result, bytes)
    assert result[:3] == b'\xef\xbb\xbf'  # UTF-8 BOM


@pytest.mark.django_db
@freeze_time('2026-04-15 09:00:00')
def test_export_orders_csv_includes_header_row():
    """Falla si la exportación deja de incluir su encabezado de columnas."""
    result = AnalyticsService.export_orders_csv(date(2026, 4, 1), date(2026, 4, 30))
    text = result.decode('utf-8-sig')
    assert 'Número pedido' in text


@pytest.mark.django_db
@freeze_time('2026-04-15 09:00:00')
def test_export_orders_csv_includes_order_data(peluch_with_price, size, color):
    """Falla si la exportación omite datos del pedido o de su peluch."""
    order = _make_order()
    OrderItem.objects.create(
        order=order, peluch=peluch_with_price, size=size, color=color,
        quantity=1, unit_price=60000,
    )
    result = AnalyticsService.export_orders_csv(date(2026, 4, 1), date(2026, 4, 30))
    text = result.decode('utf-8-sig')
    assert order.order_number in text
    assert peluch_with_price.title in text


@pytest.mark.django_db
def test_export_orders_csv_has_the_night_of_the_shop_at_its_hour(peluch_with_price, size, color):
    """Falla si el archivo deja afuera un pedido de la noche, o lo escribe con la fecha del día siguiente."""
    with freeze_time('2026-04-23 01:30:00'):  # 8:30 p. m. of the 22nd in Bogota
        order = _make_order()
        OrderItem.objects.create(
            order=order, peluch=peluch_with_price, size=size, color=color, quantity=1, unit_price=60000,
        )

    text = AnalyticsService.export_orders_csv(date(2026, 4, 22), date(2026, 4, 22)).decode('utf-8-sig')

    rows = csv.DictReader(StringIO(text))
    assert [(row['Número pedido'], row['Fecha']) for row in rows] == [(order.order_number, '2026-04-22 20:30')]
