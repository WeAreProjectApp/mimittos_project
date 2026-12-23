"""Photos without background, in each way that a PNG can carry its transparency."""
import io

import pytest
from PIL import Image

from base_feature_app.utils.photo_background import WHITE, on_white

GREY = (120, 120, 120)


def _cut_out_photo():
    """Draw a grey photo whose left half is transparent, with black hidden behind it."""
    photo = Image.new('RGBA', (4, 2), (*GREY, 255))
    photo.paste((0, 0, 0, 0), (0, 0, 2, 2))
    return photo


def _save_and_open(photo):
    """Write the photo as a PNG and open it again, as it comes in an upload."""
    buffer = io.BytesIO()
    photo.save(buffer, format='PNG')
    return Image.open(buffer)


@pytest.mark.parametrize(('photo', 'mode'), [
    pytest.param(_cut_out_photo(), 'RGBA', id='in-colour'),
    pytest.param(_cut_out_photo().convert('LA'), 'LA', id='in-greys'),
    pytest.param(_cut_out_photo().quantize(8), 'P', id='with-a-palette'),
])
def test_transparent_part_becomes_white(photo, mode):
    """A cut-out photo ends up on white, whatever the tool that made it."""
    upload = _save_and_open(photo)
    assert upload.mode == mode

    stored = on_white(upload)

    # Bug it catches: a plush shown on a black square.
    assert stored.mode == 'RGB'
    assert stored.getpixel((0, 0)) == WHITE
    assert stored.getpixel((3, 0)) == pytest.approx(GREY, abs=2)


def test_soft_edge_is_mixed_with_white():
    """A shadow or a soft edge keeps its shade instead of ending in a hard border."""
    half_transparent_black = Image.new('RGBA', (1, 1), (0, 0, 0, 128))

    assert on_white(half_transparent_black).getpixel((0, 0)) == pytest.approx((127, 127, 127), abs=1)


@pytest.mark.parametrize('mode', ['RGB', 'L', 'CMYK'])
def test_photo_with_a_background_keeps_its_colour(mode):
    """A common photo has nothing to fill, also one in greys or made for printing."""
    photo = Image.new('RGB', (1, 1), GREY).convert(mode)

    stored = on_white(photo)

    # Bug it catches: a photo that turns white, or that cannot be saved as a JPEG in RGB.
    assert stored.mode == 'RGB'
    assert stored.getpixel((0, 0)) == pytest.approx(GREY, abs=2)
