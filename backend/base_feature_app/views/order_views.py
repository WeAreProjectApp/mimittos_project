from django.contrib.auth import get_user_model
from django.db import transaction
from django.db.models import Prefetch
from django.db.models.query import prefetch_related_objects
from rest_framework import status
from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response

from base_feature_app.models import Order, OrderItem, OrderStatusHistory, PeluchSizePrice
from base_feature_app.serializers.order import (
    OrderCreateSerializer, OrderListSerializer, OrderDetailSerializer,
    OrderTrackingSerializer, OrderStatusUpdateSerializer, OrderTrackingUpdateSerializer,
)
from base_feature_app.services.order_service import OrderService
from base_feature_app.services.order_access_service import ORDER_ACCESS_ERROR, OrderAccessService
from base_feature_app.services.notification_service import NotificationService
from base_feature_app.utils.pagination import BoundedListPagination


@api_view(['POST'])
@permission_classes([AllowAny])
def create_order(request):
    serializer = OrderCreateSerializer(data=request.data, context={'request': request})
    if not serializer.is_valid():
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

    user = request.user if request.user.is_authenticated else None
    is_guest = False

    if user is None:
        User = get_user_model()
        customer_email = serializer.validated_data['customer_email']
        try:
            user = User.objects.get(email=customer_email)
        except User.DoesNotExist:
            user = None
            is_guest = True

    # Only business outcomes become 400. Any other failure (database, deploy
    # drift, bug) propagates as a logged 500 instead of passing as a buyer error.
    try:
        order = OrderService.create_order(serializer.validated_data, user=user)
    except ValueError as exc:
        # A personalization file was retired between validation and checkout.
        return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
    except PeluchSizePrice.DoesNotExist:
        # The size stopped being sold between validation and checkout.
        return Response(
            {'detail': 'Este tamaño ya no está disponible para este peluche. Actualiza tu carrito.'},
            status=status.HTTP_400_BAD_REQUEST,
        )

    return Response(
        {
            'order_number': order.order_number,
            'deposit_amount': order.deposit_amount,
            'balance_amount': order.balance_amount,
            'total_amount': order.total_amount,
            'is_guest': is_guest,
            **OrderAccessService.grant_access(order),
        },
        status=status.HTTP_201_CREATED,
    )


@api_view(['GET'])
@permission_classes([IsAuthenticated])
def my_orders(request):
    orders = Order.objects.filter(customer=request.user)
    serializer = OrderListSerializer(orders, many=True)
    return Response(serializer.data)


@api_view(['GET'])
@permission_classes([AllowAny])
def track_order(request, order_number: str):
    try:
        order = Order.objects.select_related('payment').prefetch_related(
            _read_items_prefetch(),
        ).get(order_number=order_number)
    except Order.DoesNotExist:
        return Response(ORDER_ACCESS_ERROR, status=status.HTTP_403_FORBIDDEN)

    if not OrderAccessService.has_access(request, order):
        return Response(ORDER_ACCESS_ERROR, status=status.HTTP_403_FORBIDDEN)

    serializer = OrderTrackingSerializer(order, context={'request': request})
    return Response(serializer.data)


def _read_items_prefetch():
    """Load item details and optional media in one query."""
    return Prefetch('items', queryset=OrderItem.objects.select_related(
        'peluch', 'size', 'color', 'huella_media', 'audio_media',
    ))


def _prefetch_order_detail(order):
    """Load response relations on the instance returned by the mutation."""
    prefetch_related_objects(
        [order],
        'payment',
        _read_items_prefetch(),
        Prefetch('status_history', queryset=OrderStatusHistory.objects.select_related('changed_by')),
    )


@api_view(['GET'])
@permission_classes([AllowAny])
def orders_list(request):
    if not request.user.is_authenticated or not request.user.is_staff:
        return Response({'detail': 'Admin access required.'}, status=status.HTTP_403_FORBIDDEN)

    qs = Order.objects.all()

    status_filter = request.query_params.get('status')
    if status_filter:
        qs = qs.filter(status=status_filter)

    city_filter = request.query_params.get('city')
    if city_filter:
        qs = qs.filter(city__icontains=city_filter)

    paginator = BoundedListPagination()
    page = paginator.paginate_queryset(qs.order_by('-created_at', '-id'), request)
    serializer = OrderListSerializer(page, many=True)
    return paginator.get_paginated_response(serializer.data)


@api_view(['GET'])
@permission_classes([AllowAny])
def order_detail_view(request, order_number: str):
    try:
        order = Order.objects.select_related('customer', 'payment').prefetch_related(
            _read_items_prefetch(),
            Prefetch('status_history', queryset=OrderStatusHistory.objects.select_related('changed_by')),
        ).get(order_number=order_number)
    except Order.DoesNotExist:
        return Response({'detail': 'Not found.'}, status=status.HTTP_404_NOT_FOUND)

    is_owner = request.user.is_authenticated and request.user.is_active and order.customer_id == request.user.pk
    is_admin = request.user.is_authenticated and request.user.is_active and request.user.is_staff
    if not is_owner and not is_admin:
        return Response({'detail': 'No tienes permiso para ver este pedido.'}, status=status.HTTP_403_FORBIDDEN)

    serializer = OrderDetailSerializer(order, context={'request': request})
    return Response(serializer.data)


@api_view(['PATCH'])
@permission_classes([AllowAny])
def update_order_status(request, order_number: str):
    if not request.user.is_authenticated or not request.user.is_staff:
        return Response({'detail': 'Admin access required.'}, status=status.HTTP_403_FORBIDDEN)

    try:
        order = Order.objects.get(order_number=order_number)
    except Order.DoesNotExist:
        return Response({'detail': 'Not found.'}, status=status.HTTP_404_NOT_FOUND)

    serializer = OrderStatusUpdateSerializer(data=request.data)
    if not serializer.is_valid():
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

    order = OrderService.update_status(
        order,
        serializer.validated_data['status'],
        changed_by=request.user,
        notes=serializer.validated_data.get('notes', ''),
    )
    _prefetch_order_detail(order)
    return Response(OrderDetailSerializer(order, context={'request': request}).data)


@api_view(['PATCH'])
@permission_classes([AllowAny])
@transaction.atomic
def update_order_tracking(request, order_number: str):
    if not request.user.is_authenticated or not request.user.is_staff:
        return Response({'detail': 'Admin access required.'}, status=status.HTTP_403_FORBIDDEN)

    try:
        # Locked, like in `update_status`: the order may be shipping at this very moment.
        order = Order.objects.select_for_update().get(order_number=order_number)
    except Order.DoesNotExist:
        return Response({'detail': 'Not found.'}, status=status.HTTP_404_NOT_FOUND)

    serializer = OrderTrackingUpdateSerializer(data=request.data)
    if not serializer.is_valid():
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

    previous = (order.tracking_number, order.shipping_carrier)
    order.tracking_number = serializer.validated_data['tracking_number']
    order.shipping_carrier = serializer.validated_data.get('shipping_carrier', order.shipping_carrier)
    order.save(update_fields=['tracking_number', 'shipping_carrier', 'updated_at'])
    # Before its first shipping there is nothing to say: the shipping email will carry the number.
    if (order.tracking_number, order.shipping_carrier) != previous and (
        order.status == Order.Status.SHIPPED
        or order.status_history.filter(previous_status=Order.Status.SHIPPED).exists()
    ):
        # Not a `partial`: Django writes the name of the function that failed, and a partial has none.
        transaction.on_commit(lambda: NotificationService.notify_tracking_saved(order), robust=True)

    _prefetch_order_detail(order)
    return Response(OrderDetailSerializer(order, context={'request': request}).data)
