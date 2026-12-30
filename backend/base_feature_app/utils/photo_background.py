"""Put a photo without background on white.

The site stores its photos as JPEG, which has no transparency. Converting a cut-out photo as it is
shows the colour that was hidden behind it, usually black.
"""
from PIL import Image

WHITE = (255, 255, 255)


def on_white(image):
    """Return the photo in RGB, with white wherever it was transparent."""
    if image.mode in ('P', 'PA') and image.has_transparency_data:
        image = image.convert('RGBA')
    if image.mode in ('RGBA', 'LA'):
        # The photo is its own mask. Taking its alpha band apart, or reducing it before this, would
        # keep one more full-size copy in a worker with little memory.
        background = Image.new('RGB', image.size, WHITE)
        background.paste(image, mask=image)
        return background
    return image if image.mode == 'RGB' else image.convert('RGB')
