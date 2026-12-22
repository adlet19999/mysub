import csv
import io
from collections import defaultdict
from datetime import date, datetime, time, timedelta
from decimal import Decimal

from django.http import HttpResponse
from django.utils import timezone
from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from rest_framework.response import Response
from rest_framework.views import APIView

from .models import Booking, PartnerAnalyticsConfig
from .views import get_partner_profile, request_actor_role, tenant_from_request, to_aware_datetime

COMPLETED_STATUSES = {"completed", "done", "завершен", "завершена"}
CANCELLED_STATUSES = {"cancelled", "canceled", "отменен", "отменена"}
NO_SHOW_STATUSES = {"no_show", "no-show", "missed", "неявка"}

WEEKDAY_LABELS = [
    ("mon", "Пн"),
    ("tue", "Вт"),
    ("wed", "Ср"),
    ("thu", "Чт"),
    ("fri", "Пт"),
    ("sat", "Сб"),
    ("sun", "Вс"),
]

STATUS_META = [
    ("completed", "Завершена"),
    ("booked", "Запланирована"),
    ("cancelled", "Отменена"),
    ("no_show", "Неявка"),
]

SOURCE_META = [
    ("mobile", "Мобильное приложение"),
    ("manual", "Вручную в кабинете"),
    ("unknown", "Не указан"),
]

MONTH_SHORT = ["янв", "фев", "мар", "апр", "май", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"]
FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")


def _safe_cell(value):
    if isinstance(value, str) and value.startswith(FORMULA_PREFIXES):
        return f"'{value}"
    return value


def _normalize_status(raw_status: str) -> str:
    value = (raw_status or "").strip().lower()
    if value in COMPLETED_STATUSES:
        return "completed"
    if value in CANCELLED_STATUSES:
        return "cancelled"
    if value in NO_SHOW_STATUSES:
        return "no_show"
    return "booked"


def _booking_revenue(booking: Booking) -> Decimal:
    if _normalize_status(booking.status) != "completed":
        return Decimal("0")
    if booking.table_id is not None and booking.paid_amount is not None:
        return Decimal(booking.paid_amount)
    return Decimal(booking.final_price or 0)


def _parse_analytics_params(request):
    today = timezone.localdate()
    default_from = today - timedelta(days=29)
    raw_from = (request.query_params.get("date_from") or "").strip()
    raw_to = (request.query_params.get("date_to") or "").strip()
    try:
        date_from = date.fromisoformat(raw_from) if raw_from else default_from
        date_to = date.fromisoformat(raw_to) if raw_to else today
    except ValueError:
        return None, Response({"message": "Даты должны быть в формате YYYY-MM-DD"}, status=400)
    if date_from > date_to:
        return None, Response({"message": "Дата начала не может быть позже даты окончания"}, status=400)
    if (date_to - date_from).days > 366:
        return None, Response({"message": "Максимальный период отчёта — 366 дней"}, status=400)

    group_by = (request.query_params.get("group_by") or "day").strip().lower()
    if group_by not in {"day", "week", "month"}:
        return None, Response({"message": "group_by должен быть day, week или month"}, status=400)

    status_filter = (request.query_params.get("status") or "all").strip().lower()
    if status_filter not in {"all", "completed", "booked", "cancelled", "no_show"}:
        return None, Response({"message": "Неизвестный фильтр status"}, status=400)

    source_filter = (request.query_params.get("source") or "all").strip().lower()
    if source_filter not in {"all", "mobile", "manual", "unknown"}:
        return None, Response({"message": "Неизвестный фильтр source"}, status=400)

    return {
        "date_from": date_from,
        "date_to": date_to,
        "group_by": group_by,
        "status": status_filter,
        "source": source_filter,
        "specialist": (request.query_params.get("specialist") or "").strip(),
        "service": (request.query_params.get("service") or "").strip(),
    }, None


def _period_key_and_label(local_date: date, group_by: str):
    if group_by == "month":
        return f"{local_date.year:04d}-{local_date.month:02d}", f"{MONTH_SHORT[local_date.month - 1]} {local_date.year}"
    if group_by == "week":
        monday = local_date - timedelta(days=local_date.weekday())
        sunday = monday + timedelta(days=6)
        return monday.isoformat(), f"{monday.day:02d}.{monday.month:02d}–{sunday.day:02d}.{sunday.month:02d}"
    return local_date.isoformat(), f"{local_date.day:02d} {MONTH_SHORT[local_date.month - 1]}"


def _iter_periods(date_from: date, date_to: date, group_by: str):
    seen = []
    seen_keys = set()
    cursor = date_from
    while cursor <= date_to:
        key, label = _period_key_and_label(cursor, group_by)
        if key not in seen_keys:
            seen_keys.add(key)
            seen.append((key, label))
        cursor += timedelta(days=1)
    return seen


def _build_analytics(partner_profile, tenant: str, params: dict):
    tz = timezone.get_current_timezone()
    start_dt = timezone.make_aware(datetime.combine(params["date_from"], time.min), tz)
    end_dt = timezone.make_aware(datetime.combine(params["date_to"] + timedelta(days=1), time.min), tz)

    base_qs = (
        Booking.objects.filter(
            tenant_slug=tenant,
            partner_profile=partner_profile,
            starts_at__gte=start_dt,
            starts_at__lt=end_dt,
        )
        .select_related("table")
        .order_by("starts_at", "id")
    )

    all_bookings = list(base_qs)
    available_specialists = sorted({(b.manager_name or "").strip() for b in all_bookings if (b.manager_name or "").strip()})
    available_services = sorted({(b.service_name or "").strip() for b in all_bookings if (b.service_name or "").strip()})

    filtered = []
    for booking in all_bookings:
        norm_status = _normalize_status(booking.status)
        if params["status"] != "all" and norm_status != params["status"]:
            continue
        source = (booking.booking_source or "unknown").strip().lower()
        if params["source"] != "all" and source != params["source"]:
            continue
        if params["specialist"] and (booking.manager_name or "").strip().lower() != params["specialist"].lower():
            continue
        if params["service"] and (booking.service_name or "").strip().lower() != params["service"].lower():
            continue
        filtered.append(booking)

    timeline_map = {
        key: {"period": key, "label": label, "revenue": Decimal("0"), "bookings": 0, "completed": 0, "cancelled": 0}
        for key, label in _iter_periods(params["date_from"], params["date_to"], params["group_by"])
    }
    service_map = defaultdict(lambda: {"bookings": 0, "completed": 0, "revenue": Decimal("0")})
    specialist_map = defaultdict(lambda: {"bookings": 0, "completed": 0, "revenue": Decimal("0")})
    status_counts = defaultdict(int)
    source_counts = defaultdict(int)
    weekday_map = {key: {"key": key, "label": label, "bookings": 0, "revenue": Decimal("0")} for key, label in WEEKDAY_LABELS}
    hour_counts = {hour: 0 for hour in range(24)}

    total_revenue = Decimal("0")
    completed_count = 0
    cancelled_count = 0
    no_show_count = 0
    unique_phones = set()

    for booking in filtered:
        local_dt = timezone.localtime(to_aware_datetime(booking.starts_at), tz)
        norm_status = _normalize_status(booking.status)
        source = (booking.booking_source or "unknown").strip().lower()
        if source not in {"mobile", "manual", "unknown"}:
            source = "unknown"
        revenue = _booking_revenue(booking)

        total_revenue += revenue
        status_counts[norm_status] += 1
        source_counts[source] += 1
        if booking.client_phone:
            unique_phones.add(booking.client_phone.strip())

        if norm_status == "completed":
            completed_count += 1
        elif norm_status == "cancelled":
            cancelled_count += 1
        elif norm_status == "no_show":
            no_show_count += 1

        period_key, _ = _period_key_and_label(local_dt.date(), params["group_by"])
        if period_key in timeline_map:
            bucket = timeline_map[period_key]
            bucket["bookings"] += 1
            bucket["revenue"] += revenue
            if norm_status == "completed":
                bucket["completed"] += 1
            elif norm_status == "cancelled":
                bucket["cancelled"] += 1

        service_name = (booking.service_name or "Без услуги").strip()
        service_map[service_name]["bookings"] += 1
        service_map[service_name]["revenue"] += revenue
        if norm_status == "completed":
            service_map[service_name]["completed"] += 1

        specialist_name = (booking.manager_name or "Не назначен").strip()
        specialist_map[specialist_name]["bookings"] += 1
        specialist_map[specialist_name]["revenue"] += revenue
        if norm_status == "completed":
            specialist_map[specialist_name]["completed"] += 1

        weekday_key = WEEKDAY_LABELS[local_dt.weekday()][0]
        weekday_map[weekday_key]["bookings"] += 1
        weekday_map[weekday_key]["revenue"] += revenue
        hour_counts[local_dt.hour] += 1

    total_bookings = len(filtered)
    average_check = (total_revenue / completed_count) if completed_count else Decimal("0")
    completion_rate = round((completed_count / total_bookings) * 100, 1) if total_bookings else 0.0

    by_service = sorted(
        [
            {"name": name, "bookings": data["bookings"], "completed": data["completed"], "revenue": float(data["revenue"])}
            for name, data in service_map.items()
        ],
        key=lambda item: (-item["revenue"], -item["bookings"], item["name"]),
    )
    by_specialist = sorted(
        [
            {"name": name, "bookings": data["bookings"], "completed": data["completed"], "revenue": float(data["revenue"])}
            for name, data in specialist_map.items()
        ],
        key=lambda item: (-item["revenue"], -item["bookings"], item["name"]),
    )

    active_hours = [hour for hour, count in hour_counts.items() if count > 0]
    min_hour = min(active_hours) if active_hours else 9
    max_hour = max(active_hours) if active_hours else 20
    by_hour = [
        {"hour": f"{hour:02d}:00", "bookings": hour_counts[hour]}
        for hour in range(min(min_hour, 9), max(max_hour, 20) + 1)
    ]

    payload = {
        "period": {
            "date_from": params["date_from"].isoformat(),
            "date_to": params["date_to"].isoformat(),
            "group_by": params["group_by"],
        },
        "summary": {
            "total_bookings": total_bookings,
            "completed_bookings": completed_count,
            "cancelled_bookings": cancelled_count,
            "no_show_bookings": no_show_count,
            "revenue": float(total_revenue),
            "average_check": float(round(average_check, 2)),
            "unique_clients": len(unique_phones),
            "mobile_bookings": source_counts["mobile"],
            "manual_bookings": source_counts["manual"],
            "completion_rate": completion_rate,
        },
        "timeline": [
            {
                "period": item["period"],
                "label": item["label"],
                "revenue": float(item["revenue"]),
                "bookings": item["bookings"],
                "completed": item["completed"],
                "cancelled": item["cancelled"],
            }
            for item in timeline_map.values()
        ],
        "by_service": by_service,
        "by_specialist": by_specialist,
        "by_status": [{"key": key, "label": label, "count": status_counts[key]} for key, label in STATUS_META],
        "by_source": [{"key": key, "label": label, "count": source_counts[key]} for key, label in SOURCE_META if source_counts[key] > 0 or key in {"mobile", "manual"}],
        "by_weekday": [
            {"key": item["key"], "label": item["label"], "bookings": item["bookings"], "revenue": float(item["revenue"])}
            for item in weekday_map.values()
        ],
        "by_hour": by_hour,
        "filters": {
            "specialists": available_specialists,
            "services": available_services,
        },
    }
    return payload, filtered


def _style_sheet(sheet, headers, currency_cols=()):
    header_fill = PatternFill(start_color="0F382B", end_color="0F382B", fill_type="solid")
    header_font = Font(bold=True, color="FFFFFF")
    for col_idx, _ in enumerate(headers, start=1):
        cell = sheet.cell(row=1, column=col_idx)
        cell.fill = header_fill
        cell.font = header_font
        cell.alignment = Alignment(horizontal="left", vertical="center")
    sheet.freeze_panes = "A2"

    for col_idx in currency_cols:
        for row_idx in range(2, sheet.max_row + 1):
            sheet.cell(row=row_idx, column=col_idx).number_format = '#,##0" ₸"'

    for col_idx in range(1, len(headers) + 1):
        max_len = max(
            (len(str(sheet.cell(row=row_idx, column=col_idx).value or "")) for row_idx in range(1, sheet.max_row + 1)),
            default=10,
        )
        sheet.column_dimensions[get_column_letter(col_idx)].width = min(max(max_len + 4, 12), 42)


def _render_xlsx(partner_profile, data: dict, bookings: list[Booking]) -> bytes:
    wb = Workbook()
    tz = timezone.get_current_timezone()
    status_labels = dict(STATUS_META)
    source_labels = dict(SOURCE_META)

    summary_sheet = wb.active
    summary_sheet.title = "Сводка"
    summary_headers = ["Показатель", "Значение"]
    summary_sheet.append(summary_headers)
    summary = data["summary"]
    summary_rows = [
        ("Компания", _safe_cell(partner_profile.company_name or partner_profile.user.username)),
        ("Период", f"{data['period']['date_from']} — {data['period']['date_to']}"),
        ("Выручка (завершённые)", summary["revenue"]),
        ("Всего записей", summary["total_bookings"]),
        ("Завершённые записи", summary["completed_bookings"]),
        ("Отменённые записи", summary["cancelled_bookings"]),
        ("Неявки", summary["no_show_bookings"]),
        ("Процент выполнения, %", summary["completion_rate"]),
        ("Средний чек", summary["average_check"]),
        ("Уникальные клиенты", summary["unique_clients"]),
        ("Из мобильного приложения", summary["mobile_bookings"]),
        ("Вручную в кабинете", summary["manual_bookings"]),
    ]
    for row in summary_rows:
        summary_sheet.append(list(row))
    _style_sheet(summary_sheet, summary_headers)
    summary_sheet.cell(row=4, column=2).number_format = '#,##0" ₸"'
    summary_sheet.cell(row=10, column=2).number_format = '#,##0" ₸"'

    timeline_sheet = wb.create_sheet("Динамика")
    timeline_headers = ["Период", "Записей", "Завершено", "Отменено", "Выручка"]
    timeline_sheet.append(timeline_headers)
    for item in data["timeline"]:
        timeline_sheet.append([item["label"], item["bookings"], item["completed"], item["cancelled"], item["revenue"]])
    _style_sheet(timeline_sheet, timeline_headers, currency_cols=(5,))

    service_sheet = wb.create_sheet("По услугам")
    service_headers = ["Услуга", "Записей", "Завершено", "Выручка"]
    service_sheet.append(service_headers)
    for item in data["by_service"]:
        service_sheet.append([_safe_cell(item["name"]), item["bookings"], item["completed"], item["revenue"]])
    _style_sheet(service_sheet, service_headers, currency_cols=(4,))

    specialist_sheet = wb.create_sheet("По специалистам")
    specialist_headers = ["Специалист", "Записей", "Завершено", "Выручка"]
    specialist_sheet.append(specialist_headers)
    for item in data["by_specialist"]:
        specialist_sheet.append([_safe_cell(item["name"]), item["bookings"], item["completed"], item["revenue"]])
    _style_sheet(specialist_sheet, specialist_headers, currency_cols=(4,))

    bookings_sheet = wb.create_sheet("Записи")
    booking_headers = ["ID", "Дата и время", "Клиент", "Телефон", "Услуга", "Специалист", "Статус", "Источник", "Сумма"]
    bookings_sheet.append(booking_headers)
    for booking in bookings:
        local_dt = timezone.localtime(to_aware_datetime(booking.starts_at), tz)
        norm_status = _normalize_status(booking.status)
        source = (booking.booking_source or "unknown").strip().lower()
        bookings_sheet.append([
            booking.id,
            local_dt.strftime("%Y-%m-%d %H:%M"),
            _safe_cell(booking.client_name or ""),
            _safe_cell(booking.client_phone or ""),
            _safe_cell(booking.service_name or ""),
            _safe_cell(booking.manager_name or ""),
            status_labels.get(norm_status, norm_status),
            source_labels.get(source, source),
            float(_booking_revenue(booking)),
        ])
    _style_sheet(bookings_sheet, booking_headers, currency_cols=(9,))

    output = io.BytesIO()
    wb.save(output)
    return output.getvalue()


def _render_csv(bookings: list[Booking]) -> bytes:
    tz = timezone.get_current_timezone()
    status_labels = dict(STATUS_META)
    source_labels = dict(SOURCE_META)
    buffer = io.StringIO()
    writer = csv.writer(buffer, delimiter=";")
    writer.writerow(["ID", "Дата и время", "Клиент", "Телефон", "Услуга", "Специалист", "Статус", "Источник", "Сумма"])
    for booking in bookings:
        local_dt = timezone.localtime(to_aware_datetime(booking.starts_at), tz)
        norm_status = _normalize_status(booking.status)
        source = (booking.booking_source or "unknown").strip().lower()
        writer.writerow([
            booking.id,
            local_dt.strftime("%Y-%m-%d %H:%M"),
            _safe_cell(booking.client_name or ""),
            _safe_cell(booking.client_phone or ""),
            _safe_cell(booking.service_name or ""),
            _safe_cell(booking.manager_name or ""),
            status_labels.get(norm_status, norm_status),
            source_labels.get(source, source),
            str(_booking_revenue(booking)),
        ])
    return buffer.getvalue().encode("utf-8-sig")


class PartnerAnalyticsView(APIView):
    def get(self, request):
        if request_actor_role(request) == "manager":
            return Response({"message": "Доступ к аналитике разрешён только партнёру"}, status=403)
        partner_profile, error_response = get_partner_profile(request)
        if error_response is not None:
            return error_response
        params, param_error = _parse_analytics_params(request)
        if param_error is not None:
            return param_error
        payload, _ = _build_analytics(partner_profile, tenant_from_request(request), params)
        config = PartnerAnalyticsConfig.objects.filter(partner_profile=partner_profile).first()
        payload["widgets"] = config.widgets if config and isinstance(config.widgets, list) else []
        return Response(payload)


def _validate_widgets(raw_widgets):
    if not isinstance(raw_widgets, list):
        return None, "widgets должен быть массивом"
    if len(raw_widgets) > 30:
        return None, "Максимум 30 виджетов на дашборде"
    valid_datasets = {"timeline", "by_service", "by_specialist", "by_status", "by_weekday", "by_hour", "by_source"}
    valid_metrics = {"revenue", "bookings", "completed", "cancelled"}
    valid_chart_types = {"bar", "line", "area", "pie", "horizontal"}
    valid_kpis = {
        "revenue", "total_bookings", "completed_bookings", "cancelled_bookings",
        "no_show_bookings", "average_check", "unique_clients", "mobile_bookings", "completion_rate",
    }
    cleaned = []
    for item in raw_widgets:
        if not isinstance(item, dict):
            return None, "Каждый виджет должен быть объектом"
        widget_id = str(item.get("id") or "").strip()[:64]
        kind = str(item.get("kind") or "").strip()
        title = str(item.get("title") or "").strip()[:120]
        if not widget_id or not title or kind not in {"chart", "kpi"}:
            return None, "Некорректные параметры виджета"
        if kind == "kpi":
            kpi_metric = str(item.get("kpiMetric") or "").strip()
            if kpi_metric not in valid_kpis:
                return None, "Неизвестный показатель KPI"
            cleaned.append({
                "id": widget_id,
                "kind": "kpi",
                "title": title,
                "kpiMetric": kpi_metric,
                "accent": bool(item.get("accent", False)),
            })
        else:
            dataset = str(item.get("dataset") or "").strip()
            metric = str(item.get("metric") or "").strip()
            chart_type = str(item.get("chartType") or "").strip()
            if dataset not in valid_datasets or metric not in valid_metrics or chart_type not in valid_chart_types:
                return None, "Некорректные настройки графика"
            cleaned.append({
                "id": widget_id,
                "kind": "chart",
                "title": title,
                "dataset": dataset,
                "metric": metric,
                "chartType": chart_type,
                "wide": bool(item.get("wide", False)),
            })
    return cleaned, None


class PartnerAnalyticsLayoutView(APIView):
    def get(self, request):
        if request_actor_role(request) == "manager":
            return Response({"message": "Доступ к аналитике разрешён только партнёру"}, status=403)
        partner_profile, error_response = get_partner_profile(request)
        if error_response is not None:
            return error_response
        config = PartnerAnalyticsConfig.objects.filter(partner_profile=partner_profile).first()
        return Response({"widgets": config.widgets if config and isinstance(config.widgets, list) else []})

    def put(self, request):
        if request_actor_role(request) == "manager":
            return Response({"message": "Настройка аналитики разрешена только партнёру"}, status=403)
        partner_profile, error_response = get_partner_profile(request)
        if error_response is not None:
            return error_response
        cleaned, error = _validate_widgets(request.data.get("widgets"))
        if error:
            return Response({"message": error}, status=400)
        config, _ = PartnerAnalyticsConfig.objects.update_or_create(
            partner_profile=partner_profile,
            defaults={"widgets": cleaned},
        )
        return Response({"widgets": config.widgets})


class PartnerAnalyticsExportView(APIView):
    def get(self, request):
        if request_actor_role(request) == "manager":
            return Response({"message": "Выгрузка отчётов разрешена только партнёру"}, status=403)
        partner_profile, error_response = get_partner_profile(request)
        if error_response is not None:
            return error_response
        params, param_error = _parse_analytics_params(request)
        if param_error is not None:
            return param_error

        export_format = (request.query_params.get("file_format") or "xlsx").strip().lower()
        if export_format not in {"xlsx", "csv"}:
            return Response({"message": "Поддерживаются форматы xlsx и csv"}, status=400)

        payload, bookings = _build_analytics(partner_profile, tenant_from_request(request), params)
        filename_base = f"mysub-analytics-{params['date_from'].isoformat()}_{params['date_to'].isoformat()}"

        if export_format == "csv":
            response = HttpResponse(_render_csv(bookings), content_type="text/csv; charset=utf-8")
            response["Content-Disposition"] = f'attachment; filename="{filename_base}.csv"'
            return response

        content = _render_xlsx(partner_profile, payload, bookings)
        response = HttpResponse(
            content,
            content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )
        response["Content-Disposition"] = f'attachment; filename="{filename_base}.xlsx"'
        return response
