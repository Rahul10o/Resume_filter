"""
Interview Selection App - Production Phase 1

A small, dependency-free Python app:
- Company signup/login with hashed passwords and server-side sessions
- Separate data for every company (multi-tenancy by company_id)
- Admin / recruiter permissions, enforced on the server
- Roles, candidates, and screening on experience + skill only
- Public Apply / Track pages scoped by company slug

Run:  python3 app.py
Then open http://127.0.0.1:8000
"""

import hashlib
import hmac
import html
import os
import re
import secrets
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from http import cookies
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, unquote, urlparse

# ---------------------------------------------------------------------------
# Small helpers
# ---------------------------------------------------------------------------

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
STAGES = ["Applied", "Screening", "Phone", "Technical", "Panel", "Offer", "Hired", "Rejected"]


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

SCHEMA = """
CREATE TABLE IF NOT EXISTS companies (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    company_id INTEGER NOT NULL REFERENCES companies(id),
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'recruiter')),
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
    auto_reject INTEGER NOT NULL DEFAULT 1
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


class Service:
    """All app logic. The web layer below is only forms + pages."""

    def __init__(self, db_path):
        self.db_path = db_path
        if db_path != ":memory:":
            os.makedirs(os.path.dirname(os.path.abspath(db_path)), exist_ok=True)
        with self.db() as conn:
            conn.executescript(SCHEMA)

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
            company_id = conn.execute(
                "INSERT INTO companies (name, slug, created_at) VALUES (?, ?, ?)",
                (company_name, slug, now_iso()),
            ).lastrowid
            conn.execute("INSERT INTO settings (company_id) VALUES (?)", (company_id,))
            user_id = conn.execute(
                "INSERT INTO users (company_id, name, email, password_hash, role, created_at)"
                " VALUES (?, ?, ?, ?, 'admin', ?)",
                (company_id, admin_name, email, password_hash, now_iso()),
            ).lastrowid
        return self._user_by_id(user_id)

    def login(self, email, password):
        """Return (session_token, user). Only the token hash is stored."""
        email = clean_email(email)
        with self.db() as conn:
            row = conn.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
            if not row or not check_password(password, row["password_hash"]):
                raise ValueError("Wrong email or password.")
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
        if csrf_token:
            user["csrf_token"] = csrf_token
        return user

    @staticmethod
    def require_admin(actor):
        if actor["role"] != "admin":
            raise PermissionError("Only an admin can do this.")

    # -- user management (admin only, own company only) ---------------------

    def create_user(self, actor, name, email, password, role):
        self.require_admin(actor)
        name = require_text(name, "Name")
        email = clean_email(email)
        if role not in ("admin", "recruiter"):
            raise ValueError("Role must be admin or recruiter.")
        password_hash = hash_password(password)
        with self.db() as conn:
            if conn.execute("SELECT 1 FROM users WHERE email = ?", (email,)).fetchone():
                raise ValueError("An account with this email already exists.")
            user_id = conn.execute(
                "INSERT INTO users (company_id, name, email, password_hash, role, created_at)"
                " VALUES (?, ?, ?, ?, ?, ?)",
                (actor["company_id"], name, email, password_hash, role, now_iso()),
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
                "auto_reject": bool(row["auto_reject"])}

    def update_settings(self, actor, min_score, auto_reject):
        self.require_admin(actor)
        min_score = int(require_number(min_score, "Minimum score"))
        if min_score > 100:
            raise ValueError("Minimum score cannot be above 100.")
        with self.db() as conn:
            conn.execute(
                "UPDATE settings SET min_score = ?, auto_reject = ? WHERE company_id = ?",
                (min_score, 1 if auto_reject else 0, actor["company_id"]),
            )
        return self.get_settings(actor)

    # -- roles (recruiters can manage; only admins can delete) --------------

    def create_role(self, actor, title, required_experience, required_skills):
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


# ---------------------------------------------------------------------------
# Web pages (simple server-rendered forms, purple theme)
# ---------------------------------------------------------------------------

CSS = """
body{font-family:system-ui,sans-serif;background:#f4f0ff;color:#241b3a;margin:0}
main{max-width:860px;margin:0 auto;padding:24px 16px 48px}
nav{background:#6d28d9;color:#fff;padding:12px 16px;display:flex;gap:16px;flex-wrap:wrap}
nav a{color:#fff;text-decoration:none;font-weight:600}
.card{background:#fff;border:1px solid #ddd0ff;border-radius:14px;padding:18px;margin:16px 0}
label{display:block;margin:10px 0 4px;font-weight:600}
input,select,textarea{width:100%;padding:10px;border:1px solid #c9b8f5;border-radius:8px;box-sizing:border-box}
button{background:#6d28d9;color:#fff;border:0;border-radius:8px;padding:10px 18px;margin-top:14px;cursor:pointer}
table{width:100%;border-collapse:collapse}td,th{padding:8px;border-bottom:1px solid #eee6ff;text-align:left}
.error{background:#ffe4e6;padding:12px;border-radius:8px}.ok{background:#dcfce7;padding:12px;border-radius:8px}
.small{color:#6b5b95;font-size:14px}
"""


def page(title, body, user=None):
    nav = ""
    if user:
        nav = ("<nav><a href='/dashboard'>Dashboard</a><a href='/roles'>Roles</a>"
               "<a href='/candidates'>Candidates</a>")
        if user["role"] == "admin":
            nav += "<a href='/users'>Users</a><a href='/settings'>Settings</a>"
        nav += ("<form method='post' action='/logout' style='margin:0'>"
                f"<input type='hidden' name='csrf' value='{esc(user.get('csrf_token',''))}'>"
                "<button style='margin:0;background:#4c1d95'>Log out</button></form></nav>")
    return (f"<!doctype html><html><head><meta charset='utf-8'>"
            f"<meta name='viewport' content='width=device-width,initial-scale=1'>"
            f"<title>{esc(title)}</title><style>{CSS}</style></head>"
            f"<body>{nav}<main>{body}</main></body></html>")


def esc(value):
    return html.escape(str(value if value is not None else ""), quote=True)


def csrf_field(user):
    return f"<input type='hidden' name='csrf' value='{esc(user.get('csrf_token',''))}'>"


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
        path = urlparse(self.path).path
        try:
            if path == "/":
                self.redirect("/dashboard" if self.current_user() else "/login")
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
                    <p class='small'>Already have an account? <a href='/login'>Log in</a></p>
                    </div>"""))
            elif path == "/login":
                self.send_html(page("Log in", """
                    <h1>Log in</h1><div class='card'>
                    <form method='post' action='/login'>
                    <label>Email</label><input name='email' type='email' required>
                    <label>Password</label><input name='password' type='password' required>
                    <button>Log in</button></form>
                    <p class='small'>New company? <a href='/signup'>Sign up</a></p></div>"""))
            elif path == "/dashboard":
                user = self.require_login()
                if user:
                    roles = SERVICE.list_roles(user)
                    candidates = SERVICE.list_candidates(user)
                    shortlisted = sum(1 for c in candidates
                                      if c["screening_status"] == "shortlisted")
                    self.send_html(page("Dashboard", f"""
                        <h1>{esc(user['company_name'])}</h1>
                        <div class='card'><p>Roles: <b>{len(roles)}</b> ·
                        Candidates: <b>{len(candidates)}</b> ·
                        Shortlisted: <b>{shortlisted}</b></p>
                        <p class='small'>Candidate apply link:
                        /apply/{esc(user['company_slug'])} · Track link:
                        /track/{esc(user['company_slug'])}</p></div>""", user))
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
                    self.send_html(page("Settings", f"""
                        <h1>Company settings</h1><div class='card'>
                        <form method='post' action='/settings'>{csrf_field(user)}
                        <label>Minimum shortlist score</label>
                        <input name='min_score' type='number' min='0' max='100'
                               value='{settings['min_score']}'>
                        <label><input type='checkbox' name='auto_reject' {checked}
                               style='width:auto'> Auto-reject unsuitable candidates
                               (off = Needs Review)</label>
                        <button>Save settings</button></form></div>""", user))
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
        form = self.form()
        try:
            if path == "/signup":
                SERVICE.create_company(form.get("company_name"), form.get("admin_name"),
                                       form.get("email"), form.get("password"))
                token, _ = SERVICE.login(form.get("email"), form.get("password"))
                self.redirect("/dashboard", {"Set-Cookie": self.session_cookie(token)})
            elif path == "/login":
                token, _ = SERVICE.login(form.get("email"), form.get("password"))
                self.redirect("/dashboard", {"Set-Cookie": self.session_cookie(token)})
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
                    SERVICE.update_settings(user, form.get("min_score"),
                                            form.get("auto_reject") == "on")
                    self.redirect("/settings")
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
    SERVICE = Service(os.environ.get("DATABASE_PATH", "data/app.db"))
    host = os.environ.get("HOST", "127.0.0.1")
    port = int(os.environ.get("PORT", "8000"))
    print(f"Interview Selection App Phase 1 running at http://{host}:{port}")
    ThreadingHTTPServer((host, port), Handler).serve_forever()


if __name__ == "__main__":
    main()
