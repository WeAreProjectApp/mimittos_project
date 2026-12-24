"""Fake data belongs to development: its commands refuse to run anywhere else.

They run only where the box says out loud that it is disposable. Staging is a
published site too, so it refuses as well. To refresh it on purpose, the caller says
so in the command line with ``--allow-production``.
"""
import os

from decouple import config
from django.conf import settings
from django.core.management.base import BaseCommand, CommandError

DISPOSABLE = ('development', 'test')


def declared_environment() -> str:
    """What this box says it is, or an empty string when it says nothing.

    Not ``settings.DJANGO_ENV``, which falls back to development: a server that lost the
    variable would pass for a developer machine. A run of GitHub Actions declares itself.
    """
    declared = config('DJANGO_ENV', default='').strip()
    if not declared and os.environ.get('GITHUB_ACTIONS') == 'true':
        return 'test'
    return declared


class FakeDataCommand(BaseCommand):
    """Base of every command that creates, replaces or deletes fake data.

    The check sits in ``execute``, before ``handle`` touches the database, so it covers
    the console and ``call_command`` alike.
    """

    def create_parser(self, prog_name, subcommand, **kwargs):
        parser = super().create_parser(prog_name, subcommand, **kwargs)
        parser.add_argument(
            '--allow-production', action='store_true',
            help='Run even though this box does not say it is development. Only to act on it on purpose.',
        )
        return parser

    def execute(self, *args, **options):
        environment = declared_environment()
        if environment not in DISPOSABLE and not options.get('allow_production'):
            said = f'DJANGO_ENV is {environment!r}, not development' if environment else 'DJANGO_ENV is not declared'
            raise CommandError(
                f'{self.__module__.rpartition(".")[2]} refuses to run: {said}, and the database is '
                f'{str(settings.DATABASES["default"]["NAME"])!r}. Declare DJANGO_ENV=development and point the '
                f'database at a copy of your own, or pass --allow-production to act on this one on purpose.'
            )
        return super().execute(*args, **options)
