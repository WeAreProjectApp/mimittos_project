import pytest
from django.contrib.auth import get_user_model
from django.urls import reverse
from django_attachments.models import Library
from rest_framework import status

from base_feature_app.models import Product, Sale, SoldProduct


@pytest.fixture
def gallery(db):
    return Library.objects.create(title='Permission Test Gallery')


@pytest.fixture
def product(gallery):
    return Product.objects.create(
        title='Permission Product',
        category='Cat',
        sub_category='Sub',
        description='Desc',
        price=10,
        gallery=gallery,
    )


@pytest.fixture
def sale(product):
    sold = SoldProduct.objects.create(product=product, quantity=2)
    s = Sale.objects.create(
        email='buyer@example.com',
        address='Addr',
        city='City',
        state='State',
        postal_code='123',
    )
    s.sold_products.add(sold)
    return s


@pytest.fixture
def sale_payload(product):
    return {
        'email': 'buyer@example.com',
        'address': 'Addr',
        'city': 'City',
        'state': 'State',
        'postal_code': '123',
        'sold_products': [{'product_id': product.id, 'quantity': 1}],
    }


@pytest.mark.django_db
def test_sale_detail_requires_staff(api_client, sale):
    response = api_client.get(reverse('sale-detail', kwargs={'sale_id': sale.id}))

    assert response.status_code == status.HTTP_403_FORBIDDEN


@pytest.mark.django_db
def test_user_detail_requires_staff(api_client):
    User = get_user_model()
    user = User.objects.create_user(email='target@example.com', password='pass1234')

    response = api_client.get(reverse('user-detail', kwargs={'user_id': user.id}))

    assert response.status_code == status.HTTP_403_FORBIDDEN


@pytest.mark.django_db
@pytest.mark.parametrize(('caller', 'detail'), [
    ('api_client', 'Authentication required.'),
    ('authenticated_client', 'Admin access required.'),
])
def test_create_sale_requires_staff(request, caller, detail, sale_payload):
    """Fails if this endpoint does not ask for the same as the rest of the sales ones."""
    response = request.getfixturevalue(caller).post(reverse('create-sale'), sale_payload, format='json')

    assert response.status_code == status.HTTP_403_FORBIDDEN
    assert response.json() == {'detail': detail}
    assert Sale.objects.count() == 0


@pytest.mark.django_db
def test_create_sale_returns_201_with_valid_payload(admin_client, sale_payload):
    response = admin_client.post(reverse('create-sale'), sale_payload, format='json')

    assert response.status_code == status.HTTP_201_CREATED
    assert Sale.objects.count() == 1


@pytest.mark.django_db
@pytest.mark.parametrize('id_offset', [0, 999])
def test_sale_detail_rejects_authenticated_customer(authenticated_client, sale, id_offset):
    """Keep another buyer's sale data behind staff authorization."""
    response = authenticated_client.get(reverse('sale-detail', kwargs={'sale_id': sale.pk + id_offset}))

    assert response.status_code == status.HTTP_403_FORBIDDEN
    assert response.json() == {'detail': 'Admin access required.'}
    sale.refresh_from_db()
    assert (sale.email, sale.address, sale.sold_products.count()) == ('buyer@example.com', 'Addr', 1)
