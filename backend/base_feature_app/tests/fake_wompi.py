"""A stand-in for Wompi: it accepts charges, forgets to answer when a test asks for it, and says how they ended."""

import json as json_module

import requests

from base_feature_app.models import WompiTransaction
from base_feature_app.services.wompi_service import WompiService

WOMPI_GET = 'base_feature_app.services.wompi_service.requests.get'
WOMPI_POST = 'base_feature_app.services.wompi_service.requests.post'


def wompi_answer(body, status_code=200):
    """Build a real response, so the service reads it the way it reads the network."""
    response = requests.Response()
    response.status_code = status_code
    response._content = body if isinstance(body, bytes) else json_module.dumps(body).encode()
    return response


def pay(payment, method='NEQUI'):
    """Do what the payment page asks the shop when the buyer presses the button."""
    return WompiService.process_transaction(WompiTransaction.objects.get(pk=payment.pk), {'type': method})


def outcome(payment):
    """Return what the shop knows: the payment with its order, and each attempt."""
    payment = WompiTransaction.objects.select_related('order').get(pk=payment.pk)
    attempts = list(payment.attempts.order_by('pk').values_list('wompi_id', 'status'))
    return (payment.wompi_id, payment.status, payment.order.status), attempts


class FakeWompi:
    """Answer like Wompi: a charge it accepted can be found by its id and by its reference."""

    def __init__(self):
        self.charges = {}
        self.next_answer = None
        self.loses_the_answer = False
        self.is_silent = False
        self.silent_about = ()  # ids or references that get no answer while the others do
        self.questions = 0
        self.on_question = lambda: None
        self.hidden = ()

    def add(self, charge_id, reference, status='PENDING', method='NEQUI'):
        """Keep a charge, as if somebody had asked for it before."""
        self.charges[charge_id] = {
            'id': charge_id, 'status': status, 'reference': reference, 'payment_method_type': method,
        }
        return self.charges[charge_id]

    def post(self, _url, json, **_options):
        """Accept a charge, unless the test prepared another answer."""
        if self.next_answer is not None:
            answer, self.next_answer = self.next_answer, None
            if isinstance(answer, Exception):
                raise answer
            return answer
        charge = self.add(f'charge-{len(self.charges) + 1}', json['reference'], method=json['payment_method']['type'])
        if self.loses_the_answer:
            self.loses_the_answer = False
            raise requests.ReadTimeout('the charge was made, and nobody heard')
        return wompi_answer({'data': charge}, 201)

    def get(self, url, params=None, **_options):
        """Give one charge by its id, or all the ones of a reference."""
        self.questions += 1
        self.on_question()
        asked = params['reference'] if params else url.rsplit('/', 1)[-1]
        if self.is_silent or asked in self.silent_about:
            raise requests.ConnectTimeout('too slow')
        if params:
            return wompi_answer({'data': [
                charge for charge_id, charge in self.charges.items()
                if charge['reference'] == params['reference'] and charge_id not in self.hidden
            ]})
        return wompi_answer({'data': self.charges[url.rsplit('/', 1)[-1]]})

    def ends(self, charge_id, status):
        """Set how a charge ended, without telling the shop."""
        self.charges[charge_id]['status'] = status

    def tells(self, charge_id, status):
        """End a charge and send its event to the shop."""
        self.ends(charge_id, status)
        WompiService.process_event({'event': 'transaction.updated', 'data': {'transaction': self.charges[charge_id]}})

    def references(self):
        """Return the reference of each charge, in the order they were asked."""
        return [charge['reference'] for charge in self.charges.values()]
