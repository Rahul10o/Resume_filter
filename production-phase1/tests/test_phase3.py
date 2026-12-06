"""Phase 3 tests: plans/trials/limits, checkout/webhooks, landing, demos.

Synthetic data only; webhook events are signed locally with a test secret.
Run: python3 -m unittest discover -s tests -v
"""

import hashlib
import hmac
import json
import os
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from app import Service, get_plans, landing_body, pricing_cards  # noqa: E402


class FakeMailer:
    def __init__(self):
        self.sent = []

    def send(self, message):
        self.sent.append(dict(message))


def signed(event, secret="test-webhook-secret"):
    raw = json.dumps(event).encode()
    signature = hmac.new(secret.encode(), raw, hashlib.sha256).hexdigest()
    return raw, signature


class Phase3Test(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.service = Service(os.path.join(self.tmp.name, "test.db"),
                               mailer=FakeMailer(),
                               base_url="https://example.test")
        self.admin = self.service.create_company(
            "Alpha Hiring", "Admin A", "admin@alpha.test", "password-a1")
        self.other = self.service.create_company(
            "Beta Hiring", "Admin B", "admin@beta.test", "password-b1")
        self.recruiter = self.service.create_user(
            self.admin, "Recruiter A", "recruiter@alpha.test",
            "password-r1", "recruiter")
        self.role = self.service.create_role(
            self.admin, "Developer", 2, "Python, SQL")

    def tearDown(self):
        self.tmp.cleanup()

    def test_trial_creation_and_billing_permissions(self):
        billing = self.service.billing_status(self.admin)
        self.assertEqual(billing["plan"], "starter")
        self.assertEqual(billing["status"], "trialing")
        self.assertTrue(billing["trial_ends_at"] > datetime.now(timezone.utc).isoformat())
        self.assertEqual(billing["usage"]["users"], 2)
        self.assertEqual(billing["usage"]["roles"], 1)
        # Example defaults are configurable, not a final agreed price.
        with mock.patch.dict(os.environ, {"PLAN_STARTER_PRICE": "123"}):
            self.assertEqual(get_plans()["starter"]["price"], 123)
        with self.assertRaises(PermissionError):
            self.service.billing_status(self.recruiter)
        with self.assertRaises(PermissionError):
            self.service.start_checkout(self.recruiter, "growth")
        with self.assertRaises(PermissionError):
            self.service.list_billing_events(self.recruiter)

    def test_plan_limits_enforced_server_side(self):
        env = {"PLAN_STARTER_USERS": "2", "PLAN_STARTER_ROLES": "1",
               "PLAN_STARTER_CANDIDATES_PER_MONTH": "1"}
        with mock.patch.dict(os.environ, env):
            with self.assertRaisesRegex(ValueError, "Plan limit reached.*users"):
                self.service.create_user(self.admin, "Third", "third@alpha.test",
                                         "password-t1", "recruiter")
            with self.assertRaisesRegex(ValueError, "Plan limit reached.*roles"):
                self.service.create_role(self.admin, "Second", 1, "Excel")
            self.service.create_candidate(
                self.admin, self.role["id"], "One", "one@test.dev", "",
                3, "Python, SQL")
            with self.assertRaisesRegex(ValueError, "candidates this month"):
                self.service.create_candidate(
                    self.admin, self.role["id"], "Two", "two@test.dev", "",
                    3, "Python, SQL")
            with self.assertRaisesRegex(ValueError, "candidates this month"):
                self.service.apply_public(
                    "alpha-hiring", self.role["id"], "Three", "three@test.dev",
                    "", 3, "Python, SQL")

    def test_expired_trial_read_export_allowed_creates_blocked(self):
        candidate = self.service.create_candidate(
            self.admin, self.role["id"], "Cand", "cand@test.dev", "",
            3, "Python, SQL")
        past = (datetime.now(timezone.utc) - timedelta(days=1)).isoformat()
        with self.service.db() as conn:
            conn.execute(
                "UPDATE companies SET trial_ends_at = ?,"
                " current_period_ends_at = ? WHERE id = ?",
                (past, past, self.admin["company_id"]))
        self.assertEqual(self.service.billing_status(self.admin)["status"], "expired")
        # Existing data remains viewable/exportable.
        self.assertEqual(len(self.service.list_candidates(self.admin)), 1)
        self.assertEqual(self.service.export_company(self.admin)["billing"]["status"],
                         "expired")
        self.assertIn("cand@test.dev", self.service.export_candidates_csv(self.admin))
        self.assertEqual(self.service.track_public(
            "alpha-hiring", "cand@test.dev", candidate["application_id"])["status"],
            "shortlisted")
        for create in (
                lambda: self.service.create_role(self.admin, "New", 1, "Excel"),
                lambda: self.service.create_candidate(
                    self.admin, self.role["id"], "New", "new@test.dev", "",
                    3, "Python, SQL"),
                lambda: self.service.create_user(
                    self.admin, "New", "new@alpha.test", "password-n1", "recruiter"),
                lambda: self.service.apply_public(
                    "alpha-hiring", self.role["id"], "New", "apply@test.dev",
                    "", 3, "Python, SQL")):
            with self.assertRaisesRegex(ValueError, "subscription is expired"):
                create()

    def test_checkout_not_configured_is_honest(self):
        env = {"RAZORPAY_KEY_ID": "", "RAZORPAY_WEBHOOK_SECRET": "",
               "RAZORPAY_GROWTH_PAYMENT_LINK_URL": ""}
        with mock.patch.dict(os.environ, env):
            result = self.service.start_checkout(self.admin, "growth")
        self.assertFalse(result["configured"])
        self.assertIn("not configured", result["message"])
        self.assertIn("No payment was taken", result["message"])
        self.assertEqual(self.service.list_billing_events(self.admin), [])
        self.assertEqual(self.service.billing_status(self.admin)["plan"], "starter")

    def test_checkout_configured_template(self):
        env = {"RAZORPAY_KEY_ID": "rzp_test_example",
               "RAZORPAY_GROWTH_PAYMENT_LINK_URL":
               "https://rzp.io/example-growth-test-link",
               "RAZORPAY_WEBHOOK_SECRET": "test-webhook-secret"}
        with mock.patch.dict(os.environ, env):
            result = self.service.start_checkout(self.admin, "growth")
        self.assertTrue(result["configured"])
        self.assertEqual(result["checkout_url"],
                         "https://rzp.io/example-growth-test-link")
        self.assertTrue(result["reference_id"].startswith("co_"))
        events = self.service.list_billing_events(self.admin)
        self.assertEqual(events[0]["event_type"], "checkout.started")

    def test_webhook_signature_idempotency_and_transitions(self):
        event = {"id": "evt_1", "type": "subscription.activated",
                 "data": {"company_id": self.admin["company_id"], "plan": "growth",
                          "provider_customer_id": "cus_test",
                          "provider_subscription_id": "sub_test"}}
        raw, signature = signed(event)
        with mock.patch.dict(os.environ,
                             {"RAZORPAY_WEBHOOK_SECRET": "test-webhook-secret"}):
            with self.assertRaises(PermissionError):
                self.service.handle_payment_webhook(raw, "wrong-signature")
            result = self.service.handle_payment_webhook(raw, signature)
            self.assertEqual(result["status"], "active")
            duplicate = self.service.handle_payment_webhook(raw, signature)
            self.assertTrue(duplicate["duplicate"])
            # Other company is untouched.
            self.assertEqual(self.service.billing_status(self.other)["plan"], "starter")
            for event_id, event_type, status in (
                    ("evt_2", "payment.failed", "past_due"),
                    ("evt_3", "subscription.cancelled", "cancelled"),
                    ("evt_4", "subscription.expired", "expired")):
                raw, signature = signed(
                    {"id": event_id, "type": event_type,
                     "data": {"company_id": self.admin["company_id"],
                              "plan": "growth"}})
                self.assertEqual(
                    self.service.handle_payment_webhook(raw, signature)["status"],
                    status)
        billing = self.service.billing_status(self.admin)
        self.assertEqual((billing["plan"], billing["status"]), ("growth", "expired"))
        # One row per event; duplicate did not add another.
        self.assertEqual(len(self.service.list_billing_events(self.admin)), 4)
        export_text = str(self.service.export_company(self.admin))
        self.assertNotIn("cus_test", export_text)  # provider ids stay internal

    def test_landing_and_pricing_honest(self):
        body = landing_body()
        self.assertIn("small Indian teams", body)
        self.assertIn("experience and skill only", body)
        self.assertIn("/privacy", body)
        self.assertIn("/terms", body)
        self.assertNotIn("testimonial", body.lower())
        pricing = pricing_cards()
        self.assertIn("Starter", pricing)
        self.assertIn("Growth", pricing)
        self.assertIn("Example prices", pricing)
        self.assertIn("trial", pricing.lower())

    def test_demo_seed_guard_and_two_company_isolation(self):
        with mock.patch.dict(os.environ, {"ALLOW_DEMO_SEED": "",
                                          "APP_ENV": "development"}):
            with self.assertRaises(ValueError):
                self.service.seed_demo_companies()
        with mock.patch.dict(os.environ, {"ALLOW_DEMO_SEED": "1",
                                          "APP_ENV": "production"}):
            with self.assertRaises(ValueError):
                self.service.seed_demo_companies()
        with mock.patch.dict(os.environ, {"ALLOW_DEMO_SEED": "1",
                                          "APP_ENV": "development"}):
            demos = self.service.seed_demo_companies()
            again = self.service.seed_demo_companies()  # idempotent reuse
        self.assertEqual(len(demos), 2)
        self.assertEqual(demos, again)
        _, alpha = self.service.login("admin@demo-alpha.test", "demo-password-1")
        _, beta = self.service.login("admin@demo-beta.test", "demo-password-1")
        self.assertEqual(len(self.service.list_candidates(alpha)), 1)
        self.assertEqual(len(self.service.list_candidates(beta)), 1)
        self.assertNotEqual(
            self.service.list_candidates(alpha)[0]["email"],
            self.service.list_candidates(beta)[0]["email"])
        with self.assertRaises(LookupError):
            self.service.get_candidate(
                alpha, self.service.list_candidates(beta)[0]["id"])


if __name__ == "__main__":
    unittest.main()
