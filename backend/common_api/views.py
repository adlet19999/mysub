import logging
import re
from datetime import date, timedelta
from uuid import uuid4

import jwt
from django.contrib.auth import authenticate
from django.contrib.auth.models import User
from django.contrib.auth.password_validation import validate_password
from django.contrib.auth.tokens import default_token_generator
from django.core.exceptions import ValidationError
from django.core.mail import send_mail
from django.db import transaction
from django.db.models import Case, Count, F, Max, Q, Sum, When
from django.conf import settings
from django.utils import timezone
from django.utils.encoding import force_bytes, force_str
from django.utils.http import urlsafe_base64_decode, urlsafe_base64_encode
from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from .models import BusinessCategory, PartnerProfile, SubscriptionPlan


logger = logging.getLogger(__name__)

PHONE_RU_RE = re.compile(r"^\+7\d{10}$")


def normalize_ru_phone(raw_phone: str) -> str:
	cleaned = re.sub(r"[\s\-()]", "", raw_phone or "")
	return cleaned


def issue_admin_token(user: User) -> str:
	now = timezone.now()
	return jwt.encode(
		{
			"sub": str(user.id),
			"type": "admin",
			"iat": now,
			"exp": now + timedelta(hours=8),
		},
		settings.SECRET_KEY,
		algorithm="HS256",
	)


def get_admin_user(request):
	auth_header = request.headers.get("Authorization", "")
	scheme, _, raw_token = auth_header.partition(" ")
	if scheme.lower() != "bearer" or not raw_token:
		return None
	try:
		payload = jwt.decode(raw_token, settings.SECRET_KEY, algorithms=["HS256"])
	except jwt.PyJWTError:
		return None
	if payload.get("type") != "admin":
		return None
	return User.objects.filter(id=payload.get("sub"), is_active=True, is_staff=True).first()


def serialize_admin_subscription(subscription):
	from mobile_api.models import test_checkout_enabled

	if subscription is None:
		return None
	if subscription.test_checkout_id and not test_checkout_enabled():
		return None
	return {
		"id": subscription.id,
		"is_test": subscription.test_checkout_id is not None,
		"plan_name": subscription.plan_name,
		"status": subscription.status,
		"expires_at": subscription.expires_at.isoformat() if subscription.expires_at else None,
	}


def serialize_subscription_plan(plan):
	return {
		"id": plan.id,
		"name": plan.name,
		"monthly_price": plan.monthly_price,
		"duration_months": plan.duration_months,
		"description": plan.description,
		"is_archived": plan.is_archived,
	}


def serialize_business_category(category):
	return {"id": category.id, "name": category.name, "is_archived": category.is_archived, "allows_group_services": category.allows_group_services}


class HealthView(APIView):
	def get(self, request):
		return Response({"ok": True, "service": "django-backend"})


class BusinessCategoryListView(APIView):
	def get(self, request):
		return Response({"categories": [serialize_business_category(category) for category in BusinessCategory.objects.filter(is_archived=False)]})


def resolve_catalog_city(raw_city):
	from mobile_api.models import City

	value = str(raw_city or "").strip().casefold()
	if not value:
		return None
	for name in City.objects.filter(is_active=True).values_list("name", flat=True):
		if name.strip().casefold() == value:
			return name
	return None


class CityListView(APIView):
	def get(self, request):
		from mobile_api.models import City

		cities = City.objects.filter(is_active=True).order_by("display_order", "name")
		return Response({"cities": [{"id": city.id, "name": city.name} for city in cities]})


class PublicStatsView(APIView):
	"""Обезличенные счётчики для публичной главной страницы сайта."""

	def get(self, request):
		from mobile_api.models import CustomerSubscription
		from partner_api.models import Booking, Service

		partners = PartnerProfile.objects.filter(user_type="partner", user__is_active=True)
		subscriptions = CustomerSubscription.available().filter(
			customer__user__is_active=True, status=CustomerSubscription.Status.ACTIVE,
		).filter(Q(expires_at__isnull=True) | Q(expires_at__gte=timezone.localdate()))
		return Response({
			"partners": partners.count(),
			"services": Service.objects.filter(is_active=True, partner_profile__in=partners).count(),
			"subscriptions": subscriptions.count(),
			"bookings": Booking.objects.filter(partner_profile__in=partners).count(),
		})


class AuthRegisterView(APIView):
	def post(self, request):
		full_name = (request.data.get("full_name") or "").strip()
		phone = normalize_ru_phone((request.data.get("phone") or "").strip())
		email = (request.data.get("email") or "").strip().lower()
		password = request.data.get("password") or ""
		user_type = ((request.data.get("user_type") or "partner").strip().lower())
		company_name = (request.data.get("company_name") or "").strip()
		address = (request.data.get("address") or "").strip()
		business_category = (request.data.get("business_category") or "").strip()
		raw_city = (request.data.get("city") or "").strip()
		city = ""
		if user_type == "partner" and raw_city:
			city = resolve_catalog_city(raw_city)
			if not city:
				return Response({"message": "Выберите город из справочника"}, status=status.HTTP_400_BAD_REQUEST)

		if user_type == "partner" and business_category and not BusinessCategory.objects.filter(name=business_category, is_archived=False).exists():
			return Response({"message": "Выберите доступную категорию бизнеса"}, status=status.HTTP_400_BAD_REQUEST)

		if not full_name or not phone or not email or not password:
			return Response({"message": "full_name, phone, email, password обязательны"}, status=400)

		if not PHONE_RU_RE.match(phone):
			return Response({"message": "Телефон должен быть в формате +7XXXXXXXXXX"}, status=400)

		if User.objects.filter(username=email).exists():
			return Response({"message": "Пользователь уже существует"}, status=409)

		user = User.objects.create_user(
			username=email,
			email=email,
			password=password,
			first_name=full_name,
		)
		PartnerProfile.objects.create(
			user=user,
			phone=phone,
			user_type=user_type,
			company_name=company_name,
			address=address,
			city=city,
			business_category=business_category,
		)

		return Response(
			{
				"ok": True,
				"user": {
					"id": user.id,
					"username": user.username,
					"email": user.email,
					"phone": phone,
					"user_type": user_type,
					"company_name": company_name,
					"address": address,
					"city": city,
					"business_category": business_category,
				},
			},
			status=status.HTTP_201_CREATED,
		)


class AuthLoginView(APIView):
	def post(self, request):
		username = (request.data.get("username") or "").strip().lower()
		password = request.data.get("password") or ""

		if not username or not password:
			return Response({"message": "username и password обязательны"}, status=400)

		user = authenticate(request, username=username, password=password)
		if user is None:
			inactive_user = (
				User.objects.filter(username__iexact=username, is_active=False).first()
				or User.objects.filter(email__iexact=username, is_active=False).first()
			)
			if inactive_user and inactive_user.check_password(password):
				from partner_api.models import Manager

				is_archived_manager = Manager.objects.filter(email__iexact=inactive_user.email, is_active=False).exists()
				if is_archived_manager:
					return Response({"message": "Аккаунт менеджера заблокирован"}, status=403)
			return Response({"message": "Неверный логин или пароль"}, status=401)

		profile = getattr(user, "partner_profile", None)
		user_type = profile.user_type if profile else "partner"
		must_change_password = profile.must_change_password if profile else False
		if user_type == "manager":
			from partner_api.models import Manager

			is_archived = Manager.objects.filter(email__iexact=user.email, is_active=False).exists()
			if is_archived:
				return Response({"message": "Аккаунт менеджера заблокирован"}, status=403)
		phone = profile.phone if profile else "+7"
		company_name = profile.company_name if profile else ""
		address = profile.address if profile else ""
		business_category = profile.business_category if profile else ""

		return Response(
			{
				"ok": True,
				"access": f"access_{uuid4().hex}",
				"refresh": f"refresh_{uuid4().hex}",
				"user": {
					"id": user.id,
					"username": user.username,
					"email": user.email,
					"phone": phone,
					"user_type": user_type,
					"must_change_password": must_change_password,
					"company_name": company_name,
					"address": address,
					"business_category": business_category,
				},
			}
		)


class AdminLoginView(APIView):
	def post(self, request):
		username = (request.data.get("username") or "").strip()
		password = request.data.get("password") or ""
		if not username or not password:
			return Response({"message": "Логин и пароль обязательны"}, status=400)

		user = authenticate(request, username=username, password=password)
		if user is None or not user.is_staff:
			return Response({"message": "Неверный логин или пароль"}, status=401)

		return Response(
			{
				"token": issue_admin_token(user),
				"admin": {
					"id": user.id,
					"name": user.get_full_name() or user.username,
					"username": user.username,
					"email": user.email,
				},
			}
		)


class AdminDashboardView(APIView):
	def get(self, request):
		admin_user = get_admin_user(request)
		if admin_user is None:
			return Response({"message": "Требуется вход администратора"}, status=401)

		from mobile_api.models import CustomerProfile, CustomerSubscription
		from partner_api.models import Booking

		customers = CustomerProfile.objects.select_related("user", "city", "subscription").order_by("-created_at")
		partners = PartnerProfile.objects.select_related("user").order_by("-created_at")
		bookings = Booking.objects.all()
		completed_bookings = bookings.filter(status__in={"completed", "done", "завершен", "завершена"}).annotate(
			collected_price=Case(When(table__isnull=False, paid_amount__isnull=False, then=F("paid_amount")), default=F("final_price")),
		)
		bookings_by_phone = {}
		for row in completed_bookings.values("client_phone").annotate(
				visits=Count("id"),
				last_visit=Max("starts_at"),
				total_amount=Sum("collected_price"),
			):
			phone = normalize_ru_phone(row["client_phone"])
			if phone in bookings_by_phone:
				previous = bookings_by_phone[phone]
				row["visits"] += previous["visits"]
				row["total_amount"] += previous["total_amount"]
				row["last_visit"] = max(row["last_visit"], previous["last_visit"])
			bookings_by_phone[phone] = row
		active_subscriptions = CustomerSubscription.available().filter(
			customer__user__is_active=True, status=CustomerSubscription.Status.ACTIVE,
		).filter(Q(expires_at__isnull=True) | Q(expires_at__gte=timezone.localdate()))
		active_customer_ids = set(active_subscriptions.values_list("customer_id", flat=True))
		recent_customers = [
			{
				"id": customer.id,
				"name": customer.user.first_name or "Без имени",
				"email": customer.user.email or "",
				"phone": customer.phone,
				"city_name": customer.city.name if customer.city_id else "",
				"avatar_url": customer.avatar_url or None,
				"created_at": customer.created_at.isoformat(),
				"subscription": serialize_admin_subscription(getattr(customer, "subscription", None)),
				"subscription_active": customer.id in active_customer_ids,
				"visits": bookings_by_phone.get(customer.phone, {}).get("visits", 0),
				"last_visit": (
					bookings_by_phone[customer.phone]["last_visit"].isoformat()
					if bookings_by_phone.get(customer.phone, {}).get("last_visit")
					else None
				),
				"total_amount": str(bookings_by_phone.get(customer.phone, {}).get("total_amount") or 0),
			}
			for customer in customers[:5]
		]
		partner_list = [
			{
				"id": partner.id,
				"name": partner.company_name or partner.user.get_full_name() or partner.user.username,
				"contact_name": partner.user.get_full_name() or partner.user.first_name or partner.user.email,
				"email": partner.user.email,
				"phone": partner.phone,
				"category": partner.business_category,
				"is_active": partner.user.is_active,
				"created_at": partner.created_at.isoformat(),
			}
			for partner in partners[:50]
		]

		return Response(
			{
				"admin": {
					"id": admin_user.id,
					"name": admin_user.get_full_name() or admin_user.username,
					"email": admin_user.email,
				},
				"metrics": {
					"customers_total": customers.count(),
					"subscriptions_active": len(active_customer_ids),
					"customers_without_subscription": customers.count() - len(active_customer_ids),
					"customers_turnover": str(completed_bookings.aggregate(total=Sum("collected_price"))["total"] or 0),
					"partners_total": partners.count(),
					"partners_active": partners.filter(user__is_active=True).count(),
					"bookings_total": bookings.count(),
					"revenue_total": str(completed_bookings.aggregate(total=Sum("collected_price"))["total"] or 0),
				},
				"customers": recent_customers,
				"partners": partner_list,
			}
		)


class AdminPartnerStatusView(APIView):
	def post(self, request, partner_id: int):
		if get_admin_user(request) is None:
			return Response({"message": "Требуется вход администратора"}, status=status.HTTP_401_UNAUTHORIZED)

		is_active = request.data.get("is_active")
		if not isinstance(is_active, bool):
			return Response({"message": "Поле is_active должно быть логическим значением"}, status=status.HTTP_400_BAD_REQUEST)

		partner = PartnerProfile.objects.select_related("user").filter(id=partner_id, user_type="partner").first()
		if partner is None:
			return Response({"message": "Партнёр не найден"}, status=status.HTTP_404_NOT_FOUND)

		partner.user.is_active = is_active
		partner.user.save(update_fields=["is_active"])
		return Response({"id": partner.id, "is_active": partner.user.is_active})


class AdminSubscriptionManagementView(APIView):
	def get(self, request):
		if get_admin_user(request) is None:
			return Response({"message": "Требуется вход администратора"}, status=status.HTTP_401_UNAUTHORIZED)
		return Response({
			"plans": [serialize_subscription_plan(plan) for plan in SubscriptionPlan.objects.all()],
			"categories": [serialize_business_category(category) for category in BusinessCategory.objects.all()],
		})

	def post(self, request):
		if get_admin_user(request) is None:
			return Response({"message": "Требуется вход администратора"}, status=status.HTTP_401_UNAUTHORIZED)
		resource = request.data.get("resource")
		name = (request.data.get("name") or "").strip()
		if not name:
			return Response({"message": "Укажите название"}, status=status.HTTP_400_BAD_REQUEST)
		if resource == "categories":
			from partner_api.models import Category

			allows_group_services = request.data.get("allows_group_services", False)
			if not isinstance(allows_group_services, bool):
				return Response({"message": "Укажите, разрешены ли групповые услуги"}, status=status.HTTP_400_BAD_REQUEST)
			if BusinessCategory.objects.filter(name__iexact=name).exists():
				return Response({"message": "Такая категория уже существует"}, status=status.HTTP_409_CONFLICT)
			with transaction.atomic():
				category = BusinessCategory.objects.create(name=name, allows_group_services=allows_group_services)
				Category.objects.get_or_create(tenant_slug="public", name=name)
			return Response({"category": serialize_business_category(category)}, status=status.HTTP_201_CREATED)
		if resource == "plans":
			try:
				monthly_price = int(request.data.get("monthly_price"))
				duration_months = int(request.data.get("duration_months"))
			except (TypeError, ValueError):
				return Response({"message": "Укажите стоимость и срок действия"}, status=status.HTTP_400_BAD_REQUEST)
			if monthly_price < 0 or duration_months < 1:
				return Response({"message": "Стоимость не может быть отрицательной, а срок должен быть больше нуля"}, status=status.HTTP_400_BAD_REQUEST)
			if SubscriptionPlan.objects.filter(name__iexact=name).exists():
				return Response({"message": "Такой тариф уже существует"}, status=status.HTTP_409_CONFLICT)
			plan = SubscriptionPlan.objects.create(name=name, monthly_price=monthly_price, duration_months=duration_months, description=(request.data.get("description") or "").strip())
			return Response({"plan": serialize_subscription_plan(plan)}, status=status.HTTP_201_CREATED)
		return Response({"message": "Неизвестный тип данных"}, status=status.HTTP_400_BAD_REQUEST)


class AdminSubscriptionManagementDetailView(APIView):
	def patch(self, request, resource: str, item_id: int):
		if get_admin_user(request) is None:
			return Response({"message": "Требуется вход администратора"}, status=status.HTTP_401_UNAUTHORIZED)
		model = SubscriptionPlan if resource == "plans" else BusinessCategory if resource == "categories" else None
		if model is None:
			return Response({"message": "Неизвестный тип данных"}, status=status.HTTP_400_BAD_REQUEST)
		item = model.objects.filter(id=item_id).first()
		if item is None:
			return Response({"message": "Запись не найдена"}, status=status.HTTP_404_NOT_FOUND)
		if "is_archived" in request.data:
			if not isinstance(request.data["is_archived"], bool):
				return Response({"message": "Поле is_archived должно быть логическим"}, status=status.HTTP_400_BAD_REQUEST)
			item.is_archived = request.data["is_archived"]
			item.save(update_fields=["is_archived", "updated_at"])
		elif resource == "categories":
			from partner_api.models import Category, Service

			name = (request.data.get("name") or "").strip()
			allows_group_services = request.data.get("allows_group_services", item.allows_group_services)
			if not isinstance(allows_group_services, bool):
				return Response({"message": "Укажите, разрешены ли групповые услуги"}, status=status.HTTP_400_BAD_REQUEST)
			if not name:
				return Response({"message": "Укажите название"}, status=status.HTTP_400_BAD_REQUEST)
			if BusinessCategory.objects.filter(name__iexact=name).exclude(id=item.id).exists():
				return Response({"message": "Такая категория уже существует"}, status=status.HTTP_409_CONFLICT)
			if not allows_group_services and Service.objects.filter(is_active=True, service_type="group").filter(Q(category__name=item.name) | Q(partner_profile__business_category=item.name)).exists():
				return Response({"message": "Сначала архивируйте или переведите в индивидуальный формат активные групповые услуги этой категории"}, status=status.HTTP_409_CONFLICT)
			if name != item.name and Category.objects.filter(name=name, tenant_slug__in=Category.objects.filter(name=item.name).values("tenant_slug")).exists():
				return Response({"message": "Такое название уже используется в справочнике услуг"}, status=status.HTTP_409_CONFLICT)
			with transaction.atomic():
				PartnerProfile.objects.filter(business_category=item.name).update(business_category=name)
				Category.objects.filter(name=item.name).update(name=name)
				item.name = name
				item.allows_group_services = allows_group_services
				item.save(update_fields=["name", "allows_group_services", "updated_at"])
		else:
			name = (request.data.get("name") or "").strip()
			try:
				monthly_price = int(request.data.get("monthly_price"))
				duration_months = int(request.data.get("duration_months"))
			except (TypeError, ValueError):
				return Response({"message": "Укажите стоимость и срок действия"}, status=status.HTTP_400_BAD_REQUEST)
			if not name or monthly_price < 0 or duration_months < 1:
				return Response({"message": "Проверьте название, стоимость и срок действия"}, status=status.HTTP_400_BAD_REQUEST)
			if SubscriptionPlan.objects.filter(name__iexact=name).exclude(id=item.id).exists():
				return Response({"message": "Такой тариф уже существует"}, status=status.HTTP_409_CONFLICT)
			item.name, item.monthly_price, item.duration_months, item.description = name, monthly_price, duration_months, (request.data.get("description") or "").strip()
			item.save(update_fields=["name", "monthly_price", "duration_months", "description", "updated_at"])
		return Response({"plan": serialize_subscription_plan(item)} if resource == "plans" else {"category": serialize_business_category(item)})


class AdminCustomerDetailView(APIView):
	def get(self, request, customer_id: int):
		if get_admin_user(request) is None:
			return Response({"message": "Требуется вход администратора"}, status=status.HTTP_401_UNAUTHORIZED)

		from mobile_api.models import CustomerProfile, CustomerSubscription
		from partner_api.models import Booking

		customer = CustomerProfile.objects.select_related("user", "city").filter(id=customer_id).first()
		if customer is None:
			return Response({"message": "Пользователь не найден"}, status=status.HTTP_404_NOT_FOUND)

		subscription = CustomerSubscription.available().filter(customer=customer).first()
		phone_digits = re.sub(r"\D", "", customer.phone)
		phone_pattern = r"^\D*" + r"\D*".join(phone_digits) + r"\D*$"
		visits = Booking.objects.filter(client_phone__regex=phone_pattern).select_related("partner_profile", "partner_profile__user").order_by("-starts_at")
		return Response(
			{
				"customer": {
					"id": customer.id,
					"name": customer.user.first_name or "Без имени",
					"email": customer.user.email or "",
					"phone": customer.phone,
					"city_name": customer.city.name if customer.city_id else "",
					"avatar_url": customer.avatar_url or None,
					"created_at": customer.created_at.isoformat(),
					"is_active": customer.user.is_active,
				},
				"subscription": serialize_admin_subscription(subscription),
				"visits": [
					{
						"id": visit.id,
						"starts_at": visit.starts_at.isoformat(),
						"company": (
							visit.partner_profile.company_name
							or visit.partner_profile.user.get_full_name()
							or visit.partner_profile.user.username
							if visit.partner_profile_id
							else "Компания не указана"
						),
						"service_name": visit.service_name,
						"final_price": str(visit.paid_amount if visit.table_id and visit.paid_amount is not None else visit.final_price),
						"status": visit.status,
					}
					for visit in visits
				],
			}
		)


class AdminCustomerSubscriptionView(APIView):
	def post(self, request, customer_id: int):
		if get_admin_user(request) is None:
			return Response({"message": "Требуется вход администратора"}, status=status.HTTP_401_UNAUTHORIZED)

		from mobile_api.models import CustomerProfile, CustomerSubscription

		customer = CustomerProfile.objects.filter(id=customer_id).first()
		if customer is None:
			return Response({"message": "Пользователь не найден"}, status=status.HTTP_404_NOT_FOUND)
		subscription = CustomerSubscription.available().filter(customer=customer).first()
		if subscription is None:
			return Response({"message": "У пользователя нет подписки"}, status=status.HTTP_409_CONFLICT)

		action = request.data.get("action")
		if action == "pause":
			subscription.status = CustomerSubscription.Status.PAUSED
			subscription.save(update_fields=["status", "updated_at"])
		elif action == "extend":
			expires_at_raw = str(request.data.get("expires_at") or "")
			try:
				expires_at = date.fromisoformat(expires_at_raw)
			except ValueError:
				return Response({"message": "Укажите дату окончания в формате YYYY-MM-DD"}, status=status.HTTP_400_BAD_REQUEST)
			if expires_at < timezone.localdate():
				return Response({"message": "Дата окончания не может быть в прошлом"}, status=status.HTTP_400_BAD_REQUEST)
			subscription.expires_at = expires_at
			subscription.save(update_fields=["expires_at", "updated_at"])
		else:
			return Response({"message": "Неизвестное действие с подпиской"}, status=status.HTTP_400_BAD_REQUEST)

		return Response({"subscription": serialize_admin_subscription(subscription)})


def serialize_admin_review(review):
	booking = review.booking
	partner = booking.partner_profile
	partner_name = ""
	if partner is not None:
		partner_name = partner.company_name or partner.user.get_full_name() or partner.user.username
	customer_name = ""
	customer_phone = booking.client_phone or ""
	if review.customer_id and review.customer:
		customer_name = review.customer.user.get_full_name() or review.customer.user.first_name or ""
		customer_phone = review.customer.phone or customer_phone
	return {
		"id": review.id,
		"booking_id": review.booking_id,
		"partner_id": booking.partner_profile_id,
		"partner_name": partner_name or "Партнёр не указан",
		"service_name": booking.service_name,
		"specialist_name": booking.manager_name or "",
		"visit_starts_at": booking.starts_at.isoformat() if booking.starts_at else None,
		"customer_name": customer_name or booking.client_name or "Клиент",
		"customer_phone": customer_phone,
		"rating": review.rating,
		"comment": review.comment or "",
		"language": review.language,
		"state": review.state,
		"created_at": review.created_at.isoformat(),
	}


class AdminReviewListView(APIView):
	def get(self, request):
		if get_admin_user(request) is None:
			return Response({"message": "Требуется вход администратора"}, status=status.HTTP_401_UNAUTHORIZED)

		from mobile_api.models import BookingReview

		state_filter = (request.query_params.get("state") or "").strip().lower()
		allowed_states = {"pending", "published", "hidden"}
		if state_filter and state_filter != "all" and state_filter not in allowed_states:
			return Response({"message": "Недопустимый фильтр статуса"}, status=status.HTTP_400_BAD_REQUEST)

		all_reviews = BookingReview.objects.select_related(
			"booking", "booking__partner_profile", "booking__partner_profile__user", "customer", "customer__user"
		)
		counts = {
			"all": all_reviews.count(),
			"pending": all_reviews.filter(state="pending").count(),
			"published": all_reviews.filter(state="published").count(),
			"hidden": all_reviews.filter(state="hidden").count(),
		}
		queryset = all_reviews.filter(state=state_filter) if state_filter in allowed_states else all_reviews
		reviews = [serialize_admin_review(item) for item in queryset.order_by("-created_at", "-id")]
		return Response({"counts": counts, "reviews": reviews})


class AdminReviewModerationView(APIView):
	def post(self, request, review_id: int):
		if get_admin_user(request) is None:
			return Response({"message": "Требуется вход администратора"}, status=status.HTTP_401_UNAUTHORIZED)

		from mobile_api.models import BookingReview

		next_state = str(request.data.get("state") or "").strip().lower()
		if next_state not in {"pending", "published", "hidden"}:
			return Response({"message": "Укажите допустимый статус: pending, published или hidden"}, status=status.HTTP_400_BAD_REQUEST)

		review = BookingReview.objects.select_related(
			"booking", "booking__partner_profile", "booking__partner_profile__user", "customer", "customer__user"
		).filter(id=review_id).first()
		if review is None:
			return Response({"message": "Отзыв не найден"}, status=status.HTTP_404_NOT_FOUND)

		review.state = next_state
		review.save(update_fields=["state"])
		return Response({"review": serialize_admin_review(review)})


class AuthForgotPasswordView(APIView):
	def post(self, request):
		email = (request.data.get("email") or "").strip().lower()
		if not email:
			return Response({"message": "Email обязателен"}, status=status.HTTP_400_BAD_REQUEST)

		user = User.objects.filter(email__iexact=email, is_active=True).first()
		if user:
			uid = urlsafe_base64_encode(force_bytes(user.pk))
			token = default_token_generator.make_token(user)
			reset_url = f"{settings.FRONTEND_PARTNER_BASE_URL.rstrip('/')}/partner/reset-password?uid={uid}&token={token}"
			try:
				send_mail(
					subject="Сброс пароля MySub",
					message=(
						"Чтобы задать новый пароль, перейдите по ссылке:\n\n"
						f"{reset_url}\n\n"
						"Если вы не запрашивали сброс пароля, проигнорируйте это письмо."
					),
					from_email=settings.DEFAULT_FROM_EMAIL,
					recipient_list=[user.email],
					fail_silently=False,
				)
			except Exception:
				# ответ не должен раскрывать, существует ли аккаунт, даже если SMTP недоступен
				logger.exception("Не удалось отправить письмо сброса пароля")

		return Response({"message": "Если аккаунт существует, письмо уже отправлено"})


class AuthResetPasswordView(APIView):
	def post(self, request):
		uid = (request.data.get("uid") or "").strip()
		token = (request.data.get("token") or "").strip()
		new_password = request.data.get("new_password") or ""

		if not uid or not token or not new_password:
			return Response({"message": "uid, token и новый пароль обязательны"}, status=status.HTTP_400_BAD_REQUEST)

		try:
			user_id = force_str(urlsafe_base64_decode(uid))
			user = User.objects.get(pk=user_id, is_active=True)
		except (User.DoesNotExist, ValueError, TypeError, OverflowError):
			return Response({"message": "Ссылка сброса недействительна или устарела"}, status=status.HTTP_400_BAD_REQUEST)

		if not default_token_generator.check_token(user, token):
			return Response({"message": "Ссылка сброса недействительна или устарела"}, status=status.HTTP_400_BAD_REQUEST)

		try:
			validate_password(new_password, user)
		except ValidationError as error:
			return Response({"message": " ".join(error.messages)}, status=status.HTTP_400_BAD_REQUEST)

		user.set_password(new_password)
		user.save(update_fields=["password"])
		return Response({"message": "Пароль обновлен"})


class AuthInitialPasswordChangeView(APIView):
	def post(self, request):
		email = (request.data.get("email") or "").strip().lower()
		current_password = request.data.get("current_password") or ""
		new_password = request.data.get("new_password") or ""
		user = authenticate(request, username=email, password=current_password)
		if user is None:
			return Response({"message": "Неверный текущий пароль"}, status=status.HTTP_400_BAD_REQUEST)

		profile = getattr(user, "partner_profile", None)
		if not profile or not profile.must_change_password:
			return Response({"message": "Смена пароля не требуется"}, status=status.HTTP_400_BAD_REQUEST)

		try:
			validate_password(new_password, user)
		except ValidationError as error:
			return Response({"message": " ".join(error.messages)}, status=status.HTTP_400_BAD_REQUEST)

		user.set_password(new_password)
		user.save(update_fields=["password"])
		profile.must_change_password = False
		profile.save(update_fields=["must_change_password"])
		return Response({"message": "Пароль обновлен"})

# Create your views here.
