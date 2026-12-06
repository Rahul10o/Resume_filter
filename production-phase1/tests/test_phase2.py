"""Phase 2 tests: email, auth tokens, export/backup, admin, rate limiting.

A fake mailer is injected everywhere; no real email is ever sent.
Run: python3 -m unittest discover -s tests -v
"""

import os
import re
import sqlite3
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from app import Service  # noqa: E402


class FakeMailer:
    def __init__(self, fail=False, not_configured=False):
        self.sent = []
        self.fail = fail
        self.not_configured = not_configured

    def send(self, message):
        if self.not_configured:
            raise RuntimeError("SMTP not configured (set SMTP_HOST).")
        if self.fail:
            raise OSError("SMTP server refused the message")
        self.sent.append(dict(message))


def token_from(mailer, path):
    for message in reversed(mailer.sent):
        match = re.search(path + r"\?token=([A-Za-z0-9_\-]+)", message["body"])
        if match:
            return match.group(1)
    raise AssertionError(f"no {path} token in sent mail")


class Phase2Test(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.mailer = FakeMailer()
        self.service = Service(os.path.join(self.tmp.name, "test.db"),
                               mailer=self.mailer,
                               base_url="https://example.test")
        self.admin = self.service.create_company(
            "Alpha Hiring", "Admin A", "admin@alpha.test", "password-a1")
        self.other = self.service.create_company(
            "Beta Hiring", "Admin B", "admin@beta.test", "password-b1")
        self.recruiter = self.service.create_user(
            self.admin, "Recruiter A", "recruiter@alpha.test",
            "password-r1", "recruiter")
        self.role = self.service.create_role(self.admin, "Developer", 2, "Python, SQL")
        self.service.update_settings(
            self.admin, 70, True, email_from_name="Alpha Hiring",
            email_from_address="jobs@alpha.test", email_auto_send=True)

    def tearDown(self):
        self.tmp.cleanup()

    def shortlisted_candidate(self, email="cand@test.dev"):
        return self.service.create_candidate(
            self.admin, self.role["id"], "Cand", email, "", 3, "Python, SQL")

    # -- email -------------------------------------------------------------

    def test_shortlist_email_sent_once_with_templates(self):
        candidate = self.shortlisted_candidate()
        logs = [l for l in self.service.list_email_logs(self.admin)
                if l["kind"] == "shortlist"]
        self.assertEqual(len(logs), 1)
        self.assertEqual(logs[0]["status"], "sent")
        sent = [m for m in self.mailer.sent if m["to_email"] == "cand@test.dev"]
        self.assertEqual(len(sent), 1)
        self.assertIn("Developer", sent[0]["subject"])
        self.assertIn(candidate["application_id"], sent[0]["body"])
        # Repeat actions do not create a second email.
        self.service.update_candidate_stage(self.admin, candidate["id"], "Phone")
        self.service._maybe_shortlist_email(self.admin["company_id"], candidate["id"])
        self.service.resend_email(self.admin, logs[0]["id"])  # already sent: no-op
        self.assertEqual(len([m for m in self.mailer.sent
                              if m["to_email"] == "cand@test.dev"]), 1)

    def test_email_queued_when_smtp_missing_then_resend(self):
        service = Service(os.path.join(self.tmp.name, "q.db"),
                          mailer=FakeMailer(not_configured=True))
        admin = service.create_company("Queue Co", "Q", "q@queue.test", "password-q1")
        service.update_settings(admin, 70, True,
                                email_from_address="jobs@queue.test",
                                email_auto_send=True)
        role = service.create_role(admin, "Dev", 1, "Python")
        service.create_candidate(admin, role["id"], "C", "c@test.dev", "", 2, "Python")
        log = [l for l in service.list_email_logs(admin) if l["kind"] == "shortlist"][0]
        self.assertEqual(log["status"], "queued")
        self.assertIn("SMTP not configured", log["error"])
        service.mailer = FakeMailer()  # SMTP now configured
        resent = service.resend_email(admin, log["id"])
        self.assertEqual(resent["status"], "sent")
        self.assertEqual(len(service.mailer.sent), 1)

    def test_email_failed_status_and_test_email_permissions(self):
        self.service.mailer = FakeMailer(fail=True)
        log = self.service.send_test_email(self.admin)
        self.assertEqual(log["status"], "failed")
        self.service.mailer = FakeMailer()
        resent = self.service.resend_email(self.admin, log["id"])
        self.assertEqual(resent["status"], "sent")
        with self.assertRaises(PermissionError):
            self.service.send_test_email(self.recruiter)
        with self.assertRaises(PermissionError):
            self.service.list_email_logs(self.recruiter)
        with self.assertRaises(PermissionError):
            self.service.resend_email(self.recruiter, log["id"])
        # Another company's admin cannot resend this log.
        with self.assertRaises(LookupError):
            self.service.resend_email(self.other, log["id"])

    def test_auto_send_off_sends_nothing(self):
        self.service.update_settings(self.admin, 70, True, email_auto_send=False)
        self.shortlisted_candidate("quiet@test.dev")
        self.assertFalse([m for m in self.mailer.sent
                          if m["to_email"] == "quiet@test.dev"])

    # -- verification + password reset --------------------------------------

    def test_verification_token_single_use_and_expiry(self):
        self.assertFalse(self.admin["email_verified"])
        token = token_from(self.mailer, "/verify-email")
        # Plain token is not stored in the DB or the email log body.
        with self.service.db() as conn:
            stored = conn.execute("SELECT token_hash FROM auth_tokens").fetchall()
            bodies = conn.execute("SELECT body FROM email_logs").fetchall()
        self.assertNotIn(token, [r[0] for r in stored])
        self.assertNotIn(token, " ".join(r[0] for r in bodies))
        user = self.service.verify_email(token)
        self.assertTrue(user["email_verified"])
        with self.assertRaises(ValueError):  # single-use
            self.service.verify_email(token)
        # Expired token is refused.
        self.service.resend_verification("admin@beta.test")
        beta_token = token_from(self.mailer, "/verify-email")
        with self.service.db() as conn:
            conn.execute("UPDATE auth_tokens SET expires_at = ? WHERE used_at IS NULL",
                         ((datetime.now(timezone.utc) - timedelta(hours=1)).isoformat(),))
        with self.assertRaises(ValueError):
            self.service.verify_email(beta_token)

    def test_unverified_login_policy(self):
        # Default: unverified may log in. With the env flag: blocked.
        token, _ = self.service.login("admin@alpha.test", "password-a1")
        self.assertTrue(token)
        with mock.patch.dict(os.environ, {"REQUIRE_EMAIL_VERIFICATION": "1"}):
            with self.assertRaises(ValueError):
                self.service.login("admin@beta.test", "password-b1")

    def test_password_reset_privacy_expiry_and_session_invalidation(self):
        session, _ = self.service.login("admin@alpha.test", "password-a1")
        sent_before = len(self.mailer.sent)
        self.service.request_password_reset("nobody@nowhere.test")  # no email, no error
        self.assertEqual(len(self.mailer.sent), sent_before)
        self.service.request_password_reset("admin@alpha.test")
        token = token_from(self.mailer, "/reset-password")
        self.service.reset_password(token, "new-password-1")
        self.assertIsNone(self.service.user_for_token(session))  # signed out
        with self.assertRaises(ValueError):
            self.service.login("admin@alpha.test", "password-a1")
        token2, _ = self.service.login("admin@alpha.test", "new-password-1")
        self.assertTrue(token2)
        with self.assertRaises(ValueError):  # reset token is single-use
            self.service.reset_password(token, "another-password-1")

    # -- export / backup / admin ---------------------------------------------

    def test_export_tenant_isolation_and_no_secrets(self):
        self.shortlisted_candidate()
        export = self.service.export_company(self.admin)
        self.assertEqual(export["company"]["name"], "Alpha Hiring")
        self.assertEqual({c["email"] for c in export["candidates"]}, {"cand@test.dev"})
        text = str(export)
        self.assertNotIn("password_hash", text)
        self.assertNotIn("token_hash", text)
        self.assertNotIn("admin@beta.test", text)
        csv_text = self.service.export_candidates_csv(self.admin)
        self.assertIn("cand@test.dev", csv_text)
        self.assertNotIn("beta", csv_text)
        with self.assertRaises(PermissionError):
            self.service.export_company(self.recruiter)
        with self.assertRaises(PermissionError):
            self.service.export_candidates_csv(self.recruiter)

    def test_backup_creation_admin_only(self):
        backup_dir = os.path.join(self.tmp.name, "backups")
        result = self.service.create_backup(self.admin, backup_dir=backup_dir)
        path = os.path.join(backup_dir, result["filename"])
        self.assertTrue(os.path.exists(path))
        self.assertGreater(result["size_bytes"], 0)
        conn = sqlite3.connect(path)  # backup is a readable SQLite database
        self.assertEqual(
            conn.execute("SELECT COUNT(*) FROM companies").fetchone()[0], 2)
        conn.close()
        with self.assertRaises(PermissionError):
            self.service.create_backup(self.recruiter, backup_dir=backup_dir)

    def test_admin_dashboard_counts_and_permissions(self):
        self.shortlisted_candidate()
        self.service.create_candidate(
            self.admin, self.role["id"], "Weak", "weak@test.dev", "", 0, "Cooking")
        stats = self.service.admin_dashboard(self.admin)
        self.assertEqual(stats["roles"], 1)
        self.assertEqual(stats["candidates"], 2)
        self.assertEqual(stats["users"], 2)
        self.assertEqual(stats["candidates_by_status"]["shortlisted"], 1)
        self.assertEqual(stats["candidates_by_status"]["rejected"], 1)
        self.assertGreaterEqual(stats["emails_by_status"].get("sent", 0), 1)
        self.assertEqual(stats["recent_candidates"][0]["name"], "Weak")
        with self.assertRaises(PermissionError):
            self.service.admin_dashboard(self.recruiter)

    def test_login_rate_limiting(self):
        for _ in range(5):
            with self.assertRaises(ValueError):
                self.service.login("admin@alpha.test", "wrong-password",
                                   ip="203.0.113.9")
        # Even the correct password is refused inside the window.
        with self.assertRaises(ValueError) as ctx:
            self.service.login("admin@alpha.test", "password-a1", ip="203.0.113.9")
        self.assertIn("Too many failed", str(ctx.exception))
        # Old failures outside the window no longer count.
        with self.service.db() as conn:
            conn.execute(
                "UPDATE login_attempts SET attempted_at = ?",
                ((datetime.now(timezone.utc) - timedelta(hours=1)).isoformat(),))
        token, _ = self.service.login("admin@alpha.test", "password-a1",
                                      ip="203.0.113.9")
        self.assertTrue(token)


if __name__ == "__main__":
    unittest.main()
