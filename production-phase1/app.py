"""
HireSift - Production

A small, dependency-free Python app:
- Company signup/login with hashed passwords and server-side sessions
- Separate data for every company (multi-tenancy by company_id)
- Admin / recruiter permissions, enforced on the server
- Roles, candidates, and screening on experience + skill only
- Public Apply / Track pages scoped by company slug
- Email sending (SMTP), verification + password-reset tokens
- Privacy/terms pages, company export, server backup, admin dashboard
- Plans/trials/limits, Razorpay test-mode links + signed webhooks, landing page

Run:  python3 app.py
Then open http://127.0.0.1:8000
Backup:  python3 app.py backup
Demo:    ALLOW_DEMO_SEED=1 python3 app.py demo-seed  (local synthetic data only)
"""

import csv
import hashlib
import hmac
import html
import io
import json
import os
import re
import secrets
import smtplib
import sqlite3
import sys
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from email.utils import formataddr
from http import cookies
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, unquote, urlparse

# ---------------------------------------------------------------------------
# Small helpers
# ---------------------------------------------------------------------------

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
STAGES = ["Applied", "Screening", "Phone", "Technical", "Panel", "Offer", "Hired", "Rejected"]


def _env_int(name, default):
    try:
        return max(0, int(os.environ.get(name, default)))
    except ValueError:
        return default


def get_plans():
    """Example, changeable plan defaults. Rahul has not chosen final pricing.

    Prices/limits come from environment variables so he can change them
    without editing code. Amounts are monthly prices in PLAN_CURRENCY.
    """
    return {
        "starter": {
            "name": "Starter",
            "price": _env_int("PLAN_STARTER_PRICE", 299),
            "users": _env_int("PLAN_STARTER_USERS", 3),
            "roles": _env_int("PLAN_STARTER_ROLES", 5),
            "candidates_per_month": _env_int("PLAN_STARTER_CANDIDATES_PER_MONTH", 100),
        },
        "growth": {
            "name": "Growth",
            "price": _env_int("PLAN_GROWTH_PRICE", 999),
            "users": _env_int("PLAN_GROWTH_USERS", 10),
            "roles": _env_int("PLAN_GROWTH_ROLES", 20),
            "candidates_per_month": _env_int("PLAN_GROWTH_CANDIDATES_PER_MONTH", 500),
        },
    }


def now_iso():
    return datetime.now(timezone.utc).isoformat()


def slugify(text):
    """Turn 'Acme Hiring Pvt Ltd' into 'acme-hiring-pvt-ltd'."""
    slug = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return slug or "company"


def clean_email(email):
    email = (email or "").strip().lower()
    if not EMAIL_RE.match(email):
        raise ValueError("Enter a valid email address.")
    return email


def require_text(value, label):
    value = (value or "").strip()
    if not value:
        raise ValueError(f"{label} is required.")
    return value


def require_number(value, label):
    try:
        number = float(value)
    except (TypeError, ValueError):
        raise ValueError(f"{label} must be a number.")
    if number < 0:
        raise ValueError(f"{label} cannot be negative.")
    return number


def hash_password(password):
    """Hash a password with PBKDF2. Plain passwords are never stored."""
    if len(password or "") < 8:
        raise ValueError("Password must be at least 8 characters.")
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, 200_000)
    return f"pbkdf2_sha256$200000${salt.hex()}${digest.hex()}"


def check_password(password, stored):
    try:
        _, rounds, salt_hex, digest_hex = stored.split("$")
        digest = hashlib.pbkdf2_hmac(
            "sha256", (password or "").encode(), bytes.fromhex(salt_hex), int(rounds)
        )
        return hmac.compare_digest(digest.hex(), digest_hex)
    except (ValueError, AttributeError):
        return False


def parse_skills(text):
    """'Python, SQL , Excel' -> {'python', 'sql', 'excel'}"""
    return {part.strip().lower() for part in (text or "").split(",") if part.strip()}


def screen_candidate(required_experience, required_skills, experience, skills,
                     min_score=70, auto_reject=True):
    """
    Screen on experience + skill ONLY.
    Location and education are never read here.
    Score: 50 points for experience + 50 points for required skills matched.
    """
    required = parse_skills(required_skills)
    have = parse_skills(skills)
    matched = required & have
    missing = sorted(required - have)

    if required_experience > 0:
        experience_points = 50 * min(experience / required_experience, 1)
    else:
        experience_points = 50
    skill_points = 50 * (len(matched) / len(required)) if required else 50
    score = round(experience_points + skill_points)

    reasons = []
    if experience < required_experience:
        reasons.append(
            f"Experience {experience:g} years is below required {required_experience:g} years."
        )
    if missing:
        reasons.append("Missing skills: " + ", ".join(missing) + ".")

    # Shortlist only when experience matches AND every required skill is
    # present AND the score clears the company's minimum.
    suitable = experience >= required_experience and not missing and score >= min_score
    if suitable:
        return {"status": "shortlisted", "score": score,
                "reason": "Experience and skills match the role."}
    status = "rejected" if auto_reject else "needs_review"
    if not reasons:
        reasons.append(f"Score {score} is below the minimum {min_score}.")
    return {"status": status, "score": score, "reason": " ".join(reasons)}


# ---------------------------------------------------------------------------
# Database + business logic
# Every company-owned table has company_id, and every query below filters
# by the signed-in user's company_id. That is what keeps companies apart,
# even if someone guesses another company's record id.
# ---------------------------------------------------------------------------

DEFAULT_EMAIL_SUBJECT = "You are shortlisted for {role_title} at {company_name}"
DEFAULT_EMAIL_BODY = (
    "Hi {candidate_name},\n\n"
    "Good news: you are shortlisted for the {role_title} role at {company_name}. "
    "Our team will contact you with the next steps.\n\n"
    "Your Application ID is {application_id}.\n"
)

SCHEMA = """
CREATE TABLE IF NOT EXISTS companies (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    plan TEXT NOT NULL DEFAULT 'starter',
    subscription_status TEXT NOT NULL DEFAULT 'trialing',
    trial_ends_at TEXT,
    current_period_ends_at TEXT,
    provider_customer_id TEXT NOT NULL DEFAULT '',
    provider_subscription_id TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS billing_events (
    id INTEGER PRIMARY KEY,
    company_id INTEGER REFERENCES companies(id),
    provider TEXT NOT NULL DEFAULT '',
    event_id TEXT NOT NULL UNIQUE,
    event_type TEXT NOT NULL,
    status TEXT NOT NULL,
    plan TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    company_id INTEGER NOT NULL REFERENCES companies(id),
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'recruiter')),
    email_verified_at TEXT,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    csrf_token TEXT NOT NULL,
    expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
    company_id INTEGER PRIMARY KEY REFERENCES companies(id),
    min_score INTEGER NOT NULL DEFAULT 70,
    auto_reject INTEGER NOT NULL DEFAULT 1,
    email_from_name TEXT NOT NULL DEFAULT '',
    email_from_address TEXT NOT NULL DEFAULT '',
    email_auto_send INTEGER NOT NULL DEFAULT 0,
    email_subject_template TEXT NOT NULL DEFAULT '',
    email_body_template TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS email_logs (
    id INTEGER PRIMARY KEY,
    company_id INTEGER NOT NULL REFERENCES companies(id),
    candidate_id INTEGER REFERENCES candidates(id),
    kind TEXT NOT NULL,
    to_email TEXT NOT NULL,
    from_name TEXT NOT NULL DEFAULT '',
    from_address TEXT NOT NULL DEFAULT '',
    subject TEXT NOT NULL,
    body TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('queued', 'sent', 'failed')),
    error TEXT NOT NULL DEFAULT '',
    dedupe_key TEXT UNIQUE,
    attempts INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    sent_at TEXT
);
CREATE TABLE IF NOT EXISTS auth_tokens (
    id INTEGER PRIMARY KEY,
    company_id INTEGER NOT NULL REFERENCES companies(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    kind TEXT NOT NULL CHECK (kind IN ('verify', 'reset')),
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TEXT NOT NULL,
    used_at TEXT,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS login_attempts (
    id INTEGER PRIMARY KEY,
    email TEXT NOT NULL,
    ip TEXT NOT NULL DEFAULT '',
    success INTEGER NOT NULL DEFAULT 0,
    attempted_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS roles (
    id INTEGER PRIMARY KEY,
    company_id INTEGER NOT NULL REFERENCES companies(id),
    title TEXT NOT NULL,
    required_experience REAL NOT NULL DEFAULT 0,
    required_skills TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS candidates (
    id INTEGER PRIMARY KEY,
    company_id INTEGER NOT NULL REFERENCES companies(id),
    role_id INTEGER NOT NULL REFERENCES roles(id),
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    phone TEXT NOT NULL DEFAULT '',
    experience_years REAL NOT NULL DEFAULT 0,
    skills TEXT NOT NULL DEFAULT '',
    resume_text TEXT NOT NULL DEFAULT '',
    stage TEXT NOT NULL DEFAULT 'Applied',
    screening_status TEXT NOT NULL,
    screening_score INTEGER NOT NULL,
    screening_reason TEXT NOT NULL,
    application_id TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL
);
"""


class SmtpMailer:
    """Send one email through SMTP settings from environment variables.

    Raises RuntimeError('SMTP not configured...') when SMTP_HOST is missing,
    so the caller can log the email as queued instead of pretending it sent.
    Tests inject a fake mailer with the same send(message) shape.
    """

    def send(self, message):
        host = os.environ.get("SMTP_HOST", "").strip()
        if not host:
            raise RuntimeError("SMTP not configured (set SMTP_HOST and related variables).")
        if not message.get("from_address"):
            raise RuntimeError("No from address configured for this company.")
        port = int(os.environ.get("SMTP_PORT", "587"))
        email = EmailMessage()
        email["From"] = formataddr((message.get("from_name") or "", message["from_address"]))
        email["To"] = message["to_email"]
        email["Subject"] = message["subject"]
        email.set_content(message["body"])
        if os.environ.get("SMTP_USE_SSL") == "1":
            server = smtplib.SMTP_SSL(host, port, timeout=20)
        else:
            server = smtplib.SMTP(host, port, timeout=20)
        with server:
            if os.environ.get("SMTP_USE_TLS", "1") == "1" and os.environ.get("SMTP_USE_SSL") != "1":
                server.starttls()
            username = os.environ.get("SMTP_USERNAME", "")
            if username:
                server.login(username, os.environ.get("SMTP_PASSWORD", ""))
            server.send_message(email)


class Service:
    """All app logic. The web layer below is only forms + pages."""

    def __init__(self, db_path, mailer=None, base_url=None, dev_outbox=None):
        self.db_path = db_path
        self.mailer = mailer or SmtpMailer()
        self.base_url = (base_url or os.environ.get(
            "APP_BASE_URL", "http://127.0.0.1:8000")).rstrip("/")
        # Local-dev only: when set, a copy of each email (including auth
        # links) is appended to this file so Rahul can test without SMTP.
        self.dev_outbox = dev_outbox or os.environ.get("DEV_EMAIL_OUTBOX", "")
        if db_path != ":memory:":
            os.makedirs(os.path.dirname(os.path.abspath(db_path)), exist_ok=True)
        with self.db() as conn:
            conn.executescript(SCHEMA)
            self._migrate(conn)

    @staticmethod
    def _migrate(conn):
        """Add Phase 2 columns to a Phase 1 database, if needed."""
        def columns(table):
            return {row[1] for row in conn.execute(f"PRAGMA table_info({table})")}

        if "email_verified_at" not in columns("users"):
            conn.execute("ALTER TABLE users ADD COLUMN email_verified_at TEXT")
            # Existing Phase 1 users are marked verified so nobody is locked out.
            conn.execute("UPDATE users SET email_verified_at = created_at")
        company_columns = {
            "plan": "TEXT NOT NULL DEFAULT 'starter'",
            "subscription_status": "TEXT NOT NULL DEFAULT 'trialing'",
            "trial_ends_at": "TEXT",
            "current_period_ends_at": "TEXT",
            "provider_customer_id": "TEXT NOT NULL DEFAULT ''",
            "provider_subscription_id": "TEXT NOT NULL DEFAULT ''",
        }
        existing_company = columns("companies")
        for name, definition in company_columns.items():
            if name not in existing_company:
                conn.execute(f"ALTER TABLE companies ADD COLUMN {name} {definition}")
        # Existing companies get a fresh trial window at migration time so
        # upgrading to Phase 3 does not suddenly lock anyone out.
        trial_end = (datetime.now(timezone.utc) + timedelta(
            days=_env_int("PLAN_TRIAL_DAYS", 14))).isoformat()
        conn.execute(
            "UPDATE companies SET trial_ends_at = COALESCE(trial_ends_at, ?),"
            " current_period_ends_at = COALESCE(current_period_ends_at, ?)",
            (trial_end, trial_end))
        settings_columns = {
            "email_from_name": "TEXT NOT NULL DEFAULT ''",
            "email_from_address": "TEXT NOT NULL DEFAULT ''",
            "email_auto_send": "INTEGER NOT NULL DEFAULT 0",
            "email_subject_template": "TEXT NOT NULL DEFAULT ''",
            "email_body_template": "TEXT NOT NULL DEFAULT ''",
        }
        existing = columns("settings")
        for name, definition in settings_columns.items():
            if name not in existing:
                conn.execute(f"ALTER TABLE settings ADD COLUMN {name} {definition}")

    @contextmanager
    def db(self):
        conn = sqlite3.connect(self.db_path)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        try:
            yield conn
            conn.commit()
        finally:
            conn.close()

    # -- companies, users, sessions ----------------------------------------

    def create_company(self, company_name, admin_name, email, password):
        """Signup: create the company and its first admin user together."""
        company_name = require_text(company_name, "Company name")
        admin_name = require_text(admin_name, "Your name")
        email = clean_email(email)
        password_hash = hash_password(password)
        with self.db() as conn:
            if conn.execute("SELECT 1 FROM users WHERE email = ?", (email,)).fetchone():
                raise ValueError("An account with this email already exists. Please log in.")
            slug = slugify(company_name)
            base, number = slug, 2
            while conn.execute("SELECT 1 FROM companies WHERE slug = ?", (slug,)).fetchone():
                slug = f"{base}-{number}"
                number += 1
            trial_end = (datetime.now(timezone.utc) + timedelta(
                days=_env_int("PLAN_TRIAL_DAYS", 14))).isoformat()
            company_id = conn.execute(
                "INSERT INTO companies (name, slug, plan, subscription_status,"
                " trial_ends_at, current_period_ends_at, created_at)"
                " VALUES (?, ?, 'starter', 'trialing', ?, ?, ?)",
                (company_name, slug, trial_end, trial_end, now_iso()),
            ).lastrowid
            conn.execute("INSERT INTO settings (company_id) VALUES (?)", (company_id,))
            user_id = conn.execute(
                "INSERT INTO users (company_id, name, email, password_hash, role, created_at)"
                " VALUES (?, ?, ?, ?, 'admin', ?)",
                (company_id, admin_name, email, password_hash, now_iso()),
            ).lastrowid
        user = self._user_by_id(user_id)
        self._send_auth_email(user, "verify")  # queued/logged if SMTP is not set up
        return user

    def login(self, email, password, ip=""):
        """Return (session_token, user). Only the token hash is stored.

        Rate limit: after LOGIN_MAX_ATTEMPTS failures (default 5) for the
        same email or IP inside LOGIN_WINDOW_MINUTES (default 15), further
        attempts are refused until the window passes.
        Verification policy: unverified users may log in (with a banner)
        unless REQUIRE_EMAIL_VERIFICATION=1, which production should set.
        """
        email = clean_email(email)
        self._check_login_rate_limit(email, ip)
        with self.db() as conn:
            row = conn.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
            if not row or not check_password(password, row["password_hash"]):
                conn.execute(
                    "INSERT INTO login_attempts (email, ip, success, attempted_at)"
                    " VALUES (?, ?, 0, ?)", (email, ip or "", now_iso()))
                conn.commit()
                raise ValueError("Wrong email or password.")
            if (os.environ.get("REQUIRE_EMAIL_VERIFICATION") == "1"
                    and not row["email_verified_at"]):
                raise ValueError(
                    "Please verify your email first. Use the link we emailed you, "
                    "or request a new verification email.")
            conn.execute(
                "INSERT INTO login_attempts (email, ip, success, attempted_at)"
                " VALUES (?, ?, 1, ?)", (email, ip or "", now_iso()))
            conn.execute(
                "DELETE FROM login_attempts WHERE email = ? AND success = 0", (email,))
            token = secrets.token_urlsafe(32)
            days = int(os.environ.get("SESSION_DAYS", "7"))
            expires = (datetime.now(timezone.utc) + timedelta(days=days)).isoformat()
            conn.execute(
                "INSERT INTO sessions (token_hash, user_id, csrf_token, expires_at)"
                " VALUES (?, ?, ?, ?)",
                (hashlib.sha256(token.encode()).hexdigest(), row["id"],
                 secrets.token_urlsafe(24), expires),
            )
        return token, self._user_by_id(row["id"])

    def logout(self, token):
        if token:
            with self.db() as conn:
                conn.execute(
                    "DELETE FROM sessions WHERE token_hash = ?",
                    (hashlib.sha256(token.encode()).hexdigest(),),
                )

    def user_for_token(self, token):
        """Resolve a session cookie to its user, or None if expired/invalid."""
        if not token:
            return None
        token_hash = hashlib.sha256(token.encode()).hexdigest()
        with self.db() as conn:
            row = conn.execute(
                "SELECT u.*, c.name AS company_name, c.slug AS company_slug,"
                " s.csrf_token, s.expires_at FROM sessions s"
                " JOIN users u ON u.id = s.user_id"
                " JOIN companies c ON c.id = u.company_id"
                " WHERE s.token_hash = ?",
                (token_hash,),
            ).fetchone()
            if not row:
                return None
            if row["expires_at"] <= now_iso():
                conn.execute("DELETE FROM sessions WHERE token_hash = ?", (token_hash,))
                return None
        return self._public_user(row, csrf_token=row["csrf_token"])

    def _user_by_id(self, user_id):
        with self.db() as conn:
            row = conn.execute(
                "SELECT u.*, c.name AS company_name, c.slug AS company_slug FROM users u"
                " JOIN companies c ON c.id = u.company_id WHERE u.id = ?",
                (user_id,),
            ).fetchone()
        return self._public_user(row) if row else None

    @staticmethod
    def _public_user(row, csrf_token=None):
        user = {key: row[key] for key in
                ("id", "company_id", "name", "email", "role", "company_name", "company_slug")}
        user["email_verified"] = bool(row["email_verified_at"])
        if csrf_token:
            user["csrf_token"] = csrf_token
        return user

    @staticmethod
    def require_admin(actor):
        if actor["role"] != "admin":
            raise PermissionError("Only an admin can do this.")


    # -- Phase 3: plans, trials, limits, payment-ready billing --------------
    # Example prices/limits are configurable by env vars (see get_plans).
    # Razorpay is the chosen provider, test mode only for this college
    # project. Checkout redirects to dashboard-created test Payment Links
    # (no outbound API call, so PythonAnywhere free can use it). Webhooks
    # only change state after HMAC verification. Card details never stored.

    def _company_row(self, company_id):
        with self.db() as conn:
            row = conn.execute(
                "SELECT * FROM companies WHERE id = ?", (company_id,)).fetchone()
        if not row:
            raise LookupError("Company not found.")
        return dict(row)

    @staticmethod
    def _effective_status(company):
        """Stored status, with trial/paid period expiry applied."""
        status = company.get("subscription_status") or "trialing"
        now = now_iso()
        if status == "trialing" and company.get("trial_ends_at") \
                and company["trial_ends_at"] <= now:
            return "expired"
        if status == "active" and company.get("current_period_ends_at") \
                and company["current_period_ends_at"] <= now:
            return "expired"
        return status

    def _usage(self, company_id):
        month_start = datetime.now(timezone.utc).replace(
            day=1, hour=0, minute=0, second=0, microsecond=0).isoformat()
        with self.db() as conn:
            return {
                "users": conn.execute(
                    "SELECT COUNT(*) FROM users WHERE company_id = ?",
                    (company_id,)).fetchone()[0],
                "roles": conn.execute(
                    "SELECT COUNT(*) FROM roles WHERE company_id = ?",
                    (company_id,)).fetchone()[0],
                "candidates_per_month": conn.execute(
                    "SELECT COUNT(*) FROM candidates WHERE company_id = ?"
                    " AND created_at >= ?", (company_id, month_start)).fetchone()[0],
            }

    def billing_status(self, actor):
        """Admin-only plan/status/usage view for the actor's own company."""
        self.require_admin(actor)
        company = self._company_row(actor["company_id"])
        plans = get_plans()
        plan_key = company.get("plan") if company.get("plan") in plans else "starter"
        return {
            "company_id": company["id"],
            "plan": plan_key,
            "plan_details": plans[plan_key],
            "plans": plans,
            "currency": os.environ.get("PLAN_CURRENCY", "INR"),
            "status": self._effective_status(company),
            "stored_status": company.get("subscription_status"),
            "trial_ends_at": company.get("trial_ends_at"),
            "current_period_ends_at": company.get("current_period_ends_at"),
            "usage": self._usage(company["id"]),
            "payments_configured": self._payments_configured(),
            "provider": "razorpay",
        }

    def _ensure_can_create(self, company_id, resource):
        """Block new records when expired/cancelled/past-due or over limit.

        Viewing and export stay allowed, so a company never loses access to
        its existing data just because a trial or payment period ended.
        """
        company = self._company_row(company_id)
        status = self._effective_status(company)
        if status not in ("trialing", "active"):
            raise ValueError(
                f"Your subscription is {status}. Existing data can still be "
                "viewed and exported, but new records are paused until an "
                "admin renews or upgrades the plan on the Billing page.")
        plans = get_plans()
        plan = plans.get(company.get("plan"), plans["starter"])
        usage = self._usage(company_id)
        labels = {"users": "users", "roles": "roles",
                  "candidates_per_month": "candidates this month"}
        if usage[resource] >= plan[resource]:
            raise ValueError(
                f"Plan limit reached: {usage[resource]}/{plan[resource]} "
                f"{labels[resource]} on the {plan['name']} plan. "
                "An admin can upgrade on the Billing page.")

    @staticmethod
    def _razorpay_link(plan_key):
        return os.environ.get(
            f"RAZORPAY_{plan_key.upper()}_PAYMENT_LINK_URL", "").strip()

    @classmethod
    def _payments_configured(cls, plan_key=None):
        """True only for Razorpay TEST mode with a link + webhook secret.

        RAZORPAY_KEY_SECRET is reserved for future server-side API calls and
        is not needed for dashboard Payment Links. Live keys are refused in
        this college version so a demo can never take real money by mistake.
        """
        key_id = os.environ.get("RAZORPAY_KEY_ID", "").strip()
        secret = (os.environ.get("RAZORPAY_WEBHOOK_SECRET", "").strip()
                  or os.environ.get("PAYMENT_WEBHOOK_SECRET", "").strip())
        plans = [plan_key] if plan_key else list(get_plans())
        return bool(key_id.startswith("rzp_test_") and secret
                    and any(cls._razorpay_link(plan) for plan in plans))

    def start_checkout(self, actor, plan_key):
        """Redirect an admin to a Razorpay test-mode Payment Link.

        The link is created by Rahul in Razorpay Dashboard (Test Mode), so
        this app makes no outbound Razorpay API call. A pending checkout
        reference is stored server-side; a webhook can be matched to this
        company by that reference, by merchant-set notes, or by a stored
        Razorpay subscription/customer id. No fake payment is recorded as
        paid when Razorpay is unconfigured.
        """
        self.require_admin(actor)
        if plan_key not in get_plans():
            raise ValueError("Unknown plan.")
        key_id = os.environ.get("RAZORPAY_KEY_ID", "").strip()
        if key_id and not key_id.startswith("rzp_test_"):
            return {"configured": False, "checkout_url": None,
                    "message": "Live Razorpay keys are disabled in this "
                               "college version. Use Test Mode only. No "
                               "payment was taken and your plan was not changed."}
        checkout_url = self._razorpay_link(plan_key)
        if not self._payments_configured(plan_key) or not checkout_url:
            return {"configured": False, "checkout_url": None,
                    "message": "Razorpay test mode is not configured yet. "
                               "No payment was taken and your plan was not changed."}
        if not checkout_url.startswith("https://"):
            raise ValueError("Razorpay Payment Link URL must start with https://")
        reference = "co_" + secrets.token_hex(12)  # fits Razorpay reference_id
        with self.db() as conn:
            conn.execute(
                "INSERT INTO billing_events (company_id, provider, event_id,"
                " event_type, status, plan, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                (actor["company_id"], "razorpay", reference,
                 "checkout.started", "started", plan_key, now_iso()))
        return {"configured": True, "checkout_url": checkout_url,
                "reference_id": reference,
                "message": "Redirecting to Razorpay Test Mode checkout."}

    def handle_payment_webhook(self, raw_body, signature, event_id_header=None):
        """Verify and apply a Razorpay webhook, idempotently.

        Razorpay signs the exact raw body with HMAC-SHA256 using the webhook
        secret and sends X-Razorpay-Signature plus X-Razorpay-Event-Id.
        Company mapping is trusted only from: a stored Razorpay
        subscription/customer id, merchant-set notes (company_id/plan), or a
        pending checkout reference stored by start_checkout. A shared
        dashboard link with none of those is logged as ignored, never guessed
        from a customer email/name.
        """
        secret = (os.environ.get("RAZORPAY_WEBHOOK_SECRET", "")
                  or os.environ.get("PAYMENT_WEBHOOK_SECRET", ""))
        if not secret:
            raise ValueError("Razorpay webhook is not configured yet.")
        if isinstance(raw_body, str):
            raw_body = raw_body.encode()
        expected = hmac.new(secret.encode(), raw_body, hashlib.sha256).hexdigest()
        provided = (signature or "").strip().removeprefix("sha256=")
        if not hmac.compare_digest(expected, provided):
            raise PermissionError("Invalid webhook signature.")
        try:
            event = json.loads(raw_body.decode())
        except (ValueError, UnicodeDecodeError):
            raise ValueError("Webhook body must be JSON.")
        event_type = str(event.get("event") or event.get("type") or "")
        if not event_type:
            raise ValueError("Webhook needs an event type.")
        event_id = str(event_id_header or event.get("id")
                       or event.get("event_id")
                       or "rzp_" + hashlib.sha256(raw_body).hexdigest())
        with self.db() as conn:
            if conn.execute("SELECT 1 FROM billing_events WHERE event_id = ?",
                            (event_id,)).fetchone():
                return {"duplicate": True, "event_id": event_id}

        payload = event.get("payload") or {}
        def entity(name):
            value = (payload.get(name) or {}).get("entity") or {}
            return value if isinstance(value, dict) else {}
        subscription = entity("subscription")
        payment = entity("payment")
        payment_link = entity("payment_link")
        legacy = event.get("data") if isinstance(event.get("data"), dict) else {}

        notes = {}
        for source in (subscription, payment_link, payment):
            if isinstance(source.get("notes"), dict):
                notes.update(source["notes"])
        if isinstance(legacy.get("notes"), dict):
            notes.update(legacy["notes"])

        subscription_id = str(subscription.get("id")
                              or legacy.get("provider_subscription_id") or "")
        customer_id = str(subscription.get("customer_id")
                          or payment.get("customer_id")
                          or legacy.get("provider_customer_id") or "")
        reference = str(payment_link.get("reference_id")
                        or notes.get("checkout_reference")
                        or notes.get("reference_id") or "")

        company = None
        pending_plan = ""
        with self.db() as conn:
            if subscription_id:
                row = conn.execute(
                    "SELECT * FROM companies WHERE provider_subscription_id = ?",
                    (subscription_id,)).fetchone()
                company = dict(row) if row else None
            if not company and customer_id:
                row = conn.execute(
                    "SELECT * FROM companies WHERE provider_customer_id = ?",
                    (customer_id,)).fetchone()
                company = dict(row) if row else None
            if reference:
                row = conn.execute(
                    "SELECT company_id, plan FROM billing_events"
                    " WHERE event_id = ? AND event_type = 'checkout.started'",
                    (reference,)).fetchone()
                if row:
                    pending_plan = row["plan"]
                    if company and company["id"] != row["company_id"]:
                        raise ValueError("Webhook company mapping conflict.")
                    if not company:
                        company = self._company_row(row["company_id"])
        notes_company = notes.get("company_id") or legacy.get("company_id")
        if notes_company:
            try:
                notes_company_id = int(notes_company)
            except (TypeError, ValueError):
                raise ValueError("Invalid company_id in webhook notes.")
            if company and company["id"] != notes_company_id:
                raise ValueError("Webhook company mapping conflict.")
            if not company:
                company = self._company_row(notes_company_id)

        # Plan from merchant notes, Razorpay plan_id env mapping, the pending
        # checkout, a configured Payment Link id, or the company's plan.
        plan_key = str(notes.get("plan") or legacy.get("plan") or "")
        razorpay_plan_id = str(subscription.get("plan_id") or "")
        if not plan_key and razorpay_plan_id:
            for key in get_plans():
                if os.environ.get(f"RAZORPAY_{key.upper()}_PLAN_ID", "").strip() \
                        == razorpay_plan_id:
                    plan_key = key
                    break
        if not plan_key:
            plan_key = pending_plan
        if not plan_key and payment_link.get("id"):
            for key in get_plans():
                if os.environ.get(
                        f"RAZORPAY_{key.upper()}_PAYMENT_LINK_ID", "").strip() \
                        == str(payment_link["id"]):
                    plan_key = key
                    break
        if company and not plan_key:
            plan_key = company.get("plan") or "starter"
        if plan_key and plan_key not in get_plans():
            raise ValueError("Unknown plan in webhook.")

        status_by_type = {
            "subscription.authenticated": "active",
            "subscription.activated": "active",
            "subscription.charged": "active",
            "subscription.resumed": "active",
            "payment.captured": "active",
            "payment_link.paid": "active",
            "subscription.pending": "past_due",
            "subscription.halted": "past_due",
            "payment.failed": "past_due",
            "subscription.cancelled": "cancelled",
            "subscription.canceled": "cancelled",
            "subscription.completed": "expired",
            "subscription.expired": "expired",
        }
        status = status_by_type.get(event_type, "ignored")
        if not company:
            # Signed but unmapped (for example a shared dashboard link with
            # no notes/reference): log for idempotency, change nothing.
            with self.db() as conn:
                conn.execute(
                    "INSERT INTO billing_events (company_id, provider, event_id,"
                    " event_type, status, plan, created_at)"
                    " VALUES (NULL, 'razorpay', ?, ?, 'ignored', ?, ?)",
                    (event_id, event_type, plan_key or "", now_iso()))
            return {"duplicate": False, "event_id": event_id,
                    "company_id": None, "plan": plan_key or None,
                    "status": "ignored"}

        period_end = company.get("current_period_ends_at")
        current_end = subscription.get("current_end")
        if isinstance(current_end, (int, float)) and current_end > 0:
            period_end = datetime.fromtimestamp(
                current_end, timezone.utc).isoformat()
        elif legacy.get("current_period_ends_at"):
            period_end = legacy["current_period_ends_at"]
        elif status == "active":
            period_end = (datetime.now(timezone.utc)
                          + timedelta(days=30)).isoformat()
        with self.db() as conn:
            conn.execute(
                "INSERT INTO billing_events (company_id, provider, event_id,"
                " event_type, status, plan, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                (company["id"], "razorpay", event_id, event_type, status,
                 plan_key, now_iso()))
            if status != "ignored":
                conn.execute(
                    "UPDATE companies SET plan = ?, subscription_status = ?,"
                    " current_period_ends_at = ?, provider_customer_id = ?,"
                    " provider_subscription_id = ? WHERE id = ?",
                    (plan_key, status, period_end,
                     customer_id or company.get("provider_customer_id") or "",
                     subscription_id
                     or company.get("provider_subscription_id") or "",
                     company["id"]))
        return {"duplicate": False, "event_id": event_id,
                "company_id": company["id"], "plan": plan_key, "status": status}

    def list_billing_events(self, actor):
        self.require_admin(actor)
        with self.db() as conn:
            rows = conn.execute(
                "SELECT id, provider, event_id, event_type, status, plan, created_at"
                " FROM billing_events WHERE company_id = ? ORDER BY id DESC",
                (actor["company_id"],)).fetchall()
        return [dict(row) for row in rows]

    def seed_demo_companies(self):
        """Create two synthetic demo companies. Local testing only.

        Refuses in production (APP_ENV=production) and requires the explicit
        ALLOW_DEMO_SEED=1 flag, so demo accounts cannot appear by accident.
        Safe to run twice: existing demo companies are reused.
        """
        if os.environ.get("APP_ENV") == "production":
            raise ValueError("Demo seed is disabled in production.")
        if os.environ.get("ALLOW_DEMO_SEED") != "1":
            raise ValueError("Set ALLOW_DEMO_SEED=1 to create synthetic demo data.")
        demos = []
        for name, email in (("Demo Alpha Hiring", "admin@demo-alpha.test"),
                            ("Demo Beta Hiring", "admin@demo-beta.test")):
            with self.db() as conn:
                row = conn.execute(
                    "SELECT id FROM users WHERE email = ?", (email,)).fetchone()
            if row:
                admin = self._user_by_id(row["id"])
            else:
                admin = self.create_company(name, "Demo Admin", email,
                                            "demo-password-1")
                role = self.create_role(admin, "Developer", 2, "Python, SQL")
                self.create_candidate(admin, role["id"], "Demo Candidate",
                                      f"candidate@{admin['company_slug']}.test",
                                      "", 3, "Python, SQL")
            demos.append({"company": admin["company_name"],
                          "slug": admin["company_slug"], "admin_email": email})
        return demos

    # -- user management (admin only, own company only) ---------------------

    def create_user(self, actor, name, email, password, role):
        self.require_admin(actor)
        self._ensure_can_create(actor["company_id"], "users")
        name = require_text(name, "Name")
        email = clean_email(email)
        if role not in ("admin", "recruiter"):
            raise ValueError("Role must be admin or recruiter.")
        password_hash = hash_password(password)
        with self.db() as conn:
            if conn.execute("SELECT 1 FROM users WHERE email = ?", (email,)).fetchone():
                raise ValueError("An account with this email already exists.")
            # Admin-created users are marked verified: the admin vouches for
            # the address and hands over the temporary password directly.
            user_id = conn.execute(
                "INSERT INTO users (company_id, name, email, password_hash, role,"
                " email_verified_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                (actor["company_id"], name, email, password_hash, role,
                 now_iso(), now_iso()),
            ).lastrowid
        return self._user_by_id(user_id)

    def list_users(self, actor):
        self.require_admin(actor)
        with self.db() as conn:
            rows = conn.execute(
                "SELECT u.*, c.name AS company_name, c.slug AS company_slug FROM users u"
                " JOIN companies c ON c.id = u.company_id"
                " WHERE u.company_id = ? ORDER BY u.id",
                (actor["company_id"],),
            ).fetchall()
        return [self._public_user(row) for row in rows]

    def delete_user(self, actor, user_id):
        self.require_admin(actor)
        if int(user_id) == actor["id"]:
            raise ValueError("You cannot delete your own account.")
        with self.db() as conn:
            conn.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
            deleted = conn.execute(
                "DELETE FROM users WHERE id = ? AND company_id = ?",
                (user_id, actor["company_id"]),
            ).rowcount
        if not deleted:
            raise LookupError("User not found in your company.")

    # -- company settings (admin only) --------------------------------------

    def get_settings(self, actor):
        with self.db() as conn:
            row = conn.execute(
                "SELECT * FROM settings WHERE company_id = ?", (actor["company_id"],)
            ).fetchone()
        return {"company_id": row["company_id"], "min_score": row["min_score"],
                "auto_reject": bool(row["auto_reject"]),
                "email_from_name": row["email_from_name"],
                "email_from_address": row["email_from_address"],
                "email_auto_send": bool(row["email_auto_send"]),
                "email_subject_template": row["email_subject_template"] or DEFAULT_EMAIL_SUBJECT,
                "email_body_template": row["email_body_template"] or DEFAULT_EMAIL_BODY}

    def update_settings(self, actor, min_score, auto_reject, email_from_name=None,
                        email_from_address=None, email_auto_send=None,
                        email_subject_template=None, email_body_template=None):
        self.require_admin(actor)
        min_score = int(require_number(min_score, "Minimum score"))
        if min_score > 100:
            raise ValueError("Minimum score cannot be above 100.")
        current = self.get_settings(actor)
        from_address = current["email_from_address"]
        if email_from_address is not None:
            from_address = email_from_address.strip()
            if from_address:
                from_address = clean_email(from_address)
        with self.db() as conn:
            conn.execute(
                "UPDATE settings SET min_score = ?, auto_reject = ?,"
                " email_from_name = ?, email_from_address = ?, email_auto_send = ?,"
                " email_subject_template = ?, email_body_template = ?"
                " WHERE company_id = ?",
                (min_score, 1 if auto_reject else 0,
                 current["email_from_name"] if email_from_name is None
                 else email_from_name.strip(),
                 from_address,
                 current["email_auto_send"] if email_auto_send is None
                 else (1 if email_auto_send else 0),
                 current["email_subject_template"] if email_subject_template is None
                 else email_subject_template.strip(),
                 current["email_body_template"] if email_body_template is None
                 else email_body_template.strip(),
                 actor["company_id"]),
            )
        return self.get_settings(actor)

    # -- roles (recruiters can manage; only admins can delete) --------------

    def create_role(self, actor, title, required_experience, required_skills):
        self._ensure_can_create(actor["company_id"], "roles")
        title = require_text(title, "Role title")
        required_experience = require_number(required_experience, "Required experience")
        with self.db() as conn:
            role_id = conn.execute(
                "INSERT INTO roles (company_id, title, required_experience,"
                " required_skills, created_at) VALUES (?, ?, ?, ?, ?)",
                (actor["company_id"], title, required_experience,
                 (required_skills or "").strip(), now_iso()),
            ).lastrowid
        return self.get_role(actor, role_id)

    def list_roles(self, actor):
        with self.db() as conn:
            rows = conn.execute(
                "SELECT * FROM roles WHERE company_id = ? ORDER BY id DESC",
                (actor["company_id"],),
            ).fetchall()
        return [dict(row) for row in rows]

    def get_role(self, actor, role_id):
        with self.db() as conn:
            row = conn.execute(
                "SELECT * FROM roles WHERE id = ? AND company_id = ?",
                (role_id, actor["company_id"]),
            ).fetchone()
        if not row:
            raise LookupError("Role not found in your company.")
        return dict(row)

    def update_role(self, actor, role_id, title, required_experience, required_skills):
        self.get_role(actor, role_id)  # raises if it belongs to another company
        with self.db() as conn:
            conn.execute(
                "UPDATE roles SET title = ?, required_experience = ?, required_skills = ?"
                " WHERE id = ? AND company_id = ?",
                (require_text(title, "Role title"),
                 require_number(required_experience, "Required experience"),
                 (required_skills or "").strip(), role_id, actor["company_id"]),
            )
        return self.get_role(actor, role_id)

    def delete_role(self, actor, role_id):
        self.require_admin(actor)
        with self.db() as conn:
            deleted = conn.execute(
                "DELETE FROM roles WHERE id = ? AND company_id = ?"
                " AND id NOT IN (SELECT role_id FROM candidates)",
                (role_id, actor["company_id"]),
            ).rowcount
        if not deleted:
            raise LookupError("Role not found in your company, or it still has candidates.")

    # -- candidates ----------------------------------------------------------

    def _insert_candidate(self, company_id, role, name, email, phone,
                          experience, skills, resume_text):
        self._ensure_can_create(company_id, "candidates_per_month")
        settings_row = None
        with self.db() as conn:
            settings_row = conn.execute(
                "SELECT * FROM settings WHERE company_id = ?", (company_id,)
            ).fetchone()
        result = screen_candidate(
            role["required_experience"], role["required_skills"], experience, skills,
            min_score=settings_row["min_score"],
            auto_reject=bool(settings_row["auto_reject"]),
        )
        stage = "Screening" if result["status"] == "shortlisted" else "Applied"
        if result["status"] == "rejected":
            stage = "Rejected"
        application_id = "APP-" + secrets.token_hex(4).upper()
        with self.db() as conn:
            candidate_id = conn.execute(
                "INSERT INTO candidates (company_id, role_id, name, email, phone,"
                " experience_years, skills, resume_text, stage, screening_status,"
                " screening_score, screening_reason, application_id, created_at)"
                " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (company_id, role["id"], name, email, phone, experience, skills,
                 resume_text, stage, result["status"], result["score"],
                 result["reason"], application_id, now_iso()),
            ).lastrowid
        if result["status"] == "shortlisted":
            self._maybe_shortlist_email(company_id, candidate_id)
        return candidate_id

    def create_candidate(self, actor, role_id, name, email, phone,
                         experience, skills, resume_text=""):
        role = self.get_role(actor, role_id)  # own-company roles only
        candidate_id = self._insert_candidate(
            actor["company_id"], role, require_text(name, "Candidate name"),
            clean_email(email), (phone or "").strip(),
            require_number(experience, "Experience"), (skills or "").strip(),
            (resume_text or "").strip(),
        )
        return self.get_candidate(actor, candidate_id)

    def list_candidates(self, actor):
        with self.db() as conn:
            rows = conn.execute(
                "SELECT c.*, r.title AS role_title FROM candidates c"
                " JOIN roles r ON r.id = c.role_id"
                " WHERE c.company_id = ? ORDER BY c.id DESC",
                (actor["company_id"],),
            ).fetchall()
        return [dict(row) for row in rows]

    def get_candidate(self, actor, candidate_id):
        with self.db() as conn:
            row = conn.execute(
                "SELECT c.*, r.title AS role_title FROM candidates c"
                " JOIN roles r ON r.id = c.role_id"
                " WHERE c.id = ? AND c.company_id = ?",
                (candidate_id, actor["company_id"]),
            ).fetchone()
        if not row:
            raise LookupError("Candidate not found in your company.")
        return dict(row)

    def update_candidate_stage(self, actor, candidate_id, stage):
        if stage not in STAGES:
            raise ValueError("Unknown stage.")
        self.get_candidate(actor, candidate_id)
        with self.db() as conn:
            conn.execute(
                "UPDATE candidates SET stage = ? WHERE id = ? AND company_id = ?",
                (stage, candidate_id, actor["company_id"]),
            )
        return self.get_candidate(actor, candidate_id)

    def delete_candidate(self, actor, candidate_id):
        self.require_admin(actor)
        with self.db() as conn:
            deleted = conn.execute(
                "DELETE FROM candidates WHERE id = ? AND company_id = ?",
                (candidate_id, actor["company_id"]),
            ).rowcount
        if not deleted:
            raise LookupError("Candidate not found in your company.")

    # -- public Apply / Track, scoped by company slug ------------------------

    def _company_by_slug(self, slug):
        with self.db() as conn:
            row = conn.execute(
                "SELECT * FROM companies WHERE slug = ?", (slug,)
            ).fetchone()
        if not row:
            raise LookupError("Company not found.")
        return dict(row)

    def public_roles(self, slug):
        company = self._company_by_slug(slug)
        with self.db() as conn:
            rows = conn.execute(
                "SELECT * FROM roles WHERE company_id = ? ORDER BY id DESC",
                (company["id"],),
            ).fetchall()
        return company, [dict(row) for row in rows]

    def apply_public(self, slug, role_id, name, email, phone,
                     experience, skills, resume_text=""):
        company = self._company_by_slug(slug)
        with self.db() as conn:
            role = conn.execute(
                "SELECT * FROM roles WHERE id = ? AND company_id = ?",
                (role_id, company["id"]),
            ).fetchone()
        if not role:
            raise LookupError("Role not found for this company.")
        candidate_id = self._insert_candidate(
            company["id"], dict(role), require_text(name, "Your name"),
            clean_email(email), (phone or "").strip(),
            require_number(experience, "Experience"), (skills or "").strip(),
            (resume_text or "").strip(),
        )
        with self.db() as conn:
            row = conn.execute(
                "SELECT application_id FROM candidates WHERE id = ?", (candidate_id,)
            ).fetchone()
        return row["application_id"]

    def track_public(self, slug, email, application_id):
        """Only the candidate's own status. Never scores, notes, or others."""
        company = self._company_by_slug(slug)
        email = clean_email(email)
        with self.db() as conn:
            row = conn.execute(
                "SELECT c.name, c.stage, c.screening_status, c.screening_reason,"
                " r.title AS role_title FROM candidates c"
                " JOIN roles r ON r.id = c.role_id"
                " WHERE c.company_id = ? AND c.email = ? AND c.application_id = ?",
                (company["id"], email, (application_id or "").strip().upper()),
            ).fetchone()
        if not row:
            return None
        result = {"company_name": company["name"], "role_title": row["role_title"],
                  "name": row["name"], "stage": row["stage"],
                  "status": row["screening_status"]}
        if row["screening_status"] == "rejected":
            result["reason"] = row["screening_reason"]
        return result

    # -- Phase 2: email ------------------------------------------------------
    # Every email is first written to email_logs, then sending is attempted.
    # Status is honest: 'sent' only after the mailer succeeds, 'queued' when
    # SMTP is not configured, 'failed' when SMTP errors. Auth emails
    # (verify/reset) store a redacted body so plain tokens never sit in logs.

    def _company_settings_row(self, company_id):
        with self.db() as conn:
            return conn.execute(
                "SELECT s.*, c.name AS company_name FROM settings s"
                " JOIN companies c ON c.id = s.company_id WHERE s.company_id = ?",
                (company_id,)).fetchone()

    def _from_identity(self, settings_row):
        from_name = settings_row["email_from_name"] or settings_row["company_name"]
        from_address = (settings_row["email_from_address"]
                        or os.environ.get("SMTP_FROM", "")
                        or os.environ.get("SMTP_USERNAME", ""))
        return from_name, from_address

    def _queue_email(self, company_id, kind, to_email, subject, body,
                     candidate_id=None, dedupe_key=None, log_body=None):
        settings_row = self._company_settings_row(company_id)
        from_name, from_address = self._from_identity(settings_row)
        with self.db() as conn:
            if dedupe_key:
                existing = conn.execute(
                    "SELECT * FROM email_logs WHERE dedupe_key = ?",
                    (dedupe_key,)).fetchone()
                if existing:
                    return dict(existing)  # already queued/sent once: no duplicate
            log_id = conn.execute(
                "INSERT INTO email_logs (company_id, candidate_id, kind, to_email,"
                " from_name, from_address, subject, body, status, dedupe_key, created_at)"
                " VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?)",
                (company_id, candidate_id, kind, to_email, from_name, from_address,
                 subject, body if log_body is None else log_body,
                 dedupe_key, now_iso())).lastrowid
        return self._attempt_send(log_id, body)

    def _attempt_send(self, log_id, body=None):
        with self.db() as conn:
            row = conn.execute(
                "SELECT * FROM email_logs WHERE id = ?", (log_id,)).fetchone()
        message = {"to_email": row["to_email"], "from_name": row["from_name"],
                   "from_address": row["from_address"], "subject": row["subject"],
                   "body": row["body"] if body is None else body}
        if self.dev_outbox:
            # Explicit local-dev aid only (DEV_EMAIL_OUTBOX). Never set in production.
            with open(self.dev_outbox, "a", encoding="utf-8") as outbox:
                outbox.write(json.dumps(message) + "\n")
        status, error, sent_at = "sent", "", now_iso()
        try:
            self.mailer.send(message)
        except RuntimeError as exc:  # SMTP not configured: keep it queued
            status, error, sent_at = "queued", str(exc), None
        except Exception as exc:  # SMTP/server error: honest failure
            status, error, sent_at = "failed", str(exc)[:300], None
        with self.db() as conn:
            conn.execute(
                "UPDATE email_logs SET status = ?, error = ?, sent_at = ?,"
                " attempts = attempts + 1 WHERE id = ?",
                (status, error, sent_at, log_id))
            updated = conn.execute(
                "SELECT * FROM email_logs WHERE id = ?", (log_id,)).fetchone()
        return dict(updated)

    def _maybe_shortlist_email(self, company_id, candidate_id):
        """Queue/send exactly one shortlist email when auto-send is on."""
        settings_row = self._company_settings_row(company_id)
        if not settings_row["email_auto_send"]:
            return None
        with self.db() as conn:
            candidate = conn.execute(
                "SELECT c.*, r.title AS role_title FROM candidates c"
                " JOIN roles r ON r.id = c.role_id"
                " WHERE c.id = ? AND c.company_id = ?",
                (candidate_id, company_id)).fetchone()
        if not candidate or candidate["screening_status"] != "shortlisted":
            return None
        values = {"candidate_name": candidate["name"],
                  "company_name": settings_row["company_name"],
                  "role_title": candidate["role_title"],
                  "application_id": candidate["application_id"]}
        subject = settings_row["email_subject_template"] or DEFAULT_EMAIL_SUBJECT
        body = settings_row["email_body_template"] or DEFAULT_EMAIL_BODY
        for key, value in values.items():
            subject = subject.replace("{" + key + "}", value)
            body = body.replace("{" + key + "}", value)
        return self._queue_email(
            company_id, "shortlist", candidate["email"], subject, body,
            candidate_id=candidate_id, dedupe_key=f"shortlist:{candidate_id}")

    def list_email_logs(self, actor):
        self.require_admin(actor)
        with self.db() as conn:
            rows = conn.execute(
                "SELECT * FROM email_logs WHERE company_id = ? ORDER BY id DESC",
                (actor["company_id"],)).fetchall()
        return [dict(row) for row in rows]

    def resend_email(self, actor, log_id):
        self.require_admin(actor)
        with self.db() as conn:
            row = conn.execute(
                "SELECT * FROM email_logs WHERE id = ? AND company_id = ?",
                (log_id, actor["company_id"])).fetchone()
        if not row:
            raise LookupError("Email not found in your company.")
        if row["kind"] in ("verify", "reset"):
            raise ValueError("Use resend verification / forgot password for auth emails.")
        if row["status"] == "sent":
            return dict(row)  # already sent: resending would duplicate it
        return self._attempt_send(log_id)

    def send_test_email(self, actor, to_email=None):
        self.require_admin(actor)
        settings_row = self._company_settings_row(actor["company_id"])
        return self._queue_email(
            actor["company_id"], "test", clean_email(to_email or actor["email"]),
            f"Test email from {settings_row['company_name']}",
            "This is a test email from your HireSift settings. "
            "If you received it, email sending is configured.")

    # -- Phase 2: verification + password reset tokens -----------------------
    # Plain tokens go only in the email link. The database stores SHA-256
    # hashes, with expiry and single-use (used_at). A new token of the same
    # kind invalidates older unused ones for that user.

    def _create_auth_token(self, user, kind, hours):
        token = secrets.token_urlsafe(32)
        expires = (datetime.now(timezone.utc) + timedelta(hours=hours)).isoformat()
        with self.db() as conn:
            conn.execute(
                "UPDATE auth_tokens SET used_at = ? WHERE user_id = ? AND kind = ?"
                " AND used_at IS NULL", (now_iso(), user["id"], kind))
            conn.execute(
                "INSERT INTO auth_tokens (company_id, user_id, kind, token_hash,"
                " expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)",
                (user["company_id"], user["id"], kind,
                 hashlib.sha256(token.encode()).hexdigest(), expires, now_iso()))
        return token

    def _send_auth_email(self, user, kind):
        if kind == "verify":
            token = self._create_auth_token(user, kind, hours=48)
            subject = "Verify your email"
            body = (f"Hi {user['name']},\n\nVerify your email for "
                    f"{user['company_name']}:\n"
                    f"{self.base_url}/verify-email?token={token}\n\n"
                    "This link expires in 48 hours.")
        else:
            token = self._create_auth_token(user, kind, hours=1)
            subject = "Reset your password"
            body = (f"Hi {user['name']},\n\nReset your password:\n"
                    f"{self.base_url}/reset-password?token={token}\n\n"
                    "This link expires in 1 hour. If you did not ask for this, "
                    "ignore this email.")
        return self._queue_email(
            user["company_id"], kind, user["email"], subject, body,
            log_body="[auth link hidden]")

    def _consume_auth_token(self, token, kind):
        token_hash = hashlib.sha256((token or "").encode()).hexdigest()
        with self.db() as conn:
            row = conn.execute(
                "SELECT * FROM auth_tokens WHERE token_hash = ? AND kind = ?",
                (token_hash, kind)).fetchone()
            if not row or row["used_at"] or row["expires_at"] <= now_iso():
                raise ValueError("This link is invalid or has expired. Request a new one.")
            conn.execute("UPDATE auth_tokens SET used_at = ? WHERE id = ?",
                         (now_iso(), row["id"]))
        return row["user_id"]

    def verify_email(self, token):
        user_id = self._consume_auth_token(token, "verify")
        with self.db() as conn:
            conn.execute("UPDATE users SET email_verified_at = ? WHERE id = ?",
                         (now_iso(), user_id))
        return self._user_by_id(user_id)

    def resend_verification(self, email):
        """Generic response: never reveals whether the email exists."""
        try:
            email = clean_email(email)
        except ValueError:
            return
        with self.db() as conn:
            row = conn.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
        if row and not row["email_verified_at"]:
            self._send_auth_email(self._user_by_id(row["id"]), "verify")

    def request_password_reset(self, email):
        """Generic response: never reveals whether the email exists."""
        try:
            email = clean_email(email)
        except ValueError:
            return
        with self.db() as conn:
            row = conn.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
        if row:
            self._send_auth_email(self._user_by_id(row["id"]), "reset")

    def reset_password(self, token, new_password):
        password_hash = hash_password(new_password)  # validate before consuming
        user_id = self._consume_auth_token(token, "reset")
        with self.db() as conn:
            conn.execute("UPDATE users SET password_hash = ? WHERE id = ?",
                         (password_hash, user_id))
            # A reset signs the user out everywhere.
            conn.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
            conn.execute(
                "UPDATE auth_tokens SET used_at = ? WHERE user_id = ?"
                " AND kind = 'reset' AND used_at IS NULL", (now_iso(), user_id))
        return self._user_by_id(user_id)

    def _check_login_rate_limit(self, email, ip):
        max_attempts = int(os.environ.get("LOGIN_MAX_ATTEMPTS", "5"))
        window = int(os.environ.get("LOGIN_WINDOW_MINUTES", "15"))
        since = (datetime.now(timezone.utc) - timedelta(minutes=window)).isoformat()
        with self.db() as conn:
            failures = conn.execute(
                "SELECT COUNT(*) FROM login_attempts WHERE success = 0"
                " AND attempted_at > ? AND (email = ? OR (ip != '' AND ip = ?))",
                (since, email, ip or "")).fetchone()[0]
        if failures >= max_attempts:
            raise ValueError(
                "Too many failed login attempts. Please wait and try again later.")

    # -- Phase 2: admin dashboard, export, backup ----------------------------

    def admin_dashboard(self, actor):
        self.require_admin(actor)
        company_id = actor["company_id"]
        with self.db() as conn:
            def count(sql, params=(company_id,)):
                return conn.execute(sql, params).fetchone()[0]
            by_status = dict(conn.execute(
                "SELECT screening_status, COUNT(*) FROM candidates"
                " WHERE company_id = ? GROUP BY screening_status",
                (company_id,)).fetchall())
            by_stage = dict(conn.execute(
                "SELECT stage, COUNT(*) FROM candidates WHERE company_id = ?"
                " GROUP BY stage", (company_id,)).fetchall())
            email_by_status = dict(conn.execute(
                "SELECT status, COUNT(*) FROM email_logs WHERE company_id = ?"
                " GROUP BY status", (company_id,)).fetchall())
            recent_candidates = [dict(r) for r in conn.execute(
                "SELECT c.name, c.email, c.screening_status, c.stage, c.created_at,"
                " r.title AS role_title FROM candidates c"
                " JOIN roles r ON r.id = c.role_id WHERE c.company_id = ?"
                " ORDER BY c.id DESC LIMIT 5", (company_id,)).fetchall()]
            recent_emails = [dict(r) for r in conn.execute(
                "SELECT kind, to_email, subject, status, created_at FROM email_logs"
                " WHERE company_id = ? ORDER BY id DESC LIMIT 5",
                (company_id,)).fetchall()]
            return {
                "billing": self.billing_status(actor),
                "roles": count("SELECT COUNT(*) FROM roles WHERE company_id = ?"),
                "candidates": count(
                    "SELECT COUNT(*) FROM candidates WHERE company_id = ?"),
                "users": count("SELECT COUNT(*) FROM users WHERE company_id = ?"),
                "candidates_by_status": by_status,
                "candidates_by_stage": by_stage,
                "emails_by_status": email_by_status,
                "recent_candidates": recent_candidates,
                "recent_emails": recent_emails,
            }

    def export_company(self, actor):
        """Own-company export. No password hashes, tokens, or session data."""
        self.require_admin(actor)
        company_id = actor["company_id"]
        with self.db() as conn:
            company = dict(conn.execute(
                "SELECT id, name, slug, created_at FROM companies WHERE id = ?",
                (company_id,)).fetchone())
            users = [dict(r) for r in conn.execute(
                "SELECT id, name, email, role, email_verified_at, created_at"
                " FROM users WHERE company_id = ? ORDER BY id", (company_id,))]
            roles = [dict(r) for r in conn.execute(
                "SELECT * FROM roles WHERE company_id = ? ORDER BY id", (company_id,))]
            candidates = [dict(r) for r in conn.execute(
                "SELECT * FROM candidates WHERE company_id = ? ORDER BY id",
                (company_id,))]
            emails = [dict(r) for r in conn.execute(
                "SELECT id, candidate_id, kind, to_email, subject, status, error,"
                " attempts, created_at, sent_at FROM email_logs"
                " WHERE company_id = ? ORDER BY id", (company_id,))]
        billing = self.billing_status(actor)
        billing.pop("plans", None)
        return {"company": company, "billing": billing,
                "settings": self.get_settings(actor),
                "users": users, "roles": roles, "candidates": candidates,
                "email_logs": emails, "exported_at": now_iso()}

    def export_candidates_csv(self, actor):
        self.require_admin(actor)
        rows = self.list_candidates(actor)
        output = io.StringIO()
        fields = ["id", "name", "email", "phone", "role_title", "experience_years",
                  "skills", "stage", "screening_status", "screening_score",
                  "screening_reason", "application_id", "created_at"]
        writer = csv.DictWriter(output, fieldnames=fields, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(rows)
        return output.getvalue()

    def create_backup(self, actor, backup_dir=None):
        """Admin-triggered server-side SQLite backup.

        The file stays on the server (never downloadable by a company admin,
        because one database holds every company). Returns name/size only.
        """
        self.require_admin(actor)
        backup_dir = backup_dir or os.environ.get("BACKUP_DIR", "data/backups")
        os.makedirs(backup_dir, exist_ok=True)
        stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S-%f")
        filename = f"app-backup-{stamp}.db"
        path = os.path.join(backup_dir, filename)
        backup_database(self.db_path, path)
        return {"filename": filename, "size_bytes": os.path.getsize(path),
                "created_at": now_iso()}


def backup_database(db_path, dest_path):
    """Copy a SQLite database safely, even while the app is running."""
    source = sqlite3.connect(db_path)
    try:
        dest = sqlite3.connect(dest_path)
        try:
            source.backup(dest)
        finally:
            dest.close()
    finally:
        source.close()
    return dest_path


# ---------------------------------------------------------------------------
# Web pages (simple server-rendered forms, purple theme)
# ---------------------------------------------------------------------------

CSS = """
body{font-family:system-ui,sans-serif;background:#f4f0ff;color:#241b3a;margin:0}
main{max-width:860px;margin:0 auto;padding:24px 16px 48px}
nav{background:#6d28d9;color:#fff;padding:12px 16px;display:flex;gap:16px;flex-wrap:wrap}
nav a{color:#fff;text-decoration:none;font-weight:600}.brand{display:flex;align-items:center;gap:8px;font-size:20px}.brand svg{background:#fff;border-radius:8px;padding:3px}.hero-logo{width:92px;height:92px;margin:0 auto 8px;color:#6d28d9}
.card{background:#fff;border:1px solid #ddd0ff;border-radius:14px;padding:18px;margin:16px 0}
label{display:block;margin:10px 0 4px;font-weight:600}
input,select,textarea{width:100%;padding:10px;border:1px solid #c9b8f5;border-radius:8px;box-sizing:border-box}
button{background:#6d28d9;color:#fff;border:0;border-radius:8px;padding:10px 18px;margin-top:14px;cursor:pointer}
table{width:100%;border-collapse:collapse}td,th{padding:8px;border-bottom:1px solid #eee6ff;text-align:left}
.error{background:#ffe4e6;padding:12px;border-radius:8px}.ok{background:#dcfce7;padding:12px;border-radius:8px}
.small{color:#6b5b95;font-size:14px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:16px}
.hero{text-align:center;padding:36px 12px}.price{font-size:32px;font-weight:800;color:#6d28d9}
@media(max-width:640px){main{padding:16px 12px 40px}nav{gap:10px}}
"""


LOGO_SVG = """<svg width="34" height="34" viewBox="0 0 48 48" fill="none" aria-label="HireSift logo"><rect x="7" y="5" width="34" height="38" rx="7" stroke="#6d28d9" stroke-width="3"/><path d="M7 18h34M16 13h16l-5 7v6l-6 4v-10l-5-7z" stroke="#6d28d9" stroke-width="3" stroke-linejoin="round"/><path d="M16 34h16M16 39h11" stroke="#6d28d9" stroke-width="3" stroke-linecap="round"/></svg>"""


def page(title, body, user=None):
    nav = f"<nav><a class='brand' href='/'>{LOGO_SVG}HireSift</a></nav>"
    if user:
        nav = (f"<nav><a class='brand' href='/'>{LOGO_SVG}HireSift</a><a href='/dashboard'>Dashboard</a><a href='/roles'>Roles</a>"
               "<a href='/candidates'>Candidates</a>")
        if user["role"] == "admin":
            nav += ("<a href='/admin'>Admin</a><a href='/users'>Users</a>"
                    "<a href='/settings'>Settings</a><a href='/billing'>Billing</a>")
        nav += ("<form method='post' action='/logout' style='margin:0'>"
                f"<input type='hidden' name='csrf' value='{esc(user.get('csrf_token',''))}'>"
                "<button style='margin:0;background:#4c1d95'>Log out</button></form></nav>")
    footer = ("<footer class='small' style='text-align:center;padding:16px'>"
              "<a href='/'>Home</a> · <a href='/pricing'>Pricing</a> · "
              "<a href='/privacy'>Privacy</a> · <a href='/terms'>Terms</a></footer>")
    return (f"<!doctype html><html><head><meta charset='utf-8'>"
            f"<meta name='viewport' content='width=device-width,initial-scale=1'>"
            f"<title>{esc(title if title == 'HireSift' else title + ' | HireSift')}</title><style>{CSS}</style></head>"
            f"<body>{nav}<main>{body}</main>{footer}</body></html>")


def esc(value):
    return html.escape(str(value if value is not None else ""), quote=True)


def csrf_field(user):
    return f"<input type='hidden' name='csrf' value='{esc(user.get('csrf_token',''))}'>"



def format_price(amount):
    currency = os.environ.get("PLAN_CURRENCY", "INR")
    symbol = "₹" if currency == "INR" else currency + " "
    return f"{symbol}{amount:,}"


def pricing_cards():
    """Pricing from configurable example plan defaults (changeable by env)."""
    cards = ""
    for key, plan in get_plans().items():
        cards += f"""
        <div class='card'><h3>{esc(plan['name'])}</h3>
        <p class='price'>{esc(format_price(plan['price']))}<span class='small'>/month</span></p>
        <ul><li>{plan['users']} users</li><li>{plan['roles']} roles</li>
        <li>{plan['candidates_per_month']} candidates per month</li>
        <li>Experience + skill screening with reasons</li>
        <li>Candidate Apply / Track pages</li></ul>
        <p><a href='/signup'>Start free trial</a></p></div>"""
    trial_days = _env_int("PLAN_TRIAL_DAYS", 14)
    return (f"<div class='grid'>{cards}</div>"
            f"<p class='small'>Example prices shown — final pricing is set by "
            f"the owner. Every company starts with a {trial_days}-day trial. "
            "No card details are stored by this app.</p>")


def landing_body():
    """Honest landing page: no fake testimonials, logos, or user counts."""
    hero_logo = LOGO_SVG.replace('width="34" height="34"', 'width="92" height="92"')
    return f"""
    <section class='hero'><div class='hero-logo'>{hero_logo}</div><h1>HireSift</h1><p><b>Simple hiring for small Indian teams</b></p>
    <p>Screen candidates on <b>experience and skill only</b>, see the reason
    for every shortlist or rejection, and keep each company's data separate.</p>
    <p><a href='/signup'><button>Start free trial</button></a>
    <a href='/login'><button>Log in</button></a></p></section>
    <div class='grid'>
      <div class='card'><h2>Clear screening</h2><p>Set required experience
      and skills for a role. Matching candidates are shortlisted; others show
      exactly what was missing. Location and education are not used.</p></div>
      <div class='card'><h2>Separate company data</h2><p>Every company has
      its own account, users, roles, candidates, and settings. Admins and
      recruiters have different permissions.</p></div>
      <div class='card'><h2>Apply and track</h2><p>Candidates apply through
      your company link and track only their own status with email +
      Application ID.</p></div>
      <div class='card'><h2>Email updates</h2><p>Optionally email shortlisted
      candidates automatically, with templates, a log, and resend.</p></div>
    </div>
    <h2>Pricing</h2>{pricing_cards()}
    <div class='card'><h2>Questions</h2>
    <p><b>Who is this for?</b> Small teams that want a simple hiring pipeline
    without a large, complex system.</p>
    <p><b>How does screening decide?</b> Experience and required skills only,
    with a written reason. Your team still makes the hiring decision.</p>
    <p><b>What happens when a trial ends?</b> You can still view and export
    your data; creating new records pauses until you renew or upgrade.</p>
    <p><b>Where are the legal pages?</b> <a href='/privacy'>Privacy</a> and
    <a href='/terms'>Terms</a>.</p></div>
    """

SERVICE = None  # created in main(), so importing this file has no side effects


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):  # keep the console quiet
        pass

    # -- request helpers ----------------------------------------------------
    def form(self):
        length = int(self.headers.get("Content-Length", 0))
        raw = self.rfile.read(length).decode()
        return {key: values[0] for key, values in parse_qs(raw).items()}

    def session_token(self):
        jar = cookies.SimpleCookie(self.headers.get("Cookie", ""))
        return jar["session"].value if "session" in jar else None

    def current_user(self):
        return SERVICE.user_for_token(self.session_token())

    def send_html(self, body, status=200, headers=None):
        data = body.encode()
        self.send_response(status)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(data)

    def redirect(self, path, headers=None):
        self.send_html("", status=303, headers={"Location": path, **(headers or {})})

    def send_download(self, text, filename, content_type):
        data = text.encode()
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Disposition", f"attachment; filename={filename}")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def session_cookie(self, token):
        # HttpOnly: JavaScript cannot read it. SameSite=Lax: basic CSRF defence.
        # In production behind HTTPS also set COOKIE_SECURE=1 (adds Secure).
        secure = "; Secure" if os.environ.get("COOKIE_SECURE") == "1" else ""
        days = int(os.environ.get("SESSION_DAYS", "7"))
        return (f"session={token}; HttpOnly; SameSite=Lax; Path=/;"
                f" Max-Age={days * 86400}{secure}")

    def require_login(self):
        user = self.current_user()
        if not user:
            self.redirect("/login")
        return user

    def check_csrf(self, user, form):
        if not hmac.compare_digest(form.get("csrf", ""), user.get("csrf_token", "")):
            raise PermissionError("Invalid form token. Please reload and try again.")

    # -- GET pages ------------------------------------------------------------
    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path
        query = {k: v[0] for k, v in parse_qs(parsed.query).items()}
        try:
            if path == "/":
                self.send_html(page("HireSift", landing_body(),
                                    self.current_user()))
            elif path == "/pricing":
                self.send_html(page("Pricing",
                                    "<h1>Pricing</h1>" + pricing_cards(),
                                    self.current_user()))
            elif path == "/signup":
                self.send_html(page("Sign up", """
                    <h1>Create your company account</h1><div class='card'>
                    <form method='post' action='/signup'>
                    <label>Company name</label><input name='company_name' required>
                    <label>Your name</label><input name='admin_name' required>
                    <label>Email</label><input name='email' type='email' required>
                    <label>Password (8+ characters)</label>
                    <input name='password' type='password' required>
                    <button>Sign up</button></form>
                    <p class='small'>By signing up you agree to our
                    <a href='/terms'>Terms</a> and <a href='/privacy'>Privacy Policy</a>.
                    We will email you a verification link.</p>
                    <p class='small'>Already have an account? <a href='/login'>Log in</a></p>
                    </div>"""))
            elif path == "/login":
                self.send_html(page("Log in", """
                    <h1>Log in</h1><div class='card'>
                    <form method='post' action='/login'>
                    <label>Email</label><input name='email' type='email' required>
                    <label>Password</label><input name='password' type='password' required>
                    <button>Log in</button></form>
                    <p class='small'><a href='/forgot-password'>Forgot password?</a> ·
                    <a href='/resend-verification'>Resend verification email</a></p>
                    <p class='small'>New company? <a href='/signup'>Sign up</a> ·
                    <a href='/privacy'>Privacy</a> · <a href='/terms'>Terms</a></p></div>"""))
            elif path == "/privacy":
                self.send_html(page("Privacy Policy", """
                    <h1>Privacy Policy</h1><div class='card'>
                    <p><b>Draft placeholder — review with a lawyer before selling.</b></p>
                    <p>We store company account details, roles, and candidate
                    information that companies enter or candidates submit, only to
                    provide the hiring service. Screening uses experience and
                    skills only. Companies can export their own data; candidate
                    tracking shows only that candidate's own status.</p>
                    <p>Replace this draft with your real policy: what you collect,
                    why, how long you keep it, who you share it with (for example
                    your email/hosting providers), and how people contact you
                    about their data.</p></div>"""))
            elif path == "/terms":
                self.send_html(page("Terms", """
                    <h1>Terms of Service</h1><div class='card'>
                    <p><b>Draft placeholder — review with a lawyer before selling.</b></p>
                    <p>Companies are responsible for the candidate data they add,
                    for having permission to contact candidates, and for hiring
                    decisions. Screening results are a helper, not a guarantee.</p>
                    <p>Replace this draft with your real terms: pricing, refunds,
                    acceptable use, liability, account closure, and governing law.</p>
                    </div>"""))
            elif path == "/forgot-password":
                self.send_html(page("Forgot password", """
                    <h1>Forgot password</h1><div class='card'>
                    <form method='post' action='/forgot-password'>
                    <label>Email</label><input name='email' type='email' required>
                    <button>Email me a reset link</button></form></div>"""))
            elif path == "/resend-verification":
                self.send_html(page("Resend verification", """
                    <h1>Resend verification email</h1><div class='card'>
                    <form method='post' action='/resend-verification'>
                    <label>Email</label><input name='email' type='email' required>
                    <button>Email me a verification link</button></form></div>"""))
            elif path == "/verify-email":
                SERVICE.verify_email(query.get("token", ""))
                self.send_html(page("Verified", """
                    <h1>Email verified</h1><div class='card ok'>
                    Thank you. You can now <a href='/login'>log in</a>.</div>"""))
            elif path == "/reset-password":
                token = esc(query.get("token", ""))
                self.send_html(page("Reset password", f"""
                    <h1>Reset password</h1><div class='card'>
                    <form method='post' action='/reset-password'>
                    <input type='hidden' name='token' value='{token}'>
                    <label>New password (8+ characters)</label>
                    <input name='password' type='password' required>
                    <button>Set new password</button></form></div>"""))
            elif path == "/dashboard":
                user = self.require_login()
                if user:
                    roles = SERVICE.list_roles(user)
                    candidates = SERVICE.list_candidates(user)
                    shortlisted = sum(1 for c in candidates
                                      if c["screening_status"] == "shortlisted")
                    banner = ("" if user["email_verified"] else
                              "<p class='error'>Please verify your email. "
                              "<a href='/resend-verification'>Resend verification email</a></p>")
                    self.send_html(page("Dashboard", f"""
                        <h1>{esc(user['company_name'])}</h1>{banner}
                        <div class='card'><p>Roles: <b>{len(roles)}</b> ·
                        Candidates: <b>{len(candidates)}</b> ·
                        Shortlisted: <b>{shortlisted}</b></p>
                        <p class='small'>Plan: {esc(SERVICE.billing_status(user)['plan_details']['name']) if user['role'] == 'admin' else 'managed by your admin'}
                        {('· Status: ' + esc(SERVICE.billing_status(user)['status']) + " · <a href='/billing'>Billing</a>") if user['role'] == 'admin' else ''}</p>
                        <p class='small'>Candidate apply link:
                        /apply/{esc(user['company_slug'])} · Track link:
                        /track/{esc(user['company_slug'])}</p></div>""", user))
            elif path == "/billing":
                user = self.require_login()
                if user:
                    billing = SERVICE.billing_status(user)  # admin only
                    usage, details = billing["usage"], billing["plan_details"]
                    configured = ("Razorpay Test Mode is configured. "
                                  "Test payments do not take real money."
                                  if billing["payments_configured"] else
                                  "Razorpay Test Mode is not configured yet, "
                                  "so checkout cannot take money. Your "
                                  "trial/plan above is real.")
                    choices = ""
                    for key, plan in billing["plans"].items():
                        choices += f"""
                        <div class='card'><h3>{esc(plan['name'])}</h3>
                        <p class='price'>{esc(format_price(plan['price']))}
                        <span class='small'>/month (example price)</span></p>
                        <p class='small'>{plan['users']} users · {plan['roles']} roles ·
                        {plan['candidates_per_month']} candidates/month</p>
                        <form method='post' action='/billing/checkout'>{csrf_field(user)}
                        <input type='hidden' name='plan' value='{esc(key)}'>
                        <button>Choose {esc(plan['name'])}</button></form></div>"""
                    events = "".join(
                        f"<tr><td>{esc(e['event_type'])}</td><td>{esc(e['status'])}</td>"
                        f"<td>{esc(e['plan'])}</td><td>{esc(e['created_at'])}</td></tr>"
                        for e in SERVICE.list_billing_events(user))
                    self.send_html(page("Billing", f"""
                        <h1>Billing</h1><div class='card'>
                        <p>Current plan: <b>{esc(details['name'])}</b> ·
                        Status: <b>{esc(billing['status'])}</b></p>
                        <p class='small'>Trial ends: {esc(billing['trial_ends_at'])}<br>
                        Current period ends: {esc(billing['current_period_ends_at'])}</p>
                        <p>Usage: {usage['users']}/{details['users']} users ·
                        {usage['roles']}/{details['roles']} roles ·
                        {usage['candidates_per_month']}/{details['candidates_per_month']}
                        candidates this month</p>
                        <p class='small'>{configured} Existing data stays viewable
                        and exportable if a trial/payment period ends; creating new
                        records pauses until renewal/upgrade.</p></div>
                        <div class='grid'>{choices}</div>
                        <div class='card'><h2>Billing events</h2><table>{events}</table></div>
                        """, user))
            elif path == "/admin":
                user = self.require_login()
                if user:
                    stats = SERVICE.admin_dashboard(user)  # admin only
                    recent_c = "".join(
                        f"<tr><td>{esc(c['name'])}</td><td>{esc(c['role_title'])}</td>"
                        f"<td>{esc(c['screening_status'])}</td><td>{esc(c['stage'])}</td></tr>"
                        for c in stats["recent_candidates"])
                    recent_e = "".join(
                        f"<tr><td>{esc(e['kind'])}</td><td>{esc(e['to_email'])}</td>"
                        f"<td>{esc(e['subject'])}</td><td>{esc(e['status'])}</td></tr>"
                        for e in stats["recent_emails"])
                    self.send_html(page("Admin dashboard", f"""
                        <h1>Admin dashboard</h1>
                        <div class='card'><p>Roles: <b>{stats['roles']}</b> ·
                        Candidates: <b>{stats['candidates']}</b> ·
                        Users: <b>{stats['users']}</b></p>
                        <p class='small'>Candidates by status:
                        {esc(stats['candidates_by_status'])}<br>
                        Candidates by stage: {esc(stats['candidates_by_stage'])}<br>
                        Emails by status: {esc(stats['emails_by_status'])}</p>
                        <p><a href='/users'>Users</a> · <a href='/billing'>Billing</a> · <a href='/settings'>Settings + email log</a> ·
                        <a href='/admin/export.json'>Export JSON</a> ·
                        <a href='/admin/export/candidates.csv'>Export candidates CSV</a></p>
                        <form method='post' action='/admin/backup'>{csrf_field(user)}
                        <button>Create server backup</button></form>
                        <p class='small'>Backups stay on the server and are not downloadable.</p></div>
                        <div class='card'><h2>Recent candidates</h2><table>{recent_c}</table></div>
                        <div class='card'><h2>Recent emails</h2><table>{recent_e}</table></div>
                        """, user))
            elif path == "/admin/export.json":
                user = self.require_login()
                if user:
                    data = SERVICE.export_company(user)
                    self.send_download(json.dumps(data, indent=2),
                                       "company-export.json", "application/json")
            elif path == "/admin/export/candidates.csv":
                user = self.require_login()
                if user:
                    self.send_download(SERVICE.export_candidates_csv(user),
                                       "candidates.csv", "text/csv")
            elif path == "/roles":
                user = self.require_login()
                if user:
                    rows = "".join(
                        f"<tr><td>{esc(r['title'])}</td><td>{r['required_experience']:g} yrs</td>"
                        f"<td>{esc(r['required_skills'])}</td><td>"
                        + (f"<form method='post' action='/roles/{r['id']}/delete'>"
                           f"{csrf_field(user)}<button>Delete</button></form>"
                           if user["role"] == "admin" else "")
                        + "</td></tr>" for r in SERVICE.list_roles(user))
                    self.send_html(page("Roles", f"""
                        <h1>Roles</h1><div class='card'><h2>Add role</h2>
                        <form method='post' action='/roles'>{csrf_field(user)}
                        <label>Title</label><input name='title' required>
                        <label>Required experience (years)</label>
                        <input name='required_experience' type='number' step='0.5' min='0' value='0'>
                        <label>Required skills (comma separated)</label>
                        <input name='required_skills' placeholder='Python, SQL'>
                        <button>Add role</button></form></div>
                        <div class='card'><table><tr><th>Title</th><th>Experience</th>
                        <th>Skills</th><th></th></tr>{rows}</table></div>""", user))
            elif path == "/candidates":
                user = self.require_login()
                if user:
                    options = "".join(f"<option value='{r['id']}'>{esc(r['title'])}</option>"
                                       for r in SERVICE.list_roles(user))
                    rows = ""
                    for c in SERVICE.list_candidates(user):
                        stage_options = "".join(
                            f"<option {'selected' if s == c['stage'] else ''}>{s}</option>"
                            for s in STAGES)
                        delete = (f"<form method='post' action='/candidates/{c['id']}/delete'>"
                                  f"{csrf_field(user)}<button>Delete</button></form>"
                                  if user["role"] == "admin" else "")
                        rows += (f"<tr><td>{esc(c['name'])}<br><span class='small'>"
                                 f"{esc(c['email'])}</span></td><td>{esc(c['role_title'])}</td>"
                                 f"<td>{esc(c['screening_status'])} ({c['screening_score']})<br>"
                                 f"<span class='small'>{esc(c['screening_reason'])}</span></td>"
                                 f"<td><form method='post' action='/candidates/{c['id']}/stage'>"
                                 f"{csrf_field(user)}<select name='stage'>{stage_options}</select>"
                                 f"<button>Save</button></form>{delete}</td></tr>")
                    self.send_html(page("Candidates", f"""
                        <h1>Candidates</h1><div class='card'><h2>Add candidate</h2>
                        <form method='post' action='/candidates'>{csrf_field(user)}
                        <label>Role</label><select name='role_id'>{options}</select>
                        <label>Name</label><input name='name' required>
                        <label>Email</label><input name='email' type='email' required>
                        <label>Phone</label><input name='phone'>
                        <label>Experience (years)</label>
                        <input name='experience' type='number' step='0.5' min='0' value='0'>
                        <label>Skills (comma separated)</label><input name='skills'>
                        <label>Resume text</label><textarea name='resume_text' rows='4'></textarea>
                        <button>Add + screen</button></form></div>
                        <div class='card'><table><tr><th>Candidate</th><th>Role</th>
                        <th>Screening (experience + skill only)</th><th>Stage</th></tr>
                        {rows}</table></div>""", user))
            elif path == "/users":
                user = self.require_login()
                if user:
                    rows = "".join(
                        f"<tr><td>{esc(u['name'])}</td><td>{esc(u['email'])}</td>"
                        f"<td>{esc(u['role'])}</td><td>"
                        f"<form method='post' action='/users/{u['id']}/delete'>"
                        f"{csrf_field(user)}<button>Delete</button></form></td></tr>"
                        for u in SERVICE.list_users(user))
                    self.send_html(page("Users", f"""
                        <h1>Users</h1><div class='card'><h2>Add user</h2>
                        <form method='post' action='/users'>{csrf_field(user)}
                        <label>Name</label><input name='name' required>
                        <label>Email</label><input name='email' type='email' required>
                        <label>Temporary password (8+ characters)</label>
                        <input name='password' type='password' required>
                        <label>Role</label><select name='role'>
                        <option>recruiter</option><option>admin</option></select>
                        <button>Add user</button></form></div>
                        <div class='card'><table>{rows}</table></div>""", user))
            elif path == "/settings":
                user = self.require_login()
                if user:
                    SERVICE.require_admin(user)
                    settings = SERVICE.get_settings(user)
                    checked = "checked" if settings["auto_reject"] else ""
                    email_checked = "checked" if settings["email_auto_send"] else ""
                    log_rows = ""
                    for log in SERVICE.list_email_logs(user):
                        resend = (f"<form method='post' action='/emails/{log['id']}/resend'>"
                                  f"{csrf_field(user)}<button>Resend</button></form>"
                                  if log["status"] in ("queued", "failed")
                                  and log["kind"] not in ("verify", "reset") else "")
                        log_rows += (f"<tr><td>{esc(log['kind'])}</td>"
                                     f"<td>{esc(log['to_email'])}</td>"
                                     f"<td>{esc(log['subject'])}</td>"
                                     f"<td>{esc(log['status'])}<br><span class='small'>"
                                     f"{esc(log['error'])}</span></td><td>{resend}</td></tr>")
                    self.send_html(page("Settings", f"""
                        <h1>Company settings</h1><div class='card'>
                        <form method='post' action='/settings'>{csrf_field(user)}
                        <label>Minimum shortlist score</label>
                        <input name='min_score' type='number' min='0' max='100'
                               value='{settings['min_score']}'>
                        <label><input type='checkbox' name='auto_reject' {checked}
                               style='width:auto'> Auto-reject unsuitable candidates
                               (off = Needs Review)</label>
                        <h2>Email to shortlisted candidates</h2>
                        <label>From name</label>
                        <input name='email_from_name' value='{esc(settings['email_from_name'])}'>
                        <label>From address</label>
                        <input name='email_from_address' type='email'
                               value='{esc(settings['email_from_address'])}'>
                        <label><input type='checkbox' name='email_auto_send' {email_checked}
                               style='width:auto'> Auto-send email when a candidate is shortlisted</label>
                        <label>Subject template</label>
                        <input name='email_subject_template'
                               value='{esc(settings['email_subject_template'])}'>
                        <label>Message template</label>
                        <textarea name='email_body_template' rows='6'>{esc(settings['email_body_template'])}</textarea>
                        <p class='small'>Placeholders: {{candidate_name}}, {{company_name}},
                        {{role_title}}, {{application_id}}</p>
                        <button>Save settings</button></form>
                        <form method='post' action='/settings/test-email'>{csrf_field(user)}
                        <label>Send test email to</label>
                        <input name='to_email' type='email' value='{esc(user['email'])}'>
                        <button>Send test email</button></form></div>
                        <div class='card'><h2>Email log</h2><table>
                        <tr><th>Kind</th><th>To</th><th>Subject</th><th>Status</th><th></th></tr>
                        {log_rows}</table></div>""", user))
            elif path.startswith("/apply/"):
                slug = unquote(path.split("/", 2)[2])
                company, roles = SERVICE.public_roles(slug)
                options = "".join(
                    f"<option value='{r['id']}'>{esc(r['title'])} "
                    f"({r['required_experience']:g}+ yrs, {esc(r['required_skills'])})</option>"
                    for r in roles)
                self.send_html(page("Apply", f"""
                    <h1>Apply to {esc(company['name'])}</h1><div class='card'>
                    <form method='post' action='/apply/{quote(slug)}'>
                    <label>Role</label><select name='role_id'>{options}</select>
                    <label>Your name</label><input name='name' required>
                    <label>Email</label><input name='email' type='email' required>
                    <label>Phone</label><input name='phone'>
                    <label>Experience (years)</label>
                    <input name='experience' type='number' step='0.5' min='0' value='0'>
                    <label>Skills (comma separated)</label><input name='skills'>
                    <label>Resume text</label><textarea name='resume_text' rows='5'></textarea>
                    <button>Apply</button></form></div>"""))
            elif path.startswith("/track/"):
                slug = unquote(path.split("/", 2)[2])
                company, _ = SERVICE.public_roles(slug)
                self.send_html(page("Track", f"""
                    <h1>Track your application</h1><div class='card'>
                    <p class='small'>{esc(company['name'])}</p>
                    <form method='post' action='/track/{quote(slug)}'>
                    <label>Email</label><input name='email' type='email' required>
                    <label>Application ID</label><input name='application_id' required>
                    <button>Track</button></form></div>"""))
            else:
                self.send_html(page("Not found", "<h1>Page not found</h1>"), status=404)
        except PermissionError as error:
            self.send_html(page("Forbidden", f"<p class='error'>{esc(error)}</p>"), status=403)
        except LookupError as error:
            self.send_html(page("Not found", f"<p class='error'>{esc(error)}</p>"), status=404)
        except ValueError as error:
            self.send_html(page("Error", f"<p class='error'>{esc(error)}</p>"), status=400)

    # -- POST actions ---------------------------------------------------------
    def do_POST(self):
        path = urlparse(self.path).path
        if path in ("/webhooks/payments", "/webhooks/razorpay"):
            length = int(self.headers.get("Content-Length", 0))
            raw = self.rfile.read(length)
            try:
                result = SERVICE.handle_payment_webhook(
                    raw,
                    self.headers.get("X-Razorpay-Signature", "")
                    or self.headers.get("X-Payment-Signature", ""),
                    self.headers.get("X-Razorpay-Event-Id", ""))
            except PermissionError as error:
                self.send_html(page("Forbidden", f"<p class='error'>{esc(error)}</p>"),
                               status=403)
            except ValueError as error:
                self.send_html(page("Error", f"<p class='error'>{esc(error)}</p>"),
                               status=400)
            else:
                data = json.dumps(result).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
            return
        form = self.form()
        try:
            if path == "/signup":
                SERVICE.create_company(form.get("company_name"), form.get("admin_name"),
                                       form.get("email"), form.get("password"))
                try:
                    token, _ = SERVICE.login(form.get("email"), form.get("password"),
                                             ip=self.client_address[0])
                except ValueError:
                    self.send_html(page("Check your email", """
                        <h1>Check your email</h1><div class='card ok'>
                        We emailed you a verification link. Verify, then log in.</div>"""))
                else:
                    self.redirect("/dashboard", {"Set-Cookie": self.session_cookie(token)})
            elif path == "/login":
                token, _ = SERVICE.login(form.get("email"), form.get("password"),
                                         ip=self.client_address[0])
                self.redirect("/dashboard", {"Set-Cookie": self.session_cookie(token)})
            elif path == "/forgot-password":
                SERVICE.request_password_reset(form.get("email"))
                self.send_html(page("Forgot password", """
                    <h1>Check your email</h1><div class='card ok'>
                    If an account exists for that email, a reset link is on its way.</div>"""))
            elif path == "/resend-verification":
                SERVICE.resend_verification(form.get("email"))
                self.send_html(page("Resend verification", """
                    <h1>Check your email</h1><div class='card ok'>
                    If that email needs verification, a new link is on its way.</div>"""))
            elif path == "/reset-password":
                SERVICE.reset_password(form.get("token"), form.get("password"))
                self.send_html(page("Password reset", """
                    <h1>Password updated</h1><div class='card ok'>
                    You were signed out everywhere. <a href='/login'>Log in</a>
                    with your new password.</div>"""))
            elif path.startswith("/apply/"):
                slug = unquote(path.split("/", 2)[2])
                application_id = SERVICE.apply_public(
                    slug, form.get("role_id"), form.get("name"), form.get("email"),
                    form.get("phone"), form.get("experience"), form.get("skills"),
                    form.get("resume_text"))
                self.send_html(page("Applied", f"""
                    <h1>Application received</h1><div class='card ok'>
                    Your Application ID is <b>{esc(application_id)}</b>.
                    Keep it with your email to track your status at
                    /track/{esc(slug)}.</div>"""))
            elif path.startswith("/track/"):
                slug = unquote(path.split("/", 2)[2])
                result = SERVICE.track_public(slug, form.get("email"),
                                              form.get("application_id"))
                if not result:
                    body = "<p class='error'>No application found for that email and ID.</p>"
                else:
                    reason = (f"<p>Reason: {esc(result['reason'])}</p>"
                              if result.get("reason") else "")
                    body = (f"<div class='card'><p>{esc(result['name'])} — "
                            f"{esc(result['role_title'])} at {esc(result['company_name'])}</p>"
                            f"<p>Status: <b>{esc(result['status'])}</b> · "
                            f"Stage: <b>{esc(result['stage'])}</b></p>{reason}</div>")
                self.send_html(page("Track", f"<h1>Your application</h1>{body}"))
            else:
                user = self.require_login()
                if not user:
                    return
                self.check_csrf(user, form)
                if path == "/logout":
                    SERVICE.logout(self.session_token())
                    self.redirect("/login", {"Set-Cookie":
                        "session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0"})
                elif path == "/roles":
                    SERVICE.create_role(user, form.get("title"),
                                        form.get("required_experience"),
                                        form.get("required_skills"))
                    self.redirect("/roles")
                elif re.fullmatch(r"/roles/\d+/delete", path):
                    SERVICE.delete_role(user, int(path.split("/")[2]))
                    self.redirect("/roles")
                elif path == "/candidates":
                    SERVICE.create_candidate(
                        user, form.get("role_id"), form.get("name"), form.get("email"),
                        form.get("phone"), form.get("experience"), form.get("skills"),
                        form.get("resume_text"))
                    self.redirect("/candidates")
                elif re.fullmatch(r"/candidates/\d+/stage", path):
                    SERVICE.update_candidate_stage(user, int(path.split("/")[2]),
                                                   form.get("stage"))
                    self.redirect("/candidates")
                elif re.fullmatch(r"/candidates/\d+/delete", path):
                    SERVICE.delete_candidate(user, int(path.split("/")[2]))
                    self.redirect("/candidates")
                elif path == "/users":
                    SERVICE.create_user(user, form.get("name"), form.get("email"),
                                        form.get("password"), form.get("role"))
                    self.redirect("/users")
                elif re.fullmatch(r"/users/\d+/delete", path):
                    SERVICE.delete_user(user, int(path.split("/")[2]))
                    self.redirect("/users")
                elif path == "/settings":
                    SERVICE.update_settings(
                        user, form.get("min_score"), form.get("auto_reject") == "on",
                        email_from_name=form.get("email_from_name", ""),
                        email_from_address=form.get("email_from_address", ""),
                        email_auto_send=form.get("email_auto_send") == "on",
                        email_subject_template=form.get("email_subject_template", ""),
                        email_body_template=form.get("email_body_template", ""))
                    self.redirect("/settings")
                elif path == "/settings/test-email":
                    SERVICE.send_test_email(user, form.get("to_email"))
                    self.redirect("/settings")
                elif re.fullmatch(r"/emails/\d+/resend", path):
                    SERVICE.resend_email(user, int(path.split("/")[2]))
                    self.redirect("/settings")
                elif path == "/billing/checkout":
                    result = SERVICE.start_checkout(user, form.get("plan"))
                    if result["configured"]:
                        self.redirect(result["checkout_url"])
                    else:
                        self.send_html(page("Payments not configured", f"""
                            <h1>Payments not configured yet</h1>
                            <div class='card'><p>{esc(result['message'])}</p>
                            <p><a href='/billing'>Back to Billing</a></p></div>""", user))
                elif path == "/admin/backup":
                    backup = SERVICE.create_backup(user)
                    self.send_html(page("Backup created", f"""
                        <h1>Backup created</h1><div class='card ok'>
                        {esc(backup['filename'])} ({backup['size_bytes']} bytes)
                        was saved on the server.</div>""", user))
                else:
                    self.send_html(page("Not found", "<h1>Page not found</h1>"), status=404)
        except PermissionError as error:
            self.send_html(page("Forbidden", f"<p class='error'>{esc(error)}</p>"), status=403)
        except LookupError as error:
            self.send_html(page("Not found", f"<p class='error'>{esc(error)}</p>"), status=404)
        except ValueError as error:
            self.send_html(page("Error", f"<p class='error'>{esc(error)}</p>"
                                "<p><a href='javascript:history.back()'>Go back</a></p>"),
                           status=400)


def main():
    global SERVICE
    db_path = os.environ.get("DATABASE_PATH", "data/app.db")
    if len(sys.argv) > 1 and sys.argv[1] == "demo-seed":
        # Synthetic local demo data only; Service refuses in production and
        # without ALLOW_DEMO_SEED=1.
        service = Service(db_path)
        for demo in service.seed_demo_companies():
            print(f"Demo: {demo['company']} slug={demo['slug']} "
                  f"admin={demo['admin_email']} password=demo-password-1")
        return
    if len(sys.argv) > 1 and sys.argv[1] == "backup":
        backup_dir = os.environ.get("BACKUP_DIR", "data/backups")
        os.makedirs(backup_dir, exist_ok=True)
        stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S-%f")
        dest = sys.argv[2] if len(sys.argv) > 2 else os.path.join(
            backup_dir, f"app-backup-{stamp}.db")
        print(f"Backup written to {backup_database(db_path, dest)}")
        return
    SERVICE = Service(db_path)
    host = os.environ.get("HOST", "127.0.0.1")
    port = int(os.environ.get("PORT", "8000"))
    print(f"HireSift Phase 3 running at http://{host}:{port}")
    ThreadingHTTPServer((host, port), Handler).serve_forever()


if __name__ == "__main__":
    main()
