from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from threading import Barrier
from unittest import skipUnless
from unittest.mock import patch
import uuid

from django.contrib.auth.models import User
from django.db import close_old_connections, connection
from django.test import TransactionTestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from common_api.models import PartnerProfile, SubscriptionPlan
from partner_api.models import Booking
from partner_api.test_lifecycle import LifecycleFixture
from .models import BookingReview, CustomerProfile, MobileNotification, MobilePushDelivery, MobilePushDevice, MobileRefreshSession
from .push import deliver_pending
from .models import CustomerSubscription, SubscriptionCheckout
from .views import issue_tokens


@skipUnless(connection.vendor == "postgresql", "Concurrency requires PostgreSQL row locks")
@override_settings(EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend")
class MobileConcurrencyTests(LifecycleFixture, TransactionTestCase):
    def setUp(self):
        super().setUp()
        self.assertEqual(self.book().status_code, 201)
        self.tokens = []
        for index in range(2):
            customer = CustomerProfile.objects.create(
                user=User.objects.create_user(username=f"concurrent-mobile-{index}", first_name="Участник"),
                phone=f"+7700000200{index}",
            )
            self.tokens.append(issue_tokens(customer)["access_token"])

    def reserve(self, token, request_id, barrier):
        close_old_connections()
        try:
            barrier.wait(timeout=10)
            response = APIClient().post(
                "/api/v1/mobile/bookings/",
                {"partner_id": self.partner.id, "service_id": self.service.id,
                 "specialist_id": self.specialist.id, "starts_at": self.starts_at.isoformat(),
                 "request_id": str(request_id)},
                format="json", HTTP_AUTHORIZATION=f"Bearer {token}",
            )
            return response.status_code, response.data.get("id")
        finally:
            close_old_connections()

    def test_concurrent_email_claim(self):
        barrier = Barrier(2)

        def claim(token):
            close_old_connections()
            try:
                barrier.wait(timeout=10)
                response = APIClient().patch("/api/v1/mobile/users/me/", {"email": "one@example.org"},
                                             format="json", HTTP_AUTHORIZATION=f"Bearer {token}")
                return response.status_code, response.data.get("error", {}).get("code")
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=2) as executor:
            self.assertCountEqual(executor.map(claim, self.tokens), [(200, None), (409, "EMAIL_IN_USE")])

    def test_competing_accounts_cannot_take_last_group_seat(self):
        barrier = Barrier(2)
        with ThreadPoolExecutor(max_workers=2) as executor:
            futures = [executor.submit(self.reserve, token, uuid.uuid4(), barrier) for token in self.tokens]
            results = [future.result(timeout=30) for future in futures]
        self.assertEqual(sorted(status for status, _ in results), [201, 409])
        self.assertEqual(Booking.objects.filter(status="booked").count(), 2)

    def test_competing_group_moves_keep_losing_seat(self):
        target = Booking.objects.get().group_session_id
        entries = []
        for token in self.tokens:
            created = APIClient().post(
                "/api/v1/mobile/bookings/",
                {"partner_id": self.partner.id, "service_id": self.service.id, "specialist_id": self.specialist.id,
                 "starts_at": (self.starts_at + timedelta(hours=2)).isoformat(), "request_id": str(uuid.uuid4())},
                format="json", HTTP_AUTHORIZATION=f"Bearer {token}",
            )
            self.assertEqual(created.status_code, 201, created.data)
            entries.append((token, created.data))
        barrier = Barrier(2)

        def move(entry):
            token, booking = entry
            close_old_connections()
            try:
                barrier.wait(timeout=10)
                response = APIClient().post(
                    f"/api/v1/mobile/bookings/{booking['id']}/reschedule/",
                    {"starts_at": self.starts_at.isoformat(), "group_session_id": target,
                     "revision": booking["revision"], "request_id": str(uuid.uuid4())},
                    format="json", HTTP_AUTHORIZATION=f"Bearer {token}",
                )
                return response.status_code
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=2) as executor:
            results = list(executor.map(move, entries))
        self.assertCountEqual(results, [200, 409])
        self.assertEqual(Booking.objects.filter(group_session_id=target).count(), 2)
        loser = entries[results.index(409)][1]
        self.assertEqual(Booking.objects.get(pk=loser["id"]).group_session_id, loser["group_session_id"])

    def test_concurrent_identical_create_returns_one_booking(self):
        barrier, request_id = Barrier(2), uuid.uuid4()
        with ThreadPoolExecutor(max_workers=2) as executor:
            futures = [executor.submit(self.reserve, self.tokens[0], request_id, barrier) for _ in range(2)]
            results = [future.result(timeout=30) for future in futures]
        self.assertEqual(sorted(status for status, _ in results), [200, 201])
        self.assertEqual(results[0][1], results[1][1])
        self.assertEqual(Booking.objects.filter(status="booked").count(), 2)


@skipUnless(connection.vendor == "postgresql", "Concurrency requires PostgreSQL row locks")
class AccountConcurrencyTests(TransactionTestCase):
    def setUp(self):
        self.customer = CustomerProfile.objects.create(
            user=User.objects.create_user(username="account-race", first_name="Клиент"), phone="+77000002100",
        )
        self.devices = []
        for _ in range(2):
            client = APIClient()
            client.credentials(HTTP_AUTHORIZATION=f"Bearer {issue_tokens(self.customer)['access_token']}")
            self.devices.append(client)

    def race(self, action):
        barrier = Barrier(2)

        def run(index):
            close_old_connections()
            try:
                barrier.wait(timeout=10)
                return action(self.devices[index], index)
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=2) as executor:
            return list(executor.map(run, range(2), timeout=30))

    @override_settings(MOBILE_OTP_MODE="test", MOBILE_OTP_ALLOW_TEST_MODE=True)
    def test_simultaneous_confirmation_creates_one_customer(self):
        phone = "+77000002101"
        sent = APIClient().post("/api/v1/mobile/auth/send-code/", {"phone": phone}, format="json")
        self.assertEqual(sent.status_code, 200)
        results = self.race(lambda client, _: client.post(
            "/api/v1/mobile/auth/verify-code/", {"phone": phone, "code": "11111"}, format="json",
        ))
        self.assertCountEqual([r.status_code for r in results], [200, 401])
        self.assertEqual(CustomerProfile.objects.filter(phone=phone).count(), 1)

    @override_settings(MOBILE_TEST_CHECKOUT_ENABLED=True, MOBILE_OTP_MODE="test", MOBILE_OTP_ALLOW_TEST_MODE=True)
    def test_simultaneous_subscription_purchases_grant_only_one_term(self):
        root = "/api/v1/mobile/subscriptions/"
        plan = SubscriptionPlan.objects.create(name="Test plan", monthly_price=5000, duration_months=3)
        requests = [str(uuid.uuid4()), str(uuid.uuid4())]
        for client, request_id in zip(self.devices, requests):
            quote = client.post(root + "quote/", {"plan_id": plan.id, "request_id": request_id}, format="json")
            self.assertEqual(quote.status_code, 201)
        results = self.race(lambda client, i: client.post(
            f"{root}requests/{requests[i]}/confirm/", {"test_method": "test_approved", "expected_total": "15000.00"},
            format="json",
        ))
        self.assertCountEqual([r.status_code for r in results], [200, 409])
        self.assertEqual(SubscriptionCheckout.objects.filter(status="succeeded").count(), 1)
        self.assertEqual(CustomerSubscription.objects.get().test_checkout.status, "succeeded")

    def test_children_at_limit_are_not_silently_replaced(self):
        url = "/api/v1/mobile/users/me/"
        birthday = timezone.localdate() - timedelta(days=1000)
        child = self.customer.children.create(name="Анна", date_of_birth=birthday)
        revision = self.devices[0].get(url).data["revision"]
        results = self.race(lambda client, i: client.patch(url, {
            "revision": revision, "children": [
                {"id": child.pk, "name": child.name, "date_of_birth": birthday.isoformat()},
                {"name": ["Алия", "Амир"][i], "date_of_birth": birthday.isoformat()},
            ],
        }, format="json"))
        self.assertCountEqual([r.status_code for r in results], [200, 409])
        self.assertEqual(next(r for r in results if r.status_code == 409).data["error"]["code"], "STALE_PROFILE")
        saved = self.devices[0].get(url).data
        self.assertEqual(saved, next(r.data for r in results if r.status_code == 200))
        self.assertEqual(saved["children"][0]["id"], child.pk)
        self.assertEqual(len(saved["children"]), 2)

    def test_concurrent_clear_cannot_erase_new_favorite(self):
        first, second = [PartnerProfile.objects.create(user=User.objects.create_user(username=f"venue-{i}"), phone="")
                         for i in range(2)]
        url = "/api/v1/mobile/favorites/"
        self.devices[0].put(f"{url}{first.pk}/")
        revision = self.devices[0].get(url).data["revision"]
        clear, add = self.race(lambda client, i: client.delete(f"{url}?revision={revision}") if i == 0
                               else client.put(f"{url}{second.pk}/"))
        self.assertEqual(add.status_code, 200)
        self.assertIn(clear.status_code, (204, 409))
        expected = [second.pk] if clear.status_code == 204 else [second.pk, first.pk]
        for client in self.devices:
            result = client.get(url).data
            self.assertEqual(result["total"], len(expected))
            self.assertEqual([row["id"] for row in result["data"]], expected)

    def test_concurrent_reviews_do_not_overwrite_first_submission(self):
        partner = PartnerProfile.objects.create(user=User.objects.create_user(username="review-venue"), phone="")
        booking = Booking.objects.create(tenant_slug="public", partner_profile=partner, client_phone=self.customer.phone,
                                         service_name="Визит", starts_at=timezone.now() - timedelta(days=1), status="completed")
        url = f"/api/v1/mobile/bookings/{booking.pk}/review/"
        results = self.race(lambda client, i: client.post(url, {"rating": i + 3}, format="json"))
        self.assertCountEqual([r.status_code for r in results], [201, 409])
        winner = next(r.data for r in results if r.status_code == 201)
        self.assertEqual(BookingReview.objects.get(booking=booking).rating, winner["rating"])
        self.assertEqual(self.devices[1].get(url).data, winner)

    def test_concurrent_preference_changes_preserve_both_fields(self):
        url = "/api/v1/mobile/notifications/preferences/"
        results = self.race(lambda client, i: client.patch(url, [{"delivery_enabled": False}, {"offers_enabled": True}][i],
                                                          format="json"))
        self.assertEqual([r.status_code for r in results], [200, 200])
        prefs = self.devices[0].get(url).data
        self.assertFalse(prefs["delivery_enabled"])
        self.assertTrue(prefs["offers_enabled"])
        self.assertTrue(prefs["bookings_enabled"])


@skipUnless(connection.vendor == "postgresql", "Concurrency requires PostgreSQL row locks")
@override_settings(MOBILE_PUSH_SENDER="test.gateway")
class MobilePushConcurrencyTests(TransactionTestCase):
    def test_two_workers_claim_each_delivery_only_once(self):
        import hashlib
        customer = CustomerProfile.objects.create(
            user=User.objects.create_user(username="push-concurrent"), phone="+77000002009",
        )
        issue_tokens(customer)
        MobilePushDevice.objects.create(
            id=uuid.uuid4(), customer=customer, session=MobileRefreshSession.objects.get(customer=customer),
            platform="android", token="test-token", token_hash=hashlib.sha256(b"test-token").hexdigest(),
        )
        MobileNotification.objects.create(customer=customer, type="booking.changed")
        barrier = Barrier(2)

        def work():
            close_old_connections()
            try:
                barrier.wait(timeout=10)
                return deliver_pending(1)
            finally:
                close_old_connections()

        with patch("mobile_api.push.import_string") as loader:
            loader.return_value.return_value = True
            with ThreadPoolExecutor(max_workers=2) as executor:
                futures = [executor.submit(work) for _ in range(2)]
                counts = [future.result(timeout=30) for future in futures]
            self.assertEqual(loader.return_value.call_count, 1)
        self.assertEqual(sum(item["delivered"] for item in counts), 1)
        self.assertEqual(MobilePushDelivery.objects.get().state, "delivered")
