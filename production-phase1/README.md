# Interview Selection App — Production Phase 3

The production foundation for selling the Interview Selection App to
companies. The existing Muse space stays as the private prototype; this is a
standalone codebase that can later be deployed on ordinary hosting.
Phase 1 added company accounts and tenant isolation; Phase 2 added email,
verification/password reset, privacy/terms, export/backup, and an admin
dashboard; Phase 3 adds plans/trials/limits, Razorpay test-mode billing, and a
landing/pricing page. A free PythonAnywhere WSGI version is included for
Rahul's college project (no money, no live payments).

## Stack choice

**Python 3 standard library only + SQLite.** No packages to install, so the
code stays small and readable, and it runs anywhere Python 3 runs. Pages are
simple server-rendered forms with the app's purple theme. SQLite is right for
early small customers; move to PostgreSQL when many companies or heavy
traffic arrive (the queries are plain SQL, scoped by `company_id`).
A Phase 1/2 database upgrades automatically on first run (new columns/tables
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

### Phase 3

- **Landing + pricing pages** — public `/` and `/pricing` for small Indian
  teams, honest claims only (no fake testimonials/logos/counts), purple
  theme, mobile-friendly, with signup/login/privacy/terms links.
- **Plans, trial, limits** — new companies start on the Starter plan with a
  trial (`PLAN_TRIAL_DAYS`, default 14). Example changeable defaults:
  Starter ₹299/month (3 users, 5 roles, 100 candidates/month) and Growth
  ₹999/month (10 users, 20 roles, 500 candidates/month). These are
  **examples only — Rahul has not chosen final pricing**; change them with
  `PLAN_*` environment variables (see `.env.example`).
- **Billing page** — `/billing` (admin only): current plan/status, trial and
  period end, usage vs limits, plan choices, and billing events.
  Recruiters cannot manage billing.
- **Limit + expiry policy** — limits are enforced on the server for users,
  roles, and candidates/month (including public Apply). When a trial or
  paid period ends, or status is past-due/cancelled/expired, existing data
  stays viewable and exportable, but creating new users/roles/candidates
  pauses until renewal/upgrade.
- **Razorpay, test mode only** — Razorpay is the chosen provider, but this
  college version refuses live keys (`rzp_live_...`). Checkout redirects to
  dashboard-created Razorpay **test-mode Payment Links**
  (`RAZORPAY_STARTER_PAYMENT_LINK_URL` /
  `RAZORPAY_GROWTH_PAYMENT_LINK_URL`), so the app makes no outbound Razorpay
  API call and works on PythonAnywhere free. When settings are absent it
  honestly says Razorpay test mode is not configured and records no fake
  payment. `/webhooks/razorpay` (also `/webhooks/payments`) verifies
  `X-Razorpay-Signature` as HMAC-SHA256 over the exact raw body with
  `RAZORPAY_WEBHOOK_SECRET`, deduplicates by `X-Razorpay-Event-Id`, and maps
  subscription/payment-link events to active/past_due/cancelled/expired.
  Company mapping is trusted only from a stored Razorpay
  subscription/customer id, merchant-set notes (`company_id`, `plan`), or a
  pending checkout reference stored by this app — never from a customer
  email/name claim. Card details are never stored.
- **Demo companies** — automated tests create two synthetic demo companies
  and verify isolation, trial/limits, and webhook changes. Locally you can
  also run `ALLOW_DEMO_SEED=1 python3 app.py demo-seed` (synthetic
  `@demo-*.test` accounts, password `demo-password-1`). It refuses when
  `APP_ENV=production` or without the explicit flag.

## What it does not include yet

- Live payments (Razorpay account activation/KYC and live keys are later;
  college demo stays in Razorpay Test Mode)
- Bulk upload, video responses, language settings, AI chat — later

Do not charge paying customers yet: live Razorpay needs account
activation/KYC and fees, and selling still needs a legal review of
privacy/terms and email deliverability setup (SPF/DKIM/DMARC) first.

## Run locally

```bash
cd ~/workspace/interview-selection-app/production-phase1
python3 app.py
```

Open http://127.0.0.1:8000 for the landing page, sign up a company
(starts a trial), then add roles/candidates. Admins see plan/usage at
`/billing`.
The database is created at `data/app.db` on first run.

Without SMTP, emails (including verification/reset links) are logged as
`queued` and not delivered. To test those flows locally, set the dev outbox
and read the links from that file:

```bash
DEV_EMAIL_OUTBOX=data/dev-outbox.jsonl python3 app.py
```

`DEV_EMAIL_OUTBOX` writes full email copies, including auth links. It is a
local-testing aid only — **never set it in production**.

## Free PythonAnywhere deployment (college project, ₹0)

PythonAnywhere free Beginner gives one web app at
`YOUR_USERNAME.pythonanywhere.com`, 512 MiB persistent disk, and free HTTPS.
The SQLite database therefore stays saved. Limits: no custom domain, one web
worker, restricted outbound internet (SMTP email may stay `queued`), and you
must click the monthly renewal button in the Web tab or the free site stops.

1. Create a free **Beginner** account at PythonAnywhere yourself. Do not pay.
2. Open a Bash console there and clone the repo:
   `git clone https://github.com/Rahul10o/Resume_filter.git`
   The app folder is `~/Resume_filter/production-phase1`.
   (If GitHub is not updated yet, upload the deployment zip instead and unzip
   it in your home folder; keep the same folder name if you can.)
3. Go to **Web → Add a new web app → Manual configuration → Python 3**
   (choose the newest Python 3 offered). Keep the free
   `YOUR_USERNAME.pythonanywhere.com` domain.
4. Open the WSGI configuration file link shown on the Web tab and replace its
   contents with this, changing only `YOUR_USERNAME` and, later, the Razorpay
   test values. Secrets go here on PythonAnywhere only — never in GitHub:

   ```python
   import os
   import sys

   project = "/home/YOUR_USERNAME/Resume_filter/production-phase1"
   if project not in sys.path:
       sys.path.insert(0, project)

   os.environ["APP_ENV"] = "demo"
   os.environ["APP_BASE_URL"] = "https://YOUR_USERNAME.pythonanywhere.com"
   os.environ["COOKIE_SECURE"] = "1"
   os.environ["REQUIRE_EMAIL_VERIFICATION"] = "0"
   # DATABASE_PATH is optional; default is <project>/data/app.db (persistent).
   # os.environ["DATABASE_PATH"] = project + "/data/app.db"

   # Razorpay TEST MODE only. Leave blank until you create test links/keys.
   os.environ["RAZORPAY_KEY_ID"] = ""          # must start with rzp_test_
   os.environ["RAZORPAY_KEY_SECRET"] = ""      # server-side only; unused by links
   os.environ["RAZORPAY_WEBHOOK_SECRET"] = ""  # secret you set on the webhook
   os.environ["RAZORPAY_STARTER_PAYMENT_LINK_URL"] = ""
   os.environ["RAZORPAY_GROWTH_PAYMENT_LINK_URL"] = ""
   # Optional, if you create Razorpay subscription plans in Test Mode:
   os.environ["RAZORPAY_STARTER_PLAN_ID"] = ""
   os.environ["RAZORPAY_GROWTH_PLAN_ID"] = ""

   from wsgi import application
   ```

5. Click **Reload** on the Web tab, then open
   `https://YOUR_USERNAME.pythonanywhere.com`. Sign up a demo company and
   check Dashboard/Billing. The database file is created automatically at
   `production-phase1/data/app.db`.
6. Every month, open the Web tab and click the renewal button
   (“Run until 1 month from today” or similar) so the free site stays up.
7. Back up before big changes: use Admin → Backup, and also download a copy
   of `data/app.db` from the Files tab to your own device. Free disk is only
   512 MiB, so delete old backups you no longer need.

Email note: free outbound internet is restricted, so SMTP may not send.
Leave SMTP blank for the college demo; emails will honestly show `queued`,
and `REQUIRE_EMAIL_VERIFICATION=0` lets demo users log in without a
verification email. Do not set `DEV_EMAIL_OUTBOX` on PythonAnywhere.

## Razorpay test-mode setup (later, still ₹0)

Keep Razorpay in **Test Mode** for college. Test payments use test
cards/UPI methods and do not take real money. Live mode needs Razorpay
account activation/KYC and transaction fees, so do not use live keys here;
this app refuses `rzp_live_` keys.

1. Create your own Razorpay account and stay in **Test Mode**. Do not share
   keys in chat or commit them to GitHub.
2. In Test Mode, generate API keys and copy the test Key ID
   (`rzp_test_...`) and Key Secret into the PythonAnywhere WSGI file above.
   The Key Secret stays server-side; dashboard Payment Links do not need it,
   but it is kept ready for a future API integration.
3. In Test Mode, create one Payment Link for Starter and one for Growth
   (example amounts ₹299 and ₹999, or your chosen demo amounts). Paste each
   link URL into `RAZORPAY_STARTER_PAYMENT_LINK_URL` /
   `RAZORPAY_GROWTH_PAYMENT_LINK_URL` in the WSGI file.
4. Add a webhook in Razorpay Test Mode:
   URL `https://YOUR_USERNAME.pythonanywhere.com/webhooks/razorpay`,
   set a webhook secret, and enable events such as `payment_link.paid`,
   `payment.captured`, `payment.failed`, `subscription.activated`,
   `subscription.charged`, `subscription.pending`,
   `subscription.halted`, and `subscription.cancelled`.
   Put the same secret in `RAZORPAY_WEBHOOK_SECRET` in the WSGI file.
5. Reload the PythonAnywhere web app. In the app, an admin opens Billing,
   chooses a plan, and pays on the Razorpay test link with a Razorpay test
   method. Only the signed webhook can change the plan/status.
6. Mapping note: a shared dashboard Payment Link does not automatically know
   which company paid. For automatic activation, the webhook must carry a
   trusted mapping: merchant-set notes (`company_id`, `plan`), a stored
   Razorpay subscription/customer id, or a pending checkout reference from
   an API-created link/subscription. If none is present, the webhook is
   logged as `ignored` and no plan is guessed from email/name. Creating
   per-company subscriptions/links through Razorpay's API needs outbound
   internet access from PythonAnywhere, which free accounts restrict, so
   verify that separately before relying on API-created subscriptions.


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

## Live payments later (not for college demo)

Live Razorpay is a later business step: account activation/KYC, fees,
final prices, taxes/invoices/refunds, legal review, and a deliberate code
change to allow live keys. Until then, keep Test Mode only.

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

30 tests, synthetic data in temporary databases, fake mailer injected (no
real email is ever sent; webhook events are synthetic and locally signed).
They cover Phase 1 (signup/login/logout, hashing, permissions, tenant
isolation, screening, Apply/Track privacy), Phase 2 (shortlist email
exactly once, queued/failed/resend, test-email permissions, verification
and reset token expiry/single-use, reset session invalidation, export
isolation with no secrets, backup creation, admin dashboard
counts/permissions, login rate limiting), and Phase 3 (trial creation,
plan-limit enforcement, expired read/export policy, billing permissions,
checkout-not-configured honesty, webhook signature/idempotency/transitions,
landing/pricing rendering, two-demo-company isolation), plus WSGI/
PythonAnywhere adapter and Razorpay test-mode link/webhook tests.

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
5. Deployment checklist before charging companies: hosting + domain +
   HTTPS, `APP_ENV=production`, SMTP with SPF/DKIM/DMARC, scheduled
   off-server backups with a tested restore, legal review of
   privacy/terms/pricing/refunds, payment provider account + KYC + test-mode
   checkout/webhook verification, final `PLAN_*` prices, and support contact.
   Re-check tenant isolation and billing tests after every change.

## Security notes and known limits

- Passwords: PBKDF2-HMAC-SHA256, 200,000 rounds, random salt per user.
- Sessions and auth tokens: random values, only SHA-256 hashes stored,
  expiry enforced server-side; logout and password reset delete sessions.
- Login rate limiting per email/IP; CSRF tokens on signed-in forms.
- All user input is HTML-escaped in pages; SQL uses bound parameters.
- Email log bodies for verification/reset emails are stored redacted, so
  plain auth tokens are never in the database or logs.
- Billing: Razorpay test-mode Payment Links + webhook signature
  verification + idempotent event log; no card details are stored and live
  keys are refused in this college version.
- Known limits: one global email = one account, SQLite write concurrency is
  limited, resume handling is pasted text only (no file upload yet), email
  sending is synchronous (no background queue/worker), and there is no
  CAPTCHA on public Apply/signup yet.
