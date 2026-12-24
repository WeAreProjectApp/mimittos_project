"""The two permissions Wompi asks for before every charge: where they come from, and what happens when they do not come."""

import json
import logging
from unittest.mock import call, patch

import pytest
import requests
from django.core.cache import cache
from freezegun import freeze_time

from base_feature_app.services.wompi_service import WompiService

_SERVICE_LOGGER = 'base_feature_app.services.wompi_service'
_GET = 'base_feature_app.services.wompi_service.requests.get'

_CURRENT_REQUEST = call(
    'https://sandbox.wompi.co/v1/merchants/info', headers={'x-merchant-public-key': 'pub_test_shop'}, timeout=3,
)
_PREVIOUS_REQUEST = call('https://sandbox.wompi.co/v1/merchants/pub_test_shop', headers={}, timeout=3)

_TERMS = {'acceptance_token': 'terms-token', 'permalink': 'https://wompi.example/terms.pdf', 'type': 'END_USER_POLICY'}
_PERSONAL_DATA = {'acceptance_token': 'personal-token', 'permalink': 'https://wompi.example/data.pdf'}
_BOTH = {'data': {'presigned_acceptance': _TERMS, 'presigned_personal_data_auth': _PERSONAL_DATA}}
_TOKENS = {
    'acceptance_token': 'terms-token',
    'acceptance_permalink': 'https://wompi.example/terms.pdf',
    'personal_auth_token': 'personal-token',
    'personal_auth_permalink': 'https://wompi.example/data.pdf',
}


def _answer(body, status_code=200):
    """Build a real response, so the service reads it the way it reads the network."""
    response = requests.Response()
    response.status_code = status_code
    response._content = body if isinstance(body, bytes) else json.dumps(body).encode()
    return response


_WRONG_ANSWERS = [
    pytest.param(requests.Timeout('too slow'), id='no-answer'),
    pytest.param(_answer({'message': 'Not Found'}, 404), id='address-closed'),
    pytest.param(_answer(b'<html>502 Bad Gateway</html>', 502), id='wompi-down'),
    pytest.param(_answer(b'<html>Maintenance</html>'), id='a-page-instead-of-data'),
    pytest.param(_answer(['unexpected']), id='another-shape'),
    pytest.param(_answer({'data': None}), id='no-data'),
    pytest.param(_answer({'data': {'presigned_acceptance': _TERMS}}), id='without-the-personal-data-one'),
    pytest.param(
        _answer({'data': {'presigned_acceptance': {'acceptance_token': ''}, 'presigned_personal_data_auth': _PERSONAL_DATA}}),
        id='empty-terms-token',
    ),
]


@pytest.fixture(autouse=True)
def wompi_settings(settings):
    """Point the service to the sandbox with keys that exist nowhere, and forget the failures of the test before."""
    settings.WOMPI_API_URL = 'https://sandbox.wompi.co/v1'
    settings.WOMPI_PUBLIC_KEY = 'pub_test_shop'
    settings.WOMPI_PRIVATE_KEY = 'prv_test_shop'
    cache.clear()
    yield
    cache.clear()


@patch(_GET)
def test_the_current_address_is_the_only_one_asked_when_it_answers(mock_get):
    """Catches: depending on the address that Wompi is closing, or sending it the private key."""
    mock_get.return_value = _answer(_BOTH)

    assert WompiService.get_acceptance_tokens() == _TOKENS

    assert mock_get.call_args_list == [_CURRENT_REQUEST]


@patch(_GET)
def test_a_permission_without_its_link_still_lets_the_shop_charge(mock_get):
    """Catches: a sale stopped because Wompi sent the two permissions without the address of their texts."""
    mock_get.return_value = _answer({'data': {
        'presigned_acceptance': {'acceptance_token': 'terms-token'},
        'presigned_personal_data_auth': {'acceptance_token': 'personal-token'},
    }})

    assert WompiService.get_acceptance_tokens() == {
        **_TOKENS, 'acceptance_permalink': '', 'personal_auth_permalink': '',
    }


@pytest.mark.parametrize('wrong_answer', _WRONG_ANSWERS)
@patch(_GET)
def test_the_previous_address_is_asked_when_the_current_one_fails(mock_get, caplog, wrong_answer):
    """Catches: a sale lost, or half a permission used, because the current address answered something else."""
    caplog.set_level(logging.WARNING, logger=_SERVICE_LOGGER)
    mock_get.side_effect = [wrong_answer, _answer(_BOTH)]

    assert WompiService.get_acceptance_tokens() == _TOKENS

    assert mock_get.call_args_list == [_CURRENT_REQUEST, _PREVIOUS_REQUEST]
    assert 'WOMPI_MERCHANT_INFO_FALLBACK' in caplog.text


@pytest.mark.parametrize('wrong_answer', _WRONG_ANSWERS)
@patch(_GET)
def test_nothing_is_returned_when_both_addresses_fail(mock_get, caplog, wrong_answer):
    """Catches: an outage of the payments that leaves no error, or that writes the key in the log."""
    caplog.set_level(logging.WARNING, logger=_SERVICE_LOGGER)
    mock_get.side_effect = [wrong_answer, wrong_answer]

    assert WompiService.get_acceptance_tokens() == {}

    assert [record.levelname for record in caplog.records][-1] == 'ERROR'
    assert 'WOMPI_MERCHANT_INFO_FAILED' in caplog.records[-1].getMessage()
    assert 'WOMPI_PUBLIC_KEY_REFUSED' not in caplog.text
    assert 'pub_test_shop' not in caplog.text


@patch(_GET)
def test_an_address_that_does_not_answer_is_left_alone_for_half_a_minute(mock_get, caplog):
    """Catches: a Wompi that hangs holding a process of the shop on every visit, or never being asked again."""
    caplog.set_level(logging.WARNING, logger=_SERVICE_LOGGER)
    mock_get.side_effect = requests.Timeout('too slow')

    with freeze_time('2026-12-23 15:00:00') as clock:
        assert [WompiService.get_acceptance_tokens() for _visit in range(3)] == [{}, {}, {}]
        assert mock_get.call_args_list == [_CURRENT_REQUEST, _PREVIOUS_REQUEST]
        assert 'address=current error_type=Timeout' in caplog.text
        assert 'address=previous error_type=Timeout' in caplog.text

        clock.tick(31)
        mock_get.side_effect = [_answer(_BOTH)]
        assert WompiService.get_acceptance_tokens() == _TOKENS


@patch(_GET)
def test_a_quick_wrong_answer_does_not_stop_the_next_buyer(mock_get):
    """Catches: one stumble of Wompi that leaves half a minute without payments."""
    mock_get.side_effect = [_answer(b'<html>502</html>', 502), _answer({'message': 'Not Found'}, 404), _answer(_BOTH)]

    assert WompiService.get_acceptance_tokens() == {}
    assert WompiService.get_acceptance_tokens() == _TOKENS


@pytest.mark.parametrize(('current_status', 'previous_status'), [(400, 401), (422, 422)], ids=['empty-key', 'wrong-key'])
@patch(_GET)
def test_a_key_that_wompi_refuses_is_named_in_the_log(mock_get, caplog, current_status, previous_status):
    """Catches: a key left empty or wrong on the server that reads like an outage of Wompi."""
    caplog.set_level(logging.WARNING, logger=_SERVICE_LOGGER)
    refused = {'error': {'type': 'INPUT_VALIDATION_ERROR'}}
    mock_get.side_effect = [_answer(refused, current_status), _answer(refused, previous_status)]

    assert WompiService.get_acceptance_tokens() == {}

    refusals = [record for record in caplog.records if 'WOMPI_PUBLIC_KEY_REFUSED' in record.getMessage()]
    assert [record.levelname for record in refusals] == ['ERROR', 'ERROR']
    assert 'WOMPI_PUBLIC_KEY on this server' in refusals[0].getMessage()
    assert 'pub_test_shop' not in caplog.text
