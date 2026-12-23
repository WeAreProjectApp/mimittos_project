"""Requests that the API framework has to refuse before a view uses them."""
import pytest

from base_feature_app.models import Order


@pytest.mark.django_db
def test_order_request_in_a_non_text_charset_is_refused(api_client):
    """A body declared in something that is not a text charset gets a clear refusal."""
    response = api_client.generic(
        'POST', '/api/orders/', data='{"customer_name": "Ana"}', content_type='application/json; charset=rot13',
    )

    # Bug it catches: a framework release that ends in a server error instead of refusing the request.
    assert response.status_code == 400
    assert response.data['detail'].code == 'parse_error'
    assert Order.objects.count() == 0
