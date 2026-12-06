"""Phase 1 tests. Run from the project folder: python3 -m unittest discover -s tests -v"""

import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from app import Service, screen_candidate  # noqa: E402


class Phase1Test(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.service = Service(os.path.join(self.tmp.name, "test.db"))
        # Two separate companies with synthetic data only.
        self.admin_a = self.service.create_company(
            "Alpha Hiring", "Admin A", "admin@alpha.test", "password-a1")
        self.admin_b = self.service.create_company(
            "Beta Hiring", "Admin B", "admin@beta.test", "password-b1")
        self.recruiter_a = self.service.create_user(
            self.admin_a, "Recruiter A", "recruiter@alpha.test",
            "password-r1", "recruiter")
        self.role_a = self.service.create_role(self.admin_a, "Developer", 2, "Python, SQL")
        self.role_b = self.service.create_role(self.admin_b, "Designer", 1, "Figma")
        self.candidate_a = self.service.create_candidate(
            self.admin_a, self.role_a["id"], "Candidate A", "cand-a@test.dev",
            "111", 3, "Python, SQL", "resume")
        self.candidate_b = self.service.create_candidate(
            self.admin_b, self.role_b["id"], "Candidate B", "cand-b@test.dev",
            "222", 2, "Figma", "resume")

    def tearDown(self):
        self.tmp.cleanup()

    def test_signup_login_logout_and_wrong_password(self):
        token, user = self.service.login("admin@alpha.test", "password-a1")
        self.assertEqual(user["company_name"], "Alpha Hiring")
        self.assertEqual(self.service.user_for_token(token)["email"], "admin@alpha.test")
        self.service.logout(token)
        self.assertIsNone(self.service.user_for_token(token))
        with self.assertRaises(ValueError):
            self.service.login("admin@alpha.test", "wrong-password")

    def test_duplicate_email_rejected(self):
        with self.assertRaises(ValueError):
            self.service.create_company("Copy Co", "Copy", "admin@alpha.test", "password-x1")
        with self.assertRaises(ValueError):
            self.service.create_user(self.admin_a, "Copy", "admin@beta.test",
                                     "password-x1", "recruiter")

    def test_passwords_are_not_stored_plain(self):
        with self.service.db() as conn:
            stored = conn.execute(
                "SELECT password_hash FROM users WHERE email = 'admin@alpha.test'"
            ).fetchone()[0]
        self.assertNotIn("password-a1", stored)
        self.assertTrue(stored.startswith("pbkdf2_sha256$"))

    def test_tenant_isolation_roles_candidates_users_settings(self):
        # Lists only ever show the actor's own company.
        self.assertEqual([r["title"] for r in self.service.list_roles(self.admin_a)],
                         ["Developer"])
        self.assertEqual([c["name"] for c in self.service.list_candidates(self.admin_a)],
                         ["Candidate A"])
        self.assertEqual(
            {u["email"] for u in self.service.list_users(self.admin_a)},
            {"admin@alpha.test", "recruiter@alpha.test"})
        # Guessing another company's IDs does not work for read/update/delete.
        with self.assertRaises(LookupError):
            self.service.get_role(self.admin_a, self.role_b["id"])
        with self.assertRaises(LookupError):
            self.service.update_role(self.admin_a, self.role_b["id"], "Hacked", 0, "")
        with self.assertRaises(LookupError):
            self.service.delete_role(self.admin_a, self.role_b["id"])
        with self.assertRaises(LookupError):
            self.service.get_candidate(self.admin_a, self.candidate_b["id"])
        with self.assertRaises(LookupError):
            self.service.update_candidate_stage(self.admin_a, self.candidate_b["id"], "Hired")
        with self.assertRaises(LookupError):
            self.service.delete_candidate(self.admin_a, self.candidate_b["id"])
        with self.assertRaises(LookupError):
            self.service.delete_user(self.admin_a, self.admin_b["id"])
        # Settings are per-company: changing A leaves B untouched.
        self.service.update_settings(self.admin_a, 90, False)
        self.assertEqual(self.service.get_settings(self.admin_a)["min_score"], 90)
        self.assertEqual(self.service.get_settings(self.admin_b)["min_score"], 70)
        # Company B's data is unchanged after all attempts above.
        self.assertEqual(self.service.get_role(self.admin_b, self.role_b["id"])["title"],
                         "Designer")
        self.assertEqual(
            self.service.get_candidate(self.admin_b, self.candidate_b["id"])["stage"],
            "Screening")

    def test_recruiter_permissions(self):
        recruiter = self.recruiter_a
        # Recruiter CAN manage roles/candidates/stages in their company.
        role = self.service.create_role(recruiter, "Support", 1, "Excel")
        candidate = self.service.create_candidate(
            recruiter, role["id"], "Cand", "cand@test.dev", "", 2, "Excel")
        moved = self.service.update_candidate_stage(recruiter, candidate["id"], "Phone")
        self.assertEqual(moved["stage"], "Phone")
        # Recruiter CANNOT manage users/settings or delete records.
        with self.assertRaises(PermissionError):
            self.service.create_user(recruiter, "X", "x@test.dev", "password-x1", "admin")
        with self.assertRaises(PermissionError):
            self.service.list_users(recruiter)
        with self.assertRaises(PermissionError):
            self.service.delete_user(recruiter, self.admin_a["id"])
        with self.assertRaises(PermissionError):
            self.service.update_settings(recruiter, 10, True)
        with self.assertRaises(PermissionError):
            self.service.delete_role(recruiter, role["id"])
        with self.assertRaises(PermissionError):
            self.service.delete_candidate(recruiter, candidate["id"])

    def test_screening_experience_and_skill_only(self):
        # Matching experience + skills shortlists, whatever location/education say.
        candidate = self.service.create_candidate(
            self.admin_a, self.role_a["id"], "Far Away", "far@test.dev", "",
            4, "Python, SQL", "Lives in another city. No degree mentioned.")
        self.assertEqual(candidate["screening_status"], "shortlisted")
        # Location/education match cannot rescue weak experience/skills.
        weak = self.service.create_candidate(
            self.admin_a, self.role_a["id"], "Local Grad", "local@test.dev", "",
            0, "Cooking", "Lives next door. Top university degree.")
        self.assertEqual(weak["screening_status"], "rejected")
        self.assertIn("Experience", weak["screening_reason"])
        # Pure function check: missing skill is named in the reason.
        result = screen_candidate(2, "Python, SQL", 3, "Python")
        self.assertIn("sql", result["reason"])

    def test_apply_and_track_privacy(self):
        application_id = self.service.apply_public(
            "alpha-hiring", self.role_a["id"], "Applicant", "apply@test.dev",
            "999", 3, "Python, SQL", "resume text")
        tracked = self.service.track_public("alpha-hiring", "apply@test.dev", application_id)
        self.assertEqual(tracked["status"], "shortlisted")
        self.assertEqual(tracked["role_title"], "Developer")
        # No scores or internal fields are exposed.
        self.assertNotIn("screening_score", tracked)
        self.assertNotIn("score", tracked)
        # Wrong email, wrong ID, and another company's slug all find nothing.
        self.assertIsNone(self.service.track_public(
            "alpha-hiring", "other@test.dev", application_id))
        self.assertIsNone(self.service.track_public(
            "alpha-hiring", "apply@test.dev", "APP-00000000"))
        self.assertIsNone(self.service.track_public(
            "beta-hiring", "apply@test.dev", application_id))
        # Applying to another company's role through this slug is refused.
        with self.assertRaises(LookupError):
            self.service.apply_public("alpha-hiring", self.role_b["id"], "X",
                                      "x@test.dev", "", 5, "Figma")


if __name__ == "__main__":
    unittest.main()
