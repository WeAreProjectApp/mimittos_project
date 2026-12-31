"""Several tries to pay one order: each with its own reference, and never two that can go through."""

from datetime import datetime
from unittest.mock import patch

import pytest
import requests
from django.apps import apps
from django.db.migrations.autodetector import MigrationAutodetector
from django.db.migrations.loader import MigrationLoader
from django.db.migrations.state import ProjectState
from django.test import override_settings
from freezegun import freeze_time

from base_feature_app.models import Order, PaymentAttempt, WompiTransaction
from base_feature_app.services.wompi_service import (
    ALREADY_PAID,
    MAX_ATTEMPTS,
    NOT_PAYABLE,
    PAYMENT_IN_PROGRESS,
    RESULT_UNKNOWN,
    PaymentRefused,
    WompiService,
)
from base_feature_app.tests.factories import WompiTransactionFactory
from base_feature_app.tests.fake_wompi import WOMPI_GET, outcome, pay, wompi_answer

_REFERENCE = 'MMT-20261223-A1B2-0F0F0F0F'


@pytest.fixture
def payment(db):
    """Return the payment of an order that nobody has tried to pay yet."""
    return WompiTransactionFactory(reference=_REFERENCE)


def _refusal(payment):
    """Press the button again and return what the buyer reads instead of paying."""
    with pytest.raises(PaymentRefused) as refused:
        pay(payment, 'CARD')
    return str(refused.value)


# ---------------------------------------------------------------------------
# Trying again
# ---------------------------------------------------------------------------

def test_a_declined_buyer_pays_with_another_reference(payment, wompi):
    """Catches: a buyer who cannot try again because Wompi already knows the reference."""
    pay(payment)
    wompi.tells('charge-1', 'DECLINED')

    pay(payment)
    wompi.tells('charge-2', 'APPROVED')

    assert wompi.references() == [_REFERENCE, f'{_REFERENCE}-2']
    assert outcome(payment) == (
        ('charge-2', 'approved', Order.Status.PAYMENT_CONFIRMED),
        [('charge-1', 'declined'), ('charge-2', 'approved')],
    )


def test_the_shop_asks_how_the_last_try_ended_before_another(payment, wompi):
    """Catches: a buyer sent away because the shop never heard that the charge was declined."""
    pay(payment)
    wompi.ends('charge-1', 'DECLINED')

    pay(payment)

    assert wompi.references() == [_REFERENCE, f'{_REFERENCE}-2']
    assert outcome(payment)[0] == ('charge-2', 'pending', Order.Status.PENDING_PAYMENT)


def test_a_charge_that_wompi_refused_does_not_block_the_next(payment, wompi):
    """Catches: a mistyped phone number that leaves the order without a way to be paid."""
    refused = {'error': {'type': 'INPUT_VALIDATION_ERROR', 'messages': {'phone_number': ['is not valid']}}}
    wompi.next_answer = wompi_answer(refused, 422)
    with pytest.raises(requests.HTTPError):
        pay(payment)

    pay(payment)

    assert wompi.references() == [f'{_REFERENCE}-2']
    assert wompi.questions == 0


def test_a_bank_payment_without_an_address_lets_the_buyer_use_another_method(payment, wompi):
    """Catches: telling the buyer to try another method and then not letting it."""
    assert pay(payment, 'PSE')['status'] == 'ERROR'

    assert pay(payment, 'CARD')['status'] == 'PENDING'

    assert wompi.references() == [_REFERENCE, f'{_REFERENCE}-2']


def test_a_slow_wompi_does_not_leave_a_bank_payment_half_done(payment, wompi):
    """Catches: a request cut by the server, at 30 seconds, before closing a try whose buyer never got the address of the bank."""
    with freeze_time('2026-12-23 15:00:00') as clock:
        wompi.on_question = lambda: clock.tick(4)

        assert pay(payment, 'PSE')['status'] == 'ERROR'

        assert clock() < datetime(2026, 12, 23, 15, 0, 26)
    assert outcome(payment)[1] == [('charge-1', 'error')]


def test_an_order_takes_a_limited_number_of_tries(payment, wompi):
    """Catches: an order that takes one try after another without end."""
    for _try in range(MAX_ATTEMPTS):
        pay(payment, 'CARD')
        wompi.tells(f'charge-{len(wompi.charges)}', 'DECLINED')

    assert _refusal(payment) == NOT_PAYABLE

    assert len(wompi.charges) == MAX_ATTEMPTS


# ---------------------------------------------------------------------------
# Never two charges that can go through
# ---------------------------------------------------------------------------

@pytest.mark.parametrize('is_silent', [False, True], ids=['wompi-says-pending', 'wompi-does-not-answer'])
def test_no_other_charge_starts_while_one_can_go_through(payment, wompi, is_silent):
    """Catches: a buyer charged twice for the same order."""
    pay(payment)
    wompi.is_silent = is_silent

    assert _refusal(payment) == PAYMENT_IN_PROGRESS

    assert wompi.references() == [_REFERENCE]


def test_an_order_that_wompi_already_charged_is_not_charged_again(payment, wompi):
    """Catches: a second charge because the event of the first one never arrived."""
    pay(payment)
    wompi.ends('charge-1', 'APPROVED')

    assert _refusal(payment) == ALREADY_PAID

    assert wompi.references() == [_REFERENCE]
    assert outcome(payment)[0] == ('charge-1', 'approved', Order.Status.PAYMENT_CONFIRMED)


@pytest.mark.parametrize(('status', 'text'), [('PENDING', PAYMENT_IN_PROGRESS), ('APPROVED', ALREADY_PAID)])
def test_a_charge_whose_answer_got_lost_is_found_by_its_reference(payment, wompi, status, text):
    """Catches: a second charge for a buyer whose first one did reach Wompi."""
    wompi.loses_the_answer = True
    with pytest.raises(requests.ReadTimeout):
        pay(payment)
    wompi.ends('charge-1', status)

    assert _refusal(payment) == text

    assert outcome(payment)[1] == [('charge-1', status.lower())]


def test_a_charge_that_never_reached_wompi_blocks_only_for_half_an_hour(payment, wompi):
    """Catches: a cut in the connection that leaves the order without a way to be paid, or a second charge too soon."""
    with freeze_time('2026-12-23 15:00:00') as clock:
        wompi.next_answer = requests.ConnectionError('no route')
        with pytest.raises(requests.ConnectionError):
            pay(payment)
        clock.tick(20 * 60)
        assert _refusal(payment) == RESULT_UNKNOWN

        clock.tick(10 * 60 + 1)
        pay(payment)

    assert wompi.references() == [f'{_REFERENCE}-2']


def test_a_connection_that_never_opened_does_not_hold_the_order(payment, wompi):
    """Catches: a buyer who waits half an hour for a charge that never left the shop."""
    wompi.next_answer = requests.ConnectTimeout('nobody there')
    with pytest.raises(requests.ConnectTimeout):
        pay(payment)

    pay(payment)

    assert wompi.references() == [f'{_REFERENCE}-2']


def test_a_charge_given_up_for_lost_counts_again_if_it_turns_up(payment, wompi):
    """Catches: money that comes in from a charge that the shop had stopped asking about."""
    with freeze_time('2026-12-23 15:00:00') as clock:
        wompi.loses_the_answer = True
        with pytest.raises(requests.ReadTimeout):
            pay(payment)
        wompi.hidden = ('charge-1',)
        clock.tick(30 * 60 + 1)
        pay(payment)
    wompi.hidden = ()

    assert _refusal(payment) == PAYMENT_IN_PROGRESS
    assert outcome(payment)[1] == [('charge-1', 'pending'), ('charge-2', 'pending')]

    wompi.ends('charge-1', 'APPROVED')
    assert _refusal(payment) == ALREADY_PAID
    assert outcome(payment)[0] == ('charge-1', 'approved', Order.Status.PAYMENT_CONFIRMED)


def test_a_lost_charge_says_how_long_the_answer_can_take(payment, wompi):
    """Catches: a waiting time that is not the one of the payment page."""
    payment.attempts.create(reference=_REFERENCE, status='error')
    wompi.is_silent = True

    assert _refusal(payment) == (
        'Todavía no sabemos si tu pago anterior entró. Puede tardar hasta media hora en saberse: '
        'intenta de nuevo después. Si no quieres esperar, escríbenos por WhatsApp.'
    )


def test_no_charge_starts_while_wompi_does_not_answer_about_a_lost_one(payment, wompi):
    """Catches: a second charge started without knowing whether the lost one exists."""
    payment.attempts.create(reference=_REFERENCE, status='error')
    wompi.is_silent = True

    assert _refusal(payment) == RESULT_UNKNOWN

    assert wompi.references() == []


def test_a_try_without_an_answer_does_not_hide_the_approval_of_a_later_one(payment, wompi):
    """Catches: a paid order left waiting because the question about an earlier try got no answer."""
    for reference, charge_id in ((_REFERENCE, 'charge-1'), (f'{_REFERENCE}-2', 'charge-2')):
        wompi.add(charge_id, reference)
        payment.attempts.create(reference=reference, wompi_id=charge_id)
    wompi.ends('charge-2', 'APPROVED')
    wompi.silent_about = ('charge-1',)

    assert not WompiService.refresh_attempts(payment)

    assert outcome(payment)[0] == ('charge-2', 'approved', Order.Status.PAYMENT_CONFIRMED)


def test_a_decline_does_not_cancel_while_another_try_has_no_answer(payment, wompi):
    """Catches: an order cancelled while Wompi may still approve the charge that it did not answer about."""
    payment.attempts.create(reference=_REFERENCE, wompi_id='charge-1', status='error')
    wompi.add('charge-2', f'{_REFERENCE}-2', 'DECLINED')
    payment.attempts.create(reference=f'{_REFERENCE}-2', wompi_id='charge-2')
    wompi.silent_about = ('charge-1',)

    assert not WompiService.refresh_attempts(payment, cancel_failed=True)

    assert outcome(payment)[0] == ('charge-2', 'declined', Order.Status.PENDING_PAYMENT)


def test_an_order_from_before_is_not_cancelled_by_its_number_while_its_reference_has_no_answer(payment, wompi):
    """Catches: an old order cancelled by the decline of its number while the reference its tries shared is unknown."""
    payment.wompi_id = 'charge-1'
    payment.save(update_fields=['wompi_id'])
    wompi.add('charge-1', _REFERENCE, 'DECLINED')
    wompi.silent_about = (_REFERENCE,)

    assert not WompiService.refresh_attempts(payment, cancel_failed=True)

    assert outcome(payment)[0] == ('charge-1', 'declined', Order.Status.PENDING_PAYMENT)


def test_a_wompi_that_hangs_is_not_asked_about_every_try(payment, wompi):
    """Catches: a request cut by the server while each open try of the order waits ten seconds for Wompi."""
    for suffix in ('', '-2', '-3'):
        payment.attempts.create(reference=f'{_REFERENCE}{suffix}', status='error')
    wompi.is_silent = True

    with freeze_time('2026-12-23 15:00:00') as clock:
        wompi.on_question = lambda: clock.tick(10)
        assert not WompiService.refresh_attempts(payment)

    assert wompi.questions == 1


def test_a_try_that_got_its_number_while_the_shop_searched_is_not_given_up(payment, wompi):
    """Catches: an event that arrives during the search, and a charge that Wompi has marked as lost all the same."""
    with freeze_time('2026-12-23 15:00:00') as clock:
        attempt = payment.attempts.create(reference=_REFERENCE)
        clock.tick(30 * 60 + 1)
        wompi.on_question = lambda: PaymentAttempt.objects.filter(pk=attempt.pk).update(wompi_id='charge-1')

        assert WompiService.refresh_attempts(payment)

    assert outcome(payment)[1] == [('charge-1', 'pending')]


@pytest.mark.parametrize('status_code', [408, 429, 500])
def test_an_error_that_is_not_a_refusal_keeps_the_doubt(payment, wompi, status_code):
    """Catches: a second charge after an answer that does not say whether the first one was made."""
    wompi.next_answer = wompi_answer({'error': {'type': 'UNKNOWN'}}, status_code)
    with pytest.raises(requests.HTTPError):
        pay(payment)

    assert _refusal(payment) == RESULT_UNKNOWN


@pytest.mark.parametrize('error', [
    pytest.param({'type': 'INPUT_VALIDATION_ERROR', 'messages': {'reference': ['La referencia ya ha sido usada']}}, id='today'),
    pytest.param({'type': 'DUPLICATED', 'reason': 'La referencia ya ha sido usada'}, id='another-shape'),
])
def test_a_reference_that_wompi_already_knows_is_not_taken_for_a_refusal(payment, wompi, error):
    """Catches: starting another charge when Wompi has just said that there is one."""
    wompi.next_answer = wompi_answer({'error': error}, 422)
    with pytest.raises(requests.HTTPError):
        pay(payment)

    assert _refusal(payment) == RESULT_UNKNOWN


@pytest.mark.parametrize(('status', 'text'), [('DECLINED', NOT_PAYABLE), ('PENDING', PAYMENT_IN_PROGRESS)])
def test_an_order_from_before_with_a_charge_takes_no_other(payment, wompi, status, text):
    """Catches: one more charge for an order from before, or a buyer sent to buy again while the first charge is open."""
    WompiTransaction.objects.filter(pk=payment.pk).update(wompi_id='charge-1')
    wompi.add('charge-1', _REFERENCE, status)

    assert _refusal(payment) == text

    assert wompi.references() == [_REFERENCE]


@pytest.mark.parametrize('answer', [
    pytest.param(wompi_answer(b'<html>502</html>', 502), id='wompi-down'),
    pytest.param(wompi_answer(b'<html>Maintenance</html>'), id='a-page-instead-of-data'),
    pytest.param(wompi_answer({'data': {'id': 'charge-1'}}), id='another-shape'),
    pytest.param(wompi_answer({'error': {'type': 'NOT_FOUND_ERROR'}}, 404), id='not-found'),
    pytest.param(wompi_answer({'data': [{'id': 'charge-1', 'status': 'PENDING'}]}), id='charges-that-do-not-say-whose'),
    pytest.param(wompi_answer({'data': ['charge-1']}), id='a-list-of-something-else'),
])
def test_a_strange_answer_is_not_taken_for_an_empty_list(answer):
    """Catches: "there is no charge" read from an error page, which would let a second one start."""
    with patch(WOMPI_GET, return_value=answer):
        assert WompiService.search_transactions(_REFERENCE) is None


# ---------------------------------------------------------------------------
# News about an earlier try
# ---------------------------------------------------------------------------

def test_late_news_of_an_earlier_try_leaves_the_current_one_alone(payment, wompi):
    """Catches: a late decline that cancels the order while the buyer is paying it again."""
    pay(payment)
    wompi.tells('charge-1', 'DECLINED')
    pay(payment)

    wompi.tells('charge-1', 'DECLINED')
    WompiService.apply_transaction_data(_REFERENCE, wompi.charges['charge-1'], cancel_failed=True)

    assert outcome(payment)[0] == ('charge-2', 'pending', Order.Status.PENDING_PAYMENT)


def test_a_decline_does_not_cancel_an_order_with_another_charge_alive(payment, wompi):
    """Catches: an order cancelled while an earlier charge of its buyer can still go through."""
    for charge_id, reference, status in (('charge-1', _REFERENCE, 'PENDING'), ('charge-2', f'{_REFERENCE}-2', 'DECLINED')):
        wompi.add(charge_id, reference, status)
        payment.attempts.create(reference=reference, wompi_id=charge_id)

    WompiService.refresh_attempts(payment, cancel_failed=True)

    assert outcome(payment) == (
        ('charge-2', 'declined', Order.Status.PENDING_PAYMENT), [('charge-1', 'pending'), ('charge-2', 'declined')],
    )


@override_settings(ADMIN_EMAIL='shop@example.com')
def test_an_earlier_try_approved_late_pays_the_order_and_tells_the_shop(
    payment, wompi, mailoutbox, django_capture_on_commit_callbacks,
):
    """Catches: money received for an order that nobody confirms, or a second open charge that nobody hears about."""
    pay(payment, 'PSE')
    pay(payment, 'NEQUI')

    with django_capture_on_commit_callbacks(execute=True):
        wompi.tells('charge-1', 'APPROVED')

    assert outcome(payment) == (
        ('charge-1', 'approved', Order.Status.PAYMENT_CONFIRMED),
        [('charge-1', 'approved'), ('charge-2', 'pending')],
    )
    to_the_shop = {message.subject.split(' ')[0]: message.body for message in mailoutbox if message.to == ['shop@example.com']}
    assert sorted(to_the_shop) == ['Nuevo', 'Revisar']
    assert f'(referencia {_REFERENCE})' in to_the_shop['Revisar']


@override_settings(ADMIN_EMAIL='shop@example.com')
def test_two_approvals_of_one_order_confirm_it_once(payment, wompi, mailoutbox, django_capture_on_commit_callbacks):
    """Catches: a buyer charged twice without anybody knowing, an order confirmed twice, or the same alert again and again."""
    pay(payment, 'PSE')
    pay(payment, 'NEQUI')

    with django_capture_on_commit_callbacks(execute=True):
        for charge_id in ('charge-2', 'charge-1', 'charge-1'):  # Wompi repeats its events
            wompi.tells(charge_id, 'APPROVED')

    assert outcome(payment) == (
        ('charge-2', 'approved', Order.Status.PAYMENT_CONFIRMED),
        [('charge-1', 'approved'), ('charge-2', 'approved')],
    )
    assert payment.order.status_history.count() == 1
    reviews = [message.body for message in mailoutbox if message.subject.startswith('Revisar pago')]
    assert len(reviews) == 1
    assert 'ya estaba pagado con otra transacción' in reviews[0]


# ---------------------------------------------------------------------------
# The table
# ---------------------------------------------------------------------------

@pytest.mark.django_db
def test_the_migrations_build_the_table_that_the_model_expects():
    """Catches: a table in production that is not the one the code was written for."""
    loader = MigrationLoader(None)
    detector = MigrationAutodetector(loader.project_state(), ProjectState.from_apps(apps))

    pending = detector.changes(graph=loader.graph).get('base_feature_app', [])

    names = [
        str(getattr(operation, 'model_name', '') or getattr(operation, 'name', '')).lower()
        for migration in pending for operation in migration.operations
    ]
    assert 'paymentattempt' not in names
