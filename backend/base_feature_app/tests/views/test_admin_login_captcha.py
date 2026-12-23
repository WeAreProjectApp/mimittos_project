"""The Django admin asks for the store's captcha before it looks at the password."""
from unittest.mock import patch

import pytest
from django.contrib.auth import SESSION_KEY

from base_feature_app.tests.factories import AdminUserFactory

ADMIN_SITES = ['/admin/', '/admin-gallery/']
CAPTCHA_ERROR = 'No pudimos comprobar el captcha. Complétalo e intenta de nuevo.'


@pytest.fixture
def captcha():
    """Accept a single token, as Google does with the one it has just issued."""
    with patch(
        'base_feature_app.forms.admin_login.verify_recaptcha', side_effect=lambda token: token == 'valid-token',
    ):
        yield


@pytest.fixture
def staff(db):
    """Create an administrator with a known password."""
    return AdminUserFactory(email='duena@example.com', password='RightPassword123!')


def _sign_in(client, site, password, token):
    """Send the sign-in form of one of the admin sites."""
    return client.post(f'{site}login/', {
        'username': 'duena@example.com', 'password': password, 'next': site, 'g-recaptcha-response': token,
    })


@pytest.mark.parametrize('site', ADMIN_SITES)
@pytest.mark.parametrize('password', ['RightPassword123!', 'WrongPassword123!'], ids=['right', 'wrong'])
@pytest.mark.parametrize('token', ['', 'expired-token'], ids=['no-token', 'expired-token'])
def test_admin_does_not_check_a_password_without_the_captcha(client, staff, captcha, site, password, token):
    """Without the captcha, a right and a wrong password get the same answer."""
    response = _sign_in(client, site, password, token)

    # Bug it catches: an admin sign-in that answers about the password without asking for the captcha.
    assert response.context['form'].non_field_errors() == [CAPTCHA_ERROR]
    assert SESSION_KEY not in client.session


@pytest.mark.parametrize('site', ADMIN_SITES)
def test_admin_signs_in_with_the_captcha_and_the_password(client, staff, captcha, site):
    """The captcha does not get in the way of the person who completes it."""
    response = _sign_in(client, site, 'RightPassword123!', 'valid-token')

    # Bug it catches: administrators locked out of their own panel.
    assert response.status_code == 302
    assert response.url == site
    assert client.session[SESSION_KEY] == str(staff.pk)


@pytest.mark.parametrize('site', ADMIN_SITES)
def test_admin_rejects_a_wrong_password_after_the_captcha(client, staff, captcha, site):
    """Completing the captcha does not replace the password."""
    response = _sign_in(client, site, 'WrongPassword123!', 'valid-token')

    # Bug it catches: a captcha that lets anyone in.
    assert [error.code for error in response.context['form'].non_field_errors().as_data()] == ['invalid_login']
    assert SESSION_KEY not in client.session


@pytest.mark.parametrize('site', ADMIN_SITES)
def test_admin_signs_in_as_before_where_the_captcha_is_not_configured(client, staff, settings, site):
    """Without the store's keys, as in a test environment, the password is enough."""
    settings.RECAPTCHA_SECRET_KEY = ''

    response = client.post(f'{site}login/', {
        'username': 'duena@example.com', 'password': 'RightPassword123!', 'next': site,
    })

    # Bug it catches: an environment without a captcha where nobody can sign in.
    assert response.status_code == 302
    assert client.session[SESSION_KEY] == str(staff.pk)


@pytest.mark.parametrize('site', ADMIN_SITES)
def test_admin_sign_in_page_carries_the_captcha_of_the_store(client, db, settings, site):
    """The page has the widget that produces the token, with the store's public key."""
    settings.RECAPTCHA_SITE_KEY = 'store-site-key'

    page = client.get(f'{site}login/').content.decode()

    # Bug it catches: a form that demands a captcha nobody can see.
    assert '<div class="g-recaptcha" data-sitekey="store-site-key"></div>' in page
    assert 'https://www.google.com/recaptcha/api.js' in page
