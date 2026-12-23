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
WHITE = (255, 255, 255)


def _jpeg_photo(width, height):
    """Build a JPEG like the ones a phone camera produces."""
    buffer = io.BytesIO()
    Image.new('RGB', (width, height), TERRACOTTA).save(buffer, format='JPEG', quality=85)
    return SimpleUploadedFile('foto.jpg', buffer.getvalue(), content_type='image/jpeg')


def _camera_photo(width, height):
    """Build a JPEG with what a phone adds: rotation mark, camera name and colour profile."""
    exif = Image.Exif()
    exif[0x0112] = 6  # Orientation: the phone was held upright.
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


def _text_named_as_photo():
    """Build a text file that only claims to be a photo."""
    return SimpleUploadedFile('foto.jpg', b'esto no es una foto', content_type='image/jpeg')


def _photo_cut_in_half():
    """Build a JPEG with a valid start and no end, like an interrupted upload."""
    content = _jpeg_photo(1600, 1200).read()
    return SimpleUploadedFile('foto.jpg', content[:len(content) // 2], content_type='image/jpeg')


def _half_transparent_png(width, height):
    """Build a PNG whose left half is fully transparent."""
    image = Image.new('RGBA', (width, height), (*TERRACOTTA, 255))
    image.paste((0, 0, 0, 0), (0, 0, width // 2, height))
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
    # The sides are compared sorted: which way the photo ends up facing is not checked here.
    assert stored.format == 'JPEG'
    assert sorted(stored.size) == [900, 1200]
    assert stored.getpixel((stored.width // 2, stored.height // 2)) == pytest.approx(TERRACOTTA, abs=6)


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
def test_customer_transparent_png_is_stored_on_white(api_client, tmp_path):
    """Transparent areas of a customer's PNG become white and the drawing keeps its colour."""
    with override_settings(MEDIA_ROOT=str(tmp_path)):
        response = api_client.post(
            '/api/media/upload/',
            {'file': _half_transparent_png(2400, 1600), 'media_type': 'huella_image'},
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
@pytest.mark.parametrize('build_upload', [_jpeg_photo, _half_transparent_png], ids=['jpeg', 'transparent-png'])
def test_catalog_photo_is_stored_with_its_panel_thumbnail(admin_client, tmp_path, build_upload):
    """A photo added from the panel is reduced to 1400 px and gets its 100 px thumbnail."""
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

    # Bug it catches: catalog photos or panel thumbnails broken by a library upgrade.
    assert stored.format == 'JPEG'
    assert stored.size == (1400, 1050)
    assert (attachment.image_width, attachment.image_height) == (1400, 1050)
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
