"""Sign-in form of the Django admin, behind the same captcha as the store."""
from django import forms
from django.conf import settings
from django.contrib.admin.forms import AdminAuthenticationForm

from base_feature_app.views.captcha_views import verify_recaptcha


class CaptchaAdminAuthenticationForm(AdminAuthenticationForm):
    """Check the captcha before the password, so an answer without it says nothing about either."""

    @property
    def captcha_site_key(self):
        """Public key of the widget; empty where the captcha is not configured."""
        return settings.RECAPTCHA_SITE_KEY

    def clean(self):
        """Stop at the captcha, or let Django check the email and the password."""
        if not verify_recaptcha(self.data.get('g-recaptcha-response', '')):
            raise forms.ValidationError(
                'No pudimos comprobar el captcha. Complétalo e intenta de nuevo.', code='captcha',
            )
        return super().clean()
