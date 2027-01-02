"""Write-permission coverage for the user administration endpoints."""

import pytest
from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.urls import reverse

from base_feature_app.models import User
from base_feature_app.tests.factories import AdminUserFactory, UserFactory


def _access(user):
    """What decides who enters, read again from the database: it also fails if the account is gone."""
    user.refresh_from_db()
    return user.role, user.is_staff, user.is_active


@pytest.fixture
def team_member(db):
    """Somebody of the shop who uses the panel and is not the main account."""
    return UserFactory(email='team@example.com', role=User.Role.ADMIN, is_staff=True)


@pytest.fixture
def main_account(db):
    """The account that gives access to the others."""
    return AdminUserFactory(email='main@example.com', role=User.Role.ADMIN)


@pytest.mark.django_db
@pytest.mark.parametrize(('method', 'payload'), [
    ('patch', {'role': 'admin', 'is_staff': True}),
    ('patch', {'is_active': False}),
    ('put', {'email': 'renamed@example.com', 'role': 'admin', 'is_staff': True}),
    ('delete', None),
])
def test_team_member_cannot_change_an_account(api_client, team_member, method, payload):
    """Falla si alguien del equipo que no es la cuenta principal cambia o borra otra cuenta."""
    target = UserFactory(email='target@example.com')
    before = _access(target)
    api_client.force_authenticate(user=team_member)

    response = getattr(api_client, method)(
        reverse('user-detail', kwargs={'user_id': target.id}), payload, format='json',
    )

    assert response.status_code == 403
    assert response.json() == {'detail': 'Only the main account can change who has access.'}
    assert _access(target) == before
    assert target.email == 'target@example.com'


@pytest.mark.django_db
def test_team_member_cannot_create_an_account(api_client, team_member):
    """Falla si alguien del equipo que no es la cuenta principal crea otra cuenta."""
    api_client.force_authenticate(user=team_member)

    response = api_client.post(
        reverse('user-list'), {'email': 'created@example.com', 'password': 'pass1234'}, format='json',
    )

    assert response.status_code == 403
    assert response.json() == {'detail': 'Only the main account can change who has access.'}
    assert not User.objects.filter(email='created@example.com').exists()


@pytest.mark.django_db
def test_main_account_gives_access_and_deactivates(api_client, main_account):
    """Falla si la cuenta principal deja de poder dar acceso o desactivar una cuenta."""
    target = UserFactory(email='target@example.com')
    url = reverse('user-detail', kwargs={'user_id': target.id})
    api_client.force_authenticate(user=main_account)

    given = api_client.patch(url, {'role': 'admin', 'is_staff': True}, format='json')
    assert given.status_code == 200
    assert given.json()['is_superuser'] is False
    assert _access(target) == ('admin', True, True)

    deactivated = api_client.patch(url, {'is_active': False}, format='json')
    assert deactivated.status_code == 200
    assert _access(target) == ('admin', True, False)


@pytest.mark.django_db
@pytest.mark.parametrize(('method', 'payload'), [
    ('patch', {'role': 'customer', 'is_staff': False}),
    ('patch', {'is_active': False}),
    ('delete', None),
])
def test_main_account_keeps_its_own_access(api_client, main_account, method, payload):
    """Falla si la cuenta principal puede dejarse afuera: después nadie más podría dar acceso."""
    api_client.force_authenticate(user=main_account)

    response = getattr(api_client, method)(
        reverse('user-detail', kwargs={'user_id': main_account.id}), payload, format='json',
    )

    assert response.status_code == 400
    assert response.json() == {'detail': 'The main account cannot remove its own access.'}
    assert _access(main_account) == ('admin', True, True)


@pytest.mark.django_db
def test_main_account_edits_its_own_name(api_client, main_account):
    """Falla si cuidar el acceso de la cuenta principal también le impide cambiar sus otros datos."""
    api_client.force_authenticate(user=main_account)

    response = api_client.patch(
        reverse('user-detail', kwargs={'user_id': main_account.id}), {'first_name': 'Otro nombre'}, format='json',
    )

    assert response.status_code == 200
    main_account.refresh_from_db()
    assert main_account.first_name == 'Otro nombre'


@pytest.mark.django_db
def test_customer_write_returns_admin_error_without_select(api_client):
    """Falla si la respuesta a un cliente depende de que la cuenta que nombra exista."""
    api_client.force_authenticate(user=UserFactory(email='customer-write@example.com'))

    with CaptureQueriesContext(connection) as queries:
        response = api_client.patch(
            reverse('user-detail', kwargs={'user_id': 999_999}), {'is_active': False}, format='json',
        )

    assert response.status_code == 403
    assert response.json() == {'detail': 'Admin access required.'}
    assert not [query for query in queries.captured_queries if query['sql'].lstrip().upper().startswith('SELECT')]
