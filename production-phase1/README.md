# Interview Selection App — Production Phase 2

The production foundation for selling the Interview Selection App to
companies. The existing Muse space stays as the private prototype; this is a
standalone codebase that can later be deployed on ordinary hosting.
Phase 1 added company accounts and tenant isolation; Phase 2 adds email,
verification/password reset, privacy/terms, export/backup, and an admin
dashboard.

## Stack choice

**Python 3 standard library only + SQLite.** No packages to install, so the
code stays small and readable, and it runs anywhere Python 3 runs. Pages are
simple server-rendered forms with the app's purple theme. SQLite is right for
early small customers; move to PostgreSQL when many companies or heavy
traffic arrive (the queries are plain SQL, scoped by `company_id`).
A Phase 1 database upgrades automatically on first run (new columns/tables
are added; existing users are marked email-verified so nobody is locked out).

## What it includes

### Phase 1

- **Company signup** — company name + admin name/email/password creates the
  company and its first admin. Duplicate emails are rejected.
- **Login/logout** — passwords hashed with PBKDF2 (never stored plain),
  server-side sessions, `HttpOnly` + `SameSite=Lax` cookie, 7-day expiry
  (configurable), CSRF token on signed-in forms.
- **Separate data per company** — every company-owned record carries
  `company_id`, and every query filters by the signed-in user's company.
  Guessing another company's role/candidate/user id returns "not found".
- **Permissions, enforced on the server**
  - Admin: manage users, company settings, delete roles/candidates/users.
  - Recruiter: manage roles/candidates/screening/stages; cannot manage
    users/settings or delete records.
- **Hiring core** — roles (title, required experience years, required
  skills), candidates (name/email/phone, experience, skills, resume text,
  stage), screening on **experience + skill only** (never location or
  education), with shortlisted / rejected / needs-review status and reason.
  Company settings control the minimum shortlist score and auto-reject.
- **Candidate Apply / Track** — public pages per company slug
  (`/apply/<company-slug>`, `/track/<company-slug>`). Apply returns an
  Application ID; Track needs email + Application ID and shows only that
  candidate's own status/stage (reason if rejected) — never scores, notes,
  or other candidates.

### Phase 2

- **Email sending (SMTP)** — per-company Settings: from name/address,
  auto-send on shortlist on/off, subject/body templates with placeholders
  `{candidate_name}`, `{company_name}`, `{role_title}`, `{application_id}`.
  Every email is written to an **email log** first, then sending is
  attempted. Status is honest: `sent` only after SMTP succeeds, `queued`
  when SMTP is not configured, `failed` when SMTP errors. Admins can send a
  **test email** and **resend** queued/failed emails from Settings.
  A shortlisted candidate gets **exactly one** auto-email (dedupe key per
  candidate; repeat actions and resending a sent email do not duplicate it).
  Auto-send defaults to off until an admin enables it, and turning it on
  does not email candidates shortlisted earlier.
- **Email verification** — signup emails a verification link (48-hour
  expiry, single-use; only the token hash is stored). Policy: unverified
  users may log in with a reminder banner by default; set
  `REQUIRE_EMAIL_VERIFICATION=1` in production to block login until
  verified. Admin-created users are marked verified (the admin vouches for
  the address). Resend-verification replies are generic and never reveal
  whether an email exists.
- **Password reset** — forgot-password always replies the same way, whether
  or not the email exists. Reset links expire in 1 hour, are single-use,
  store only token hashes, and a successful reset signs the user out
  everywhere. Plain tokens never appear in the database or email-log bodies
  (auth email bodies are stored redacted).
- **Privacy / Terms pages** — public `/privacy` and `/terms`, linked from
  signup, login, and every page footer. They are plain-language **draft
  placeholders**: review them with a lawyer and fill in real details before
  selling. No legal details are invented for you.
- **Export (admin only)** — `/admin/export.json` (company, settings, users,
  roles, candidates, email-log metadata) and
  `/admin/export/candidates.csv`. Exports contain only the admin's own
  company and never password hashes, tokens, or sessions.
- **Backup** — admin dashboard button or `python3 app.py backup` creates a
  timestamped SQLite backup in `BACKUP_DIR` using SQLite's safe backup API.
  Backups stay on the server and are **not downloadable** (one database
  holds every company). Restore steps are below.
- **Admin dashboard** — `/admin` (admins only): counts of roles, candidates
  (by screening status and stage), users, emails by status, recent
  candidates/emails, and links to users, settings/email log, exports, and
  backup. Recruiters get 403.
- **Login rate limiting** — after `LOGIN_MAX_ATTEMPTS` failures (default 5)
  for the same email or IP within `LOGIN_WINDOW_MINUTES` (default 15),
  further logins are refused until the window passes.

## What it does not include yet

- Payments / pricing plans — Phase 3
- Bulk upload, video responses, language settings, AI chat — later
- Landing page — Phase 3

Do not charge paying customers yet: it still needs HTTPS hosting/domain,
payments, a legal review of privacy/terms, and email deliverability setup
(SPF/DKIM/DMARC on your sending domain) first.

## Run locally

```bash
cd ~/workspace/interview-selection-app/production-phase1
python3 app.py
```

Open http://127.0.0.1:8000, sign up a company, then add roles/candidates.
The database is created at `data/app.db` on first run.

Without SMTP, emails (including verification/reset links) are logged as
`queued` and not delivered. To test those flows locally, set the dev outbox
and read the links from that file:

```bash
DEV_EMAIL_OUTBOX=data/dev-outbox.jsonl python3 app.py
```

`DEV_EMAIL_OUTBOX` writes full email copies, including auth links. It is a
local-testing aid only — **never set it in production**.

## Configure SMTP

Set these environment variables (see `.env.example`); the app reads real
environment variables and does not load `.env` files itself:

```bash
SMTP_HOST=smtp.example.com SMTP_PORT=587 \
SMTP_USERNAME=your-smtp-user SMTP_PASSWORD=your-smtp-password \
SMTP_USE_TLS=1 APP_BASE_URL=https://your-domain.example \
REQUIRE_EMAIL_VERIFICATION=1 COOKIE_SECURE=1 \
python3 app.py
```

- `SMTP_PORT=587` with `SMTP_USE_TLS=1` is the usual setup; for implicit SSL
  (port 465) set `SMTP_USE_SSL=1` instead.
- Each company sets its own from name/address in Settings; `SMTP_FROM` is
  the fallback. Your provider may require the from address/domain to be
  verified, with SPF/DKIM records, or mail will bounce or land in spam.
- After configuring, use **Settings → Send test email** and check the email
  log shows `sent`. Queued emails from before can be resent from the log.

## Backup and restore

Create a backup (safe while the app runs):

```bash
python3 app.py backup                 # into BACKUP_DIR (default data/backups)
python3 app.py backup /path/to/backup.db
```

Copy backups off the server regularly (another disk/provider), and test
restoring. To restore: stop the app, replace the database file
(`DATABASE_PATH`, default `data/app.db`) with the backup file, start the app.

## Run tests

```bash
cd ~/workspace/interview-selection-app/production-phase1
python3 -m unittest discover -s tests -v
```

18 tests, synthetic data in temporary databases, fake mailer injected (no
real email is ever sent). They cover Phase 1 (signup/login/logout, hashing,
permissions, tenant isolation, screening, Apply/Track privacy) and Phase 2
(shortlist email exactly once, queued/failed/resend, test-email permissions,
verification and reset token expiry/single-use, reset session invalidation,
export isolation with no secrets, backup creation, admin dashboard
counts/permissions, login rate limiting).

## Deployment notes (later, not done yet)

1. Put the app on a small VPS or Python-friendly host behind a reverse proxy
   (for example Caddy or Nginx) with a real domain and **HTTPS**.
2. Set `HOST=0.0.0.0`, `PORT` as the host requires, `COOKIE_SECURE=1`,
   `APP_BASE_URL=https://your-domain`, `REQUIRE_EMAIL_VERIFICATION=1`, and
   `DATABASE_PATH` / `BACKUP_DIR` to persistent disk paths outside the code
   folder. Never set `DEV_EMAIL_OUTBOX` in production.
3. Schedule daily backups and copy them off-server; test restoring.
4. Run it as a service (systemd or the host's process manager) so it
   restarts on reboot/crash.
5. Before charging companies: payments, legal review of privacy/terms,
   SPF/DKIM/DMARC for the sending domain, and a landing/pricing page.
   Re-check tenant isolation tests after every change.

## Security notes and known limits

- Passwords: PBKDF2-HMAC-SHA256, 200,000 rounds, random salt per user.
- Sessions and auth tokens: random values, only SHA-256 hashes stored,
  expiry enforced server-side; logout and password reset delete sessions.
- Login rate limiting per email/IP; CSRF tokens on signed-in forms.
- All user input is HTML-escaped in pages; SQL uses bound parameters.
- Email log bodies for verification/reset emails are stored redacted, so
  plain auth tokens are never in the database or logs.
- Known limits: one global email = one account, SQLite write concurrency is
  limited, resume handling is pasted text only (no file upload yet), email
  sending is synchronous (no background queue/worker), and there is no
  CAPTCHA on public Apply/signup yet.
