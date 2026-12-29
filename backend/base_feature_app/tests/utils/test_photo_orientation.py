"""The rotation mark of a photo, for each value that the EXIF standard defines."""
import io

import pytest
from PIL import Image

from base_feature_app.utils.photo_orientation import apply_turn, read_turn

BLACK = (0, 0, 0)
RED = (255, 0, 0)


def _open_marked_photo(orientation):
    """Open a 3x2 photo whose first stored pixel is red, with that rotation mark."""
    exif = Image.Exif()
    exif[0x0112] = orientation
    photo = Image.new('RGB', (3, 2), BLACK)
    photo.putpixel((0, 0), RED)
    buffer = io.BytesIO()
    photo.save(buffer, format='PNG', exif=exif)
    return Image.open(buffer)


# The standard says on which visual side the first row and the first column go, so it
# also says in which corner the first stored pixel ends up.
@pytest.mark.parametrize(('orientation', 'upright_size', 'first_pixel_at'), [
    pytest.param(1, (3, 2), (0, 0), id='already-upright'),
    pytest.param(2, (3, 2), (2, 0), id='mirrored'),
    pytest.param(3, (3, 2), (2, 1), id='upside-down'),
    pytest.param(4, (3, 2), (0, 1), id='mirrored-upside-down'),
    pytest.param(5, (2, 3), (0, 0), id='mirrored-lying-left'),
    pytest.param(6, (2, 3), (1, 0), id='phone-held-upright'),
    pytest.param(7, (2, 3), (1, 2), id='mirrored-lying-right'),
    pytest.param(8, (2, 3), (0, 2), id='phone-held-upright-the-other-way'),
])
def test_marked_photo_is_turned_upright(orientation, upright_size, first_pixel_at):
    """Each mark turns the photo the way the standard says."""
    photo = _open_marked_photo(orientation)

    upright = apply_turn(photo, read_turn(photo))

    # Bug it catches: a photo turned to the wrong side, or a mirrored selfie left mirrored.
    assert upright.size == upright_size
    assert upright.getpixel(first_pixel_at) == RED
