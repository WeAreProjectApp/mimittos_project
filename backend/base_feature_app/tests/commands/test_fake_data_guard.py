"""The fake-data commands run only where the box says it is disposable (commands/_guards.py)."""
from io import StringIO

import pytest
from decouple import Config, RepositoryEmpty, config
from django.core.management import call_command, get_commands
from django.core.management.base import CommandError

from base_feature_app.management.commands import seed_all

# Every command of the app, read from Django, so that one added without the guard fails
# here. One that never writes fake data goes in the set, with its reason.
WITHOUT_FAKE_DATA = frozenset()
FAKE_DATA_COMMANDS = sorted(
    name for name, app in get_commands().items()
    if app == 'base_feature_app' and name not in WITHOUT_FAKE_DATA
)


@pytest.fixture
def box_says(monkeypatch):
    """Set what the box says about itself; ``None`` is a box that says nothing.

    Neither a local .env nor the runner of the CI may answer for it.
    """
    monkeypatch.setattr(config, 'config', Config(RepositoryEmpty()))
    monkeypatch.delenv('GITHUB_ACTIONS', raising=False)

    def say(environment):
        if environment is None:
            monkeypatch.delenv('DJANGO_ENV', raising=False)
        else:
            monkeypatch.setenv('DJANGO_ENV', environment)

    return say


def test_command_list_sees_the_whole_folder():
    """Fails if the list goes blind, which would leave the refusals below without cases."""
    some = {'create_fake_data', 'create_users', 'delete_fake_data', 'seed_all', 'seed_demo', 'seed_peluches'}

    assert some <= set(FAKE_DATA_COMMANDS)


@pytest.mark.parametrize('environment', [
    'production',
    'staging',
    pytest.param('produccion', id='unknown'),
    pytest.param('', id='empty'),
    pytest.param(None, id='undeclared'),
])
@pytest.mark.parametrize('name', FAKE_DATA_COMMANDS)
def test_command_refuses_unless_the_box_is_disposable(box_says, name, environment):
    """Fails if a command gets as far as the database of a published site.

    Without the django_db mark on purpose: a command that does not refuse dies there.
    """
    box_says(environment)

    with pytest.raises(CommandError, match='refuses to run'):
        call_command(name)


@pytest.mark.parametrize(('environment', 'said'), [
    ('production', "DJANGO_ENV is 'production', not development"),
    (None, 'DJANGO_ENV is not declared'),
])
def test_refusal_says_why_and_which_database_was_next(box_says, settings, environment, said):
    """Fails if whoever ran it cannot tell what stopped it or what was about to be written."""
    box_says(environment)

    with pytest.raises(CommandError) as refusal:
        call_command('create_users')

    message = str(refusal.value)
    assert message.startswith(f'create_users refuses to run: {said}')
    assert repr(str(settings.DATABASES['default']['NAME'])) in message


@pytest.mark.parametrize(('environment', 'options'), [
    ('development', {}),
    ('test', {}),
    ('production', {'allow_production': True}),
    (None, {'allow_production': True}),
])
def test_command_goes_ahead_when_disposable_or_told_to(box_says, environment, options):
    """Fails if the guard also stops a developer, or a refresh made on purpose.

    Without --confirm the teardown stops at its own question, which comes after the guard.
    """
    box_says(environment)

    with pytest.raises(CommandError, match='Deletion not confirmed'):
        call_command('delete_fake_data', **options)


def test_run_of_github_declares_itself(box_says, monkeypatch):
    """Fails if the seed step of the CI stops: its workflow does not set DJANGO_ENV."""
    box_says(None)
    monkeypatch.setenv('GITHUB_ACTIONS', 'true')

    with pytest.raises(CommandError, match='Deletion not confirmed'):
        call_command('delete_fake_data')


def test_run_of_github_does_not_outweigh_what_the_box_says(box_says, monkeypatch):
    """Fails if a runner installed on a published site opens its database."""
    box_says('production')
    monkeypatch.setenv('GITHUB_ACTIONS', 'true')

    with pytest.raises(CommandError, match='refuses to run'):
        call_command('delete_fake_data')


def test_permission_reaches_every_step_of_seed_all(box_says, monkeypatch):
    """Fails if a step does not get the permission: each one refuses on its own, and the first one fails in silence."""
    box_says('production')
    permission = {}
    monkeypatch.setattr(
        seed_all, 'call_command',
        lambda name, **options: permission.update({name: options.get('allow_production')}),
    )
    monkeypatch.setattr(seed_all.Command, '_seed_site_content', lambda self: None)

    call_command('seed_all', allow_production=True, stdout=StringIO())

    assert permission == {
        'seed_featured': True, 'seed_demo': True, 'seed_analytics': True, 'seed_color_images': True,
    }
