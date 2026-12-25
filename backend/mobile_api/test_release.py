import hashlib
import uuid
from datetime import date, timedelta
from io import StringIO
from unittest.mock import patch

from django.contrib.auth.models import User
from django.core.management import call_command, CommandError
from django.db import DatabaseError, transaction
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from common_api.models import PartnerProfile, SubscriptionPlan
from partner_api.models import Booking
from partner_api.views import active_subscription_phones
from .checkout import subscription_expiry
from .booking_contract import claim_unowned_bookings, owned_bookings
from .models import (
    CustomerProfile, CustomerSubscription, MobileDeletionReceipt, MobileNotification,
    MobileBookingRecord, MobilePushDelivery, MobilePushDevice, MobileRefreshSession, NotificationPreferences, SubscriptionCheckout,
)
from .push import PushDeliveryError, PushTokenInvalid, deliver_pending
from .views import issue_tokens


class AccountFixture(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.customer = CustomerProfile.objects.create(
            user=User.objects.create_user(username="release-account", first_name="Client"),
            phone="+77000003001",
        )
        self.tokens = issue_tokens(self.customer)
        self.headers = {"HTTP_AUTHORIZATION": f"Bearer {self.tokens['access_token']}"}

    def other_account(self):
        customer = CustomerProfile.objects.create(
            user=User.objects.create_user(username="release-other"), phone="+77000003002",
        )
        tokens = issue_tokens(customer)
        return customer, {"HTTP_AUTHORIZATION": f"Bearer {tokens['access_token']}"}


@override_settings(MOBILE_PUSH_SENDER="test.gateway")
class PushLifecycleTests(AccountFixture):
    def setUp(self):
        super().setUp()
        self.device_id = uuid.uuid4()
        self.url = f"/api/v1/mobile/notifications/devices/{self.device_id}/"

    def register(self, headers=None, token="registration-token"):
        return self.client.put(self.url, {"platform": "android", "token": token},
                               format="json", **(headers or self.headers))

    def notify(self):
        return MobileNotification.objects.create(customer=self.customer, type="booking.changed")

    def deliver(self, result=True, failure=None):
        with patch("mobile_api.push.import_string") as loader:
            sender = loader.return_value
            sender.return_value = result
            sender.side_effect = failure
            counts = deliver_pending(100)
            return counts, sender

    def test_registration_rotation_and_readback_do_not_expose_token(self):
        first = self.register()
        self.assertEqual(first.status_code, 200)
        self.assertNotIn("token", first.data)
        self.assertEqual(self.register(token="replacement-token").status_code, 200)
        self.assertEqual(MobilePushDevice.objects.count(), 1)
        self.assertEqual(MobilePushDevice.objects.get().token_hash,
                         hashlib.sha256(b"replacement-token").hexdigest())
        self.assertEqual(first["Cache-Control"], "no-store")

    @override_settings(MOBILE_PUSH_SENDER="")
    def test_unconfigured_push_is_explicitly_disabled(self):
        self.assertEqual(self.register().status_code, 503)
        self.assertFalse(self.client.get("/api/v1/mobile/config/").data["features"]["push"])
        self.notify()
        self.assertFalse(MobilePushDelivery.objects.exists())
        with self.assertRaisesMessage(CommandError, "not configured"):
            call_command("send_mobile_push", stdout=StringIO())

    def test_invalid_token_and_foreign_session_cannot_unregister(self):
        self.assertEqual(self.register(token="bad token").status_code, 400)
        self.register()
        _, foreign_headers = self.other_account()
        self.assertEqual(self.client.delete(self.url, **foreign_headers).status_code, 204)
        self.assertTrue(MobilePushDevice.objects.get().is_active)
        other_session = issue_tokens(self.customer)
        self.client.delete(self.url, HTTP_AUTHORIZATION=f"Bearer {other_session['access_token']}")
        self.assertTrue(MobilePushDevice.objects.get().is_active)
        self.client.delete(self.url, **self.headers)
        self.assertFalse(MobilePushDevice.objects.get().is_active)

    def test_foreign_installation_cannot_be_overwritten_with_another_token(self):
        self.register()
        _, foreign_headers = self.other_account()
        self.assertEqual(self.register(headers=foreign_headers, token="foreign-token").status_code, 409)
        other_url = f"/api/v1/mobile/notifications/devices/{uuid.uuid4()}/"
        response = self.client.put(other_url, {"platform": "ios", "token": "registration-token"},
                                   format="json", **foreign_headers)
        self.assertEqual(response.status_code, 409)
        self.assertEqual(MobilePushDevice.objects.get().customer_id, self.customer.id)

    def test_account_switch_drops_previous_accounts_queued_push(self):
        self.register()
        self.notify()
        other, headers = self.other_account()
        self.assertEqual(self.register(headers=headers).status_code, 200)
        self.assertEqual(MobilePushDevice.objects.get().customer_id, other.id)
        counts, sender = self.deliver()
        self.assertEqual(counts["skipped"], 1)
        sender.assert_not_called()

    def test_notification_enqueue_and_gateway_acknowledgement_are_repeat_safe(self):
        self.register()
        notification = self.notify()
        notification.save()
        self.assertEqual(MobilePushDelivery.objects.count(), 1)
        counts, sender = self.deliver()
        self.assertEqual(counts["delivered"], 1)
        self.assertEqual(sender.call_args.kwargs["data"], {"type": "inbox.updated"})
        self.assertEqual(sender.call_args.kwargs["delivery_id"], str(MobilePushDelivery.objects.get().id))
        self.assertIsNotNone(MobilePushDelivery.objects.get().sent_at)
        counts, sender = self.deliver()
        sender.assert_not_called()

    def test_notification_and_delivery_roll_back_together(self):
        self.register()
        with self.assertRaisesMessage(ValueError, "rollback"):
            with transaction.atomic():
                self.notify()
                raise ValueError("rollback")
        self.assertFalse(MobileNotification.objects.exists())
        self.assertFalse(MobilePushDelivery.objects.exists())

    def test_refresh_transfers_device_without_losing_queued_push(self):
        self.register()
        self.notify()
        old_session = MobilePushDevice.objects.get().session_id
        response = self.client.post("/api/v1/mobile/auth/refresh/",
                                    {"refresh_token": self.tokens["refresh_token"]}, format="json")
        self.assertEqual(response.status_code, 200)
        self.assertNotEqual(MobilePushDevice.objects.get().session_id, old_session)
        self.assertEqual(self.deliver()[0]["delivered"], 1)

    def test_logout_disables_registration_and_pending_delivery(self):
        self.register()
        self.notify()
        self.assertEqual(self.client.post("/api/v1/mobile/auth/logout/", {}, format="json",
                                          **self.headers).status_code, 204)
        self.assertFalse(MobilePushDevice.objects.get().is_active)
        counts, sender = self.deliver()
        self.assertEqual(counts["skipped"], 1)
        sender.assert_not_called()

    def test_logout_all_devices_disables_every_session(self):
        self.register()
        other_tokens = issue_tokens(self.customer)
        self.client.put(f"/api/v1/mobile/notifications/devices/{uuid.uuid4()}/",
                        {"platform": "ios", "token": "second-device"}, format="json",
                        HTTP_AUTHORIZATION=f"Bearer {other_tokens['access_token']}")
        self.client.post("/api/v1/mobile/auth/logout/", {"all_devices": True},
                         format="json", **self.headers)
        self.assertFalse(MobilePushDevice.objects.filter(is_active=True).exists())

    def test_phone_change_disables_other_devices_but_keeps_current_one(self):
        self.register()
        other_tokens = issue_tokens(self.customer)
        self.client.put(f"/api/v1/mobile/notifications/devices/{uuid.uuid4()}/",
                        {"platform": "ios", "token": "second-device"}, format="json",
                        HTTP_AUTHORIZATION=f"Bearer {other_tokens['access_token']}")
        phone = "+77000003003"
        self.assertEqual(self.client.post("/api/v1/mobile/users/me/phone/request/",
                                          {"phone": phone}, format="json", **self.headers).status_code, 200)
        self.assertEqual(self.client.post("/api/v1/mobile/users/me/phone/confirm/",
                                          {"phone": phone, "code": "11111"},
                                          format="json", **self.headers).status_code, 200)
        self.assertEqual(MobilePushDevice.objects.filter(is_active=True).count(), 1)
        self.assertTrue(MobilePushDevice.objects.get(id=self.device_id).is_active)

    def test_preferences_gate_queue_and_are_rechecked_before_send(self):
        self.register()
        preferences = NotificationPreferences.objects.create(customer=self.customer, bookings_enabled=False)
        self.notify()
        self.assertFalse(MobilePushDelivery.objects.exists())
        preferences.bookings_enabled = True
        preferences.save()
        self.notify()
        preferences.delivery_enabled = False
        preferences.save()
        counts, sender = self.deliver()
        self.assertEqual(counts["skipped"], 1)
        sender.assert_not_called()
        self.assertEqual(self.customer.notifications.count(), 2)

    def test_expired_session_is_not_delivered(self):
        self.register()
        self.notify()
        MobileRefreshSession.objects.update(expires_at=timezone.now() - timedelta(seconds=1))
        counts, sender = self.deliver()
        self.assertEqual(counts["skipped"], 1)
        sender.assert_not_called()

    def test_transient_failure_retries_without_logging_token(self):
        self.register()
        self.notify()
        with self.assertLogs("mobile_api.push", level="WARNING") as logs:
            counts, _ = self.deliver(failure=PushDeliveryError("secret must not appear"))
        self.assertEqual(counts["retry"], 1)
        item = MobilePushDelivery.objects.get()
        self.assertEqual(item.attempts, 1)
        self.assertEqual(item.state, "pending")
        self.assertGreater(item.available_at, timezone.now())
        self.assertNotIn("secret", "".join(logs.output))
        self.assertNotIn("registration-token", "".join(logs.output))
        self.assertEqual(self.deliver()[0]["delivered"], 0)

    def test_false_acknowledgement_eventually_fails_after_five_attempts(self):
        self.register()
        self.notify()
        with self.assertLogs("mobile_api.push", level="WARNING"):
            for attempt in range(5):
                MobilePushDelivery.objects.update(available_at=timezone.now() - timedelta(seconds=1))
                counts, _ = self.deliver(result=None)
                self.assertEqual(counts["failed"] if attempt == 4 else counts["retry"], 1)
        self.assertEqual(MobilePushDelivery.objects.get().state, "failed")

    def test_invalid_gateway_token_is_disabled_permanently(self):
        self.register()
        self.notify()
        with self.assertLogs("mobile_api.push", level="WARNING"):
            counts, _ = self.deliver(failure=PushTokenInvalid())
        self.assertEqual(counts["failed"], 1)
        self.assertFalse(MobilePushDevice.objects.get().is_active)

    def test_unexpected_gateway_exception_is_not_hidden_as_success(self):
        self.register()
        self.notify()
        with self.assertRaisesMessage(RuntimeError, "adapter bug"):
            self.deliver(failure=RuntimeError("adapter bug"))
        self.assertEqual(MobilePushDelivery.objects.get().state, "pending")

    def test_worker_validates_bounds_and_reports_counts(self):
        with self.assertRaisesMessage(CommandError, "--limit"):
            call_command("send_mobile_push", limit=0, stdout=StringIO())
        output = StringIO()
        with patch("mobile_api.push.import_string"):
            call_command("send_mobile_push", limit=1, stdout=output)
        self.assertIn("delivered=0", output.getvalue())

    def test_watch_worker_runs_bounded_batches_without_claiming_an_empty_delivery(self):
        output = StringIO()
        with patch("mobile_api.management.commands.send_mobile_push.deliver_pending") as deliver, patch(
            "mobile_api.management.commands.send_mobile_push.time.sleep", side_effect=KeyboardInterrupt,
        ) as sleep:
            deliver.return_value = {"delivered": 0, "skipped": 0, "failed": 0, "retry": 0}
            with self.assertRaises(KeyboardInterrupt):
                call_command("send_mobile_push", limit=20, watch=True, stdout=output)
            deliver.assert_called_once_with(20)
            sleep.assert_called_once_with(10)
        self.assertEqual(output.getvalue(), "")


class SubscriptionReadbackTests(AccountFixture):
    def test_openapi_covers_release_endpoints_and_deletion_header(self):
        from drf_spectacular.validation import validate_schema
        response = self.client.get("/api/v1/mobile/schema/", HTTP_ACCEPT="application/json")
        self.assertEqual(response.status_code, 200)
        validate_schema(response.data)
        paths = response.data["paths"]
        for path, method in (
            ("subscriptions/quote/", "post"), ("subscriptions/requests/{request_id}/", "get"),
            ("subscriptions/requests/{request_id}/confirm/", "post"),
            ("subscriptions/current/", "get"), ("users/me/deletion-request/", "post"),
            ("notifications/devices/{device_id}/", "put"), ("notifications/devices/{device_id}/", "delete"),
        ):
            operation = paths[f"/api/v1/mobile/{path}"][method]
            self.assertEqual(operation["security"], [{"MobileBearer": []}])
            self.assertIn("401", operation["responses"])
        parameters = paths["/api/v1/mobile/users/me/"]["delete"]["parameters"]
        self.assertTrue(any(item["name"] == "X-Deletion-Receipt" and item["in"] == "header" for item in parameters))
        self.assertIn("/api/v1/mobile/auth/deletion-status/", paths)
        self.assertIn("/api/v1/mobile/subscriptions/plans/", paths)

    def test_plans_are_actual_non_archived_data_not_checkout_quotes(self):
        plan = SubscriptionPlan.objects.create(name="Configured plan", monthly_price=3000, duration_months=3)
        SubscriptionPlan.objects.create(name="Hidden", monthly_price=100, is_archived=True)
        response = self.client.get("/api/v1/mobile/subscriptions/plans/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["data"][0]["id"], plan.id)
        self.assertEqual(response.data["data"][0]["monthly_price"], "3000.00")
        self.assertEqual(len(response.data["data"]), 1)
        self.assertFalse(response.data["checkout_available"])
        self.assertFalse(response.data["price_is_checkout_quote"])

    def test_absent_active_expired_paused_and_inclusive_expiry(self):
        url = "/api/v1/mobile/subscriptions/current/"
        self.assertEqual(self.client.get(url).status_code, 401)
        absent = self.client.get(url, **self.headers).data
        self.assertEqual(absent["status"], "absent")
        for field in ("id", "plan_name", "expires_on"):
            self.assertIsNone(absent[field])
        self.assertFalse(absent["is_active"])
        self.assertFalse(absent["checkout_available"])
        self.assertTrue(absent["quote_required"])
        item = CustomerSubscription.objects.create(customer=self.customer, expires_at=timezone.localdate())
        response = self.client.get(url, **self.headers)
        self.assertTrue(response.data["is_active"])
        self.assertEqual(response.data["status"], "active")
        item.status = CustomerSubscription.Status.PAUSED
        item.save()
        self.assertFalse(self.client.get(url, **self.headers).data["is_active"])
        self.assertEqual(self.client.get(url, **self.headers).data["status"], "paused")
        item.expires_at = timezone.localdate() - timedelta(days=1)
        item.save()
        self.assertEqual(self.client.get(url, **self.headers).data["status"], "expired")
        item.expires_at = None
        item.status = CustomerSubscription.Status.ACTIVE
        item.save()
        self.assertTrue(self.client.get(url, **self.headers).data["is_active"])

    def test_subscription_is_account_scoped_and_cannot_be_activated_by_client(self):
        CustomerSubscription.objects.create(customer=self.customer, plan_name="Private plan")
        _, headers = self.other_account()
        response = self.client.get("/api/v1/mobile/subscriptions/current/", **headers)
        self.assertEqual(response.data["status"], "absent")
        self.assertIsNone(response.data["plan_name"])
        self.assertEqual(self.client.post("/api/v1/mobile/subscriptions/current/",
                                          {"status": "active"}, format="json", **headers).status_code, 405)


@override_settings(MOBILE_TEST_CHECKOUT_ENABLED=True, MOBILE_OTP_MODE="test", MOBILE_OTP_ALLOW_TEST_MODE=True)
class SubscriptionCheckoutTests(AccountFixture):
    root = "/api/v1/mobile/subscriptions/"

    def setUp(self):
        super().setUp()
        self.plan = SubscriptionPlan.objects.create(name="Тест", monthly_price=5000, duration_months=3)
        self.request_id = uuid.uuid4()
        self.url = f"{self.root}requests/{self.request_id}/"

    def quote(self, **changes):
        data = {"plan_id": self.plan.pk, "request_id": str(self.request_id), **changes}
        return self.client.post(self.root + "quote/", data, format="json", **self.headers)

    def confirm(self, method="test_approved", **changes):
        data = {"test_method": method, "expected_total": "15000.00", **changes}
        return self.client.post(self.url + "confirm/", data, format="json", **self.headers)

    def current(self):
        return self.client.get(self.root + "current/", **self.headers).data

    def test_approved_checkout_replay_recovery_and_discount_eligibility(self):
        self.assertTrue(self.client.get("/api/v1/mobile/config/").data["features"]["test_checkout"])
        self.assertTrue(self.client.get(self.root + "plans/").data["checkout_available"])
        self.assertTrue(self.current()["checkout_available"])
        quote = self.quote()
        self.assertEqual(quote.status_code, 201)
        self.assertEqual(quote.data["total_price"], "15000.00")
        self.assertEqual(quote.data["currency"], "KZT")
        self.assertTrue(quote.data["is_test"])
        self.assertEqual(self.quote().data, quote.data)
        self.assertEqual(self.quote(plan_id=self.plan.pk + 1).status_code, 409)
        self.assertFalse(CustomerSubscription.objects.exists())
        paid = self.confirm()
        self.assertEqual(paid.status_code, 200, paid.data)
        self.assertEqual(paid.data["status"], "succeeded")
        self.assertEqual(self.confirm().data, paid.data)
        self.assertEqual(self.client.get(self.url, **self.headers).data, paid.data)
        self.assertEqual(self.confirm("cancel").status_code, 409)
        current = self.current()
        self.assertTrue(current["is_active"])
        self.assertFalse(current["checkout_available"])
        self.assertEqual(current["source"], "test_checkout")
        self.assertEqual(current["plan_id"], self.plan.id)
        self.assertEqual(current["expires_on"].isoformat(), paid.data["expires_on"])
        self.assertIn(self.customer.phone, active_subscription_phones([self.customer.phone]))
        self.assertEqual(self.quote(request_id=str(uuid.uuid4())).data["error"]["code"], "SUBSCRIPTION_EXISTS")
        self.assertEqual(SubscriptionCheckout.objects.count(), 1)
        with self.settings(MOBILE_TEST_CHECKOUT_ENABLED=False):
            self.assertFalse(self.current()["is_active"])
            self.assertNotIn(self.customer.phone, active_subscription_phones([self.customer.phone]))
            self.assertEqual(self.client.get(self.url, **self.headers).data, paid.data)
        self.assertEqual(self.client.delete("/api/v1/mobile/users/me/", **self.headers).status_code, 204)
        self.assertFalse(SubscriptionCheckout.objects.exists())

    def test_decline_and_cancel_are_terminal_without_activation(self):
        self.quote()
        for _ in range(2):
            declined = self.confirm("test_declined")
            self.assertEqual(declined.status_code, 402)
            self.assertEqual(declined.data["error"]["code"], "TEST_CARD_DECLINED")
        self.assertEqual(self.client.get(self.url, **self.headers).data["status"], "declined")
        self.assertEqual(self.confirm().status_code, 409)
        second = str(uuid.uuid4())
        self.assertEqual(self.quote(request_id=second).status_code, 201)
        self.url = f"{self.root}requests/{second}/"
        self.assertEqual(self.confirm("cancel").data["status"], "cancelled")
        self.assertEqual(self.confirm().status_code, 409)
        self.assertFalse(CustomerSubscription.objects.exists())

    def test_requires_explicit_test_environment_on_quote_and_confirmation(self):
        self.quote()
        for settings in ({"MOBILE_TEST_CHECKOUT_ENABLED": False}, {"MOBILE_OTP_MODE": "provider"},
                         {"MOBILE_OTP_ALLOW_TEST_MODE": False}):
            with self.settings(**settings):
                self.assertFalse(self.client.get("/api/v1/mobile/config/").data["features"]["checkout"])
                self.assertFalse(self.current()["checkout_available"])
                self.assertEqual(self.quote().status_code, 503)
                self.assertEqual(self.confirm().status_code, 503)
        self.assertFalse(CustomerSubscription.objects.exists())

    def test_bad_amount_card_data_foreign_account_and_stale_plan(self):
        self.assertEqual(self.quote(total_price=1).status_code, 400)
        self.quote()
        self.assertEqual(self.confirm(expected_total="1.00").status_code, 409)
        self.assertEqual(self.confirm("unknown").status_code, 400)
        rejected = self.confirm(card_number="do-not-echo", cvv="do-not-echo")
        self.assertEqual(rejected.status_code, 400)
        self.assertNotIn("do-not-echo", str(rejected.data))
        _, headers = self.other_account()
        self.assertEqual(self.client.get(self.url, **headers).status_code, 404)
        foreign = self.client.post(self.url + "confirm/", {"test_method": "test_approved", "expected_total": "15000.00"},
                                   format="json", **headers)
        self.assertEqual(foreign.status_code, 404)
        self.plan.monthly_price = 6000
        self.plan.save()
        self.assertEqual(self.confirm().data["error"]["code"], "PLAN_CHANGED")
        self.plan.is_archived = True
        self.plan.save()
        self.assertEqual(self.quote(request_id=str(uuid.uuid4())).status_code, 404)
        self.assertEqual(self.confirm().status_code, 409)
        self.assertFalse(CustomerSubscription.objects.exists())

    def test_expired_quote_never_activates(self):
        self.quote()
        SubscriptionCheckout.objects.update(valid_until=timezone.now())
        self.assertEqual(self.confirm().data["error"]["code"], "QUOTE_EXPIRED")
        self.assertEqual(self.client.get(self.url, **self.headers).data["status"], "expired")
        self.assertFalse(CustomerSubscription.objects.exists())

    def test_paused_subscription_blocks_even_after_quote_until_expired(self):
        self.plan.monthly_price, self.plan.duration_months = 10000, 6
        self.plan.save()
        self.assertEqual(self.quote().data["total_price"], "60000.00")
        item = CustomerSubscription.objects.create(customer=self.customer, status="paused", expires_at=timezone.localdate())
        self.assertFalse(self.current()["checkout_available"])
        self.assertEqual(self.quote(request_id=str(uuid.uuid4())).status_code, 409)
        self.assertEqual(self.confirm(expected_total="60000.00").data["error"]["code"], "SUBSCRIPTION_EXISTS")
        item.expires_at = timezone.localdate() - timedelta(days=1)
        item.save()
        self.assertEqual(self.confirm(expected_total="60000.00").status_code, 200)
        self.assertEqual(self.current()["status"], "active")
        self.assertEqual(CustomerSubscription.objects.count(), 1)

    def test_inclusive_expiry_at_month_boundaries(self):
        self.assertEqual(subscription_expiry(date(2026, 12, 25), 3), date(2027, 3, 24))
        self.assertEqual(subscription_expiry(date(2028, 1, 31), 1), date(2028, 2, 29))
        self.assertEqual(subscription_expiry(date(2027, 1, 31), 1), date(2027, 2, 28))


class DeletionReconciliationTests(AccountFixture):
    request_url = "/api/v1/mobile/users/me/deletion-request/"
    status_url = "/api/v1/mobile/auth/deletion-status/"

    @override_settings(CORS_ALLOWED_ORIGINS=["https://app.example.org"])
    def test_web_preflight_allows_receipt_and_exposes_error_trace_only_to_allowed_origin(self):
        url = "/api/v1/mobile/users/me/"
        headers = {"HTTP_ACCESS_CONTROL_REQUEST_METHOD": "DELETE",
                   "HTTP_ACCESS_CONTROL_REQUEST_HEADERS": "authorization,x-deletion-receipt"}
        allowed = self.client.options(url, HTTP_ORIGIN="https://app.example.org", **headers)
        self.assertEqual(allowed["Access-Control-Allow-Origin"], "https://app.example.org")
        self.assertIn("x-deletion-receipt", allowed["Access-Control-Allow-Headers"].lower())
        config = self.client.get("/api/v1/mobile/config/", HTTP_ORIGIN="https://app.example.org")
        self.assertIn("X-Correlation-ID", config["Access-Control-Expose-Headers"])
        denied = self.client.options(url, HTTP_ORIGIN="https://other.example.org", **headers)
        self.assertNotIn("Access-Control-Allow-Origin", denied.headers)

    def prepare(self):
        response = self.client.post(self.request_url, {}, format="json", **self.headers)
        self.assertEqual(response.status_code, 201)
        self.assertFalse(response.data["deletion_ui_ready"])
        return response.data["receipt"]

    def status(self, receipt):
        return self.client.post(self.status_url, {"receipt": receipt}, format="json")

    def test_receipt_confirms_deletion_without_the_revoked_session(self):
        second_device = issue_tokens(self.customer)
        receipt = self.prepare()
        stored = MobileDeletionReceipt.objects.get()
        self.assertNotIn(receipt.split(".")[1], stored.secret_hash)
        self.assertEqual(self.status(receipt).data["state"], "requested")
        response = self.client.delete("/api/v1/mobile/users/me/", HTTP_X_DELETION_RECEIPT=receipt, **self.headers)
        self.assertEqual(response.status_code, 204)
        self.assertFalse(CustomerProfile.objects.filter(pk=self.customer.id).exists())
        result = self.status(receipt)
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result.data["state"], "deleted")
        self.assertIsNotNone(result.data["completed_at"])
        self.assertEqual(result["Cache-Control"], "no-store")
        self.assertEqual(self.status(receipt).data, result.data)
        self.assertEqual(self.client.get("/api/v1/mobile/users/me/", **self.headers).status_code, 401)
        self.assertEqual(self.client.delete("/api/v1/mobile/users/me/", **self.headers).status_code, 401)
        other = self.client.get("/api/v1/mobile/users/me/", HTTP_AUTHORIZATION=f"Bearer {second_device['access_token']}")
        self.assertEqual(other.status_code, 401)
        refresh = self.client.post("/api/v1/mobile/auth/refresh/", {"refresh_token": second_device["refresh_token"]}, format="json")
        self.assertEqual(refresh.status_code, 401)
        stored.refresh_from_db()
        self.assertIsNone(stored.customer_id)
        self.assertIsNone(stored.session_id)

    def test_invalid_expired_and_foreign_receipts_do_not_delete_account(self):
        receipt = self.prepare()
        self.assertEqual(self.status("bad").status_code, 404)
        self.assertEqual(self.status(receipt[:-1] + "!").status_code, 404)
        _, other_headers = self.other_account()
        self.assertEqual(self.client.delete("/api/v1/mobile/users/me/", HTTP_X_DELETION_RECEIPT=receipt,
                                            **other_headers).status_code, 409)
        MobileDeletionReceipt.objects.update(expires_at=timezone.now() - timedelta(seconds=1))
        self.assertEqual(self.status(receipt).status_code, 404)
        self.assertEqual(self.client.delete("/api/v1/mobile/users/me/", HTTP_X_DELETION_RECEIPT=receipt,
                                            **self.headers).status_code, 409)
        self.assertEqual(CustomerProfile.objects.count(), 2)

    def test_failed_delete_does_not_confirm_success(self):
        receipt = self.prepare()
        with patch.object(User, "delete", side_effect=DatabaseError("test rollback")):
            with self.assertLogs("django.request", level="ERROR"), self.assertRaises(DatabaseError):
                self.client.delete("/api/v1/mobile/users/me/", HTTP_X_DELETION_RECEIPT=receipt, **self.headers)
        self.assertEqual(self.status(receipt).data["state"], "requested")
        self.assertTrue(CustomerProfile.objects.filter(pk=self.customer.id).exists())

    def test_legacy_delete_also_completes_prepared_receipts(self):
        receipt = self.prepare()
        self.assertEqual(self.client.delete("/api/v1/mobile/users/me/", **self.headers).status_code, 204)
        self.assertEqual(self.status(receipt).data["state"], "deleted")

    def test_receipt_survives_refresh_but_cannot_be_used_by_another_session(self):
        receipt = self.prepare()
        second = issue_tokens(self.customer)
        self.assertEqual(self.client.delete("/api/v1/mobile/users/me/", HTTP_X_DELETION_RECEIPT=receipt,
                                            HTTP_AUTHORIZATION=f"Bearer {second['access_token']}").status_code, 409)
        response = self.client.post("/api/v1/mobile/auth/refresh/",
                                    {"refresh_token": self.tokens["refresh_token"]}, format="json")
        access = response.data["tokens"]["access_token"]
        self.assertEqual(self.client.delete("/api/v1/mobile/users/me/", HTTP_X_DELETION_RECEIPT=receipt,
                                            HTTP_AUTHORIZATION=f"Bearer {access}").status_code, 204)
        self.assertEqual(self.status(receipt).data["state"], "deleted")

    def test_cleanup_removes_only_expired_receipts_not_accounts(self):
        first = self.prepare()
        second = self.prepare()
        MobileDeletionReceipt.objects.filter(id=first.split(".")[0]).update(expires_at=timezone.now() - timedelta(seconds=1))
        call_command("purge_mobile_deletion_receipts", stdout=StringIO())
        self.assertEqual(MobileDeletionReceipt.objects.count(), 1)
        self.assertEqual(self.status(second).status_code, 200)
        self.assertTrue(CustomerProfile.objects.filter(pk=self.customer.id).exists())

    def test_deletion_tombstones_legacy_booking_before_phone_can_be_reused(self):
        partner = PartnerProfile.objects.create(
            user=User.objects.create_user(username="legacy-owner-partner"), phone="+77000003009",
        )
        booking = Booking.objects.create(
            tenant_slug="public", partner_profile=partner, client_name="Previous owner",
            client_phone=self.customer.phone, starts_at=timezone.now() + timedelta(days=1),
        )
        MobileBookingRecord.objects.filter(booking=booking).delete()
        receipt = self.prepare()
        self.assertEqual(self.client.delete("/api/v1/mobile/users/me/", HTTP_X_DELETION_RECEIPT=receipt,
                                            **self.headers).status_code, 204)
        self.assertTrue(MobileBookingRecord.objects.filter(booking=booking, owner_claimed=True,
                                                          customer__isnull=True).exists())
        replacement = CustomerProfile.objects.create(
            user=User.objects.create_user(username="recycled-phone"), phone=self.customer.phone,
        )
        claim_unowned_bookings(replacement)
        self.assertFalse(owned_bookings(replacement).filter(pk=booking.id).exists())
