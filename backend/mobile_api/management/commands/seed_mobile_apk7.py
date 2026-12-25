import json
from datetime import datetime, time, timedelta

from django.conf import settings
from django.contrib.auth.models import User
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from django.utils import timezone

from common_api.models import BusinessCategory, PartnerProfile
from mobile_api.catalog_contract import category_code
from mobile_api.models import BookingResource, City
from partner_api.models import (
    Booking, BookingGroup, BusinessTable, Category, GroupSession, Service,
    ServiceKind, Specialist, SpecialistService,
)


VENUES = (
    "Кафе и рестораны", "Медицинские услуги", "Кружки и курсы", "Салон красоты",
    "Красота", "Отдых и туризм", "Развлечения", "Клининг", "Автомойка", "Фотостудии",
)
SCHEDULE = [{"day": day, "start_time": "09:00", "end_time": "19:00", "breaks": []}
            for day in ("mon", "tue", "wed", "thu", "fri", "sat", "sun")]


class Command(BaseCommand):
    help = "Добавить тестовый каталог APK 7 в Алматы, только на отдельном dev-стенде."

    def add_arguments(self, parser):
        parser.add_argument("--confirm-development", action="store_true")

    @transaction.atomic
    def handle(self, *args, **options):
        if not (options["confirm_development"] and settings.MOBILE_OTP_MODE == "test"
                and settings.MOBILE_OTP_ALLOW_TEST_MODE):
            raise CommandError("Нужны тестовый режим OTP и --confirm-development.")
        city, _ = City.objects.get_or_create(name="Алматы")
        if not city.is_active:
            raise CommandError("Алматы неактивен; справочник не изменён.")
        day = timezone.localdate() + timedelta(days=2)
        rows = []
        for name in VENUES:
            code = category_code(name)
            business, _ = BusinessCategory.objects.get_or_create(name=name, defaults={"allows_group_services": code == "courses"})
            category, _ = Category.objects.get_or_create(tenant_slug="public", name=name)
            kind, _ = ServiceKind.objects.get_or_create(tenant_slug="public", category=category, name="APK 7")
            if (not code or business.is_archived or not category.is_active or not kind.is_active
                    or (code == "courses" and not business.allows_group_services)):
                raise CommandError(f"Недоступная категория: {name}. Изменения отменены.")
            title = f"[APK 7] {name}"
            user, created = User.objects.get_or_create(username=f"dev-apk7-{business.pk}")
            if created:
                user.set_unusable_password()
                user.save(update_fields=["password"])
                partner = PartnerProfile.objects.create(user=user, phone="", company_name=title, city=city.name,
                                                        business_category=name, working_hours="Ежедневно 09:00–19:00")
                self.create_services(partner, category, kind, code)
            else:
                partner = PartnerProfile.objects.filter(user=user, company_name=title, city=city.name,
                                                        business_category=name, user_type="partner").first()
                if not partner or user.has_usable_password() or not user.is_active:
                    raise CommandError(f"Конфликт тестового аккаунта: {name}. Изменения отменены.")
            if code == "courses":
                self.ensure_course_pass(partner, category, kind)
            for service in partner.services.filter(tenant_slug="public", is_active=True).order_by("id"):
                row = {"category": code, "category_id": business.pk, "partner_id": partner.pk,
                       "service_id": service.pk, "price": str(service.price), "duration_minutes": service.duration_minutes,
                       "specialist_ids": list(partner.specialists.filter(capabilities__service=service).values_list("id", flat=True)),
                       "resource_ids": list(service.mobile_resources.values_list("id", flat=True))}
                if service.is_pass:
                    row.update(visit_count=service.visit_count, pass_price_mode=service.pass_price_mode)
                if service.service_type == "group":
                    group = service.booking_groups.get()
                    row.update(group_id=group.pk, sessions=self.sessions(group, day))
                if code == "restaurant":
                    row["table_id"] = BusinessTable.objects.get(partner_profile=partner).pk
                rows.append(row)
        return json.dumps({"city": city.name, "city_id": city.pk, "date": day.isoformat(), "data": rows}, ensure_ascii=False)

    def ensure_course_pass(self, partner, category, kind):
        offer, created = Service.objects.get_or_create(
            partner_profile=partner, tenant_slug="public", name="Абонемент APK 7",
            defaults={"category": category, "kind": kind, "is_pass": True, "visit_count": 3,
                      "pass_price_mode": "total", "price": 10000, "slot_interval_minutes": 30,
                      "details": {"audience": "any"}},
        )
        if created:
            teacher = Specialist.objects.create(partner_profile=partner, tenant_slug="public",
                                                full_name="Педагог APK 7", working_schedule=SCHEDULE)
            SpecialistService.objects.create(specialist=teacher, service=offer)

    def create_services(self, partner, category, kind, code):
        for index in range(2 if code in {"courses", "medical"} else 1):
            group = code == "courses" and index == 1
            details = {}
            if group:
                details = {"require_occurrence": True, "max_people": 2, "audience": "any"}
            elif code == "courses":
                details = {"audience": "child", "min_age": 4, "max_age": 17}
            service = Service.objects.create(
                partner_profile=partner, tenant_slug="public", category=category, kind=kind,
                name=f"{category.name} №{index + 1}", service_type="group" if group else "individual",
                details=details, price=5000, duration_minutes=120 if code == "restaurant" else 60,
                slot_interval_minutes=30,
            )
            if code == "restaurant":
                BusinessTable.objects.create(partner_profile=partner, tenant_slug="public", name="Стол APK 7", capacity=6)
            elif code in {"photo_studio", "recreation"}:
                resource = BookingResource.objects.create(partner=partner, name="Объект APK 7", capacity=4,
                                                          kind="hall" if code == "photo_studio" else "unit",
                                                          working_schedule=SCHEDULE)
                resource.services.add(service)
            else:
                staff = Specialist.objects.create(partner_profile=partner, tenant_slug="public",
                                                  full_name=f"Специалист APK 7 №{index + 1}", working_schedule=SCHEDULE)
                SpecialistService.objects.create(specialist=staff, service=service)
                if group:
                    BookingGroup.objects.create(partner_profile=partner, tenant_slug="public", service=service,
                                                specialist=staff, name="Группа APK 7", capacity=2,
                                                duration_minutes=service.duration_minutes, price=service.price)

    def sessions(self, group, day):
        rows = []
        for hour in (10, 12, 14, 16):
            start = timezone.make_aware(datetime.combine(day, time(hour)))
            session, created = GroupSession.objects.get_or_create(group=group, starts_at=start,
                                                                  defaults={"base_price": group.price})
            if created and hour == 16:
                for index in range(group.capacity):
                    Booking.objects.create(tenant_slug="public", partner_profile=group.partner_profile,
                                           group_session=session, original_session=session, starts_at=start,
                                           service_name=group.service.name, manager_name=group.specialist.full_name,
                                           client_name=f"Тест APK 7 №{index + 1}", client_phone="",
                                           base_price=group.price, final_price=group.price)
            rows.append({"group_session_id": session.pk, "starts_at": start.isoformat()})
        return rows
