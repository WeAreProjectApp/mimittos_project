import os
import stat

from django.conf import settings
from django.core.files.base import ContentFile
from django.utils.module_loading import import_string


def test_dbbackup_creates_owner_only_files_and_directories(tmp_path):
    """Removing the backup modes produces 0o644 dumps and 0o755 directories."""
    config = settings.STORAGES['dbbackup']
    storage_class = import_string(config['BACKEND'])
    options = {**config['OPTIONS'], 'location': tmp_path}
    storage = storage_class(**options)

    previous_umask = os.umask(0o022)
    try:
        saved_name = storage.save('new/dump.sql', ContentFile(b'test'))
    finally:
        os.umask(previous_umask)

    assert stat.S_IMODE(os.stat(tmp_path / saved_name).st_mode) == 0o600
    assert stat.S_IMODE(os.stat(tmp_path / 'new').st_mode) == 0o700
