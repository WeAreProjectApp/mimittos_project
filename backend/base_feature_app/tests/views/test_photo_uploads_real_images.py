"""Photo uploads processed by the real image library.

Most upload tests replace the image service with a mock or send a tiny picture,
so a new release of the image library could break people's photos unnoticed.
These tests send the kinds of files people upload and check what is stored.
"""
import io

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import override_settings
from django_attachments.models import Attachment
from easy_thumbnails.files import get_thumbnailer
from PIL import Image, ImageCms

from base_feature_app.models import PersonalizationMedia
from base_feature_app.tests.factories import PeluchFactory

TERRACOTTA = (200, 120, 90)
NAVY = (27, 42, 74)
WHITE = (255, 255, 255)
ORIENTATION_TAG = 0x0112


def _jpeg_photo(width, height):
    """Build a JPEG like the ones a phone camera produces."""
    buffer = io.BytesIO()
    Image.new('RGB', (width, height), TERRACOTTA).save(buffer, format='JPEG', quality=85)
    return SimpleUploadedFile('foto.jpg', buffer.getvalue(), content_type='image/jpeg')


def _camera_photo(width, height):
    """Build a JPEG with what a phone adds: rotation mark, camera name and colour profile."""
    exif = Image.Exif()
    exif[ORIENTATION_TAG] = 6  # The phone was held upright.
    exif[0x010F] = 'Phone camera'  # Make.
    buffer = io.BytesIO()
    Image.new('RGB', (width, height), TERRACOTTA).save(
        buffer,
        format='JPEG',
        quality=85,
        exif=exif,
        icc_profile=ImageCms.ImageCmsProfile(ImageCms.createProfile('sRGB')).tobytes(),
    )
    return SimpleUploadedFile('IMG_0001.jpg', buffer.getvalue(), content_type='image/jpeg')


def _photo_with_a_corner(width, height):
    """Build a picture whose top left quarter is navy, to see which way it ends up facing."""
    image = Image.new('RGB', (width, height), TERRACOTTA)
    image.paste(NAVY, (0, 0, width // 2, height // 2))
    return image


def _sideways_photo():
    """Build a JPEG taken with the phone upright: stored lying down, with the mark that says so."""
    exif = Image.Exif()
    exif[ORIENTATION_TAG] = 6
    buffer = io.BytesIO()
    _photo_with_a_corner(4032, 3024).save(buffer, format='JPEG', quality=85, exif=exif)
    return SimpleUploadedFile('IMG_0002.jpg', buffer.getvalue(), content_type='image/jpeg')


def _sideways_tiff():
    """Build a TIFF with the same mark: Pillow turns this format by itself while loading it."""
    buffer = io.BytesIO()
    _photo_with_a_corner(1600, 1200).save(buffer, format='TIFF', tiffinfo={ORIENTATION_TAG: 6})
    return SimpleUploadedFile('escaneo.tiff', buffer.getvalue(), content_type='image/tiff')


def _photo_with_unreadable_mark():
    """Build a JPEG whose camera data cannot be read, with a resolution so that Pillow does not hide it."""
    buffer = io.BytesIO()
    _photo_with_a_corner(1600, 1200).save(
        buffer, format='JPEG', quality=85, dpi=(72, 72), exif=b'Exif\x00\x00not camera data',
    )
    return SimpleUploadedFile('IMG_0003.jpg', buffer.getvalue(), content_type='image/jpeg')


def _text_named_as_photo():
    """Build a text file that only claims to be a photo."""
    return SimpleUploadedFile('foto.jpg', b'esto no es una foto', content_type='image/jpeg')


def _photo_cut_in_half():
    """Build a JPEG with a valid start and no end, like an interrupted upload."""
    content = _jpeg_photo(1600, 1200).read()
    return SimpleUploadedFile('foto.jpg', content[:len(content) // 2], content_type='image/jpeg')


def _half_transparent_png(width, height, colours=None):
    """Build a PNG whose left half is fully transparent, with a palette if `colours` is given."""
    image = Image.new('RGBA', (width, height), (*TERRACOTTA, 255))
    image.paste((0, 0, 0, 0), (0, 0, width // 2, height))
    if colours:
        image = image.quantize(colours)
    buffer = io.BytesIO()
    image.save(buffer, format='PNG')
    return SimpleUploadedFile('dibujo.png', buffer.getvalue(), content_type='image/png')


def _read_image(path):
    """Decode a stored file completely, so a truncated or corrupt one fails here."""
    image = Image.open(path)
    image.load()
    return image


@pytest.mark.django_db
@pytest.mark.parametrize(('width', 'height', 'stored_size'), [
    pytest.param(6000, 4000, (1200, 800), id='24-megapixel-landscape'),
    pytest.param(3024, 4032, (900, 1200), id='12-megapixel-portrait'),
    pytest.param(800, 600, (800, 600), id='small-photo-keeps-its-size'),
])
def test_customer_jpeg_is_stored_within_the_size_limit(api_client, tmp_path, width, height, stored_size):
    """A customer's photo is stored as a JPEG of at most 1200 px per side."""
    with override_settings(MEDIA_ROOT=str(tmp_path)):
        response = api_client.post(
            '/api/media/upload/',
            {'file': _jpeg_photo(width, height), 'media_type': 'huella_image'},
            format='multipart',
        )

        assert response.status_code == 201
        stored = _read_image(PersonalizationMedia.objects.get(pk=response.data['media_id']).file.path)

    # Bug it catches: a library release that rejects, distorts or recolours large photos.
    assert stored.format == 'JPEG'
    assert stored.size == stored_size
    assert stored.getpixel((stored.width // 2, stored.height // 2)) == pytest.approx(TERRACOTTA, abs=6)


@pytest.mark.django_db
def test_customer_camera_photo_is_stored_within_the_size_limit(api_client, tmp_path):
    """A photo straight from a phone, with its camera data, is stored like any other JPEG."""
    with override_settings(MEDIA_ROOT=str(tmp_path)):
        response = api_client.post(
            '/api/media/upload/',
            {'file': _camera_photo(4032, 3024), 'media_type': 'huella_image'},
            format='multipart',
        )

        assert response.status_code == 201
        stored = _read_image(PersonalizationMedia.objects.get(pk=response.data['media_id']).file.path)

    # Bug it catches: a library release that chokes on camera data or on the colour profile.
    assert stored.format == 'JPEG'
    assert stored.size == (900, 1200)
    assert stored.getpixel((stored.width // 2, stored.height // 2)) == pytest.approx(TERRACOTTA, abs=6)


@pytest.mark.django_db
@pytest.mark.parametrize(('build_upload', 'stored_size', 'corner_at'), [
    pytest.param(_sideways_photo, (900, 1200), (675, 300), id='phone-held-upright'),
    pytest.param(_sideways_tiff, (900, 1200), (675, 300), id='tiff-is-turned-only-once'),
    pytest.param(_photo_with_unreadable_mark, (1200, 900), (300, 225), id='unreadable-mark-is-ignored'),
])
def test_customer_photo_is_stored_the_way_it_was_taken(api_client, tmp_path, build_upload, stored_size, corner_at):
    """The shop makes the paw print from this photo, so it cannot be stored lying down."""
    with override_settings(MEDIA_ROOT=str(tmp_path)):
        response = api_client.post(
            '/api/media/upload/',
            {'file': build_upload(), 'media_type': 'huella_image'},
            format='multipart',
        )

        assert response.status_code == 201
        stored = _read_image(PersonalizationMedia.objects.get(pk=response.data['media_id']).file.path)

    # Bug it catches: a photo whose rotation mark is thrown away without turning the photo.
    assert stored.size == stored_size
    assert stored.getpixel(corner_at) == pytest.approx(NAVY, abs=6)


@pytest.mark.django_db
@pytest.mark.parametrize(
    'build_upload', [_text_named_as_photo, _photo_cut_in_half], ids=['not-an-image', 'cut-in-half'],
)
def test_customer_damaged_photo_is_refused_and_leaves_nothing(api_client, tmp_path, build_upload):
    """A damaged file is refused and leaves neither a record nor a file behind."""
    with override_settings(MEDIA_ROOT=str(tmp_path)):
        response = api_client.post(
            '/api/media/upload/',
            {'file': build_upload(), 'media_type': 'huella_image'},
            format='multipart',
        )

    # Bug it catches: a damaged photo stored as if it were fine, or turned into a server error.
    assert response.status_code == 400
    assert PersonalizationMedia.objects.count() == 0
    assert list(tmp_path.rglob('*')) == []


@pytest.mark.django_db
@pytest.mark.parametrize('colours', [
    pytest.param(None, id='as-it-was-drawn'),
    pytest.param(16, id='shrunk-to-a-palette'),
])
def test_customer_transparent_png_is_stored_on_white(api_client, tmp_path, colours):
    """Transparent areas of a customer's PNG become white and the drawing keeps its colour."""
    with override_settings(MEDIA_ROOT=str(tmp_path)):
        response = api_client.post(
            '/api/media/upload/',
            {'file': _half_transparent_png(2400, 1600, colours), 'media_type': 'huella_image'},
            format='multipart',
        )

        assert response.status_code == 201
        stored = _read_image(PersonalizationMedia.objects.get(pk=response.data['media_id']).file.path)

    # Bug it catches: transparency stored as black, or lost together with the drawing.
    assert stored.format == 'JPEG'
    assert stored.size == (1200, 800)
    assert stored.getpixel((300, 400)) == pytest.approx(WHITE, abs=6)
    assert stored.getpixel((900, 400)) == pytest.approx(TERRACOTTA, abs=6)


@pytest.mark.django_db
def test_large_hero_photo_is_stored_reduced(admin_client, tmp_path):
    """The home page photo is stored as a JPEG of at most 1400 px per side."""
    with override_settings(MEDIA_ROOT=str(tmp_path)):
        response = admin_client.post(
            '/api/content/hero-image/upload/', {'image': _jpeg_photo(4200, 2800)}, format='multipart',
        )

        assert response.status_code == 200
        stored_files = list((tmp_path / 'site').glob('hero-*.jpg'))
        assert [f'/media/site/{path.name}' for path in stored_files] == [response.data['image_url']]
        stored = _read_image(stored_files[0])

    # Bug it catches: a home page photo rejected, distorted or stored at full size.
    assert stored.format == 'JPEG'
    assert stored.size == (1400, 933)
    assert stored.getpixel((700, 466)) == pytest.approx(TERRACOTTA, abs=6)


@pytest.mark.django_db
def test_hero_photo_is_stored_the_way_it_was_taken(admin_client, tmp_path):
    """A home page photo taken with the phone upright stays upright."""
    with override_settings(MEDIA_ROOT=str(tmp_path)):
        response = admin_client.post(
            '/api/content/hero-image/upload/', {'image': _sideways_photo()}, format='multipart',
        )

        assert response.status_code == 200
        stored = _read_image(next((tmp_path / 'site').glob('hero-*.jpg')))

    # Bug it catches: a home page photo that everyone sees lying on its side.
    assert stored.size == (1050, 1400)
    assert stored.getpixel((787, 350)) == pytest.approx(NAVY, abs=6)


@pytest.mark.django_db
def test_cut_out_hero_photo_is_stored_on_white(admin_client, tmp_path):
    """A home page photo without background gets a white one."""
    with override_settings(MEDIA_ROOT=str(tmp_path)):
        response = admin_client.post(
            '/api/content/hero-image/upload/', {'image': _half_transparent_png(1000, 600)}, format='multipart',
        )

        assert response.status_code == 200
        stored = _read_image(next((tmp_path / 'site').glob('hero-*.jpg')))

    # Bug it catches: a home page photo on a black background.
    assert stored.getpixel((250, 300)) == pytest.approx(WHITE, abs=6)
    assert stored.getpixel((750, 300)) == pytest.approx(TERRACOTTA, abs=6)


@pytest.mark.django_db
def test_catalog_photo_is_stored_the_way_it_was_taken(admin_client, tmp_path):
    """A plush photo taken with the phone upright stays upright in the catalog."""
    peluch = PeluchFactory()

    with override_settings(MEDIA_ROOT=str(tmp_path)):
        response = admin_client.post(
            f'/api/peluches/{peluch.slug}/gallery/', {'image': _sideways_photo()}, format='multipart',
        )

        assert response.status_code == 201
        stored = _read_image(Attachment.objects.get(pk=response.data['id']).file.path)

    # Bug it catches: a product shown lying on its side.
    assert stored.size == (1050, 1400)
    assert stored.getpixel((787, 350)) == pytest.approx(NAVY, abs=6)


@pytest.mark.django_db
@pytest.mark.parametrize(('build_upload', 'left_half'), [
    pytest.param(_jpeg_photo, TERRACOTTA, id='jpeg'),
    pytest.param(_half_transparent_png, WHITE, id='transparent-png'),
])
def test_catalog_photo_is_stored_with_its_panel_thumbnail(admin_client, tmp_path, build_upload, left_half):
    """A photo added from the panel is reduced to 1400 px, on white, and gets its 100 px thumbnail."""
    peluch = PeluchFactory()

    with override_settings(MEDIA_ROOT=str(tmp_path)):
        response = admin_client.post(
            f'/api/peluches/{peluch.slug}/gallery/',
            {'image': build_upload(2800, 2100)},
            format='multipart',
        )

        assert response.status_code == 201
        attachment = Attachment.objects.get(pk=response.data['id'])
        stored = _read_image(attachment.file.path)
        thumbnail = _read_image(
            get_thumbnailer(attachment.file).get_thumbnail({'crop': True, 'size': (100, 100)}).path,
        )

    # Bug it catches: a cut-out plush on a black square, or photos and thumbnails broken by a library upgrade.
    assert stored.format == 'JPEG'
    assert stored.size == (1400, 1050)
    assert (attachment.image_width, attachment.image_height) == (1400, 1050)
    assert stored.getpixel((350, 525)) == pytest.approx(left_half, abs=6)
    assert stored.getpixel((1050, 525)) == pytest.approx(TERRACOTTA, abs=6)
    assert thumbnail.size == (100, 100)
    assert thumbnail.getpixel((75, 50)) == pytest.approx(TERRACOTTA, abs=6)


@pytest.mark.django_db
def test_admin_transparent_png_keeps_transparency_in_its_thumbnail(tmp_path):
    """A PNG attached from the Django admin is kept as it is, so its thumbnail stays transparent."""
    with override_settings(MEDIA_ROOT=str(tmp_path)):
        attachment = Attachment.objects.create(
            library=PeluchFactory().gallery, file=_half_transparent_png(2400, 1600),
        )
        thumbnail = _read_image(
            get_thumbnailer(attachment.file).get_thumbnail({'crop': True, 'size': (100, 100)}).path,
        )

    # Bug it catches: transparent drawings that end up with a black or broken thumbnail.
    assert (attachment.image_width, attachment.image_height) == (2400, 1600)
    assert thumbnail.format == 'PNG'
    assert thumbnail.size == (100, 100)
    assert thumbnail.getpixel((25, 50))[3] == 0
    assert thumbnail.getpixel((75, 50)) == pytest.approx((*TERRACOTTA, 255), abs=3)
