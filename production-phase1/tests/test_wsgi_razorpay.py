"""WSGI (PythonAnywhere) + Razorpay test-mode tests. Synthetic data only."""

import hashlib
import hmac
import io
import json
import os
import sys
import tempfile
import unittest
from unittest import mock
from urllib.parse import urlencode

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import app as app_module  # noqa: E402
from wsgi import make_application  # noqa: E402


def call(application, method, path, body=b"", headers=None):
    if isinstance(body, dict):
        body = urlencode(body).encode()
        headers = {"Content-Type": "application/x-www-form-urlencoded",
                   **(headers or {})}
    path_info, _, query = path.partition("?")
    environ = {
        "REQUEST_METHOD": method,
        "PATH_INFO": path_info,
        "QUERY_STRING": query,
        "CONTENT_LENGTH": str(len(body)),
        "wsgi.input": io.BytesIO(body),
        "REMOTE_ADDR": "203.0.113.10",
    }
    for key, value in (headers or {}).items():
        if key.lower() == "content-type":
            environ["CONTENT_TYPE"] = value
        else:
            environ["HTTP_" + key.upper().replace("-", "_")] = value
    captured = {}

    def start_response(status, response_headers):
        captured["status"] = status
        captured["headers"] = dict(response_headers)

    response_body = b"".join(application(environ, start_response))
    return captured["status"], captured["headers"], response_body


def signed(raw, secret="rzp-test-webhook-secret"):
    return hmac.new(secret.encode(), raw, hashlib.sha256).hexdigest()


class WsgiRazorpayTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db_path = os.path.join(self.tmp.name, "nested", "app.db")
        self.application = make_application(self.db_path)

    def tearDown(self):
        app_module.SERVICE = None
        self.tmp.cleanup()

    def signup(self, application=None):
        return call(application or self.application, "POST", "/signup", {
            "company_name": "Demo College Co", "admin_name": "Admin",
            "email": "admin@demo.test", "password": "password-1"})

    def test_landing_pricing_signup_dashboard_billing_and_persistence(self):
        status, _, body = call(self.application, "GET", "/")
        self.assertTrue(status.startswith("200"))
        self.assertIn(b"Simple hiring", body)
        status, _, body = call(self.application, "GET", "/pricing")
        self.assertTrue(status.startswith("200"))
        self.assertIn(b"Starter", body)

        status, headers, _ = self.signup()
        self.assertTrue(status.startswith("303"))
        self.assertEqual(headers["Location"], "/dashboard")
        cookie = headers["Set-Cookie"].split(";")[0]
        self.assertIn("HttpOnly", headers["Set-Cookie"])

        status, _, body = call(self.application, "GET", "/dashboard",
                               headers={"Cookie": cookie})
        self.assertTrue(status.startswith("200"))
        self.assertIn(b"Demo College Co", body)
        status, _, body = call(self.application, "GET", "/billing",
                               headers={"Cookie": cookie})
        self.assertTrue(status.startswith("200"))
        self.assertIn(b"Razorpay Test Mode is not configured", body)

        # A second adapter instance on the same DB file sees the company:
        # this is the PythonAnywhere persistent-disk behaviour we rely on.
        second = make_application(self.db_path)
        status, headers, _ = call(second, "POST", "/login", {
            "email": "admin@demo.test", "password": "password-1"})
        self.assertTrue(status.startswith("303"))
        self.assertEqual(headers["Location"], "/dashboard")

    def test_razorpay_webhook_via_wsgi_signature_and_idempotency(self):
        self.signup()
        company_id = app_module.SERVICE._company_row(1)["id"]
        event = {
            "event": "subscription.activated",
            "payload": {"subscription": {"entity": {
                "id": "sub_test123", "customer_id": "cust_test123",
                "plan_id": "plan_growth_test", "status": "active",
                "current_end": 1893456000,
                "notes": {"company_id": str(company_id), "plan": "growth"}}}}}
        raw = json.dumps(event).encode()
        env = {"RAZORPAY_WEBHOOK_SECRET": "rzp-test-webhook-secret",
               "RAZORPAY_GROWTH_PLAN_ID": "plan_growth_test"}
        headers = {"Content-Type": "application/json",
                   "X-Razorpay-Signature": signed(raw),
                   "X-Razorpay-Event-Id": "evt_rzp_1"}
        with mock.patch.dict(os.environ, env):
            status, _, body = call(self.application, "POST",
                                   "/webhooks/razorpay", raw, headers)
            self.assertTrue(status.startswith("200"))
            self.assertEqual(json.loads(body)["status"], "active")
            status, _, body = call(self.application, "POST",
                                   "/webhooks/razorpay", raw, headers)
            self.assertTrue(json.loads(body)["duplicate"])
            bad = dict(headers, **{"X-Razorpay-Signature": "wrong"})
            status, _, _ = call(self.application, "POST",
                                "/webhooks/razorpay", raw, bad)
            self.assertTrue(status.startswith("403"))
        company = app_module.SERVICE._company_row(company_id)
        self.assertEqual((company["plan"], company["subscription_status"]),
                         ("growth", "active"))

    def test_razorpay_link_reference_and_unmapped_webhook(self):
        self.signup()
        service = app_module.SERVICE
        admin = service.login("admin@demo.test", "password-1")[1]
        env = {"RAZORPAY_KEY_ID": "rzp_test_example",
               "RAZORPAY_WEBHOOK_SECRET": "rzp-test-webhook-secret",
               "RAZORPAY_GROWTH_PAYMENT_LINK_URL":
               "https://rzp.io/example-growth-test-link"}
        with mock.patch.dict(os.environ, env):
            checkout = service.start_checkout(admin, "growth")
            self.assertTrue(checkout["configured"])
            event = {"event": "payment_link.paid",
                     "payload": {"payment_link": {"entity": {
                         "id": "plink_test123",
                         "reference_id": checkout["reference_id"],
                         "notes": {}}}}}
            raw = json.dumps(event).encode()
            result = service.handle_payment_webhook(
                raw, signed(raw), "evt_rzp_link")
            self.assertEqual((result["plan"], result["status"]),
                             ("growth", "active"))

            # Signed but unmapped: logged/ignored, plan is not guessed.
            event = {"event": "payment.captured",
                     "payload": {"payment": {"entity": {
                         "id": "pay_test123", "email": "admin@demo.test",
                         "notes": {}}}}}
            raw = json.dumps(event).encode()
            result = service.handle_payment_webhook(
                raw, signed(raw), "evt_rzp_unmapped")
            self.assertEqual(result["status"], "ignored")
            self.assertIsNone(result["company_id"])

    def test_live_razorpay_key_refused(self):
        self.signup()
        admin = app_module.SERVICE.login("admin@demo.test", "password-1")[1]
        env = {"RAZORPAY_KEY_ID": "rzp_live_example",
               "RAZORPAY_WEBHOOK_SECRET": "rzp-test-webhook-secret",
               "RAZORPAY_GROWTH_PAYMENT_LINK_URL": "https://rzp.io/example"}
        with mock.patch.dict(os.environ, env):
            result = app_module.SERVICE.start_checkout(admin, "growth")
        self.assertFalse(result["configured"])
        self.assertIn("Live Razorpay keys are disabled", result["message"])


if __name__ == "__main__":
    unittest.main()
