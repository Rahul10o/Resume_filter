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

## Design

- Purple theme, with a top-left hamburger menu that opens a left drawer
- Separate pages instead of everything on one long page
- Code is kept minimal and easy to read, with clear comments — one schema file, one actions file, and one App file, with plain structure and no unnecessary abstractions

## Status

The app starts empty, ready for real roles and candidates. No sample data is included.
