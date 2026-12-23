from django.db import models

from .wompi_transaction import WompiTransaction


class PaymentAttempt(models.Model):
    """One charge asked to Wompi for an order.

    Wompi wants a different reference for each, and an order can have several. The row is saved before
    asking for the charge, so there is a trace of it even if the answer never comes.

    `status` is PENDING while Wompi can still approve the charge, and no other one starts meanwhile.
    """

    payment = models.ForeignKey(WompiTransaction, on_delete=models.CASCADE, related_name='attempts')
    reference = models.CharField(max_length=200, unique=True)
    wompi_id = models.CharField(max_length=200, blank=True)
    status = models.CharField(
        max_length=10, choices=WompiTransaction.Status.choices, default=WompiTransaction.Status.PENDING,
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-pk']
        verbose_name = 'intento de pago'
        verbose_name_plural = 'intentos de pago'

    def __str__(self):
        return f'{self.reference} — {self.get_status_display()}'
