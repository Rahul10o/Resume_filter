# Resume Filter — Interview Selection App

An interview selection app for hiring. It screens resumes with AI **before** they reach the recruiter, so only suitable candidates appear on the shortlist.

## What it does

- Create a role with just two requirements: **required experience** and **required skills**
- Add candidates with a resume file and resume text
- AI screening checks each resume against **experience and skill only**
  - Matching candidates go to the **Shortlist** with a suitability score
  - Candidates who fail on experience or skill go to **Rejected by AI**, with the reason shown
  - Location and education are **not** used for screening
- Move shortlisted candidates through the pipeline:
  `Applied → Screening → Phone → Technical → Panel → Offer → Hired`
- Add interview scorecards (Technical, Communication, Problem-solving, Culture fit — out of 5, with recommendation and feedback)
- Re-screen a resume, or override an AI rejection into the shortlist
- View uploaded PDF resumes and video responses in the candidate profile
- Ask questions in the **AI Chat** panel (see AI Chat below)

## Pages

The app is split into separate pages, opened from the ☰ menu in the top-left corner:

- **Interview Dashboard** — pipeline and status breakdowns
- **Candidates** — the filtered candidate list
- **Filters** — pick filters, see the live match count, then tap “Show matching candidates”
- **Roles** — create and manage roles
- **Shortlist** — only suitable candidates
- **Rejected by AI** — unsuitable candidates, with the reason for each
- **To Screen** — candidates waiting for screening
- **Video Responses** — candidates with a video response
- **Candidate Apply** — candidates apply themselves: pick a role, enter name, email and phone, upload a resume and an optional video, and get an Application ID. AI screening runs on experience and skill only.
- **Candidate Track** — candidates enter their email and Application ID to see only their own status and stage. It never shows scores, notes, or other candidates.
- **Bulk Upload** — pick the role once, then upload up to 20 resumes at once. Each one is screened on experience and skill only; duplicates are skipped by email (or name + phone) and listed, with a summary of Shortlisted, Rejected by AI, To Screen, and skipped duplicates.
- **Settings** — grouped cards with one Save button: a Profile card; a Language card (see Language below); an Office Gmail card (office Gmail that sends emails to candidates, sender/company name, auto-send on or off, editable email subject and message, email log with Resend); an AI Screening card (Experience + Skill only, minimum shortlist score — 70% by default, auto-reject on/off with Needs Review when off, duplicate check on/off); and a Candidate Apply card (applications open/closed, resume required, video optional/required). When a candidate is shortlisted, one email is automatically queued/sent from the office Gmail. Settings and Log out are in the ☰ menu, with Settings directly above Log out.


## AI Chat

A purple **AI Chat** button floats at the bottom-right of every page. Tapping it slides a chat panel in from the right side, with suggestion questions, a message list, and a question box.

The chat answers from the app's own real data — roles, candidates, AI screening results, and counts — and can also give general hiring advice. It is **read-only**: it never changes data, and for actions like shortlisting or rejecting it explains the steps to do it in the app. The chat panel text is in English for now.

## Language

Settings has a **Language** card under the Profile card, with 13 languages: English, Hindi, Bengali, Telugu, Marathi, Tamil, Urdu, Gujarati, Kannada, Malayalam, Odia, Punjabi, and Assamese. The choice is saved on the server, so it stays after reload. Urdu switches the app to right-to-left layout.

Translated in this pass: the app chrome and menu, page and dashboard labels, the login page, and the Settings labels. Long Settings explanation paragraphs and form-heavy pages remain in English for now. Candidate data, resumes, role titles, and AI screening results are never translated — only the app's own fixed wording changes.

## Filters

Filter candidates by:

- **Candidate Type:** All, Total Candidates, Yet to Respond, Responded, Rated, New Responses, Shortlisted, Hired
- **Candidate Status:** New, Sent, Responded, Evaluated, Expired
- **Recruiter Status:** KIVed (Keep In View), Shortlisted, Rejected
- **Time of Application:** date or date range

You can also share a candidate profile directly from the filtered list or the detail page.

## How to use it

1. Sign in on the login page.
   > Note: the login is a local device gate, remembered on this device. It is not a server account system.
2. Create a role first — set the required experience and required skills.
   - If no role exists yet, the Role dropdown on Add Candidate will say “No roles created yet” and offer a **“+ Create a role now”** button.
3. Add a candidate for that role, with their resume file and resume text.
4. AI screening runs automatically. Check the Shortlist for suitable candidates and Rejected by AI for the rest.
5. Move shortlisted candidates through the stages and add interview scorecards.
6. Candidates can also apply directly from the **Candidate Apply** page and check their own progress on the **Candidate Track** page, using their email and Application ID. They need a role to exist first — create one on the Roles page before sharing the Apply page.
7. To send emails automatically, add the office Gmail in **Settings** (☰ menu → ⚙️ Settings → Office Gmail card) and turn auto-send on. When a candidate is shortlisted, one email goes out automatically from that Gmail. The same Settings page also controls AI screening (minimum shortlist score, auto-reject, duplicate check) and Candidate Apply (applications open/closed, resume and video requirements) — change them and tap the one Save button.
   > Note: Gmail must be connected before those emails can actually go out. Until then, queued emails show as Failed in the email log and can be resent after connecting.

## Design

- Purple theme, with a top-left hamburger menu that opens a left drawer in the same purple theme, grouped into HIRING / MANAGE / FOR CANDIDATES sections, with Settings directly above Log out
- Separate pages instead of everything on one long page
- Code is kept minimal and easy to read, with clear comments — one schema file, one actions file, one App file, and one i18n translation file, with plain structure and no unnecessary abstractions

## Status

The app starts empty, ready for real roles and candidates. No sample data is included.

## Production version (sell to companies)

The `production-phase1/` folder contains the production version for selling the app to companies, separate from the private prototype above. It uses minimal, commented Python (standard library only) with SQLite.

Phase 1 includes:

- Real company signup/login/logout with hashed passwords and server-side sessions
- Separate data for each company (tenant isolation by `company_id`)
- Admin and recruiter permissions, enforced on the server
- Roles and candidates with screening on **experience and skill only**
- Public Candidate Apply/Track by company slug, showing only the candidate's own status

Phase 2 adds:

- Email sending via SMTP environment variables, with per-company settings/templates, email log, resend, test email, and exactly one shortlist email per candidate
- Email verification and password reset with secure expiring tokens
- Draft privacy/terms pages, clearly marked for lawyer review before selling
- Admin-only company export and server-side backup
- Admin dashboard counts and login rate limiting
- Automated tests for accounts, permissions, tenant isolation, screening, Apply/Track privacy, email, tokens, export/backup, admin dashboard, and rate limiting

Phase 3 adds:

- Configurable plans, trial, and usage limits (example defaults only: Starter ₹299/month, Growth ₹999/month, 14-day trial; change them before selling)
- Admin billing page and server-side limit enforcement; expired companies can still view and export existing data
- Payment-ready hosted-checkout adapter and signed, idempotent payment webhooks, with no card details stored
- Honest landing and pricing pages for small Indian teams
- Two-demo-company isolation test and explicit local demo-seed command

Free college deployment adds:

- PythonAnywhere free Beginner WSGI entry point (`production-phase1/wsgi.py`) with persistent SQLite data
- Razorpay **test mode only** Payment Links and signed, idempotent webhooks; live keys are refused
- Plain PythonAnywhere + Razorpay test-mode setup steps in `production-phase1/README.md`

Run it locally:

```bash
cd production-phase1
python3 app.py
```

Then open http://127.0.0.1:8000 and sign up a company. See `production-phase1/README.md` for tests, free PythonAnywhere deployment, Razorpay test-mode setup, plan/SMTP environment variables, backup/restore, and limits. It is not yet ready for paying customers: Razorpay live KYC/final prices, HTTPS hosting/domain, legal/tax review, email deliverability setup, and off-server backups are still to come.
