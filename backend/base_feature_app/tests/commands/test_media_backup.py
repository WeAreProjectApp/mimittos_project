"""The weekly compressed copy of the uploaded files outlives the daily ones.

Two jobs write to the same folder: scheduled_backup, compressed, on Sundays at 03:45
UTC, and the backup unit of the server, uncompressed, every day. django-dbbackup tells
one kind from the other only by the ``.gz`` in the file name, to clean up and to restore.
"""
from datetime import UTC, datetime, timedelta

import pytest
from dbbackup import settings as dbbackup_settings
from django.core.files.base import ContentFile
from django.core.files.storage import default_storage
from django.core.management import call_command
from freezegun import freeze_time

FIRST_SUNDAY = datetime(2026, 11, 22, tzinfo=UTC)
VOICE_MESSAGE = 'personalization/voice-message.mp3'


@pytest.fixture
def backup_folder(tmp_path, settings, monkeypatch):
    """Point uploads and backups at folders of their own, with one uploaded file."""
    settings.MEDIA_ROOT = str(tmp_path / 'media')
    default_storage.save(VOICE_MESSAGE, ContentFile(b'happy birthday'))
    folder = tmp_path / 'backups'
    monkeypatch.setitem(dbbackup_settings.STORAGE_OPTIONS, 'location', str(folder))
    return folder


def _run_both_jobs(days):
    """Run the weekly command on Sundays and the daily one every day."""
    with freeze_time(FIRST_SUNDAY) as clock:
        for number in range(days):
            day = FIRST_SUNDAY + timedelta(days=number)
            if number % 7 == 0:
                clock.move_to(day.replace(hour=3, minute=45))
                call_command('mediabackup', '--compress', '--clean', verbosity=0)
            clock.move_to(day.replace(hour=9, minute=30))
            call_command('mediabackup', '--clean', verbosity=0)


def test_four_weekly_and_four_daily_copies_are_kept(backup_folder):
    """With one name for both kinds, the daily cleanup deleted the weekly copy on Wednesday."""
    _run_both_jobs(days=35)

    assert sorted(path.name for path in backup_folder.iterdir()) == [
        '2026-11-29-034500.tar.gz',
        '2026-12-06-034500.tar.gz',
        '2026-12-13-034500.tar.gz',
        '2026-12-20-034500.tar.gz',
        '2026-12-23-093000.tar',
        '2026-12-24-093000.tar',
        '2026-12-25-093000.tar',
        '2026-12-26-093000.tar',
    ]


def test_weekly_copy_brings_back_a_deleted_file(backup_folder):
    """``mediarestore --uncompress`` only looks for ``.gz`` names, so it found no copy."""
    _run_both_jobs(days=1)
    default_storage.delete(VOICE_MESSAGE)

    call_command('mediarestore', '--uncompress', '--noinput', verbosity=0)

    with default_storage.open(VOICE_MESSAGE) as restored:
        assert restored.read() == b'happy birthday'
