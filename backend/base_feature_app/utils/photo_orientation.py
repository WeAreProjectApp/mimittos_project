"""Keep a photo facing the way it was taken.

A phone stores the photo lying down and adds a mark (EXIF orientation) that says how to turn it.
Saving the photo again loses the mark, so the pixels have to be turned.
"""
from PIL import ExifTags, Image

# Turn for each value of the mark. 1 means that the photo is already upright.
_TURNS = {
    2: Image.Transpose.FLIP_LEFT_RIGHT,
    3: Image.Transpose.ROTATE_180,
    4: Image.Transpose.FLIP_TOP_BOTTOM,
    5: Image.Transpose.TRANSPOSE,
    6: Image.Transpose.ROTATE_270,
    7: Image.Transpose.TRANSVERSE,
    8: Image.Transpose.ROTATE_90,
}


def read_turn(image):
    """Return the turn an opened photo needs, or None.

    Call it before converting the photo or pasting it on a background, which lose the mark,
    and after checking its size, because it decodes the whole photo.
    """
    # Pillow turns a TIFF by itself while loading it: reading its mark before that would turn it twice.
    image.load()
    try:
        return _TURNS.get(image.getexif().get(ExifTags.Base.Orientation))
    except Exception:
        # An unreadable mark is no reason to refuse the photo.
        return None


def apply_turn(image, turn):
    """Turn a photo as `read_turn` said. Do it once it has been reduced: it copies every pixel."""
    return image if turn is None else image.transpose(turn)
