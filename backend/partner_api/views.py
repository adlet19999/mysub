import base64
import binascii
import re
import uuid
from datetime import date, datetime, time, timedelta
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from io import BytesIO
from pathlib import Path

from django.contrib.auth.models import User
from django.db import transaction
from django.db.models import Max, Q
from django.conf import settings
from django.http import FileResponse
from django.utils import timezone
from django.utils.dateparse import parse_datetime
from PIL import Image, ImageOps, UnidentifiedImageError
from rest_framework.response import Response
from rest_framework.views import APIView

from common_api.models import PartnerProfile
from common_api.views import normalize_ru_phone, PHONE_RU_RE

from .models import Booking, BookingPass, BusinessOffer, Category, GroupSession, Manager, Service, ServiceKind, Specialist, SpecialistService
from .grouping import attach_group_session
from .intervals import slot_error, slot_interval
from .restaurant import create_restaurant_booking, is_restaurant, restaurant_booking_data, party_size_error


CLOSED_BOOKING_STATUSES = {
	"cancelled",
	"canceled",
	"отменен",
	"отменена",
	"completed",
	"done",
	"завершен",
	"завершена",
	"no_show",
	"no-show",
	"missed",
	"неявка",
}
BOOKING_STATUSES = CLOSED_BOOKING_STATUSES | {"booked", "pending", "записан", "записана"}


def tenant_from_request(request) -> str:
	return (request.headers.get("X-Tenant") or "public").strip() or "public"


def partner_category_from_request(request) -> str:
	return (request.headers.get("X-Partner-Category") or "").strip()


def partner_email_from_request(request) -> str:
	return (request.headers.get("X-Partner-Email") or "").strip().lower()


def request_actor_role(request) -> str:
	email = partner_email_from_request(request)
	if not email:
		return ""
	profile = (
		PartnerProfile.objects.select_related("user")
		.filter(Q(user__username__iexact=email) | Q(user__email__iexact=email))
		.first()
	)
	if not profile:
		return ""
	return (profile.user_type or "").strip().lower()


def manager_partner_profile_from_request(request):
	email = partner_email_from_request(request)
	if not email:
		return None
	tenant = tenant_from_request(request)
	manager_item = (
		Manager.objects.select_related("partner_profile")
		.filter(tenant_slug=tenant, email__iexact=email, is_active=True)
		.first()
	)
	if not manager_item:
		return None
	return manager_item.partner_profile


def get_partner_profile(request):
	email = partner_email_from_request(request)
	if not email:
		return None, Response({"message": "X-Partner-Email обязателен"}, status=401)
	profile = (
		PartnerProfile.objects.select_related("user")
		.filter(Q(user__username__iexact=email) | Q(user__email__iexact=email), user_type="partner")
		.first()
	)
	if not profile:
		profile = manager_partner_profile_from_request(request)
	if not profile:
		return None, Response({"message": "Партнер не найден"}, status=401)
	if not profile.user.is_active:
		return None, Response({"message": "Аккаунт партнёра заблокирован"}, status=403)
	return profile, None


def parse_bool(value, default: bool) -> bool:
	if value is None:
		return default
	if isinstance(value, bool):
		return value
	raw = str(value).strip().lower()
	if raw in {"1", "true", "yes", "on"}:
		return True
	if raw in {"0", "false", "no", "off"}:
		return False
	return default


def parse_positive_int(value, field_name: str):
	if value is None or str(value).strip() == "":
		return None, None
	try:
		parsed = int(value)
	except (TypeError, ValueError):
		return None, f"{field_name} должен быть числом"
	if parsed <= 0:
		return None, f"{field_name} должен быть больше 0"
	return parsed, None


def normalize_service_numbers(payload, item=None):
	duration, duration_error = parse_positive_int(
		payload.get("duration_minutes", item.duration_minutes if item else 60), "duration_minutes",
	)
	if duration_error or duration is None:
		return None, duration_error or "duration_minutes обязателен"
	interval = payload.get("slot_interval_minutes", item.slot_interval_minutes if item else None)
	if interval is not None and (type(interval) is not int or not 1 <= interval <= 120 or 1440 % interval):
		return None, "Интервал записи должен быть целым числом от 1 до 120 минут и делить сутки без остатка"
	try:
		price = Decimal(str(payload.get("price", (item.price or 0) if item else 0)))
		if not price.is_finite() or price < 0 or price >= Decimal("10000000000"):
			return None, "Стоимость должна быть неотрицательным числом меньше 10000000000"
		if price != price.quantize(MONEY_QUANTUM):
			return None, "Стоимость должна содержать не более двух знаков после запятой"
	except (InvalidOperation, TypeError, ValueError):
		return None, "Стоимость должна быть числом"
	try:
		discount = int(str(payload.get("discount_percent", item.discount_percent if item else 0)))
	except (TypeError, ValueError):
		return None, "Скидка должна быть целым числом"
	if not 0 <= discount <= 100:
		return None, "Скидка должна быть от 0 до 100"
	return {"duration_minutes": duration, "slot_interval_minutes": interval, "price": price, "discount_percent": discount}, None


def normalize_service_pass(payload, item=None):
	is_pass = payload.get("is_pass", item.is_pass if item else False)
	if not isinstance(is_pass, bool):
		return None, "Признак абонемента должен быть логическим значением"
	mode = payload.get("pass_price_mode", item.pass_price_mode if item else "per_visit")
	if mode not in {"per_visit", "total"}:
		return None, "Выберите цену за посещение или за весь абонемент"
	count = payload.get("visit_count", item.visit_count if item else 1)
	if type(count) is not int or not 1 <= count <= 365:
		return None, "Количество посещений должно быть целым числом от 1 до 365"
	return {"is_pass": is_pass, "visit_count": count if is_pass else 1, "pass_price_mode": mode}, None


def normalize_service_image_url(value: str) -> str:
	url = str(value or "").strip()
	if not url:
		return ""
	prefix = "/api/v1/partner/service-images/"
	if url.startswith(prefix) and url.endswith("/"):
		file_part = url[len(prefix) : -1]
		if file_part and "/" not in file_part:
			return f"{prefix}{file_part}"
	return url


def normalize_profile_image_url(value: str) -> str:
	url = str(value or "").strip()
	prefix = "/api/v1/partner/profile-images/"
	if url.startswith(prefix) and url.endswith("/"):
		file_part = url[len(prefix) : -1]
		if file_part and "/" not in file_part:
			return f"{prefix}{file_part}"
	return url


def compress_image_base64(image_base64: str):
	raw = str(image_base64 or "").strip()
	if not raw:
		return "", None
	if not raw.lower().startswith("data:image/"):
		return "", "Некорректный формат изображения"

	parts = raw.split(",", 1)
	if len(parts) != 2 or ";base64" not in parts[0].lower():
		return "", "Некорректный формат изображения"

	payload = re.sub(r"\s+", "", parts[1])
	if not payload:
		return "", "Некорректные base64-данные изображения"
	payload += "=" * ((-len(payload)) % 4)

	try:
		binary = base64.b64decode(payload, validate=False)
	except (binascii.Error, ValueError):
		return "", "Некорректные base64-данные изображения"

	if len(binary) > 5 * 1024 * 1024:
		return "", "Изображение слишком большое (максимум 5MB)"

	try:
		with Image.open(BytesIO(binary)) as source:
			if source.width * source.height > 25_000_000:
				return "", "Разрешение изображения слишком большое"
			image = ImageOps.exif_transpose(source)
			image.thumbnail((1280, 1280), Image.Resampling.LANCZOS)
			if image.mode not in {"RGB", "RGBA"}:
				image = image.convert("RGBA")
			if image.mode == "RGBA":
				background = Image.new("RGB", image.size, "white")
				background.paste(image, mask=image.getchannel("A"))
				image = background
			else:
				image = image.convert("RGB")
			output = BytesIO()
			image.save(output, format="WEBP", quality=78, method=6)
	except (OSError, UnidentifiedImageError, ValueError):
		return "", "Не удалось обработать изображение"

	return f"data:image/webp;base64,{base64.b64encode(output.getvalue()).decode('ascii')}", None


def save_profile_image_from_base64(image_base64: str, tenant: str, partner_profile_id: int, image_type: str):
	raw, compression_error = compress_image_base64(image_base64)
	if compression_error:
		return "", compression_error
	if not raw:
		return "", None

	payload = raw.split(",", 1)[1]
	try:
		binary = base64.b64decode(payload, validate=False)
	except (binascii.Error, ValueError):
		return "", "Некорректные base64-данные изображения"

	profile_images_dir = Path(settings.MEDIA_ROOT) / "profile_images"
	profile_images_dir.mkdir(parents=True, exist_ok=True)
	file_name = f"{image_type}-tenant-{tenant}-partner-{partner_profile_id}-{uuid.uuid4().hex}.webp"
	(profile_images_dir / file_name).write_bytes(binary)
	return f"/api/v1/partner/profile-images/{file_name}", None


def save_service_image_from_base64(image_base64: str, tenant: str, partner_profile_id: int):
	raw, compression_error = compress_image_base64(image_base64)
	if compression_error:
		return "", compression_error
	if not raw:
		return "", None

	if not raw.lower().startswith("data:image/"):
		return "", "Некорректный формат изображения"

	parts = raw.split(",", 1)
	if len(parts) != 2:
		return "", "Некорректный формат изображения"

	header = parts[0].strip().lower()
	if ";base64" not in header:
		return "", "Некорректный формат изображения"

	subtype_raw = header[len("data:image/") :].split(";", 1)[0].strip()
	if not subtype_raw:
		return "", "Некорректный формат изображения"

	ext = "webp"

	payload = re.sub(r"\s+", "", parts[1])
	if not payload:
		return "", "Некорректные base64-данные изображения"

	padding = (-len(payload)) % 4
	if padding:
		payload += "=" * padding

	try:
		binary = base64.b64decode(payload, validate=False)
	except (binascii.Error, ValueError):
		return "", "Некорректные base64-данные изображения"

	if len(binary) > 5 * 1024 * 1024:
		return "", "Изображение слишком большое (максимум 5MB)"

	service_images_dir = Path(settings.MEDIA_ROOT) / "service_images"
	service_images_dir.mkdir(parents=True, exist_ok=True)
	file_name = f"tenant-{tenant}-partner-{partner_profile_id}-{uuid.uuid4().hex}.{ext}"
	file_path = service_images_dir / file_name
	file_path.write_bytes(binary)
	return f"/api/v1/partner/service-images/{file_name}", None


def delete_managed_image(image_url: str):
	url = str(image_url or "").strip().rstrip("/")
	prefixes = {
		"/api/v1/partner/service-images/": "service_images",
		"/api/v1/partner/profile-images/": "profile_images",
	}
	for prefix, directory in prefixes.items():
		if not url.startswith(prefix):
			continue
		file_name = url[len(prefix) :]
		if not re.match(r"^[a-zA-Z0-9._-]+$", file_name):
			return
		file_path = Path(settings.MEDIA_ROOT) / directory / file_name
		try:
			file_path.unlink(missing_ok=True)
		except OSError:
			pass
		return


def resolve_service_image_payload(raw_image_url, raw_image_base64, tenant: str, partner_profile_id: int):
	image_url = normalize_service_image_url(str(raw_image_url or "").strip())
	image_base64 = str(raw_image_base64 or "").strip()

	if image_base64.startswith("data:image/"):
		uploaded_url, upload_error = save_service_image_from_base64(image_base64, tenant, partner_profile_id)
		if upload_error:
			return None, None, upload_error
		return uploaded_url, "", None

	if image_url:
		return image_url, "", None

	legacy_url = normalize_service_image_url(image_base64)
	if legacy_url.startswith("/api/v1/partner/service-images/"):
		return legacy_url, "", None

	return "", image_base64, None


def normalize_service_details(category_name: str, service_type: str, raw_details):
	if raw_details is None:
		raw_details = {}
	if not isinstance(raw_details, dict):
		return {}, "details должен быть объектом"

	cleaned = {}

	if service_type == "group":
		max_people, max_error = parse_positive_int(raw_details.get("max_people"), "max_people")
		if max_error:
			return {}, max_error
		min_people, min_error = parse_positive_int(raw_details.get("min_people"), "min_people")
		if min_error:
			return {}, min_error
		if min_people is None or max_people is None:
			return {}, "Для групповой услуги укажите минимум и максимум участников"
		if min_people is not None and max_people is not None and min_people > max_people:
			return {}, "min_people не может быть больше max_people"
		if max_people is not None:
			cleaned["max_people"] = max_people
		if min_people is not None:
			cleaned["min_people"] = min_people

	if category_name == "Кафе и рестораны":
		table_capacity, table_error = parse_positive_int(raw_details.get("table_capacity"), "table_capacity")
		if table_error:
			return {}, table_error
		hold_minutes, hold_error = parse_positive_int(raw_details.get("hold_minutes"), "hold_minutes")
		if hold_error:
			return {}, hold_error
		if table_capacity is not None:
			cleaned["table_capacity"] = table_capacity
		if hold_minutes is not None:
			cleaned["hold_minutes"] = hold_minutes

	return cleaned, None


def category_allows_group_services(category_name: str, business_category: str = "") -> bool:
	from common_api.models import BusinessCategory

	for name in (category_name, business_category):
		normalized = name.strip().lower()
		if normalized == "кафе и рестораны" or any(word in normalized for word in ("красот", "салон")):
			return False
	return BusinessCategory.objects.filter(name=category_name, allows_group_services=True, is_archived=False).exists()


def partner_service_category(profile, tenant: str):
	"""Категория услуг, совпадающая с категорией бизнеса партнёра; None, если её нет в справочнике."""
	name = (profile.business_category or "").strip()
	if not name:
		return None
	return Category.objects.filter(tenant_slug=tenant, name=name).first()


def partner_allows_group_services(profile, tenant: str) -> bool:
	if category_allows_group_services(profile.business_category):
		return True
	categories = Service.objects.filter(
		partner_profile=profile, tenant_slug=tenant, service_type="group",
	).values_list("category__name", flat=True).distinct()
	return any(category_allows_group_services(name, profile.business_category) for name in categories)


WEEKDAY_ORDER = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]
VALID_WEEKDAY_SET = set(WEEKDAY_ORDER)
TIME_RE = re.compile(r"^(?:[01]\d|2[0-3]):[0-5]\d$")


def default_working_schedule():
	schedule = []
	for day in WEEKDAY_ORDER:
		schedule.append(
			{
				"day": day,
				"is_day_off": True,
				"start_time": "",
				"end_time": "",
				"break_start": "",
				"break_end": "",
				"discount_start": "",
				"discount_end": "",
				"discount_windows": [],
				"breaks": [],
			}
		)
	return schedule


def normalize_working_schedule(raw_schedule):
	if raw_schedule is None:
		return default_working_schedule(), None
	if not isinstance(raw_schedule, list):
		return None, "working_schedule должен быть массивом"

	by_day = {}
	by_date = {}
	for raw_item in raw_schedule:
		if not isinstance(raw_item, dict):
			return None, "working_schedule содержит некорректный элемент"

		day = str(raw_item.get("day") or "").strip().lower()
		if day not in VALID_WEEKDAY_SET:
			return None, "working_schedule.day должен быть одним из mon..sun"
		date = str(raw_item.get("date") or "").strip()
		if date:
			try:
				parsed_date = datetime.strptime(date, "%Y-%m-%d").date()
			except ValueError:
				return None, "working_schedule.date должен быть в формате YYYY-MM-DD"
			if WEEKDAY_ORDER[parsed_date.weekday()] != day:
				return None, f"working_schedule.date не соответствует дню {day}"
			if date in by_date:
				return None, f"working_schedule содержит дубли для даты {date}"
		elif day in by_day:
			return None, f"working_schedule содержит дубли для дня {day}"

		is_day_off = parse_bool(raw_item.get("is_day_off"), False)
		start_time = str(raw_item.get("start_time") or "").strip()
		end_time = str(raw_item.get("end_time") or "").strip()
		break_start = str(raw_item.get("break_start") or "").strip()
		break_end = str(raw_item.get("break_end") or "").strip()
		discount_start = str(raw_item.get("discount_start") or "").strip()
		discount_end = str(raw_item.get("discount_end") or "").strip()
		raw_discount_windows = raw_item.get("discount_windows")
		raw_breaks = raw_item.get("breaks")

		if not is_day_off:
			if not TIME_RE.match(start_time):
				return None, f"start_time для {day} должен быть в формате HH:MM"
			if not TIME_RE.match(end_time):
				return None, f"end_time для {day} должен быть в формате HH:MM"
			if start_time >= end_time:
				return None, f"Для дня {day} start_time должен быть раньше end_time"

			if raw_discount_windows is None:
				if bool(discount_start) != bool(discount_end):
					return None, f"Для скидок в {day} укажите оба поля времени"
				raw_discount_windows = [] if not discount_start else [{"start_time": discount_start, "end_time": discount_end}]
			elif not isinstance(raw_discount_windows, list):
				return None, f"discount_windows для {day} должен быть массивом"

			discount_windows = []
			for raw_window in raw_discount_windows:
				if not isinstance(raw_window, dict):
					return None, f"discount_windows для {day} содержит некорректный элемент"
				window_start = str(raw_window.get("start_time") or "").strip()
				window_end = str(raw_window.get("end_time") or "").strip()
				if not TIME_RE.match(window_start) or not TIME_RE.match(window_end):
					return None, f"Время скидок для {day} должно быть в формате HH:MM"
				if not (start_time <= window_start < window_end <= end_time):
					return None, f"Время скидок для {day} должно быть внутри рабочего времени"
				discount_windows.append({"start_time": window_start, "end_time": window_end})
			discount_windows.sort(key=lambda item: item["start_time"])
			if any(current["start_time"] < previous["end_time"] for previous, current in zip(discount_windows, discount_windows[1:])):
				return None, f"Время скидок для {day} не должно пересекаться"
			discount_start = discount_windows[0]["start_time"] if discount_windows else ""
			discount_end = discount_windows[0]["end_time"] if discount_windows else ""

			if raw_breaks is None:
				raw_breaks = [] if not break_start and not break_end else [{"name": "Перерыв", "start_time": break_start, "end_time": break_end}]
			if not isinstance(raw_breaks, list):
				return None, f"breaks для {day} должен быть массивом"
			breaks = []
			for raw_break in raw_breaks:
				if not isinstance(raw_break, dict):
					return None, f"breaks для {day} содержит некорректный элемент"
				item_start = str(raw_break.get("start_time") or "").strip()
				item_end = str(raw_break.get("end_time") or "").strip()
				if not TIME_RE.match(item_start) or not TIME_RE.match(item_end):
					return None, f"Перерыв для дня {day} должен быть в формате HH:MM"
				if not (start_time <= item_start < item_end <= end_time):
					return None, f"Перерыв для дня {day} должен быть внутри рабочего времени"
				breaks.append({"name": str(raw_break.get("name") or "Перерыв").strip()[:80] or "Перерыв", "start_time": item_start, "end_time": item_end})
			breaks.sort(key=lambda item: item["start_time"])
			if any(current["start_time"] < previous["end_time"] for previous, current in zip(breaks, breaks[1:])):
				return None, f"Перерывы для дня {day} не должны пересекаться"
			break_start = breaks[0]["start_time"] if breaks else ""
			break_end = breaks[0]["end_time"] if breaks else ""
		else:
			start_time = ""
			end_time = ""
			break_start = ""
			break_end = ""
			discount_start = ""
			discount_end = ""
			discount_windows = []
			breaks = []

		normalized_item = {
			"day": day,
			"is_day_off": is_day_off,
			"start_time": start_time,
			"end_time": end_time,
			"break_start": break_start,
			"break_end": break_end,
			"discount_start": discount_start,
			"discount_end": discount_end,
			"discount_windows": discount_windows,
			"breaks": breaks,
		}
		if date:
			normalized_item["date"] = date
			by_date[date] = normalized_item
		else:
			by_day[day] = normalized_item

	normalized = []
	for day in WEEKDAY_ORDER:
		if day in by_day:
			normalized.append(by_day[day])
		else:
			normalized.append(
				{
					"day": day,
					"is_day_off": True,
					"start_time": "",
					"end_time": "",
					"break_start": "",
					"break_end": "",
					"discount_start": "",
					"discount_end": "",
					"discount_windows": [],
					"breaks": [],
				}
			)

	return normalized + [by_date[date] for date in sorted(by_date)], None


def schedule_day_for_date(schedule, date):
	date_key = date.strftime("%Y-%m-%d")
	day = next((item for item in schedule if item.get("date") == date_key), None)
	if day is not None:
		return day
	return next(
		(item for item in schedule if item["day"] == WEEKDAY_ORDER[date.weekday()] and not item.get("date")),
		None,
	)


def schedule_has_new_day_off_with_bookings(specialist: Specialist, previous_schedule, schedule):
	bookings = Booking.objects.filter(
		tenant_slug=specialist.tenant_slug,
		partner_profile=specialist.partner_profile,
		manager_name__iexact=specialist.full_name,
	)
	for booking in bookings.iterator():
		booking_date = timezone.localtime(to_aware_datetime(booking.starts_at)).date()
		previous_day = schedule_day_for_date(previous_schedule, booking_date)
		day = schedule_day_for_date(schedule, booking_date)
		if previous_day and not previous_day["is_day_off"] and day and day["is_day_off"]:
			return booking_date
	return None


def schedule_has_new_break_with_bookings(specialist: Specialist, previous_schedule, schedule):
	duration_map = build_service_duration_map(
		specialist.tenant_slug,
		partner_profile=specialist.partner_profile,
	)
	bookings = Booking.objects.filter(
		tenant_slug=specialist.tenant_slug,
		partner_profile=specialist.partner_profile,
		manager_name__iexact=specialist.full_name,
	)
	for booking in bookings.iterator():
		local_start = timezone.localtime(to_aware_datetime(booking.starts_at))
		booking_date = local_start.date()
		booking_start = local_start.strftime("%H:%M")
		booking_end = (local_start + timedelta(minutes=booking_snapshot_duration(booking, duration_map))).strftime("%H:%M")
		previous_day = schedule_day_for_date(previous_schedule, booking_date)
		day = schedule_day_for_date(schedule, booking_date)
		if not day or day["is_day_off"]:
			continue
		for schedule_break in day["breaks"]:
			if booking_start < schedule_break["end_time"] and schedule_break["start_time"] < booking_end:
				if not previous_day or not any(
					booking_start < previous_break["end_time"] and previous_break["start_time"] < booking_end
					for previous_break in previous_day["breaks"]
				):
					return booking_date
	return None


def parse_service_names(raw: str):
	return [item.strip() for item in str(raw or "").splitlines() if item.strip()]


def to_aware_datetime(value):
	if value is None:
		return None
	if timezone.is_naive(value):
		return timezone.make_aware(value, timezone.get_current_timezone())
	return value


def build_service_duration_map(tenant: str, partner_profile=None):
	duration_map = {}
	items = Service.objects.filter(tenant_slug=tenant)
	if partner_profile is not None:
		items = items.filter(partner_profile=partner_profile)
	for service in items:
		duration = service.duration_minutes if service.duration_minutes and service.duration_minutes > 0 else 60
		service_name = (service.name or "").strip().lower()
		if service_name:
			if service_name in duration_map:
				duration_map[service_name] = min(duration_map[service_name], duration)
			else:
				duration_map[service_name] = duration
		kind_name = (service.kind.name if service.kind else "").strip().lower()
		if kind_name:
			if kind_name in duration_map:
				duration_map[kind_name] = min(duration_map[kind_name], duration)
			else:
				duration_map[kind_name] = duration
	return duration_map


def resolve_booking_duration_minutes(service_name: str, duration_map) -> int:
	names = parse_service_names(service_name)
	if not names:
		names = [str(service_name or "").strip()]
	minutes = 0
	for name in names:
		minutes += duration_map.get(name.lower(), 60)
	return minutes if minutes > 0 else 60


MONEY_QUANTUM = Decimal("0.01")


def to_money(value) -> Decimal:
	try:
		return Decimal(str(value if value is not None else 0)).quantize(MONEY_QUANTUM, rounding=ROUND_HALF_UP)
	except (InvalidOperation, TypeError, ValueError):
		return Decimal("0.00")


def services_for_booking_pricing(tenant: str, partner_profile, service_name: str, service_ids=None):
	parsed_ids = list(service_ids or [])
	if parsed_ids:
		items_by_id = {
			item.id: item
			for item in Service.objects.filter(
				tenant_slug=tenant,
				partner_profile=partner_profile,
				id__in=parsed_ids,
			)
		}
		return [items_by_id[service_id] for service_id in parsed_ids if service_id in items_by_id]

	items = []
	for name in parse_service_names(service_name):
		item = (
			Service.objects.filter(tenant_slug=tenant, partner_profile=partner_profile)
			.filter(Q(name__iexact=name) | Q(kind__name__iexact=name))
			.order_by("id")
			.first()
		)
		if item:
			items.append(item)
	return items


def service_ids_from_pricing_details(pricing_details):
	service_ids = []
	for detail in pricing_details or []:
		if not isinstance(detail, dict):
			continue
		try:
			service_ids.append(int(detail.get("service_id")))
		except (TypeError, ValueError):
			continue
	return service_ids


def booking_duration_for_services(services, service_name: str, duration_map) -> int:
	if services:
		return sum(
			service.duration_minutes if service.duration_minutes and service.duration_minutes > 0 else 60
			for service in services
		)
	return resolve_booking_duration_minutes(service_name, duration_map)


def discount_window_for_service(specialist: Specialist | None, starts_at, service_offset_minutes: int, duration_minutes: int):
	if not specialist:
		return None
	start_dt = to_aware_datetime(starts_at)
	if start_dt is None:
		return None
	schedule, schedule_error = normalize_working_schedule(specialist.working_schedule)
	if schedule_error:
		return None
	local_start = timezone.localtime(start_dt) + timedelta(minutes=service_offset_minutes)
	date_key = local_start.strftime("%Y-%m-%d")
	weekday = WEEKDAY_ORDER[local_start.weekday()]
	day = next((item for item in schedule if item.get("date") == date_key), None)
	if day is None:
		day = next((item for item in schedule if item["day"] == weekday and not item.get("date")), None)
	if not day or day["is_day_off"]:
		return None

	service_start = local_start.strftime("%H:%M")
	service_end = (local_start + timedelta(minutes=duration_minutes)).strftime("%H:%M")
	for window in day.get("discount_windows", []):
		if window["start_time"] <= service_start and service_end <= window["end_time"]:
			return window
	return None


def calculate_booking_pricing(services, specialist: Specialist | None, starts_at, *, client_phone="", allow_discount=True):
	base_price = Decimal("0.00")
	discount_amount = Decimal("0.00")
	pricing_details = []
	service_offset_minutes = 0
	subscription_active = client_phone in active_subscription_phones([client_phone], starts_at)

	for service in services:
		duration_minutes = service.duration_minutes if service.duration_minutes and service.duration_minutes > 0 else 60
		service_base_price = to_money(service.price)
		discount_percent = max(0, min(100, int(service.discount_percent or 0)))
		discount_window = discount_window_for_service(
			specialist,
			starts_at,
			service_offset_minutes,
			duration_minutes,
		)
		applied_discount_percent = discount_percent if allow_discount and discount_window and subscription_active else 0
		service_discount_amount = (service_base_price * Decimal(applied_discount_percent) / Decimal("100")).quantize(
			MONEY_QUANTUM,
			rounding=ROUND_HALF_UP,
		)
		service_final_price = service_base_price - service_discount_amount
		base_price += service_base_price
		discount_amount += service_discount_amount
		pricing_details.append(
			{
				"service_id": service.id,
				"specialist_id": specialist.id if specialist else None,
				"service_name": service.name,
				"service_type": service.service_type,
				"duration_minutes": duration_minutes,
				"max_people": (service.details or {}).get("max_people", 1) if service.service_type == "group" else 1,
				"base_price": str(service_base_price),
				"discount_percent": applied_discount_percent,
				"discount_amount": str(service_discount_amount),
				"final_price": str(service_final_price),
				"discount_window": discount_window,
			}
		)
		service_offset_minutes += duration_minutes

	return {
		"base_price": base_price.quantize(MONEY_QUANTUM, rounding=ROUND_HALF_UP),
		"discount_amount": discount_amount.quantize(MONEY_QUANTUM, rounding=ROUND_HALF_UP),
		"final_price": (base_price - discount_amount).quantize(MONEY_QUANTUM, rounding=ROUND_HALF_UP),
		"pricing_details": pricing_details,
	}


def group_booking_members(item):
	if item.is_individual_override:
		return None, []
	if item.group_session_id:
		return item.group_session.group.service, list(item.group_session.bookings.exclude(status__in={"cancelled", "canceled", "отменен", "отменена"}).order_by("id"))
	ids = service_ids_from_pricing_details(item.pricing_details)
	services = services_for_booking_pricing(item.tenant_slug, item.partner_profile, item.service_name, ids)
	service = services[0] if len(services) == 1 else None
	snapshot = item.pricing_details[0] if len(item.pricing_details or []) == 1 else {}
	service_type = snapshot.get("service_type", service.service_type if service else "individual")
	if service_type != "group":
		return None, []
	service_id = snapshot.get("service_id", service.id if service else None)
	members = []
	for candidate in Booking.objects.filter(tenant_slug=item.tenant_slug, partner_profile=item.partner_profile, manager_name=item.manager_name, starts_at=item.starts_at).order_by("id"):
		candidate_ids = service_ids_from_pricing_details(candidate.pricing_details)
		if candidate_ids == [service_id] or (not candidate_ids and candidate.service_name == item.service_name):
			if candidate.status not in {"cancelled", "canceled", "отменен", "отменена"}:
				members.append(candidate)
	return service, members


def active_subscription_phones(phones, starts_at=None):
	from mobile_api.models import CustomerSubscription

	reference_date = timezone.localdate()
	if starts_at is not None:
		reference_date = max(reference_date, timezone.localtime(to_aware_datetime(starts_at)).date())
	normalized_phones = {phone: normalize_ru_phone(phone) for phone in phones if phone}
	subscribed = set(CustomerSubscription.available().filter(
		customer__phone__in=normalized_phones.values(),
		customer__user__is_active=True,
		status=CustomerSubscription.Status.ACTIVE,
	).filter(
		Q(expires_at__isnull=True) | Q(expires_at__gte=reference_date)
	).values_list("customer__phone", flat=True))
	return {phone for phone, normalized in normalized_phones.items() if normalized in subscribed}


def serialize_group_session(item):
	service, members = group_booking_members(item)
	if not members and not item.group_session_id:
		return None
	snapshot = item.pricing_details[0] if item.pricing_details else {}
	capacity = max(1, int((service.details or {}).get("max_people") or 1)) if service else max(1, int(snapshot.get("max_people") or 1))
	if item.group_session_id:
		capacity = item.group_session.group.capacity
	occupied = sum(member.status not in {"no_show", "no-show", "missed", "неявка"} for member in members)
	subscribed = active_subscription_phones([member.client_phone for member in members], item.starts_at)
	return {
		"id": item.group_session_id,
		"group_id": item.group_session.group_id if item.group_session_id else None,
		"service_id": service.id if service else snapshot.get("service_id"),
		"service_name": item.service_name,
		"capacity": capacity,
		"occupied_places": occupied,
		"available_places": max(0, capacity - occupied),
		"duration_minutes": booking_snapshot_duration(item, build_service_duration_map(item.tenant_slug, item.partner_profile)),
		"participants": [{"id": member.id, "client_name": member.client_name, "client_phone": member.client_phone, "final_price": str(member.final_price), "status": member.status, "subscription_active": member.client_phone in subscribed, "comment": getattr(getattr(member, "mobile_record", None), "comment", "") or ""} for member in members],
	}


def serialize_booking(item: Booking):
	return {
		"id": item.id,
		"service_name": item.service_name,
		"manager_name": item.manager_name,
		"starts_at": timezone.localtime(item.starts_at).isoformat(),
		"client_name": item.client_name,
		"client_phone": item.client_phone,
		"status": item.status,
		"booking_source": item.booking_source,
		"comment": getattr(getattr(item, "mobile_record", None), "comment", "") or "",
		"base_price": str(item.base_price),
		"discount_amount": str(item.discount_amount),
		"final_price": str(item.final_price),
		"pricing_details": item.pricing_details or [],
		"subscription_active": item.client_phone in active_subscription_phones([item.client_phone], item.starts_at),
		"group_session": serialize_group_session(item),
		"booking_pass": serialize_booking_pass(item),
		"restaurant": restaurant_booking_data(item),
	}


def serialize_booking_pass(item):
	if not item.booking_pass_id:
		return None
	booking_pass = item.booking_pass
	visits = sorted(booking_pass.bookings.all(), key=lambda visit: visit.visit_number)
	return {
		"id": str(booking_pass.id),
		"group_id": booking_pass.group_id,
		"visit_number": item.visit_number,
		"visit_count": booking_pass.visit_count,
		"price_mode": booking_pass.price_mode,
		"total_price": str(booking_pass.total_price),
		"completed_visits": sum((visit.status or "").strip().lower() in {"completed", "done", "завершен", "завершена"} for visit in visits),
		"visits": [{"id": visit.id, "visit_number": visit.visit_number, "starts_at": timezone.localtime(visit.starts_at).isoformat(), "status": visit.status, "base_price": str(visit.base_price), "discount_amount": str(visit.discount_amount), "final_price": str(visit.final_price)} for visit in visits],
	}


def booking_schedule_error(specialist: Specialist, starts_at, duration_minutes: int):
	return working_schedule_error(specialist.working_schedule, starts_at, duration_minutes)


def working_schedule_error(working_schedule, starts_at, duration_minutes: int):
	start_dt = to_aware_datetime(starts_at)
	if start_dt is None:
		return "Не удалось определить время записи"
	local_start = timezone.localtime(start_dt)
	local_end = local_start + timedelta(minutes=max(1, int(duration_minutes or 60)))
	if local_start.date() != local_end.date():
		return "Запись должна завершаться в тот же день"
	weekday = WEEKDAY_ORDER[local_start.weekday()]
	schedule, schedule_error = normalize_working_schedule(working_schedule)
	if schedule_error:
		return "График специалиста заполнен некорректно"
	date_key = local_start.strftime("%Y-%m-%d")
	day = next((item for item in schedule if item.get("date") == date_key), None)
	if day is None:
		day = next((item for item in schedule if item["day"] == weekday and not item.get("date")), None)
	if not day or day["is_day_off"]:
		return "У специалиста выходной в выбранный день"
	start_time = local_start.strftime("%H:%M")
	end_time = local_end.strftime("%H:%M")
	if start_time < day["start_time"] or end_time > day["end_time"]:
		return "Время записи выходит за рабочий график специалиста"
	for item in day["breaks"]:
		if start_time < item["end_time"] and item["start_time"] < end_time:
			return f"Запись пересекается с перерывом: {item['name']}"
	return None


def has_booking_overlap(
	tenant: str,
	manager_name: str,
	starts_at,
	duration_minutes: int,
	partner_profile=None,
	exclude_booking_id: int | None = None,
	service=None,
	exclude_session_id: int | None = None,
	specialist_id: int | None = None,
	group_session_id: int | None = None,
):
	manager = str(manager_name or "").strip()
	if not manager:
		return False

	start_dt = to_aware_datetime(starts_at)
	if start_dt is None:
		return False
	end_dt = start_dt + timedelta(minutes=max(1, int(duration_minutes or 60)))

	duration_map = build_service_duration_map(tenant, partner_profile=partner_profile)
	sessions = GroupSession.objects.filter(group__tenant_slug=tenant, status="scheduled")
	sessions = sessions.filter(group__specialist_id=specialist_id) if specialist_id else sessions.filter(group__specialist__full_name__iexact=manager)
	if exclude_session_id is not None:
		sessions = sessions.exclude(id=exclude_session_id)
	if partner_profile is not None:
		sessions = sessions.filter(group__partner_profile=partner_profile)
	for session in sessions.select_related("group"):
		session_end = session.starts_at + timedelta(minutes=session.group.duration_minutes)
		if start_dt < session_end and session.starts_at < end_dt:
			same_group = service is not None and service.service_type == "group" and session.group.service_id == service.id and session.starts_at == start_dt and session.group.duration_minutes == duration_minutes
			if group_session_id is not None:
				same_group = same_group and session.id == group_session_id
			occupied = session.bookings.exclude(id=exclude_booking_id).exclude(status__in=CLOSED_BOOKING_STATUSES - {"completed", "done", "завершен", "завершена"}).count()
			if not same_group or occupied >= session.group.capacity:
				return True
	items = Booking.objects.filter(tenant_slug=tenant)
	if specialist_id is None:
		items = items.filter(manager_name__iexact=manager)
	if partner_profile is not None:
		items = items.filter(partner_profile=partner_profile)
	if exclude_booking_id is not None:
		items = items.exclude(id=exclude_booking_id)

	group_count = 0
	group_capacity = max(1, int((service.details or {}).get("max_people") or 1)) if service is not None and service.service_type == "group" else 1
	for existing in items:
		if specialist_id is not None:
			known_ids = {detail.get("specialist_id") for detail in existing.pricing_details or [] if isinstance(detail, dict) and detail.get("specialist_id") is not None}
			if known_ids and specialist_id not in known_ids:
				continue
			if not known_ids and str(existing.manager_name or "").casefold() != manager.casefold():
				continue
		if existing.group_session_id:
			continue
		existing_start = to_aware_datetime(existing.starts_at)
		if existing_start is None:
			continue
		existing_duration = booking_snapshot_duration(existing, duration_map)
		existing_end = existing_start + timedelta(minutes=max(1, existing_duration))
		if start_dt < existing_end and existing_start < end_dt:
			ids = service_ids_from_pricing_details(existing.pricing_details)
			same_group = group_session_id is None and not existing.is_individual_override and service is not None and service.service_type == "group" and existing_start == start_dt and existing_duration == duration_minutes and (ids == [service.id] or (not ids and existing.service_name == service.name))
			status_value = (existing.status or "").strip().lower()
			if same_group and status_value in {"completed", "done", "завершен", "завершена"}:
				return True
			if status_value in CLOSED_BOOKING_STATUSES:
				continue
			if same_group:
				group_count += 1
				continue
			return True

	return group_count >= group_capacity


def booking_snapshot_duration(booking, duration_map):
	if booking.table_id and booking.ends_at:
		return max(1, int((booking.ends_at - booking.starts_at).total_seconds() / 60))
	try:
		durations = [int(detail["duration_minutes"]) for detail in booking.pricing_details or []]
		if durations and all(duration > 0 for duration in durations):
			return sum(durations)
	except (KeyError, TypeError, ValueError):
		pass
	return resolve_booking_duration_minutes(booking.service_name, duration_map)


def group_service_for_booking(services):
	return services[0] if len(services) == 1 and services[0].service_type == "group" else None


def group_booking_error(services):
	if any(not service.is_active for service in services):
		return "Одна или несколько услуг недоступны"
	groups = [service for service in services if service.service_type == "group"]
	if groups and len(services) != 1:
		return "Групповое занятие оформляется отдельной записью"
	if groups:
		service = groups[0]
		if not category_allows_group_services(service.category.name, service.partner_profile.business_category):
			return "В этой категории разрешены только индивидуальные услуги"
		if not isinstance((service.details or {}).get("max_people"), int) or service.details["max_people"] < 1:
			return "У групповой услуги не задано максимальное количество участников"
	return None


def has_client_booking_overlap(
	tenant: str,
	client_phone: str,
	starts_at,
	duration_minutes: int,
	partner_profile=None,
	exclude_booking_id: int | None = None,
	customer_id: int | None = None,
	attendee=None,
):
	phone = normalize_ru_phone(client_phone)
	start_dt = to_aware_datetime(starts_at)
	if not phone or not start_dt:
		return False
	end_dt = start_dt + timedelta(minutes=max(1, int(duration_minutes or 60)))

	duration_map = build_service_duration_map(tenant, partner_profile=partner_profile)
	items = Booking.objects.filter(tenant_slug=tenant).select_related("mobile_record")
	if customer_id is None and exclude_booking_id is not None:
		from mobile_api.models import MobileBookingRecord
		focus = MobileBookingRecord.objects.select_related("customer").filter(booking_id=exclude_booking_id).first()
		if focus and focus.customer_id and focus.customer.phone == phone:
			customer_id, attendee = focus.customer_id, focus.attendee
	if partner_profile is not None:
		items = items.filter(partner_profile=partner_profile)
	if exclude_booking_id is not None:
		items = items.exclude(id=exclude_booking_id)

	for existing in items:
		record = getattr(existing, "mobile_record", None)
		if customer_id is not None:
			if record and record.owner_claimed and record.customer_id != customer_id:
				continue
			if record and record.customer_id == customer_id and record.attendee.get("type") in {"self", "child"}:
				target_child = (attendee or {}).get("child_id") if (attendee or {}).get("type") == "child" else None
				existing_child = record.attendee.get("child_id") if record.attendee.get("type") == "child" else None
				if target_child != existing_child:
					continue
		if normalize_ru_phone(existing.client_phone) != phone:
			continue
		if existing.status.strip().lower() in CLOSED_BOOKING_STATUSES:
			continue
		existing_start = to_aware_datetime(existing.starts_at)
		if existing_start is None:
			continue
		existing_duration = booking_snapshot_duration(existing, duration_map)
		existing_end = existing_start + timedelta(minutes=max(1, existing_duration))
		if start_dt < existing_end and existing_start < end_dt:
			return True

	return False


def has_active_bookings_for_specialist(
	tenant: str,
	specialist_name: str,
	partner_profile=None,
):
	name = str(specialist_name or "").strip()
	if not name:
		return False

	items = Booking.objects.filter(tenant_slug=tenant, manager_name__iexact=name)
	if partner_profile is not None:
		items = items.filter(partner_profile=partner_profile)

	sessions = GroupSession.objects.filter(group__tenant_slug=tenant, group__specialist__full_name__iexact=name, starts_at__gte=timezone.now(), status="scheduled")
	if partner_profile is not None:
		sessions = sessions.filter(group__partner_profile=partner_profile)
	if sessions.exists():
		return True

	return any(
		(item.status or "").strip().lower() not in CLOSED_BOOKING_STATUSES
		for item in items.only("status")
	)


def serialize_partner_profile(profile: PartnerProfile):
	business_photo_urls = [
		normalize_profile_image_url(value)
		for value in (profile.business_photo_urls or [])
		if str(value or "").strip()
	]
	if not business_photo_urls and profile.business_photo_url:
		business_photo_urls = [normalize_profile_image_url(profile.business_photo_url)]
	return {
		"full_name": profile.user.first_name,
		"email": profile.user.email,
		"phone": profile.phone,
		"company_name": profile.company_name,
		"business_category": profile.business_category,
		"address": profile.address,
		"description": profile.description,
		"city": profile.city,
		"working_hours": profile.working_hours,
		"website": profile.website,
		"instagram": profile.instagram,
		"business_photo_url": business_photo_urls[0] if business_photo_urls else "",
		"business_photo_urls": business_photo_urls,
	}


class PartnerProfileView(APIView):
	def get(self, request):
		if request_actor_role(request) == "manager":
			return Response({"message": "Доступ запрещен для роли manager"}, status=403)

		profile, error_response = get_partner_profile(request)
		if error_response is not None:
			return error_response

		return Response(serialize_partner_profile(profile))

	def patch(self, request):
		if request_actor_role(request) == "manager":
			return Response({"message": "Доступ запрещен для роли manager"}, status=403)
		profile, error_response = get_partner_profile(request)
		if error_response is not None:
			return error_response
		if "business_category" in request.data and str(request.data.get("business_category") or "").strip() != profile.business_category:
			return Response({"message": "Категорию бизнеса изменить нельзя"}, status=400)
		if "city" in request.data:
			from common_api.views import resolve_catalog_city

			canonical_city = resolve_catalog_city(request.data.get("city"))
			if not canonical_city:
				return Response({"message": "Выберите город из справочника"}, status=400)
			profile.city = canonical_city
		for field in ("company_name", "address", "description", "working_hours", "website", "instagram"):
			if field in request.data:
				setattr(profile, field, str(request.data.get(field) or "").strip())
		if "full_name" in request.data:
			full_name = str(request.data.get("full_name") or "").strip()
			if not full_name:
				return Response({"message": "full_name не может быть пустым"}, status=400)
			profile.user.first_name = full_name
		if "email" in request.data:
			email = str(request.data.get("email") or "").strip().lower()
			if not email:
				return Response({"message": "email не может быть пустым"}, status=400)
			existing = PartnerProfile.objects.select_related("user").filter(
				Q(user__username__iexact=email) | Q(user__email__iexact=email)
			).exclude(id=profile.id).first()
			if existing is not None:
				return Response({"message": "Пользователь с таким email уже существует"}, status=409)
			profile.user.username = email
			profile.user.email = email
		if "phone" in request.data:
			phone = str(request.data.get("phone") or "").strip()
			if not phone:
				return Response({"message": "phone не может быть пустым"}, status=400)
			profile.phone = phone
		previous_photo_urls = list(profile.business_photo_urls or ([profile.business_photo_url] if profile.business_photo_url else []))
		if "business_photo_urls" in request.data or "business_photo_base64_list" in request.data:
			existing_urls = request.data.get("business_photo_urls") or []
			new_photo_payloads = request.data.get("business_photo_base64_list") or []
			if not isinstance(existing_urls, list) or not isinstance(new_photo_payloads, list):
				return Response({"message": "Фотографии бизнеса должны быть массивом"}, status=400)
			kept_urls = [str(url).strip() for url in existing_urls if str(url).strip()]
			if any(url not in previous_photo_urls for url in kept_urls):
				return Response({"message": "Некорректная фотография бизнеса"}, status=400)
			if len(kept_urls) + len(new_photo_payloads) > 8:
				return Response({"message": "Можно добавить не более 8 фотографий"}, status=400)
			new_urls = []
			for index, payload in enumerate(new_photo_payloads):
				if not str(payload or "").strip():
					continue
				photo_url, photo_error = save_profile_image_from_base64(str(payload).strip(), tenant_from_request(request), profile.id, f"business-{index + 1}")
				if photo_error:
					for saved_url in new_urls:
						delete_managed_image(saved_url)
					return Response({"message": photo_error}, status=400)
				new_urls.append(photo_url)
			profile.business_photo_urls = kept_urls + new_urls
			profile.business_photo_url = profile.business_photo_urls[0] if profile.business_photo_urls else ""
		profile.user.save()
		profile.save()
		for photo_url in previous_photo_urls:
			if photo_url not in profile.business_photo_urls:
				delete_managed_image(photo_url)
		return Response(serialize_partner_profile(profile))


def serialize_business_offer(item: BusinessOffer):
	photo_urls = [normalize_profile_image_url(value) for value in (item.photo_urls or []) if str(value or "").strip()]
	if not photo_urls and item.photo_url:
		photo_urls = [normalize_profile_image_url(item.photo_url)]
	return {"id": item.id, "title": item.title, "description": item.description, "photo_url": photo_urls[0] if photo_urls else "", "photo_urls": photo_urls, "is_subscription": item.is_subscription, "is_active": item.is_active, "display_order": item.display_order}


def save_offer_photos(request, profile, previous_photo_urls=None):
	existing_urls = request.data.get("photo_urls") or []
	new_payloads = request.data.get("photo_base64_list")
	if new_payloads is None:
		new_payloads = [request.data.get("photo_base64")]
	if not isinstance(existing_urls, list) or not isinstance(new_payloads, list):
		return None, Response({"message": "Фотографии должны быть массивом"}, status=400)
	kept_urls = [str(url).strip() for url in existing_urls if str(url).strip()]
	if previous_photo_urls is not None and any(url not in previous_photo_urls for url in kept_urls):
		return None, Response({"message": "Некорректная фотография предложения"}, status=400)
	if len(kept_urls) + len(new_payloads) > 8:
		return None, Response({"message": "Можно добавить не более 8 фотографий"}, status=400)
	new_urls = []
	for index, payload in enumerate(new_payloads):
		if not str(payload or "").strip():
			continue
		photo_url, photo_error = save_profile_image_from_base64(str(payload).strip(), tenant_from_request(request), profile.id, f"offer-{index + 1}")
		if photo_error:
			for saved_url in new_urls:
				delete_managed_image(saved_url)
			return None, Response({"message": photo_error}, status=400)
		new_urls.append(photo_url)
	return kept_urls + new_urls, None


class BusinessOfferListCreateView(APIView):
	def get(self, request):
		profile, error_response = get_partner_profile(request)
		if error_response is not None:
			return error_response
		items = BusinessOffer.objects.filter(tenant_slug=tenant_from_request(request), partner_profile=profile).order_by("display_order", "id")
		return Response([serialize_business_offer(item) for item in items])

	def post(self, request):
		profile, error_response = get_partner_profile(request)
		if error_response is not None:
			return error_response
		title = str(request.data.get("title") or "").strip()
		if not title:
			return Response({"message": "Название предложения обязательно"}, status=400)
		photo_urls, photo_error = save_offer_photos(request, profile)
		if photo_error is not None:
			return photo_error
		tenant = tenant_from_request(request)
		last_order = BusinessOffer.objects.filter(tenant_slug=tenant, partner_profile=profile).aggregate(max_order=Max("display_order"))["max_order"] or 0
		item = BusinessOffer.objects.create(tenant_slug=tenant, partner_profile=profile, title=title, description=str(request.data.get("description") or "").strip(), photo_url=photo_urls[0] if photo_urls else "", photo_urls=photo_urls, is_subscription=parse_bool(request.data.get("is_subscription"), False), display_order=last_order + 1)
		return Response(serialize_business_offer(item), status=201)


class BusinessOfferDetailView(APIView):
	def get_item(self, request, offer_id):
		profile, error_response = get_partner_profile(request)
		if error_response is not None:
			return None, None, error_response
		item = BusinessOffer.objects.filter(id=offer_id, tenant_slug=tenant_from_request(request), partner_profile=profile).first()
		if not item:
			return None, None, Response({"message": "Предложение не найдено"}, status=404)
		return item, profile, None

	def patch(self, request, offer_id):
		item, profile, error_response = self.get_item(request, offer_id)
		if error_response is not None:
			return error_response
		if "title" in request.data:
			title = str(request.data.get("title") or "").strip()
			if not title:
				return Response({"message": "Название предложения обязательно"}, status=400)
			item.title = title
		if "description" in request.data:
			item.description = str(request.data.get("description") or "").strip()
		if "is_subscription" in request.data:
			item.is_subscription = parse_bool(request.data.get("is_subscription"), item.is_subscription)
		previous_photo_urls = list(item.photo_urls or ([item.photo_url] if item.photo_url else []))
		if "photo_urls" in request.data or "photo_base64_list" in request.data:
			photo_urls, photo_error = save_offer_photos(request, profile, previous_photo_urls)
			if photo_error is not None:
				return photo_error
			item.photo_urls = photo_urls
			item.photo_url = photo_urls[0] if photo_urls else ""
		item.save()
		for photo_url in previous_photo_urls:
			if photo_url not in item.photo_urls:
				delete_managed_image(photo_url)
		return Response(serialize_business_offer(item))

	def delete(self, request, offer_id):
		item, _, error_response = self.get_item(request, offer_id)
		if error_response is not None:
			return error_response
		photo_urls = list(item.photo_urls or ([item.photo_url] if item.photo_url else []))
		item.delete()
		for photo_url in photo_urls:
			delete_managed_image(photo_url)
		return Response(status=204)


class BusinessOfferMoveView(BusinessOfferDetailView):
	pass


class BusinessOfferReorderView(APIView):
	def post(self, request):
		profile, error_response = get_partner_profile(request)
		if error_response is not None:
			return error_response
		ordered_ids = request.data.get("ordered_ids")
		if not isinstance(ordered_ids, list) or not all(isinstance(item_id, int) for item_id in ordered_ids):
			return Response({"message": "ordered_ids должен быть массивом идентификаторов"}, status=400)
		with transaction.atomic():
			items = list(BusinessOffer.objects.select_for_update().filter(tenant_slug=tenant_from_request(request), partner_profile=profile).order_by("display_order", "id"))
			if len(items) != len(ordered_ids) or {item.id for item in items} != set(ordered_ids):
				return Response({"message": "Список предложений не совпадает"}, status=400)
			by_id = {item.id: item for item in items}
			ordered_items = [by_id[item_id] for item_id in ordered_ids]
			for index, item in enumerate(ordered_items, start=1):
				if item.display_order != index:
					item.display_order = index
					item.save(update_fields=["display_order"])
		return Response([serialize_business_offer(item) for item in ordered_items])

	def patch(self, request):
		if request_actor_role(request) == "manager":
			return Response({"message": "Доступ запрещен для роли manager"}, status=403)

		profile, error_response = get_partner_profile(request)
		if error_response is not None:
			return error_response

		full_name = request.data.get("full_name")
		if full_name is not None:
			value = str(full_name).strip()
			if not value:
				return Response({"message": "full_name не может быть пустым"}, status=400)
			profile.user.first_name = value

		email = request.data.get("email")
		if email is not None:
			value = str(email).strip().lower()
			if not value:
				return Response({"message": "email не может быть пустым"}, status=400)
			existing = (
				PartnerProfile.objects.select_related("user")
				.filter(Q(user__username__iexact=value) | Q(user__email__iexact=value))
				.exclude(id=profile.id)
				.first()
			)
			if existing is not None:
				return Response({"message": "Пользователь с таким email уже существует"}, status=409)
			profile.user.username = value
			profile.user.email = value

		phone = request.data.get("phone")
		if phone is not None:
			value = str(phone).strip()
			if not value:
				return Response({"message": "phone не может быть пустым"}, status=400)
			profile.phone = value

		company_name = request.data.get("company_name")
		if company_name is not None:
			profile.company_name = str(company_name).strip()

		business_category = request.data.get("business_category")
		if business_category is not None and str(business_category).strip() != profile.business_category:
			return Response({"message": "Категорию бизнеса изменить нельзя"}, status=400)

		address = request.data.get("address")
		if address is not None:
			profile.address = str(address).strip()

		if "city" in request.data:
			from common_api.views import resolve_catalog_city

			canonical_city = resolve_catalog_city(request.data.get("city"))
			if not canonical_city:
				return Response({"message": "Выберите город из справочника"}, status=400)
			profile.city = canonical_city

		for field in ("description", "working_hours", "website", "instagram"):
			if field in request.data:
				setattr(profile, field, str(request.data.get(field) or "").strip())

		previous_photo_urls = list(profile.business_photo_urls or ([profile.business_photo_url] if profile.business_photo_url else []))
		if "business_photo_urls" in request.data or "business_photo_base64_list" in request.data:
			existing_urls = request.data.get("business_photo_urls") or []
			new_photo_payloads = request.data.get("business_photo_base64_list") or []
			if not isinstance(existing_urls, list) or not isinstance(new_photo_payloads, list):
				return Response({"message": "Фотографии бизнеса должны быть массивом"}, status=400)
			kept_urls = [str(url).strip() for url in existing_urls if str(url).strip()]
			if any(url not in previous_photo_urls for url in kept_urls):
				return Response({"message": "Некорректная фотография бизнеса"}, status=400)
			if len(kept_urls) + len(new_photo_payloads) > 8:
				return Response({"message": "Можно добавить не более 8 фотографий"}, status=400)
			new_urls = []
			for index, photo_payload in enumerate(new_photo_payloads):
				if not str(photo_payload or "").strip():
					continue
				photo_url, photo_error = save_profile_image_from_base64(
					str(photo_payload).strip(), tenant_from_request(request), profile.id, f"business-{index + 1}"
				)
				if photo_error:
					for saved_url in new_urls:
						delete_managed_image(saved_url)
					return Response({"message": photo_error}, status=400)
				new_urls.append(photo_url)
			profile.business_photo_urls = kept_urls + new_urls
			profile.business_photo_url = profile.business_photo_urls[0] if profile.business_photo_urls else ""

		profile.user.save()
		profile.save()
		for previous_photo_url in previous_photo_urls:
			if previous_photo_url not in profile.business_photo_urls:
				delete_managed_image(previous_photo_url)
		profile.refresh_from_db()

		return Response(serialize_partner_profile(profile))


class CategoryListCreateView(APIView):
	def get(self, request):
		tenant = tenant_from_request(request)
		partner_category = partner_category_from_request(request)
		business_category = ""
		items = Category.objects.filter(tenant_slug=tenant)
		if partner_email_from_request(request):
			profile, error = get_partner_profile(request)
			if error is not None:
				return error
			business_category = profile.business_category
			own_category = partner_service_category(profile, tenant)
			items = items.filter(id=own_category.id) if own_category else items.none()
		if partner_category:
			items = items.filter(name=partner_category)
		items = items.order_by("-id")
		return Response([
			{
				"id": item.id,
				"name": item.name,
				"is_active": item.is_active,
				"allows_group_services": category_allows_group_services(item.name, business_category),
			}
			for item in items
		])

	def post(self, request):
		return Response({"message": "Справочник категорий редактируется только администратором"}, status=403)


class ServiceKindListCreateView(APIView):
	def get(self, request):
		tenant = tenant_from_request(request)
		partner_category = partner_category_from_request(request)
		category_id = request.query_params.get("category")
		items = ServiceKind.objects.filter(tenant_slug=tenant).select_related("category")
		if partner_email_from_request(request):
			profile, error = get_partner_profile(request)
			if error is not None:
				return error
			own_category = partner_service_category(profile, tenant)
			items = items.filter(category=own_category) if own_category else items.none()
		if partner_category:
			items = items.filter(category__name=partner_category)
		if category_id:
			items = items.filter(category_id=category_id)
		items = items.order_by("category__name", "name")
		return Response([
			{
				"id": item.id,
				"name": item.name,
				"category": item.category_id,
				"category_name": item.category.name,
				"is_active": item.is_active,
			}
			for item in items
		])

	def post(self, request):
		return Response({"message": "Справочник видов услуг редактируется только администратором"}, status=403)


class ServiceListCreateView(APIView):
	def get(self, request):
		partner_profile, error_response = get_partner_profile(request)
		if error_response is not None:
			return error_response

		tenant = tenant_from_request(request)
		include_image = parse_bool(request.query_params.get("include_image"), True)
		partner_category = partner_category_from_request(request)
		items = Service.objects.filter(tenant_slug=tenant, partner_profile=partner_profile).select_related("category", "kind")
		if partner_category:
			items = items.filter(category__name=partner_category)
		items = items.order_by("-id")
		return Response([
			{
				"id": item.id,
				"name": item.name,
				"partner_profile": item.partner_profile_id,
				"category": item.category_id,
				"category_name": item.category.name,
				"kind": item.kind_id,
				"kind_name": item.kind.name if item.kind else None,
				"details": item.details or {},
				"description": item.description,
				"duration_minutes": item.duration_minutes,
				"slot_interval_minutes": item.slot_interval_minutes,
				"service_type": item.service_type,
				"price": str(item.price) if item.price is not None else None,
				"discount_percent": item.discount_percent,
				"is_subscription": item.is_subscription,
				"is_pass": item.is_pass,
				"visit_count": item.visit_count,
				"pass_price_mode": item.pass_price_mode,
				"image_url": normalize_service_image_url(item.image_url),
				"image_base64": item.image_base64 if include_image else "",
				"is_promo": item.is_promo,
				"is_active": item.is_active,
			}
			for item in items
		])

	def post(self, request):
		partner_profile, error_response = get_partner_profile(request)
		if error_response is not None:
			return error_response

		tenant = tenant_from_request(request)
		partner_category = partner_category_from_request(request)
		name = (request.data.get("name") or "").strip()
		category_id = request.data.get("category")
		if not name or not category_id:
			return Response({"message": "name и category обязательны"}, status=400)

		category = Category.objects.filter(id=category_id, tenant_slug=tenant).first()
		if not category:
			return Response({"message": "Категория не найдена"}, status=400)
		if partner_category and category.name != partner_category:
			return Response({"message": "Можно создавать услуги только в выбранной категории бизнеса"}, status=400)
		own_category = partner_service_category(partner_profile, tenant)
		if own_category is None or category.id != own_category.id:
			return Response({"message": "Можно создавать услуги только в категории вашего бизнеса"}, status=400)

		kind_id = request.data.get("kind")
		if not kind_id:
			return Response({"message": "kind обязателен"}, status=400)
		kind = ServiceKind.objects.filter(id=kind_id, tenant_slug=tenant, category=category).first()
		if not kind:
			return Response({"message": "Направление услуги не найдено для выбранной категории"}, status=400)

		numbers, numbers_error = normalize_service_numbers(request.data)
		if numbers_error:
			return Response({"message": numbers_error}, status=400)
		pass_fields, pass_error = normalize_service_pass(request.data)
		if pass_error:
			return Response({"message": pass_error}, status=400)
		discount_percent = numbers["discount_percent"]
		service_type = str(request.data.get("service_type") or "individual").strip().lower()
		if is_restaurant(partner_profile) and pass_fields["is_pass"]:
			return Response({"message": "Для ресторана создавайте брони столиков, не абонементы"}, status=400)
		if is_restaurant(partner_profile):
			numbers["duration_minutes"] = 120
		if service_type not in {"individual", "group"}:
			return Response({"message": "service_type должен быть individual или group"}, status=400)
		if service_type == "group" and not category_allows_group_services(category.name, partner_profile.business_category):
			return Response({"message": "В этой категории разрешены только индивидуальные услуги"}, status=400)
		is_subscription = parse_bool(request.data.get("is_subscription"), True)
		is_promo = parse_bool(request.data.get("is_promo"), discount_percent > 0)
		normalized_details, details_error = normalize_service_details(category.name, service_type, request.data.get("details"))
		if details_error:
			return Response({"message": details_error}, status=400)

		image_url, image_base64, image_error = resolve_service_image_payload(
			request.data.get("image_url"),
			request.data.get("image_base64"),
			tenant,
			partner_profile.id,
		)
		if image_error:
			return Response({"message": image_error}, status=400)

		item = Service.objects.create(
			tenant_slug=tenant,
			partner_profile=partner_profile,
			name=name,
			category=category,
			kind=kind,
			details=normalized_details,
			description=(request.data.get("description") or "").strip(),
			duration_minutes=numbers["duration_minutes"],
			slot_interval_minutes=numbers["slot_interval_minutes"],
			service_type=service_type,
			price=numbers["price"],
			discount_percent=discount_percent,
			is_subscription=is_subscription,
			**pass_fields,
			image_url=image_url,
			image_base64=image_base64,
			is_promo=is_promo,
			is_active=parse_bool(request.data.get("is_active"), True),
		)

		return Response(
			{
				"id": item.id,
				"name": item.name,
				"partner_profile": item.partner_profile_id,
				"category": item.category_id,
				"category_name": category.name,
				"kind": item.kind_id,
				"kind_name": item.kind.name if item.kind else None,
				"details": item.details or {},
				"description": item.description,
				"duration_minutes": item.duration_minutes,
				"slot_interval_minutes": item.slot_interval_minutes,
				"service_type": item.service_type,
				"price": str(item.price) if item.price is not None else None,
				"discount_percent": item.discount_percent,
				"is_subscription": item.is_subscription,
				"is_pass": item.is_pass,
				"visit_count": item.visit_count,
				"pass_price_mode": item.pass_price_mode,
				"image_url": normalize_service_image_url(item.image_url),
				"image_base64": item.image_base64,
				"is_promo": item.is_promo,
				"is_active": item.is_active,
			},
			status=201,
		)


class ServiceDetailView(APIView):
	@transaction.atomic
	def patch(self, request, service_id: int):
		partner_profile, error_response = get_partner_profile(request)
		if error_response is not None:
			return error_response
		partner_profile = PartnerProfile.objects.select_for_update().get(id=partner_profile.id)

		tenant = tenant_from_request(request)
		partner_category = partner_category_from_request(request)
		item = Service.objects.filter(
			id=service_id,
			tenant_slug=tenant,
			partner_profile=partner_profile,
		).select_related("category", "kind").first()
		if not item:
			return Response({"message": "Услуга не найдена"}, status=404)
		if partner_category and item.category.name != partner_category:
			return Response({"message": "Услуга недоступна для текущей категории бизнеса"}, status=403)
		previous_type = item.service_type
		previous_duration = item.duration_minutes
		numbers, numbers_error = normalize_service_numbers(request.data, item)
		if numbers_error:
			return Response({"message": numbers_error}, status=400)
		pass_fields, pass_error = normalize_service_pass(request.data, item)
		if pass_error:
			return Response({"message": pass_error}, status=400)
		for field, value in pass_fields.items():
			setattr(item, field, value)
		if is_restaurant(partner_profile) and item.is_pass and ("is_pass" in request.data or request.data.get("is_active") is True):
			return Response({"message": "Для ресторана создавайте брони столиков, не абонементы"}, status=400)

		name = request.data.get("name")
		if name is not None:
			name = str(name).strip()
			if not name:
				return Response({"message": "name не может быть пустым"}, status=400)
			item.name = name

		category_id = request.data.get("category")
		if category_id is not None:
			category = Category.objects.filter(id=category_id, tenant_slug=tenant).first()
			if not category:
				return Response({"message": "Категория не найдена"}, status=400)
			if partner_category and category.name != partner_category:
				return Response({"message": "Нельзя сменить категорию услуги"}, status=400)
			own_category = partner_service_category(partner_profile, tenant)
			if category.id != item.category_id and (own_category is None or category.id != own_category.id):
				return Response({"message": "Услугу можно перенести только в категорию вашего бизнеса"}, status=400)
			item.category = category
		else:
			category = item.category

		kind_id = request.data.get("kind")
		if kind_id is not None:
			kind = ServiceKind.objects.filter(id=kind_id, tenant_slug=tenant, category=item.category).first()
			if not kind:
				return Response({"message": "Направление услуги не найдено для выбранной категории"}, status=400)
			item.kind = kind
		elif category_id is not None and item.kind.category_id != item.category_id:
			return Response({"message": "При смене категории выберите направление услуги"}, status=400)

		details = request.data.get("details")
		new_service_type = str(request.data.get("service_type") or item.service_type).strip().lower()
		if new_service_type == "group" and ("category" in request.data or "service_type" in request.data or "details" in request.data or request.data.get("is_active") is True) and not category_allows_group_services(item.category.name, partner_profile.business_category):
			return Response({"message": "В этой категории разрешены только индивидуальные услуги"}, status=400)
		if details is not None or "service_type" in request.data:
			details = details if details is not None else item.details
			normalized_details, details_error = normalize_service_details(item.category.name, new_service_type, details)
			if details_error:
				return Response({"message": details_error}, status=400)
			item.details = normalized_details

		description = request.data.get("description")
		if description is not None:
			item.description = str(description).strip()

		duration_minutes = request.data.get("duration_minutes")
		item.slot_interval_minutes = numbers["slot_interval_minutes"]
		if duration_minutes is not None:
			item.duration_minutes = numbers["duration_minutes"]
		if is_restaurant(partner_profile):
			item.duration_minutes = 120

		service_type = request.data.get("service_type")
		if service_type is not None:
			value = str(service_type).strip().lower()
			if value not in {"individual", "group"}:
				return Response({"message": "service_type должен быть individual или group"}, status=400)
			item.service_type = value

		price = request.data.get("price")
		if price is not None:
			item.price = numbers["price"]

		discount_percent = request.data.get("discount_percent")
		if discount_percent is not None:
			item.discount_percent = numbers["discount_percent"]

		is_subscription = request.data.get("is_subscription")
		if is_subscription is not None:
			item.is_subscription = parse_bool(is_subscription, item.is_subscription)

		image_url = request.data.get("image_url")
		image_base64 = request.data.get("image_base64")
		previous_image_url = item.image_url
		if image_url is not None or image_base64 is not None:
			resolved_image_url, resolved_image_base64, image_error = resolve_service_image_payload(
				image_url if image_url is not None else item.image_url,
				image_base64 if image_base64 is not None else item.image_base64,
				tenant,
				partner_profile.id,
			)
			if image_error:
				return Response({"message": image_error}, status=400)
			item.image_url = resolved_image_url
			item.image_base64 = resolved_image_base64

		is_promo = request.data.get("is_promo")
		if is_promo is not None:
			item.is_promo = parse_bool(is_promo, item.is_promo)
		elif discount_percent is not None:
			item.is_promo = item.discount_percent > 0

		is_active = request.data.get("is_active")
		if is_active is not None:
			item.is_active = parse_bool(is_active, item.is_active)

		if not item.is_active and GroupSession.objects.filter(group__service=item, starts_at__gte=timezone.now(), status="scheduled").exists():
			return Response({"message": "Нельзя архивировать услугу: сначала отмените или проведите будущие занятия групп"}, status=409)

		upcoming = Booking.objects.filter(tenant_slug=tenant, partner_profile=partner_profile, starts_at__gte=timezone.now()).exclude(status__in=CLOSED_BOOKING_STATUSES)
		session_sizes = {}
		for booking in upcoming:
			ids = service_ids_from_pricing_details(booking.pricing_details)
			if item.id not in ids and (ids or booking.service_name != item.name):
				continue
			if previous_type != item.service_type or previous_duration != item.duration_minutes:
				return Response({"message": "Нельзя менять формат или длительность услуги с предстоящими записями. Сначала перенесите или отмените записи"}, status=409)
			key = (booking.manager_name, booking.starts_at)
			session_sizes[key] = session_sizes.get(key, 0) + 1
		if item.service_type == "group" and session_sizes and max(session_sizes.values()) > int((item.details or {}).get("max_people") or 1):
			return Response({"message": "Максимум участников не может быть меньше количества уже записанных клиентов"}, status=409)

		item.save()
		if item.image_url != previous_image_url:
			delete_managed_image(previous_image_url)
		item.refresh_from_db()

		return Response(
			{
				"id": item.id,
				"name": item.name,
				"partner_profile": item.partner_profile_id,
				"category": item.category_id,
				"category_name": item.category.name,
				"kind": item.kind_id,
				"kind_name": item.kind.name if item.kind else None,
				"details": item.details or {},
				"description": item.description,
				"duration_minutes": item.duration_minutes,
				"slot_interval_minutes": item.slot_interval_minutes,
				"service_type": item.service_type,
				"price": str(item.price) if item.price is not None else None,
				"discount_percent": item.discount_percent,
				"is_subscription": item.is_subscription,
				"is_pass": item.is_pass,
				"visit_count": item.visit_count,
				"pass_price_mode": item.pass_price_mode,
				"image_url": normalize_service_image_url(item.image_url),
				"image_base64": item.image_base64,
				"is_promo": item.is_promo,
				"is_active": item.is_active,
			}
		)


class ManagerListCreateView(APIView):
	def get(self, request):
		if request_actor_role(request) == "manager":
			return Response({"message": "Доступ запрещен для роли manager"}, status=403)

		partner_profile, error_response = get_partner_profile(request)
		if error_response is not None:
			return error_response

		tenant = tenant_from_request(request)
		items = (
			Manager.objects.filter(tenant_slug=tenant, partner_profile=partner_profile)
			.order_by("-id")
		)
		return Response([
			{
				"id": item.id,
				"full_name": item.full_name,
				"phone": item.phone,
				"email": item.email,
				"photo_url": normalize_profile_image_url(item.photo_url),
				"is_active": item.is_active,
			}
			for item in items
		])

	def post(self, request):
		if request_actor_role(request) == "manager":
			return Response({"message": "Доступ запрещен для роли manager"}, status=403)

		partner_profile, error_response = get_partner_profile(request)
		if error_response is not None:
			return error_response

		tenant = tenant_from_request(request)
		full_name = (request.data.get("full_name") or "").strip()
		phone = normalize_ru_phone((request.data.get("phone") or "").strip())
		email = (request.data.get("email") or "").strip().lower()
		password = (request.data.get("password") or "").strip()
		photo_base64 = (request.data.get("photo_base64") or "").strip()
		if not full_name or not phone or not email or not password:
			return Response({"message": "full_name, phone, email и password обязательны"}, status=400)
		if not PHONE_RU_RE.match(phone):
			return Response({"message": "Телефон должен быть в формате +7XXXXXXXXXX"}, status=400)
		if len(password) < 8:
			return Response({"message": "Пароль менеджера должен быть не короче 8 символов"}, status=400)
		photo_url, photo_error = save_profile_image_from_base64(photo_base64, tenant, partner_profile.id, "manager")
		if photo_error:
			return Response({"message": photo_error}, status=400)

		existing_user = (
			User.objects.select_related("partner_profile")
			.filter(Q(username__iexact=email) | Q(email__iexact=email))
			.first()
		)
		if existing_user:
			existing_profile = getattr(existing_user, "partner_profile", None)
			existing_role = (existing_profile.user_type if existing_profile else "").strip().lower()
			if existing_role == "partner":
				return Response({"message": "Этот логин уже зарегистрирован как партнер"}, status=409)
			if existing_role == "manager":
				return Response({"message": "Этот логин уже зарегистрирован как менеджер"}, status=409)
			return Response({"message": "Пользователь с таким логином уже существует"}, status=409)

		manager_user = User.objects.create_user(
			username=email,
			email=email,
			password=password,
			first_name=full_name,
		)
		PartnerProfile.objects.create(
			user=manager_user,
			phone=phone,
			user_type="manager",
			must_change_password=parse_bool(request.data.get("reset_password_on_first_login"), False),
			company_name=partner_profile.company_name,
			address=partner_profile.address,
			business_category=partner_profile.business_category,
		)

		item = Manager.objects.create(
			tenant_slug=tenant,
			partner_profile=partner_profile,
			full_name=full_name,
			phone=phone,
			email=email,
			photo_url=photo_url,
			is_active=parse_bool(request.data.get("is_active"), True),
		)

		return Response(
			{
				"id": item.id,
				"full_name": item.full_name,
				"phone": item.phone,
				"email": item.email,
				"photo_url": normalize_profile_image_url(item.photo_url),
				"is_active": item.is_active,
			},
			status=201,
		)


class ManagerDetailView(APIView):
	def patch(self, request, manager_id: int):
		if request_actor_role(request) == "manager":
			return Response({"message": "Доступ запрещен для роли manager"}, status=403)

		partner_profile, error_response = get_partner_profile(request)
		if error_response is not None:
			return error_response

		tenant = tenant_from_request(request)
		item = Manager.objects.filter(
			id=manager_id,
			tenant_slug=tenant,
			partner_profile=partner_profile,
		).first()
		if not item:
			return Response({"message": "Специалист не найден"}, status=404)

		full_name = request.data.get("full_name")
		if full_name is not None:
			value = str(full_name).strip()
			if not value:
				return Response({"message": "full_name не может быть пустым"}, status=400)
			item.full_name = value
			manager_user = User.objects.filter(Q(username__iexact=item.email) | Q(email__iexact=item.email)).first()
			if manager_user:
				manager_user.first_name = value
				manager_user.save(update_fields=["first_name"])

		phone = request.data.get("phone")
		if phone is not None:
			value = normalize_ru_phone(str(phone).strip())
			if not value:
				return Response({"message": "phone не может быть пустым"}, status=400)
			if not PHONE_RU_RE.match(value):
				return Response({"message": "Телефон должен быть в формате +7XXXXXXXXXX"}, status=400)
			item.phone = value
			manager_user = User.objects.filter(Q(username__iexact=item.email) | Q(email__iexact=item.email)).first()
			if manager_user and hasattr(manager_user, "partner_profile"):
				manager_user.partner_profile.phone = value
				manager_user.partner_profile.save(update_fields=["phone"])

		email = request.data.get("email")
		if email is not None:
			value = str(email).strip().lower()
			if not value:
				return Response({"message": "email не может быть пустым"}, status=400)
			existing_user = (
				User.objects.select_related("partner_profile")
				.filter(Q(username__iexact=value) | Q(email__iexact=value))
				.exclude(Q(username__iexact=item.email) | Q(email__iexact=item.email))
				.first()
			)
			if existing_user:
				existing_profile = getattr(existing_user, "partner_profile", None)
				existing_role = (existing_profile.user_type if existing_profile else "").strip().lower()
				if existing_role == "partner":
					return Response({"message": "Этот логин уже зарегистрирован как партнер"}, status=409)
				if existing_role == "manager":
					return Response({"message": "Этот логин уже зарегистрирован как менеджер"}, status=409)
				return Response({"message": "Пользователь с таким логином уже существует"}, status=409)

			manager_user = User.objects.filter(Q(username__iexact=item.email) | Q(email__iexact=item.email)).first()
			if manager_user:
				manager_user.username = value
				manager_user.email = value
				manager_user.save(update_fields=["username", "email"])
			item.email = value

		photo_base64 = request.data.get("photo_base64")
		previous_photo_url = item.photo_url
		if photo_base64 is not None:
			photo_url, photo_error = save_profile_image_from_base64(
				str(photo_base64).strip(), tenant, partner_profile.id, "manager"
			)
			if photo_error:
				return Response({"message": photo_error}, status=400)
			item.photo_url = photo_url
			item.photo_base64 = ""

		if is_active is not None:
			item.is_active = parse_bool(is_active, item.is_active)
			manager_user = User.objects.filter(Q(username__iexact=item.email) | Q(email__iexact=item.email)).first()
			if manager_user and manager_user.is_active != item.is_active:
				manager_user.is_active = item.is_active
				manager_user.save(update_fields=["is_active"])

		item.save()
		if item.photo_url != previous_photo_url:
			delete_managed_image(previous_photo_url)

		return Response(
			{
				"id": item.id,
				"full_name": item.full_name,
				"phone": item.phone,
				"email": item.email,
				"photo_url": normalize_profile_image_url(item.photo_url),
				"is_active": item.is_active,
			}
		)


class SpecialistListCreateView(APIView):
	def get(self, request):
		partner_profile, error_response = get_partner_profile(request)
		if error_response is not None:
			return error_response

		tenant = tenant_from_request(request)
		include_photo = parse_bool(request.query_params.get("include_photo"), True)
		include_schedule = parse_bool(request.query_params.get("include_schedule"), True)
		items = (
			Specialist.objects.filter(tenant_slug=tenant, partner_profile=partner_profile)
			.prefetch_related("capabilities__service")
			.distinct()
			.order_by("-id")
		)
		return Response([
			{
				"id": item.id,
				"full_name": item.full_name,
				"description": item.description,
				"phone": item.phone,
				"email": item.email,
				"photo_url": normalize_profile_image_url(item.photo_url) if include_photo else "",
				"working_schedule": (item.working_schedule or default_working_schedule()) if include_schedule else [],
				"service_ids": [cap.service_id for cap in item.capabilities.all()],
				"service_names": [cap.service.name for cap in item.capabilities.all()],
				"is_active": item.is_active,
			}
			for item in items
		])

	def post(self, request):
		partner_profile, error_response = get_partner_profile(request)
		if error_response is not None:
			return error_response

		tenant = tenant_from_request(request)
		full_name = (request.data.get("full_name") or "").strip()
		phone = (request.data.get("phone") or "").strip()
		email = (request.data.get("email") or "").strip().lower()
		description = (request.data.get("description") or "").strip()
		photo_base64 = (request.data.get("photo_base64") or "").strip()
		service_ids = request.data.get("service_ids") or []
		working_schedule_raw = request.data.get("working_schedule")
		if not full_name:
			return Response({"message": "full_name обязателен"}, status=400)
		if not isinstance(service_ids, list):
			return Response({"message": "service_ids должен быть массивом"}, status=400)
		photo_url, photo_error = save_profile_image_from_base64(
			photo_base64, tenant, partner_profile.id, "specialist"
		)
		if photo_error:
			return Response({"message": photo_error}, status=400)

		normalized_schedule, schedule_error = normalize_working_schedule(working_schedule_raw)
		if schedule_error:
			return Response({"message": schedule_error}, status=400)

		parsed_service_ids = []
		for raw_id in service_ids:
			try:
				parsed_service_ids.append(int(raw_id))
			except (TypeError, ValueError):
				return Response({"message": "service_ids содержит некорректный id"}, status=400)

		available_services = {
			service.id: service
			for service in Service.objects.filter(
				tenant_slug=tenant,
				partner_profile=partner_profile,
				id__in=parsed_service_ids,
			)
		}
		for service_id in parsed_service_ids:
			if service_id not in available_services:
				return Response({"message": f"Услуга {service_id} не найдена"}, status=400)
		item = Specialist.objects.create(
			tenant_slug=tenant,
			partner_profile=partner_profile,
			full_name=full_name,
			description=description,
			phone=phone,
			email=email,
			photo_url=photo_url,
			working_schedule=normalized_schedule,
			is_active=parse_bool(request.data.get("is_active"), True),
		)

		capabilities = []
		for service_id in parsed_service_ids:
			capabilities.append(SpecialistService(specialist=item, service=available_services[service_id]))
		if capabilities:
			SpecialistService.objects.bulk_create(capabilities)

		item.refresh_from_db()
		assigned_capabilities = list(item.capabilities.select_related("service"))
		return Response(
			{
				"id": item.id,
				"full_name": item.full_name,
				"description": item.description,
				"phone": item.phone,
				"email": item.email,
				"photo_url": normalize_profile_image_url(item.photo_url),
				"working_schedule": item.working_schedule or default_working_schedule(),
				"service_ids": [cap.service_id for cap in assigned_capabilities],
				"service_names": [cap.service.name for cap in assigned_capabilities],
				"is_active": item.is_active,
			},
			status=201,
		)


def schedule_change_error(specialist, schedule):
	previous, error = normalize_working_schedule(specialist.working_schedule)
	if error:
		return "Текущий график специалиста заполнен некорректно"
	booking_date = schedule_has_new_day_off_with_bookings(specialist, previous, schedule)
	if booking_date:
		return f"Нельзя сделать {booking_date:%d.%m.%Y} выходным: на этот день есть записи"
	booking_date = schedule_has_new_break_with_bookings(specialist, previous, schedule)
	if booking_date:
		return f"Нельзя установить перерыв {booking_date:%d.%m.%Y}: он пересекается с записью"
	specialist.working_schedule = schedule
	for session in GroupSession.objects.filter(group__specialist=specialist, status="scheduled", starts_at__gte=timezone.now()).select_related("group"):
		conflict = booking_schedule_error(specialist, session.starts_at, session.group.duration_minutes)
		if conflict:
			return f"График конфликтует с занятием группы {timezone.localtime(session.starts_at):%d.%m.%Y %H:%M}: {conflict}"
	duration_map = build_service_duration_map(specialist.tenant_slug, specialist.partner_profile)
	for booking in Booking.objects.filter(tenant_slug=specialist.tenant_slug, partner_profile=specialist.partner_profile, manager_name__iexact=specialist.full_name, starts_at__gte=timezone.now()).exclude(status__in=CLOSED_BOOKING_STATUSES):
		conflict = booking_schedule_error(specialist, booking.starts_at, booking_snapshot_duration(booking, duration_map))
		if conflict:
			return f"График конфликтует с записью {timezone.localtime(booking.starts_at):%d.%m.%Y %H:%M}: {conflict}"
	return None


class SpecialistScheduleBulkView(APIView):
	@transaction.atomic
	def patch(self, request):
		profile, error = get_partner_profile(request)
		if error is not None:
			return error
		profile = PartnerProfile.objects.select_for_update().get(id=profile.id)
		tenant = tenant_from_request(request)
		items = request.data.get("items")
		if not isinstance(items, list) or not items or any(not isinstance(item, dict) or type(item.get("specialist_id")) is not int or "working_schedule" not in item for item in items):
			return Response({"message": "Укажите специалистов и график для каждого"}, status=400)
		ids = [item["specialist_id"] for item in items]
		specialists = {item.id: item for item in Specialist.objects.filter(id__in=ids, tenant_slug=tenant, partner_profile=profile, is_active=True)}
		if len(set(ids)) != len(ids) or len(specialists) != len(ids):
			return Response({"message": "Список специалистов содержит повторения или недоступных специалистов"}, status=400)
		for entry in items:
			schedule, error = normalize_working_schedule(entry["working_schedule"])
			specialist = specialists[entry["specialist_id"]]
			if error:
				return Response({"message": f"{specialist.full_name}: {error}"}, status=400)
			error = schedule_change_error(specialist, schedule)
			if error:
				return Response({"message": f"{specialist.full_name}: {error}"}, status=409)
		Specialist.objects.bulk_update(specialists.values(), ["working_schedule"])
		return Response({"ok": True})


class SpecialistDetailView(APIView):
	def get(self, request, specialist_id: int):
		partner_profile, error_response = get_partner_profile(request)
		if error_response is not None:
			return error_response

		tenant = tenant_from_request(request)
		item = (
			Specialist.objects.filter(
				id=specialist_id,
				tenant_slug=tenant,
				partner_profile=partner_profile,
			)
			.prefetch_related("capabilities__service")
			.first()
		)
		if not item:
			return Response({"message": "Специалист не найден"}, status=404)

		capabilities = list(item.capabilities.all())
		return Response(
			{
				"id": item.id,
				"full_name": item.full_name,
				"description": item.description,
				"phone": item.phone,
				"email": item.email,
				"photo_url": normalize_profile_image_url(item.photo_url),
				"working_schedule": item.working_schedule or default_working_schedule(),
				"service_ids": [cap.service_id for cap in capabilities],
				"service_names": [cap.service.name for cap in capabilities],
				"is_active": item.is_active,
			}
		)

	@transaction.atomic
	def patch(self, request, specialist_id: int):
		partner_profile, error_response = get_partner_profile(request)
		if error_response is not None:
			return error_response
		partner_profile = PartnerProfile.objects.select_for_update().get(id=partner_profile.id)

		tenant = tenant_from_request(request)
		item = Specialist.objects.filter(
			id=specialist_id,
			tenant_slug=tenant,
			partner_profile=partner_profile,
		).first()
		if not item:
			return Response({"message": "Специалист не найден"}, status=404)

		is_active = request.data.get("is_active")
		requested_is_active = parse_bool(is_active, item.is_active)
		if (
			is_active is not None
			and item.is_active
			and not requested_is_active
			and has_active_bookings_for_specialist(
				tenant,
				item.full_name,
				partner_profile=partner_profile,
			)
		):
			return Response(
				{"message": "Нельзя архивировать специалиста: у него есть незавершенные записи"},
				status=409,
			)

		full_name = request.data.get("full_name")
		if full_name is not None:
			value = str(full_name).strip()
			if not value:
				return Response({"message": "full_name не может быть пустым"}, status=400)
			item.full_name = value

		description = request.data.get("description")
		if description is not None:
			item.description = str(description).strip()

		phone = request.data.get("phone")
		if phone is not None:
			item.phone = str(phone).strip()

		email = request.data.get("email")
		if email is not None:
			item.email = str(email).strip().lower()

		photo_base64 = request.data.get("photo_base64")
		previous_photo_url = item.photo_url
		if photo_base64 is not None:
			photo_url, photo_error = save_profile_image_from_base64(
				str(photo_base64).strip(), tenant, partner_profile.id, "specialist"
			)
			if photo_error:
				return Response({"message": photo_error}, status=400)
			item.photo_url = photo_url
			item.photo_base64 = ""

		working_schedule_raw = request.data.get("working_schedule")
		if working_schedule_raw is not None:
			normalized_schedule, schedule_error = normalize_working_schedule(working_schedule_raw)
			if schedule_error:
				return Response({"message": schedule_error}, status=400)
			conflict = schedule_change_error(item, normalized_schedule)
			if conflict:
				return Response({"message": conflict}, status=409)

		if is_active is not None:
			item.is_active = requested_is_active

		service_ids = request.data.get("service_ids")
		if service_ids is not None:
			if not isinstance(service_ids, list):
				return Response({"message": "service_ids должен быть массивом"}, status=400)

			parsed_service_ids = []
			for raw_id in service_ids:
				try:
					parsed_service_ids.append(int(raw_id))
				except (TypeError, ValueError):
					return Response({"message": "service_ids содержит некорректный id"}, status=400)

			available_services = {
				service.id: service
				for service in Service.objects.filter(
					tenant_slug=tenant,
					partner_profile=partner_profile,
					id__in=parsed_service_ids,
				)
			}
			for service_id in parsed_service_ids:
				if service_id not in available_services:
					return Response({"message": f"Услуга {service_id} не найдена"}, status=400)

			if GroupSession.objects.filter(group__specialist=item, starts_at__gte=timezone.now(), status="scheduled").exclude(group__service_id__in=parsed_service_ids).exists():
				return Response({"message": "Нельзя убрать услугу специалиста: по ней есть будущие занятия групп"}, status=409)
			SpecialistService.objects.filter(specialist=item).exclude(service_id__in=parsed_service_ids).delete()
			existing_service_ids = set(
				SpecialistService.objects.filter(specialist=item, service_id__in=parsed_service_ids)
				.values_list("service_id", flat=True)
			)
			to_create = [
				SpecialistService(specialist=item, service=available_services[service_id])
				for service_id in parsed_service_ids
				if service_id not in existing_service_ids
			]
			if to_create:
				SpecialistService.objects.bulk_create(to_create)

		item.save()
		if item.photo_url != previous_photo_url:
			delete_managed_image(previous_photo_url)

		assigned_capabilities = list(item.capabilities.select_related("service"))
		return Response(
			{
				"id": item.id,
				"full_name": item.full_name,
				"description": item.description,
				"phone": item.phone,
				"email": item.email,
				"photo_url": normalize_profile_image_url(item.photo_url),
				"working_schedule": item.working_schedule or default_working_schedule(),
				"service_ids": [cap.service_id for cap in assigned_capabilities],
				"service_names": [cap.service.name for cap in assigned_capabilities],
				"is_active": item.is_active,
			}
		)


class BookingAvailabilityView(APIView):
	def get(self, request):
		profile, error = get_partner_profile(request)
		if error is not None:
			return error
		tenant = tenant_from_request(request)
		if is_restaurant(profile):
			from .restaurant_views import restaurant_slots
			from .restaurant import party_size_error
			try:
				requested_date = date.fromisoformat(request.query_params.get("date", ""))
				service_id = int(request.query_params.get("service_ids", ""))
				party_size = int(request.query_params.get("party_size", ""))
				exclude_id = int(request.query_params.get("exclude_booking_id") or 0)
			except (ValueError, TypeError):
				return Response({"message": "Укажите дату, предложение и количество гостей"}, status=400)
			service = Service.objects.filter(id=service_id, partner_profile=profile, tenant_slug=tenant, is_active=True).first()
			if not service or service.is_pass or service.service_type != "individual" or party_size_error(party_size):
				return Response({"message": "Предложение или количество гостей недоступны"}, status=400)
			if exclude_id and not Booking.objects.filter(id=exclude_id, partner_profile=profile, tenant_slug=tenant, table__isnull=False).exists():
				return Response({"message": "Бронь не найдена"}, status=404)
			return Response(restaurant_slots(profile, tenant, requested_date, service, party_size, exclude_id))
		try:
			requested_date = date.fromisoformat(request.query_params.get("date", ""))
			specialist_id = int(request.query_params.get("specialist_id", ""))
			service_ids = [int(value) for value in request.query_params.get("service_ids", "").split(",")]
			exclude_id = int(request.query_params.get("exclude_booking_id") or 0)
			exclude_session_id = int(request.query_params.get("exclude_session_id") or 0)
		except (ValueError, TypeError):
			return Response({"message": "Укажите дату, специалиста и услуги"}, status=400)
		specialist = Specialist.objects.filter(id=specialist_id, tenant_slug=tenant, partner_profile=profile, is_active=True).first()
		services = list(Service.objects.filter(id__in=service_ids, tenant_slug=tenant, partner_profile=profile, is_active=True))
		if not specialist or len(services) != len(set(service_ids)) or not set(service_ids).issubset(set(specialist.capabilities.values_list("service_id", flat=True))):
			return Response({"message": "Услуга или специалист недоступны"}, status=400)
		group_error = group_booking_error(services)
		if group_error:
			return Response({"message": group_error}, status=400)
		existing = None
		if exclude_id:
			existing = Booking.objects.filter(id=exclude_id, tenant_slug=tenant, partner_profile=profile).first()
			if existing is None:
				return Response({"message": "Запись не найдена"}, status=404)
		duration = sum(service.duration_minutes for service in services)
		if exclude_session_id:
			session = GroupSession.objects.filter(id=exclude_session_id, group__partner_profile=profile, group__tenant_slug=tenant, group__specialist=specialist, group__service_id__in=service_ids).select_related("group").first()
			if session is None or len(service_ids) != 1:
				return Response({"message": "Занятие не найдено"}, status=404)
			duration = session.group.duration_minutes
		if existing and set(service_ids) == set(service_ids_from_pricing_details(existing.pricing_details)):
			duration = booking_snapshot_duration(existing, build_service_duration_map(tenant, profile))
		phone = str(request.query_params.get("client_phone") or "")
		if phone and not PHONE_RU_RE.fullmatch(normalize_ru_phone(phone)):
			return Response({"message": "Введите полный телефон клиента"}, status=400)
		start_of_day = timezone.make_aware(datetime.combine(requested_date, time.min))
		interval = slot_interval(services)
		candidates = {start_of_day + timedelta(minutes=minute) for minute in range(0, 1440, interval)}
		if existing and timezone.localtime(existing.starts_at).date() == requested_date:
			candidates.add(existing.starts_at)
		slots = []
		now = timezone.now()
		for starts_at in sorted(candidates):
			if starts_at < now or booking_schedule_error(specialist, starts_at, duration):
				continue
			if has_booking_overlap(tenant, specialist.full_name, starts_at, duration, partner_profile=profile, exclude_booking_id=exclude_id or None, service=None if request.query_params.get("reserve_group") == "1" else group_service_for_booking(services), exclude_session_id=exclude_session_id or None, specialist_id=specialist.id):
				continue
			if phone and has_client_booking_overlap(tenant, phone, starts_at, duration, partner_profile=profile, exclude_booking_id=exclude_id or None):
				continue
			slots.append(timezone.localtime(starts_at).strftime("%H:%M"))
		return Response({"date": requested_date.isoformat(), "duration_minutes": duration, "slot_interval_minutes": interval, "time_zone": timezone.get_current_timezone_name(), "slots": slots})


def pass_visits_error(tenant, profile, service, specialist, starts, phone):
	if len(starts) != service.visit_count:
		return f"Нужно выбрать посещений: {service.visit_count}"
	group_error = group_booking_error([service])
	if group_error:
		return group_error
	for index, starts_at in enumerate(starts):
		message = None
		if starts_at < timezone.now():
			message = "Нельзя записаться на прошедшее время"
		elif slot_error([service], starts_at):
			message = slot_error([service], starts_at)
		elif index and starts[index - 1] + timedelta(minutes=service.duration_minutes) > starts_at:
			message = "Посещения абонемента пересекаются"
		else:
			message = booking_schedule_error(specialist, starts_at, service.duration_minutes)
		if not message and has_booking_overlap(tenant, specialist.full_name, starts_at, service.duration_minutes, partner_profile=profile, service=group_service_for_booking([service]), specialist_id=specialist.id):
			message = "Время занято или нет свободных мест"
		if not message and has_client_booking_overlap(tenant, phone, starts_at, service.duration_minutes, partner_profile=profile):
			message = "Клиент уже записан на это время"
		if message:
			return f"{timezone.localtime(starts_at):%d.%m.%Y %H:%M}: {message}"
	return None


def pass_booking_pricing(service, specialist, starts, phone, source):
	unit_price = to_money(service.price)
	total = unit_price if service.pass_price_mode == "total" else unit_price * len(starts)
	cents, remainder = divmod(int(total * 100), len(starts))
	pricings = []
	for index, starts_at in enumerate(starts):
		pricing = calculate_booking_pricing([service], specialist, starts_at, client_phone=phone, allow_discount=source == Booking.Source.MOBILE)
		amount = Decimal(cents + (1 if index < remainder else 0)) / 100
		detail = pricing["pricing_details"][0]
		discount = (amount * Decimal(detail["discount_percent"]) / 100).quantize(MONEY_QUANTUM, rounding=ROUND_HALF_UP)
		pricing.update(base_price=amount, discount_amount=discount, final_price=amount - discount)
		detail.update(base_price=str(amount), discount_amount=str(discount), final_price=str(amount - discount))
		pricings.append(pricing)
	return total, pricings


def save_booking_pass(*, profile, tenant, service, specialist, starts, name, phone, request_id, payload, source):
	total, pricings = pass_booking_pricing(service, specialist, starts, phone, source)
	booking_pass = BookingPass.objects.create(partner_profile=profile, request_id=request_id, request_payload=payload, service=service, visit_count=len(starts), price_mode=service.pass_price_mode, total_price=total)
	for index, (starts_at, pricing) in enumerate(zip(starts, pricings)):
		booking = Booking.objects.create(tenant_slug=tenant, partner_profile=profile, booking_pass=booking_pass, visit_number=index + 1, service_name=service.name, manager_name=specialist.full_name, starts_at=starts_at, client_name=name, client_phone=phone, status="booked", booking_source=source, **pricing)
		group = attach_group_session(booking, service, specialist, booking_pass.group)
		if group and not booking_pass.group_id:
			booking_pass.group = group
			booking_pass.save(update_fields=["group"])
	return booking_pass


class BookingPassCreateView(APIView):
	@transaction.atomic
	def post(self, request):
		profile, error = get_partner_profile(request)
		if error is not None:
			return error
		profile = PartnerProfile.objects.select_for_update().get(id=profile.id)
		tenant = tenant_from_request(request)
		try:
			request_id = uuid.UUID(str(request.data.get("request_id", "")))
			service_id = int(request.data.get("service_id"))
			specialist_id = int(request.data.get("specialist_id"))
		except (ValueError, TypeError, AttributeError):
			return Response({"message": "Укажите request_id, услугу и специалиста"}, status=400)
		name = str(request.data.get("client_name") or "").strip()
		phone = normalize_ru_phone(str(request.data.get("client_phone") or ""))
		visits = request.data.get("visits")
		if not name or len(name) > 120 or not PHONE_RU_RE.fullmatch(phone):
			return Response({"message": "Укажите имя клиента и полный телефон"}, status=400)
		if not isinstance(visits, list) or not visits or len(visits) > 365:
			return Response({"message": "Укажите даты всех посещений (не более 365)"}, status=400)
		starts = []
		for value in visits:
			try:
				parsed = parse_datetime(value) if isinstance(value, str) else None
			except ValueError:
				parsed = None
			if parsed is None:
				return Response({"message": "Дата посещения должна быть в ISO формате"}, status=400)
			starts.append(to_aware_datetime(parsed))
		starts.sort()
		payload = {"tenant": tenant, "source": Booking.Source.MANUAL, "service_id": service_id, "specialist_id": specialist_id, "client_name": name, "client_phone": phone, "visits": [value.isoformat() for value in starts]}
		previous = BookingPass.objects.filter(partner_profile=profile, request_id=request_id).first()
		if previous:
			if previous.request_payload != payload:
				return Response({"message": "Этот request_id уже использован для другого абонемента"}, status=409)
			return Response({"items": [serialize_booking(item) for item in previous.bookings.select_related("booking_pass").prefetch_related("booking_pass__bookings").order_by("visit_number")]})
		service = Service.objects.filter(id=service_id, tenant_slug=tenant, partner_profile=profile, is_active=True, is_pass=True).first()
		specialist = Specialist.objects.filter(id=specialist_id, tenant_slug=tenant, partner_profile=profile, is_active=True).first()
		if not service or not specialist or not specialist.capabilities.filter(service=service).exists():
			return Response({"message": "Абонемент или специалист недоступны"}, status=400)
		message = pass_visits_error(tenant, profile, service, specialist, starts, phone)
		if message:
			return Response({"message": message}, status=409)
		booking_pass = save_booking_pass(profile=profile, tenant=tenant, service=service, specialist=specialist, starts=starts, name=name, phone=phone, request_id=request_id, payload=payload, source=Booking.Source.MANUAL)
		return Response({"items": [serialize_booking(item) for item in booking_pass.bookings.select_related("booking_pass").prefetch_related("booking_pass__bookings").order_by("visit_number")]}, status=201)


class BookingListCreateView(APIView):
	def get(self, request):
		partner_profile, error_response = get_partner_profile(request)
		if error_response is not None:
			return error_response

		tenant = tenant_from_request(request)
		items = Booking.objects.filter(tenant_slug=tenant, partner_profile=partner_profile).select_related("booking_pass", "table", "mobile_record").prefetch_related("booking_pass__bookings", "extensions").order_by("-id")
		return Response([serialize_booking(item) for item in items])

	@transaction.atomic
	def post(self, request):
		partner_profile, error_response = get_partner_profile(request)
		if error_response is not None:
			return error_response
		partner_profile = PartnerProfile.objects.select_for_update().get(id=partner_profile.id)

		tenant = tenant_from_request(request)
		starts_at_raw = request.data.get("starts_at")
		try:
			starts_at = to_aware_datetime(parse_datetime(str(starts_at_raw))) if starts_at_raw else None
		except ValueError:
			starts_at = None
		if starts_at is None:
			return Response({"message": "starts_at должен быть в ISO формате"}, status=400)
		if to_aware_datetime(starts_at) < timezone.now():
			return Response({"message": "Нельзя записаться на прошедшее время"}, status=400)
		booking_status = str(request.data.get("status") or "booked").strip().lower()
		if booking_status not in BOOKING_STATUSES:
			return Response({"message": "Некорректный статус записи"}, status=400)

		required = ["service_name", "client_name", "client_phone"]
		for field in required:
			if not str(request.data.get(field) or "").strip():
				return Response({"message": f"{field} обязателен"}, status=400)
		if not PHONE_RU_RE.fullmatch(normalize_ru_phone(str(request.data.get("client_phone")))):
			return Response({"message": "Телефон должен быть в формате +7XXXXXXXXXX"}, status=400)

		service_name = str(request.data.get("service_name")).strip()
		manager_name = str(request.data.get("manager_name") or "").strip() or None
		service_ids = request.data.get("service_ids") or []
		if not isinstance(service_ids, list):
			return Response({"message": "service_ids должен быть массивом"}, status=400)
		try:
			parsed_service_ids = [int(service_id) for service_id in service_ids]
		except (TypeError, ValueError):
			return Response({"message": "service_ids содержит некорректный id"}, status=400)

		specialist = None
		if parsed_service_ids:
			available_service_ids = set(
				Service.objects.filter(
					tenant_slug=tenant,
					partner_profile=partner_profile,
					id__in=parsed_service_ids,
				).values_list("id", flat=True)
			)
			if set(parsed_service_ids) != available_service_ids:
				return Response({"message": "Одна или несколько услуг недоступны"}, status=400)

		if manager_name:
			specialist = Specialist.objects.filter(
				tenant_slug=tenant,
				partner_profile=partner_profile,
				full_name__iexact=manager_name,
				is_active=True,
			).first()
			if not specialist:
				return Response({"message": "Специалист не найден"}, status=400)
			if parsed_service_ids:
				assigned_service_ids = set(
					SpecialistService.objects.filter(specialist=specialist).values_list("service_id", flat=True)
				)
				if not set(parsed_service_ids).issubset(assigned_service_ids):
					return Response({"message": "Выбранный специалист не оказывает эту услугу"}, status=400)
		pricing_services = services_for_booking_pricing(tenant, partner_profile, service_name, parsed_service_ids)
		if is_restaurant(partner_profile):
			if len(pricing_services) != 1 or booking_status != "booked":
				return Response({"message": "Для столика выберите одно предложение. Приход и завершение отмечаются отдельно"}, status=400)
			message = party_size_error(request.data.get("party_size")) or slot_error(pricing_services, starts_at, default=30)
			if message:
				return Response({"message": message}, status=400)
			item, message = create_restaurant_booking(profile=partner_profile, tenant=tenant, service=pricing_services[0], starts_at=starts_at, party_size=request.data.get("party_size"), client_name=str(request.data["client_name"]).strip(), client_phone=normalize_ru_phone(str(request.data["client_phone"])), source=Booking.Source.MANUAL)
			if message:
				return Response({"message": message}, status=409)
			return Response(serialize_booking(item), status=201)
		message = slot_error(pricing_services, starts_at)
		if message:
			return Response({"message": message}, status=400)
		if any(service.is_pass for service in pricing_services):
			return Response({"message": "Для абонемента выберите даты всех посещений"}, status=400)
		group_error = group_booking_error(pricing_services)
		if group_error:
			return Response({"message": group_error}, status=400)
		if group_service_for_booking(pricing_services) and not manager_name:
			return Response({"message": "Для группового занятия выберите специалиста"}, status=400)
		duration_minutes = booking_duration_for_services(
			pricing_services,
			service_name,
			build_service_duration_map(tenant, partner_profile=partner_profile),
		)
		if manager_name:
			schedule_error = booking_schedule_error(specialist, starts_at, duration_minutes)
			if schedule_error:
				return Response({"message": schedule_error}, status=409)
		if manager_name and has_booking_overlap(
			tenant,
			manager_name,
			starts_at,
			duration_minutes,
			partner_profile=partner_profile,
			service=group_service_for_booking(pricing_services),
			specialist_id=specialist.id if specialist else None,
		):
			return Response({"message": "Нет свободных мест или время занято другой записью"}, status=409)
		if has_client_booking_overlap(
			tenant,
			str(request.data.get("client_phone")).strip(),
			starts_at,
			duration_minutes,
			partner_profile=partner_profile,
		):
			return Response({"message": "Этот клиент уже записан на пересекающееся время"}, status=409)

		pricing = calculate_booking_pricing(
			pricing_services, specialist, starts_at,
			client_phone=normalize_ru_phone(str(request.data.get("client_phone"))),
			allow_discount=False,
		)
		item = Booking.objects.create(
			tenant_slug=tenant,
			partner_profile=partner_profile,
			service_name=service_name,
			manager_name=manager_name,
			starts_at=starts_at,
			client_name=str(request.data.get("client_name")).strip(),
			client_phone=normalize_ru_phone(str(request.data.get("client_phone"))),
			status=booking_status,
			booking_source=Booking.Source.MANUAL,
			**pricing,
		)
		if group_service_for_booking(pricing_services):
			attach_group_session(item, pricing_services[0], specialist)
		return Response(serialize_booking(item), status=201)


class BookingDetailView(APIView):
	@transaction.atomic
	def patch(self, request, booking_id: int):
		partner_profile, error_response = get_partner_profile(request)
		if error_response is not None:
			return error_response
		partner_profile = PartnerProfile.objects.select_for_update().get(id=partner_profile.id)

		tenant = tenant_from_request(request)
		item = Booking.objects.filter(id=booking_id, tenant_slug=tenant, partner_profile=partner_profile).first()
		if not item:
			return Response({"message": "Запись не найдена"}, status=404)
		if item.table_id:
			return Response({"message": "Для столика используйте действия ресторанной брони"}, status=409)
		original_service_name = item.service_name
		original_service_ids = service_ids_from_pricing_details(item.pricing_details)
		if item.original_session_id and (
			request.data.get("service_name", item.service_name) != item.service_name
			or request.data.get("service_ids", original_service_ids) != original_service_ids
			or normalize_ru_phone(str(request.data.get("client_phone", item.client_phone))) != normalize_ru_phone(item.client_phone)
		):
			return Response({"message": "В записи участника нельзя менять услугу или клиента"}, status=400)
		if item.booking_pass_id:
			service_ids = request.data.get("service_ids", service_ids_from_pricing_details(item.pricing_details))
			if (service_ids != service_ids_from_pricing_details(item.pricing_details)
				or request.data.get("service_name", item.service_name) != item.service_name
				or normalize_ru_phone(str(request.data.get("client_phone", item.client_phone))) != normalize_ru_phone(item.client_phone)):
				return Response({"message": "В посещении абонемента нельзя менять услугу или клиента"}, status=400)
		if "group_action" in request.data:
			action = request.data.get("group_action")
			participant_ids = request.data.get("participant_ids")
			if action not in {"complete", "no_show"} or not isinstance(participant_ids, list) or not participant_ids or any(type(participant_id) is not int for participant_id in participant_ids):
				return Response({"message": "Выберите участников и действие"}, status=400)
			service, members = group_booking_members(item)
			active_members = [member for member in members if member.status not in CLOSED_BOOKING_STATUSES]
			selected = set(participant_ids)
			if not members or not selected.issubset({member.id for member in active_members}):
				return Response({"message": "Участники недоступны или их визит уже завершён"}, status=409)
			for member in active_members:
				if action == "complete" and member.id in selected:
					member.status = "completed"
				elif member.id in selected:
					member.status = "no_show"
				else:
					continue
				member.save(update_fields=["status"])
			item.refresh_from_db()
			return Response(serialize_booking(item))

		parsed_service_ids = None
		if "service_ids" in request.data:
			raw_service_ids = request.data.get("service_ids")
			if not isinstance(raw_service_ids, list):
				return Response({"message": "service_ids должен быть массивом"}, status=400)
			try:
				parsed_service_ids = [int(service_id) for service_id in raw_service_ids]
			except (TypeError, ValueError):
				return Response({"message": "service_ids содержит некорректный id"}, status=400)
			if parsed_service_ids:
				available_service_ids = set(
					Service.objects.filter(
						tenant_slug=tenant,
						partner_profile=partner_profile,
						id__in=parsed_service_ids,
					).values_list("id", flat=True)
				)
				if set(parsed_service_ids) != available_service_ids:
					return Response({"message": "Одна или несколько услуг недоступны"}, status=400)

		if "service_name" in request.data:
			value = str(request.data.get("service_name") or "").strip()
			if not value:
				return Response({"message": "service_name обязателен"}, status=400)
			item.service_name = value

		if "manager_name" in request.data:
			item.manager_name = str(request.data.get("manager_name") or "").strip() or None

		if "starts_at" in request.data:
			starts_at_raw = request.data.get("starts_at")
			try:
				starts_at = to_aware_datetime(parse_datetime(str(starts_at_raw))) if starts_at_raw else None
			except ValueError:
				starts_at = None
			if starts_at is None:
				return Response({"message": "starts_at должен быть в ISO формате"}, status=400)
			if to_aware_datetime(starts_at) < timezone.now():
				return Response({"message": "Нельзя перенести запись на прошедшее время"}, status=400)
			item.starts_at = starts_at

		if "client_name" in request.data:
			value = str(request.data.get("client_name") or "").strip()
			if not value:
				return Response({"message": "client_name обязателен"}, status=400)
			item.client_name = value

		if "client_phone" in request.data:
			value = str(request.data.get("client_phone") or "").strip()
			if not value:
				return Response({"message": "client_phone обязателен"}, status=400)
			if not PHONE_RU_RE.fullmatch(normalize_ru_phone(value)):
				return Response({"message": "Телефон должен быть в формате +7XXXXXXXXXX"}, status=400)
			item.client_phone = normalize_ru_phone(value)

		if "status" in request.data:
			item.status = str(request.data.get("status") or "booked").strip() or "booked"
			if item.status not in BOOKING_STATUSES:
				return Response({"message": "Некорректный статус записи"}, status=400)

		pricing_requires_refresh = any(
			field in request.data for field in ("service_name", "service_ids", "manager_name", "starts_at", "client_phone")
		)
		pricing_service_ids = (
			parsed_service_ids
			if parsed_service_ids is not None
			else ([] if "service_name" in request.data else service_ids_from_pricing_details(item.pricing_details))
		)
		pricing_services = services_for_booking_pricing(tenant, partner_profile, item.service_name, pricing_service_ids)
		if not item.booking_pass_id and any(service.is_pass for service in pricing_services) and (
			item.service_name != original_service_name or
			(parsed_service_ids is not None and set(parsed_service_ids) != set(original_service_ids))
		):
			return Response({"message": "Для абонемента создайте запись с датами всех посещений"}, status=400)
		if pricing_requires_refresh or ("status" in request.data and item.status not in CLOSED_BOOKING_STATUSES):
			message = slot_error(pricing_services, item.starts_at) if "starts_at" in request.data else None
			if message:
				return Response({"message": message}, status=400)
			group_error = group_booking_error(pricing_services)
			if group_error:
				return Response({"message": group_error}, status=400)
		duration_minutes = booking_duration_for_services(
			pricing_services,
			item.service_name,
			build_service_duration_map(tenant, partner_profile=partner_profile),
		)
		if item.booking_pass_id:
			duration_minutes = booking_snapshot_duration(item, build_service_duration_map(tenant, partner_profile))

		# Проверяем график только когда меняется время, услуга или специалист.
		if (pricing_requires_refresh or ("status" in request.data and item.status not in CLOSED_BOOKING_STATUSES)) and item.manager_name:
			specialist = Specialist.objects.filter(tenant_slug=tenant, partner_profile=partner_profile, full_name__iexact=item.manager_name, is_active=True).first()
			if not specialist:
				return Response({"message": "Специалист не найден"}, status=400)
			if pricing_service_ids:
				assigned_service_ids = set(
					SpecialistService.objects.filter(specialist=specialist).values_list("service_id", flat=True)
				)
				if not set(pricing_service_ids).issubset(assigned_service_ids):
					return Response({"message": "Выбранный специалист не оказывает эту услугу"}, status=400)
			schedule_error = booking_schedule_error(specialist, item.starts_at, duration_minutes)
			if schedule_error:
				return Response({"message": schedule_error}, status=409)
			if has_booking_overlap(
				tenant,
				item.manager_name,
				item.starts_at,
				duration_minutes,
				partner_profile=partner_profile,
				exclude_booking_id=item.id,
				service=group_service_for_booking(pricing_services),
				specialist_id=specialist.id,
			):
				return Response({"message": "У специалиста уже есть запись на это время"}, status=409)

		if has_client_booking_overlap(
			tenant,
			item.client_phone,
			item.starts_at,
			duration_minutes,
			partner_profile=partner_profile,
			exclude_booking_id=item.id,
		):
			return Response({"message": "Этот клиент уже записан на пересекающееся время"}, status=409)

		if pricing_requires_refresh and item.booking_pass_id:
			specialist = Specialist.objects.filter(tenant_slug=tenant, partner_profile=partner_profile, full_name__iexact=item.manager_name).first()
			detail = dict(item.pricing_details[0])
			window = discount_window_for_service(specialist, item.starts_at, 0, duration_minutes)
			eligible = item.booking_source == Booking.Source.MOBILE and bool(window) and item.client_phone in active_subscription_phones([item.client_phone], item.starts_at)
			percent = pricing_services[0].discount_percent if eligible else 0
			discount = (item.base_price * Decimal(percent) / 100).quantize(MONEY_QUANTUM, rounding=ROUND_HALF_UP)
			item.discount_amount = discount
			item.final_price = item.base_price - discount
			detail.update(specialist_id=specialist.id if specialist else None, discount_percent=percent, discount_amount=str(discount), final_price=str(item.final_price), discount_window=window)
			item.pricing_details = [detail]
		if pricing_requires_refresh and not item.booking_pass_id:
			specialist = None
			if item.manager_name:
				specialist = Specialist.objects.filter(
					tenant_slug=tenant,
					partner_profile=partner_profile,
					full_name__iexact=item.manager_name,
					is_active=True,
				).first()
			pricing = calculate_booking_pricing(
				pricing_services, specialist, item.starts_at, client_phone=item.client_phone,
				allow_discount=item.booking_source == Booking.Source.MOBILE,
			)
			item.base_price = pricing["base_price"]
			item.discount_amount = pricing["discount_amount"]
			item.final_price = pricing["final_price"]
			item.pricing_details = pricing["pricing_details"]
		if item.original_session_id and pricing_requires_refresh:
			target = GroupSession.objects.filter(
				group__partner_profile=partner_profile, group__tenant_slug=tenant,
				group__service_id=item.original_session.group.service_id,
				group__specialist__full_name__iexact=item.manager_name,
				starts_at=item.starts_at, status="scheduled",
			).first()
			item.group_session = target
			item.is_individual_override = target is None
		item.save()
		return Response(serialize_booking(item))

	@transaction.atomic
	def delete(self, request, booking_id: int):
		partner_profile, error_response = get_partner_profile(request)
		if error_response is not None:
			return error_response
		PartnerProfile.objects.select_for_update().get(id=partner_profile.id)

		item = Booking.objects.filter(id=booking_id, tenant_slug=tenant_from_request(request), partner_profile=partner_profile).first()
		if not item:
			return Response({"message": "Запись не найдена"}, status=404)

		if item.table_id:
			from .restaurant import restaurant_action
			message = restaurant_action(item, "cancel", {})
			if message:
				return Response({"message": message}, status=409)
		else:
			if item.status in CLOSED_BOOKING_STATUSES and item.status not in {"cancelled", "canceled"}:
				return Response({"message": "Закрытая запись сохранена в истории и не может быть отменена"}, status=409)
			item.status = "cancelled"
			item.save(update_fields=["status"])
		return Response({"ok": True})


class ServiceImageUploadView(APIView):
	def post(self, request):
		partner_profile, error_response = get_partner_profile(request)
		if error_response is not None:
			return error_response

		tenant = tenant_from_request(request)
		image_base64 = request.data.get("image_base64")
		image_url, image_error = save_service_image_from_base64(image_base64, tenant, partner_profile.id)
		if image_error:
			return Response({"message": image_error}, status=400)

		return Response({"image_url": image_url}, status=201)


class ServiceImageView(APIView):
	def get(self, request, file_name: str):
		if not re.match(r"^[a-zA-Z0-9._-]+$", file_name or ""):
			return Response({"message": "Некорректное имя файла"}, status=400)

		file_path = Path(settings.MEDIA_ROOT) / "service_images" / file_name
		if not file_path.exists() or not file_path.is_file():
			return Response({"message": "Изображение не найдено"}, status=404)

		ext = file_path.suffix.lower()
		content_type = "application/octet-stream"
		if ext == ".png":
			content_type = "image/png"
		elif ext in {".jpg", ".jpeg"}:
			content_type = "image/jpeg"
		elif ext == ".webp":
			content_type = "image/webp"
		elif ext == ".gif":
			content_type = "image/gif"

		response = FileResponse(open(file_path, "rb"), content_type=content_type)
		response["Cache-Control"] = "public, max-age=31536000, immutable"
		return response


class ProfileImageView(APIView):
	def get(self, request, file_name: str):
		if not re.match(r"^[a-zA-Z0-9._-]+$", file_name or ""):
			return Response({"message": "Некорректное имя файла"}, status=400)

		file_path = Path(settings.MEDIA_ROOT) / "profile_images" / file_name
		if not file_path.exists() or not file_path.is_file():
			return Response({"message": "Изображение не найдено"}, status=404)

		response = FileResponse(open(file_path, "rb"), content_type="image/webp")
		response["Cache-Control"] = "public, max-age=31536000, immutable"
		return response


class PartnerReviewListView(APIView):
	def get(self, request):
		partner_profile, error_response = get_partner_profile(request)
		if error_response is not None:
			return error_response

		from django.db.models import Avg, Count
		from mobile_api.models import BookingReview

		tenant = tenant_from_request(request)
		published = BookingReview.objects.filter(
			booking__partner_profile=partner_profile,
			booking__tenant_slug=tenant,
			state="published",
		).select_related("booking", "customer", "customer__user")

		totals = published.aggregate(rating=Avg("rating"), total=Count("id"))
		distribution = {str(star): 0 for star in range(5, 0, -1)}
		for row in published.values("rating").annotate(count=Count("id")):
			key = str(row["rating"])
			if key in distribution:
				distribution[key] = row["count"]

		rating_filter = (request.query_params.get("rating") or "").strip()
		items = published
		if rating_filter:
			if rating_filter not in {"1", "2", "3", "4", "5"}:
				return Response({"message": "Оценка должна быть от 1 до 5"}, status=400)
			items = items.filter(rating=int(rating_filter))

		reviews = []
		for review in items.order_by("-created_at", "-id"):
			booking = review.booking
			author_name = ""
			if review.customer_id and review.customer:
				author_name = review.customer.user.get_full_name() or review.customer.user.first_name or ""
			reviews.append({
				"id": review.id,
				"booking_id": review.booking_id,
				"rating": review.rating,
				"comment": review.comment or "",
				"language": review.language,
				"created_at": review.created_at.isoformat(),
				"service_name": booking.service_name,
				"specialist_name": booking.manager_name or "",
				"visit_starts_at": booking.starts_at.isoformat() if booking.starts_at else None,
				"author_name": author_name or booking.client_name or "Клиент",
			})

		average_rating = round(float(totals["rating"]), 2) if totals["rating"] is not None else None
		return Response({
			"summary": {
				"rating": average_rating,
				"total": totals["total"] or 0,
				"distribution": distribution,
			},
			"reviews": reviews,
		})


# Create your views here.
