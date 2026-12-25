from calendar import monthrange
from datetime import date, datetime, time, timedelta
from decimal import Decimal

from django.utils import timezone
from drf_spectacular.utils import extend_schema
from rest_framework import serializers
from rest_framework.response import Response

from common_api.models import SubscriptionPlan
from .models import CustomerSubscription, SubscriptionCheckout, test_checkout_enabled
from .views import MobileAuthenticatedView, error_response, validation_response


State = SubscriptionCheckout.State
TEST_METHODS = {"test_approved": State.SUCCEEDED, "test_declined": State.DECLINED, "cancel": State.CANCELLED}


class QuoteRequestSerializer(serializers.Serializer):
    request_id = serializers.UUIDField()
    plan_id = serializers.IntegerField(min_value=1, max_value=9223372036854775807)


class ConfirmRequestSerializer(serializers.Serializer):
    test_method = serializers.ChoiceField(choices=list(TEST_METHODS))
    expected_total = serializers.DecimalField(max_digits=20, decimal_places=2, min_value=Decimal("0.00"))


class CheckoutReceiptSerializer(serializers.Serializer):
    request_id = serializers.UUIDField()
    plan_id = serializers.IntegerField()
    plan_name = serializers.CharField()
    monthly_price = serializers.DecimalField(max_digits=20, decimal_places=2)
    duration_months = serializers.IntegerField()
    total_price = serializers.DecimalField(max_digits=20, decimal_places=2)
    currency = serializers.CharField(default="KZT")
    is_test = serializers.BooleanField(default=True)
    status = serializers.ChoiceField(choices=State.choices)
    valid_until = serializers.DateTimeField()
    expires_on = serializers.DateField(help_text="Последний день действия при успешной оплате, включительно")
    completed_at = serializers.DateTimeField(allow_null=True)


def subscription_expiry(start, months):
    year, index = divmod(start.month - 1 + months, 12)
    year += start.year
    last_day = monthrange(year, index + 1)[1]
    if start.day > last_day:
        return date(year, index + 1, last_day)
    return date(year, index + 1, start.day) - timedelta(days=1)


def subscription_blocks_purchase(subscription, today):
    return subscription is not None and (subscription.expires_at is None or subscription.expires_at >= today)


def checkout_error(serializer):
    if not test_checkout_enabled():
        return error_response(503, "CHECKOUT_DISABLED", "Тестовая оплата отключена")
    if not isinstance(serializer.initial_data, dict) or set(serializer.initial_data) - set(serializer.fields):
        return error_response(400, "UNSUPPORTED_FIELD", "Допустимы только поля тестовой оплаты. Не передавайте данные карты.")
    if not serializer.is_valid():
        return validation_response(serializer.errors)


def receipt(order, status=200):
    data = CheckoutReceiptSerializer(order).data
    if order.status == State.QUOTED and timezone.now() >= order.valid_until:
        data["status"] = State.EXPIRED
    return Response(data, status=status)


def subscription_conflict():
    return error_response(409, "SUBSCRIPTION_EXISTS", "Дождитесь окончания текущей подписки")


def missing_order():
    return error_response(404, "CHECKOUT_NOT_FOUND", "Заказ не найден")


class SubscriptionQuoteView(MobileAuthenticatedView):
    @extend_schema(tags=["5. Аккаунт"], summary="Тестовая подписка: рассчитать стоимость за весь срок без списания",
                   request=QuoteRequestSerializer, responses={201: CheckoutReceiptSerializer, 200: CheckoutReceiptSerializer,
                                                              400: None, 404: None, 409: None, 503: None})
    def post(self, request):
        serializer = QuoteRequestSerializer(data=request.data)
        error = checkout_error(serializer)
        if error is not None:
            return error
        data = serializer.validated_data
        previous = SubscriptionCheckout.objects.filter(customer=self.customer, request_id=data["request_id"]).first()
        if previous:
            if previous.plan_id != data["plan_id"]:
                return error_response(409, "REQUEST_CONFLICT", "Этот request_id уже использован для другого тарифа")
            return receipt(previous)
        plan = SubscriptionPlan.objects.filter(pk=data["plan_id"], is_archived=False).first()
        if not plan:
            return error_response(404, "PLAN_NOT_FOUND", "Тариф недоступен")
        if not plan.duration_months or plan.monthly_price <= 0:
            return error_response(409, "PLAN_UNAVAILABLE", "Для покупки нужны положительная цена и срок")
        now = timezone.localtime()
        today = now.date()
        if subscription_blocks_purchase(CustomerSubscription.objects.filter(customer=self.customer).first(), today):
            return subscription_conflict()
        midnight = timezone.make_aware(datetime.combine(today + timedelta(days=1), time.min))
        order = SubscriptionCheckout.objects.create(
            customer=self.customer, request_id=data["request_id"], plan_id=plan.pk, plan_name=plan.name,
            monthly_price=plan.monthly_price, duration_months=plan.duration_months,
            valid_until=min(now + timedelta(minutes=15), midnight),
            expires_on=subscription_expiry(today, plan.duration_months),
        )
        return receipt(order, 201)


class SubscriptionReceiptView(MobileAuthenticatedView):
    @extend_schema(tags=["5. Аккаунт"], summary="Проверить результат тестовой покупки после потери ответа",
                   responses={200: CheckoutReceiptSerializer, 404: None})
    def get(self, request, request_id):
        order = SubscriptionCheckout.objects.filter(customer=self.customer, request_id=request_id).first()
        return receipt(order) if order else missing_order()


class SubscriptionConfirmView(MobileAuthenticatedView):
    @extend_schema(tags=["5. Аккаунт"], summary="Подтвердить или отменить тестовую покупку без банковской карты",
                   description="Только test_approved, test_declined или cancel. Не отправлять PAN, срок карты или CVV.",
                   request=ConfirmRequestSerializer, responses={200: CheckoutReceiptSerializer, 400: None, 402: None,
                                                                404: None, 409: None, 503: None})
    def post(self, request, request_id):
        serializer = ConfirmRequestSerializer(data=request.data)
        error = checkout_error(serializer)
        if error is not None:
            return error
        data = serializer.validated_data
        order = SubscriptionCheckout.objects.select_for_update().filter(customer=self.customer, request_id=request_id).first()
        if not order:
            return missing_order()
        if data["expected_total"] != order.total_price:
            return error_response(409, "PRICE_CHANGED", "Обновите расчёт стоимости", "expected_total")
        outcome = TEST_METHODS[data["test_method"]]
        if order.status == State.QUOTED:
            plan = SubscriptionPlan.objects.select_for_update().filter(pk=order.plan_id, is_archived=False).first()
            subscription = CustomerSubscription.objects.select_for_update().filter(customer=self.customer).first()
            now = timezone.now()
            if now >= order.valid_until:
                return error_response(409, "QUOTE_EXPIRED", "Срок расчёта истёк")
            if outcome != State.CANCELLED:
                if not plan or (plan.name, plan.duration_months, plan.monthly_price) != (
                    order.plan_name, order.duration_months, order.monthly_price
                ):
                    return error_response(409, "PLAN_CHANGED", "Тариф изменился; запросите новый расчёт")
                if subscription_blocks_purchase(subscription, timezone.localdate(now)):
                    return subscription_conflict()
            order.status = outcome
            order.completed_at = now
            order.save(update_fields=["status", "completed_at"])
            if outcome == State.SUCCEEDED:
                # MobileAuthenticatedView locks this customer for the entire transaction.
                CustomerSubscription.objects.update_or_create(customer=self.customer, defaults={
                    "plan_name": order.plan_name, "status": CustomerSubscription.Status.ACTIVE,
                    "expires_at": order.expires_on, "test_checkout": order,
                })
        elif order.status != outcome:
            return error_response(409, "REQUEST_CONFLICT", "Заказ уже завершён с другим результатом")
        if order.status == State.DECLINED:
            return error_response(402, "TEST_CARD_DECLINED", "Тестовая оплата отклонена")
        return receipt(order)
