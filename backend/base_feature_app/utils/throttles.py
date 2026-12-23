"""Request limits for the endpoints that make this server call another one."""

from rest_framework.throttling import SimpleRateThrottle


class PaymentAcceptanceThrottle(SimpleRateThrottle):
    """Keep one visitor from using the shop to flood Wompi.

    Each server process counts on its own, so the real limit is this rate for each of them.
    """

    scope = 'payment_acceptance'
    rate = '20/min'

    def get_cache_key(self, request, view):
        """Count by address. nginx writes the real one last; the visitor can write the ones before it."""
        forwarded_for = request.META.get('HTTP_X_FORWARDED_FOR', '')
        address = forwarded_for.split(',')[-1].strip() or request.META.get('REMOTE_ADDR', '')
        return self.cache_format % {'scope': self.scope, 'ident': address}
