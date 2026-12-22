import io
from datetime import datetime, timedelta
from decimal import Decimal

from django.contrib.auth.models import User
from django.test import TestCase
from django.utils import timezone
from openpyxl import load_workbook
from rest_framework.test import APIClient

from common_api.models import PartnerProfile
from .models import Booking, Manager


class PartnerAnalyticsTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.partner_user = User.objects.create_user(
            username="analytics-owner@example.com",
            email="analytics-owner@example.com",
            password="password123",
        )
        self.partner = PartnerProfile.objects.create(
            user=self.partner_user,
            phone="+77001112233",
            user_type="partner",
            company_name="Analytics Studio",
        )
        self.other_user = User.objects.create_user(
            username="other-owner@example.com",
            email="other-owner@example.com",
            password="password123",
        )
        self.other_partner = PartnerProfile.objects.create(
            user=self.other_user,
            phone="+77001112244",
            user_type="partner",
            company_name="Other Studio",
        )
        self.manager_user = User.objects.create_user(
            username="analytics-manager@example.com",
            email="analytics-manager@example.com",
            password="password123",
        )
        PartnerProfile.objects.create(
            user=self.manager_user,
            phone="+77001112255",
            user_type="manager",
        )
        Manager.objects.create(
            tenant_slug="public",
            partner_profile=self.partner,
            full_name="Analytics Manager",
            phone="+77001112255",
            email="analytics-manager@example.com",
            is_active=True,
        )

        self.owner_headers = {"HTTP_X_PARTNER_EMAIL": "analytics-owner@example.com", "HTTP_X_TENANT": "public"}
        self.manager_headers = {"HTTP_X_PARTNER_EMAIL": "analytics-manager@example.com", "HTTP_X_TENANT": "public"}

        tz = timezone.get_current_timezone()
        today = timezone.localdate()
        self.today = today
        dt1 = timezone.make_aware(datetime(today.year, today.month, today.day, 10, 0), tz)
        dt2 = timezone.make_aware(datetime(today.year, today.month, today.day, 14, 0), tz)

        Booking.objects.create(
            tenant_slug="public",
            partner_profile=self.partner,
            service_name="Стрижка",
            manager_name="Анна",
            starts_at=dt1,
            client_name="=SUM(A1:A2)",
            client_phone="+77009990001",
            status="completed",
            booking_source=Booking.Source.MOBILE,
            final_price=Decimal("8000.00"),
        )
        Booking.objects.create(
            tenant_slug="public",
            partner_profile=self.partner,
            service_name="Окрашивание",
            manager_name="Борис",
            starts_at=dt2,
            client_name="Мария",
            client_phone="+77009990002",
            status="cancelled",
            booking_source=Booking.Source.MANUAL,
            final_price=Decimal("15000.00"),
        )
        Booking.objects.create(
            tenant_slug="public",
            partner_profile=self.other_partner,
            service_name="Чужая услуга",
            manager_name="Чужой мастер",
            starts_at=dt1,
            client_name="Чужой",
            client_phone="+77009990009",
            status="completed",
            final_price=Decimal("99000.00"),
        )

    def test_partner_gets_own_aggregated_analytics_and_filters(self):
        response = self.client.get(
            "/api/v1/partner/analytics/",
            {"date_from": self.today.isoformat(), "date_to": self.today.isoformat(), "group_by": "day"},
            **self.owner_headers,
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["summary"]["total_bookings"], 2)
        self.assertEqual(response.data["summary"]["completed_bookings"], 1)
        self.assertEqual(response.data["summary"]["cancelled_bookings"], 1)
        self.assertEqual(response.data["summary"]["revenue"], 8000.0)
        self.assertEqual(response.data["summary"]["average_check"], 8000.0)
        self.assertEqual(response.data["summary"]["mobile_bookings"], 1)
        self.assertEqual(response.data["summary"]["manual_bookings"], 1)
        self.assertEqual(response.data["filters"]["specialists"], ["Анна", "Борис"])

        filtered = self.client.get(
            "/api/v1/partner/analytics/",
            {"date_from": self.today.isoformat(), "date_to": self.today.isoformat(), "specialist": "Анна"},
            **self.owner_headers,
        )
        self.assertEqual(filtered.status_code, 200)
        self.assertEqual(filtered.data["summary"]["total_bookings"], 1)
        self.assertEqual(filtered.data["summary"]["revenue"], 8000.0)

    def test_manager_cannot_access_analytics_or_export(self):
        analytics = self.client.get("/api/v1/partner/analytics/", **self.manager_headers)
        export = self.client.get("/api/v1/partner/analytics/export/", **self.manager_headers)
        self.assertEqual(analytics.status_code, 403)
        self.assertEqual(export.status_code, 403)

    def test_export_xlsx_and_csv_escape_formulas(self):
        xlsx = self.client.get(
            "/api/v1/partner/analytics/export/",
            {"date_from": self.today.isoformat(), "date_to": self.today.isoformat(), "file_format": "xlsx"},
            **self.owner_headers,
        )
        self.assertEqual(xlsx.status_code, 200)
        self.assertIn("spreadsheetml.sheet", xlsx["Content-Type"])
        workbook = load_workbook(io.BytesIO(xlsx.content))
        self.assertEqual(workbook.sheetnames, ["Сводка", "Динамика", "По услугам", "По специалистам", "Записи"])
        self.assertEqual(workbook["Записи"].cell(row=2, column=3).value, "'=SUM(A1:A2)")
        self.assertEqual(workbook["Записи"].max_row, 3)

        csv_resp = self.client.get(
            "/api/v1/partner/analytics/export/",
            {"date_from": self.today.isoformat(), "date_to": self.today.isoformat(), "file_format": "csv"},
            **self.owner_headers,
        )
        self.assertEqual(csv_resp.status_code, 200)
        self.assertIn("'=SUM(A1:A2)", csv_resp.content.decode("utf-8-sig"))

    def test_rejects_invalid_date_ranges(self):
        inverted = self.client.get(
            "/api/v1/partner/analytics/",
            {"date_from": self.today.isoformat(), "date_to": (self.today - timedelta(days=1)).isoformat()},
            **self.owner_headers,
        )
        too_wide = self.client.get(
            "/api/v1/partner/analytics/",
            {"date_from": (self.today - timedelta(days=400)).isoformat(), "date_to": self.today.isoformat()},
            **self.owner_headers,
        )
        self.assertEqual(inverted.status_code, 400)
        self.assertEqual(too_wide.status_code, 400)

    def test_partner_layout_persists_in_database_and_blocks_manager(self):
        widgets = [
            {"id": "k1", "kind": "kpi", "title": "Выручка", "kpiMetric": "revenue", "accent": True},
            {"id": "c1", "kind": "chart", "title": "По услугам", "dataset": "by_service", "metric": "revenue", "chartType": "pie", "wide": False},
        ]
        saved = self.client.put("/api/v1/partner/analytics/layout/", {"widgets": widgets}, format="json", **self.owner_headers)
        self.assertEqual(saved.status_code, 200)
        self.assertEqual(len(saved.data["widgets"]), 2)

        fetched = self.client.get(
            "/api/v1/partner/analytics/",
            {"date_from": self.today.isoformat(), "date_to": self.today.isoformat()},
            **self.owner_headers,
        )
        self.assertEqual(fetched.status_code, 200)
        self.assertEqual(fetched.data["widgets"], widgets)

        mgr_put = self.client.put("/api/v1/partner/analytics/layout/", {"widgets": []}, format="json", **self.manager_headers)
        self.assertEqual(mgr_put.status_code, 403)
