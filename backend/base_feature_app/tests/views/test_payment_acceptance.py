"""GET /api/payment/acceptance/<order>/ — what the payment page needs before it can charge an order."""

from unittest.mock import patch

import pytest
from django.core.cache import cache

from base_feature_app.services.order_access_service import OrderAccessService
from base_feature_app.tests.factories import WompiTransactionFactory

_ASK_WOMPI = 'base_feature_app.views.payment_views.WompiService.get_acceptance_tokens'
_TOKENS = {
    'acceptance_token': 'terms-token',
    'acceptance_permalink': 'https://wompi.example/terms.pdf',
    'personal_auth_token': 'personal-token',
    'personal_auth_permalink': 'https://wompi.example/data.pdf',
}


@pytest.fixture(autouse=True)
def fresh_counters():
    """Start each test without the visits and the notices of the one before."""
    cache.clear()
    yield
    cache.clear()


@pytest.fixture
def order(db):
    """Return an order that is waiting for its payment."""
    return WompiTransactionFactory().order


@pytest.fixture
def buyer(api_client, order):
    """Return the client of whoever holds the access to that order."""
    api_client.credentials(HTTP_X_ORDER_ACCESS=OrderAccessService.grant_access(order)['order_access_token'])
    return api_client


def _url(order):
    return f'/api/payment/acceptance/{order.order_number}/'


@patch(_ASK_WOMPI, return_value=_TOKENS)
def test_the_buyer_of_an_order_gets_both_permissions(mock_ask, buyer, order):
    """Catches: a payment page that opens and cannot charge, or that uses a copy already expired."""
    response = buyer.get(_url(order))

    assert response.status_code == 200
    assert response.json() == _TOKENS
    assert response.headers['Cache-Control'] == 'no-store'


@pytest.mark.parametrize('order_number', [None, 'MMT-DOES-NOT-EXIST'])
@patch(_ASK_WOMPI, return_value=_TOKENS)
def test_a_visitor_without_access_does_not_make_the_shop_call_wompi(mock_ask, api_client, order, order_number):
    """Catches: anyone using the shop to call Wompi, or finding out which orders exist."""
    response = api_client.get(f'/api/payment/acceptance/{order_number or order.order_number}/')

    assert response.status_code == 403
    assert response.json()['code'] == 'order_access_required'
    mock_ask.assert_not_called()


@patch(_ASK_WOMPI, return_value={})
def test_the_buyer_is_told_to_come_back_when_wompi_is_down(mock_ask, buyer, order):
    """Catches: an outage of Wompi that looks like a broken shop."""
    response = buyer.get(_url(order))

    assert response.status_code == 502
    assert response.json() == {
        'detail': 'Wompi no responde en este momento. Intenta de nuevo en unos minutos.',
    }


@patch(_ASK_WOMPI, return_value={})
def test_the_shop_gets_one_email_when_the_payments_may_be_down(mock_ask, buyer, order, mailoutbox, settings):
    """Catches: an outage of the payments that nobody hears about, or one email for each visit."""
    settings.ADMIN_EMAIL = 'shop@example.com'

    buyer.get(_url(order))
    buyer.get(_url(order))

    assert [message.to for message in mailoutbox] == [['shop@example.com']]
    assert mailoutbox[0].subject == 'Puede que nadie esté pudiendo pagar en la tienda'
    assert 'el servidor no consiguió los permisos de Wompi para cobrar' in mailoutbox[0].body


@pytest.mark.parametrize('queue_error', [None, ConnectionError('the queue is down')], ids=['queue-up', 'queue-down'])
@patch('base_feature_project.tasks.send_payments_unavailable_alert')
@patch(_ASK_WOMPI, return_value={})
def test_the_buyer_does_not_wait_for_the_email(mock_ask, mock_alert, buyer, order, mailoutbox, settings, queue_error):
    """Catches: a slow mail server, or a queue that is down, reaching whoever waits for the payment page."""
    settings.ADMIN_EMAIL = 'shop@example.com'
    mock_alert.side_effect = queue_error

    response = buyer.get(_url(order))

    assert response.status_code == 502
    assert response.json()['detail'] == 'Wompi no responde en este momento. Intenta de nuevo en unos minutos.'
    assert mock_alert.call_count == 1
    assert mailoutbox == []


@patch(_ASK_WOMPI, return_value=_TOKENS)
def test_one_visitor_cannot_flood_wompi(mock_ask, buyer, order):
    """Catches: the shop used to flood Wompi, also by whoever writes another address before the real one."""
    answers = [
        buyer.get(_url(order), HTTP_X_FORWARDED_FOR=f'10.0.0.{visit}, 203.0.113.7').status_code
        for visit in range(21)
    ]

    assert answers == [200] * 20 + [429]
    assert mock_ask.call_count == 20
    assert buyer.get(_url(order), HTTP_X_FORWARDED_FOR='203.0.113.8').status_code == 200
