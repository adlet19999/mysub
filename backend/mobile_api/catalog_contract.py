from datetime import timedelta

from django.db.models import Avg, Count
from django.utils import timezone

from common_api.models import PartnerProfile
from partner_api.views import working_schedule_error
from .booking_contract import booking_end, status_group
from .models import BookingReview


def category_code(name):
    value = (name or "").casefold()
    mappings = [
        ("restaurant", ("кафе", "ресторан")), ("beauty", ("красот", "салон")),
        ("medical", ("медицин",)), ("carwash", ("автомой",)),
        ("photo_studio", ("фотостуд", "фото студ")),
        ("recreation", ("курорт", "базы отдыха", "отели", "гостиниц", "туризм")),
        ("courses", ("кружк", "курс", "образован")),
        ("entertainment", ("развлечени", "досуг")),
        ("cleaning", ("клининг", "уборка")),
    ]
    return next((code for code, terms in mappings if any(term in value for term in terms)), None)


def filter_category(items, value, *, services=False):
    # Codes route Home to venues; preserve the legacy exact service-name filter.
    names = PartnerProfile.objects.order_by().values_list("business_category", flat=True).distinct()
    matches = [name for name in names if category_code(name) == value.casefold()]
    if matches:
        field = "partner_profile__business_category" if services else "business_category"
        return items.filter(**{f"{field}__in": matches})
    field = "category__name" if services else "business_category"
    return items.filter(**{f"{field}__iexact": value})


def partner_rating(partner):
    data = BookingReview.objects.filter(booking__partner_profile=partner, booking__tenant_slug="public", state="published").aggregate(
        rating=Avg("rating"), rating_count=Count("id"),
    )
    return data


def booking_category(service):
    return category_code(service.category.name) or category_code(service.partner_profile.business_category)


def resource_kind(service):
    return {"photo_studio": "hall", "recreation": "unit"}.get(booking_category(service))


def resource_error(resource, start, duration, exclude_booking_id=None):
    message = working_schedule_error(resource.working_schedule, start, duration)
    if message:
        return message.replace("специалиста", "ресурса")
    end = start + timedelta(minutes=duration)
    records = resource.booking_records.select_related("booking").exclude(booking_id=exclude_booking_id)
    for record in records:
        booking = record.booking
        if status_group(booking) in {"cancelled", "no_show", "completed"}:
            continue
        occupied_end = booking_end(booking)
        if occupied_end is None:
            return "У ресурса есть запись без известной длительности; требуется проверка менеджера"
        if booking.starts_at < end and start < occupied_end:
            return "Ресурс занят"
    return None


def resource_data(resource):
    services = resource.services.filter(is_active=True, tenant_slug="public", partner_profile=resource.partner,
                                        service_type="individual", is_pass=False).select_related("category", "partner_profile")
    return {"id": resource.id, "name": resource.name, "kind": resource.kind, "capacity": resource.capacity,
            "service_ids": [item.pk for item in services.order_by("id") if resource_kind(item) == resource.kind],
            "booking_period": "fixed_duration"}
