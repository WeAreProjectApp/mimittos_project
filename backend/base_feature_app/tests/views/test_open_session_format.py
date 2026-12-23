"""A session that is already open must survive an upgrade of the library that signs it.

The tokens are written out instead of generated: a library that signed and read them
in a new way would agree with itself while it ended everybody's session. They are
signed with a toy key, so they open nothing outside this test.
"""
import pytest
from django.contrib.auth import get_user_model
from django.urls import reverse
from rest_framework_simplejwt.backends import TokenBackend

from base_feature_app.tests.factories import OrderFactory

TOY_KEY = 'toy-key-that-signs-only-this-test-0123456789'
STORED_PASSWORD = 'stored-password-of-the-test-user'

HS256_HEADER = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9'
HS512_HEADER = 'eyJhbGciOiJIUzUxMiIsInR5cCI6IkpXVCJ9'
UNSIGNED_HEADER = 'eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0'

# Access token of user 4242, valid until 2100, with the fingerprint of STORED_PASSWORD.
OPEN_CLAIMS = (
    'eyJ0b2tlbl90eXBlIjoiYWNjZXNzIiwiZXhwIjo0MTAyNDQ0ODAwLCJpYXQiOjE3NjY0NDgwMDAsImp0aSI6IjVkMWYwYzhl'
    'OWE3YjRjM2Q4ZTJmMWEwYjljOGQ3ZTZmIiwidXNlcl9pZCI6IjQyNDIiLCJoYXNoX3Bhc3N3b3JkIjoiMjdFMTcwM0MwNjNE'
    'QUVBMzQ1RDgzQUQ2MkIxRDc4RUYifQ'
)
# The same token, over since 2023.
EXPIRED_CLAIMS = (
    'eyJ0b2tlbl90eXBlIjoiYWNjZXNzIiwiZXhwIjoxNzAwMDAwMDAwLCJpYXQiOjE2OTk5OTkxMDAsImp0aSI6IjVkMWYwYzhl'
    'OWE3YjRjM2Q4ZTJmMWEwYjljOGQ3ZTZmIiwidXNlcl9pZCI6IjQyNDIiLCJoYXNoX3Bhc3N3b3JkIjoiMjdFMTcwM0MwNjNE'
    'QUVBMzQ1RDgzQUQ2MkIxRDc4RUYifQ'
)

OPEN_SESSION = f'{HS256_HEADER}.{OPEN_CLAIMS}.W99ZB3DtPLZyDwtSGx7-SiAy3NzdtpLDAr6Qll8Y6CM'
EXPIRED_SESSION = f'{HS256_HEADER}.{EXPIRED_CLAIMS}.gDidCRQYo1BaSrgqVgWV76PuE0s418uGctuq2kPA-5U'
SIGNED_WITH_ANOTHER_KEY = f'{HS256_HEADER}.{OPEN_CLAIMS}.GK-9J7yMJ-nEVpU_ZmY75d073znWfMMbh-8nIKs75Q8'
SIGNED_WITH_ANOTHER_ALGORITHM = (
    f'{HS512_HEADER}.{OPEN_CLAIMS}.'
    'NaEpsqxr78P0Tdq68tWvXol1eMly-70WAuHVDD8MgY8iTV8BpZ6YnCDpu1xKs-J4EwgrUs3C2fgLKwe34FpD0Q'
)
UNSIGNED = f'{UNSIGNED_HEADER}.{OPEN_CLAIMS}.'


@pytest.fixture
def order(db, monkeypatch):
    """Create the order that the owner of the written session has to see."""
    monkeypatch.setattr('rest_framework_simplejwt.state.token_backend', TokenBackend('HS256', TOY_KEY))
    user = get_user_model().objects.create(id=4242, email='open-session@example.com', password=STORED_PASSWORD)
    return OrderFactory(customer=user)


def test_open_session_keeps_showing_its_orders(api_client, order):
    """A session signed before the upgrade still belongs to the same person."""
    response = api_client.get(reverse('my-orders'), HTTP_AUTHORIZATION=f'Bearer {OPEN_SESSION}')

    # Bug it catches: an upgrade that signs everybody out.
    assert response.status_code == 200
    assert [item['order_number'] for item in response.json()] == [order.order_number]


@pytest.mark.parametrize('token', [
    pytest.param(EXPIRED_SESSION, id='expired'),
    pytest.param(SIGNED_WITH_ANOTHER_KEY, id='another-key'),
    pytest.param(SIGNED_WITH_ANOTHER_ALGORITHM, id='another-algorithm'),
    pytest.param(UNSIGNED, id='unsigned'),
])
def test_session_the_site_did_not_sign_shows_nothing(api_client, order, token):
    """A session that is over, or that carries any other signature, is refused."""
    response = api_client.get(reverse('my-orders'), HTTP_AUTHORIZATION=f'Bearer {token}')

    # Bug it catches: an upgrade that opens an account with a session nobody at the store signed.
    assert response.status_code == 401
    assert order.order_number not in response.content.decode()
