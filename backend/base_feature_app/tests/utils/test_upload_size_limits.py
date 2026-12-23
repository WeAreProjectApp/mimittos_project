"""The upload size limits the site starts with, for each value in its environment."""
import importlib.util
import os
from pathlib import Path
from unittest.mock import patch

import pytest

SETTINGS_FILE = Path(__file__).resolve().parents[3] / 'base_feature_project' / 'settings.py'


def _settings_with(environment):
    """Run the real settings file the way the site does when it starts."""
    spec = importlib.util.spec_from_file_location('base_feature_project.settings_under_test', SETTINGS_FILE)
    module = importlib.util.module_from_spec(spec)
    with patch.dict(os.environ, environment):
        spec.loader.exec_module(module)
    return module


@pytest.mark.parametrize(('setting', 'environment', 'limit_mb'), [
    pytest.param('MAX_UPLOAD_IMAGE_MB', {'MAX_UPLOAD_IMAGE_MB': '5'}, 15, id='photo-lower-value'),
    pytest.param('MAX_UPLOAD_IMAGE_MB', {'MAX_UPLOAD_IMAGE_MB': '20'}, 20, id='photo-higher-value'),
    pytest.param('MAX_UPLOAD_IMAGE_MB', {}, 15, id='photo-not-set'),
    pytest.param('MAX_UPLOAD_AUDIO_MB', {'MAX_UPLOAD_AUDIO_MB': '5'}, 10, id='audio-lower-value'),
    pytest.param('MAX_UPLOAD_AUDIO_MB', {'MAX_UPLOAD_AUDIO_MB': '12'}, 12, id='audio-higher-value'),
    pytest.param('MAX_UPLOAD_AUDIO_MB', {}, 10, id='audio-not-set'),
])
def test_upload_limit_never_starts_below_its_minimum(monkeypatch, setting, environment, limit_mb):
    """A smaller value left in an older environment file does not lower the limit."""
    monkeypatch.delenv(setting, raising=False)

    site = _settings_with(environment)

    # Bug it catches: photos or audio the store page accepts, refused by the server.
    assert getattr(site, setting) == limit_mb
