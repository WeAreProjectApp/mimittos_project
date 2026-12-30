"""A stand-in for Wompi: it accepts charges, and says how they ended when somebody asks."""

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
    response._content = json_module.dumps(body).encode()
    return response


def pay(payment, method='NEQUI'):
    """Do what the payment page asks the shop when the buyer presses the button."""
    return WompiService.process_transaction(WompiTransaction.objects.get(pk=payment.pk), {'type': method})


class FakeWompi:
    """Answer like Wompi: a charge it accepted can be found by its id."""

    def __init__(self):
        self.charges = {}
        self.is_silent = False
        self.questions = 0

    def post(self, _url, json, **_options):
        """Accept a charge and leave it open."""
        charge_id = f'charge-{len(self.charges) + 1}'
        self.charges[charge_id] = {
            'id': charge_id, 'status': 'PENDING', 'reference': json['reference'],
            'payment_method_type': json['payment_method']['type'],
        }
        return wompi_answer({'data': self.charges[charge_id]}, 201)

    def get(self, url, **_options):
        """Give one charge by its id."""
        self.questions += 1
        if self.is_silent:
            raise requests.ConnectTimeout('too slow')
        return wompi_answer({'data': self.charges[url.rsplit('/', 1)[-1]]})

    def ends(self, charge_id, status):
        """Set how a charge ended, without telling the shop."""
        self.charges[charge_id]['status'] = status
