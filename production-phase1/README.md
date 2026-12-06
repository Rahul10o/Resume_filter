# Interview Selection App — Production Phase 1

The first production foundation for selling the Interview Selection App to
companies. The existing Muse space stays as the private prototype; this is a
new standalone codebase that can later be deployed on ordinary hosting.

## Stack choice

**Python 3 standard library only + SQLite.** No packages to install, so the
code stays small and readable, and it runs anywhere Python 3 runs. Pages are
simple server-rendered forms with the app's purple theme. SQLite is right for
Phase 1 and early small customers; move to PostgreSQL when many companies or
heavy traffic arrive (the queries are plain SQL, scoped by `company_id`).

## What Phase 1 includes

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

## What Phase 1 does not include (later phases)

- Email sending (office Gmail / transactional email) — Phase 2
- Password reset, email verification — Phase 2
- Payments / pricing plans — Phase 3
- Bulk upload, video responses, language settings, AI chat — later
- Landing page, privacy/terms pages, admin dashboard for Rahul — Phase 2/3

Do not charge paying customers on Phase 1 alone: it still needs HTTPS
hosting, backups, password reset, email, and legal pages first.

## Run locally

```bash
cd ~/workspace/interview-selection-app/production-phase1
python3 app.py
```

Open http://127.0.0.1:8000, sign up a company, then add roles/candidates.
The database is created at `data/app.db` on first run.

## Run tests

```bash
cd ~/workspace/interview-selection-app/production-phase1
python3 -m unittest discover -s tests -v
```

Tests use synthetic data in a temporary database and cover signup/login/
logout, wrong password, duplicate email, password hashing, admin vs
recruiter permissions, tenant isolation for roles/candidates/users/settings
(including guessed IDs), experience+skill-only screening, and Apply/Track
privacy.

## Environment variables

See `.env.example`. The app reads real environment variables (it does not
load `.env` files itself), for example:

```bash
DATABASE_PATH=data/app.db PORT=8000 COOKIE_SECURE=1 python3 app.py
```

Never commit real secrets. Phase 1 needs no secret keys.

## Deployment notes (later, not done in Phase 1)

1. Put the app on a small VPS or Python-friendly host behind a reverse proxy
   (for example Caddy or Nginx) with a real domain and **HTTPS**.
2. Set `HOST=0.0.0.0`, `PORT` as the host requires, `COOKIE_SECURE=1`, and
   `DATABASE_PATH` to a persistent disk path outside the code folder.
3. Back up the SQLite file daily (copy it while the app is stopped, or use
   `sqlite3 data/app.db ".backup backup.db"`), and test restoring a backup.
4. Run it as a service (systemd or the host's process manager) so it
   restarts on reboot/crash.
5. Before charging companies: add password reset + email verification,
   transactional email, privacy/terms pages, rate limiting on login/apply,
   and payments. Re-check tenant isolation tests after every change.

## Security notes and known limits

- Passwords: PBKDF2-HMAC-SHA256, 200,000 rounds, random salt per user.
- Sessions: random token in the cookie, only its SHA-256 hash stored,
  expiry enforced server-side, logout deletes the session.
- All user input is HTML-escaped in pages; SQL uses bound parameters.
- Known limits: no login rate limiting yet, no email verification or
  password reset, one global email = one account, SQLite write concurrency
  is limited, and resume handling is pasted text only (no file upload yet).
