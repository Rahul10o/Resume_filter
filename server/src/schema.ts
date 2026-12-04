import { integer, sqliteTable, text, real } from "drizzle-orm/sqlite-core";

export const STAGES = ["Applied","Screening","Phone","Technical","Panel","Offer","Hired","Rejected"] as const;
export type Stage = typeof STAGES[number];
// Interviewer.AI-style filters — simple text values, easy to read.
export const CANDIDATE_STATUSES = ["New","Sent","Responded","Evaluated","Expired"] as const;
export type CandidateStatus = typeof CANDIDATE_STATUSES[number];
export const RECRUITER_STATUSES = ["","KIVed","Shortlisted","Rejected"] as const;
export type RecruiterStatus = typeof RECRUITER_STATUSES[number];

export const jobs = sqliteTable("jobs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  department: text("department").notNull().default(""),
  location: text("location").notNull().default(""),
  requiredLocation: text("required_location").notNull().default(""),
  requiredSkills: text("required_skills").notNull().default(""),
  requiredExperience: text("required_experience").notNull().default(""),
  description: text("description").notNull().default(""),
  requirements: text("requirements").notNull().default(""),
  mustHaves: text("must_haves").notNull().default(""),
  niceToHaves: text("nice_to_haves").notNull().default(""),
  minYears: integer("min_years").notNull().default(0),
  threshold: integer("threshold").notNull().default(60),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

export const candidates = sqliteTable("candidates", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  email: text("email").notNull().default(""),
  phone: text("phone").notNull().default(""),
  role: text("role").notNull().default(""),
  jobId: integer("job_id"),
  stage: text("stage", { enum: STAGES }).notNull().default("Applied"),
  source: text("source").notNull().default(""),
  location: text("location").notNull().default(""),
  notes: text("notes").notNull().default(""),
  resumeUrl: text("resume_url").notNull().default(""),
  resumeText: text("resume_text").notNull().default(""),
  resumeBlobKey: text("resume_blob_key").notNull().default(""),
  resumeFilename: text("resume_filename").notNull().default(""),
  resumeMimeType: text("resume_mime_type").notNull().default(""),
  screeningStatus: text("screening_status").notNull().default("No Resume"),
  screeningScore: real("screening_score").notNull().default(0),
  screeningSummary: text("screening_summary").notNull().default(""),
  screeningReason: text("screening_reason").notNull().default(""),
  screeningStrengths: text("screening_strengths").notNull().default(""),
  screeningGaps: text("screening_gaps").notNull().default(""),
  screeningMatched: text("screening_matched").notNull().default(""),
  screeningMissing: text("screening_missing").notNull().default(""),
  screeningLocationVerdict: text("screening_location_verdict").notNull().default(""),
  screeningSkillVerdict: text("screening_skill_verdict").notNull().default(""),
  screeningLocationFound: text("screening_location_found").notNull().default(""),
  screeningExperienceVerdict: text("screening_experience_verdict").notNull().default(""),
  screeningExperienceFound: text("screening_experience_found").notNull().default(""),
  // New: Interviewer.AI filters + video responses
  candidateStatus: text("candidate_status").notNull().default("New"), // New | Sent | Responded | Evaluated | Expired
  recruiterStatus: text("recruiter_status").notNull().default(""), // "" | KIVed | Shortlisted | Rejected
  videoBlobKey: text("video_blob_key").notNull().default(""),
  videoFilename: text("video_filename").notNull().default(""),
  videoMimeType: text("video_mime_type").notNull().default(""),
  // Auto shortlist email: "" | Queued | Sent | Failed (see email_logs for detail)
  shortlistEmailStatus: text("shortlist_email_status").notNull().default(""),
  shortlistEmailAt: integer("shortlist_email_at", { mode: "timestamp_ms" }),
  respondedAt: integer("responded_at", { mode: "timestamp_ms" }),
  screenedAt: integer("screened_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

// App Settings: ONE row (id = 1) holding ALL settings — the office Gmail
// that auto-emails go out from + templates, the profile name, the AI
// screening rules, and the Candidate Apply rules.
// The actual email sending is done by the user's agent through the Gmail
// account connected to Muse — this table only stores what Rahul typed.
export const emailSettings = sqliteTable("email_settings", {
  id: integer("id").primaryKey(),
  senderEmail: text("sender_email").notNull().default(""),
  senderName: text("sender_name").notNull().default(""),
  companyName: text("company_name").notNull().default(""),
  autoSendEnabled: integer("auto_send_enabled").notNull().default(1), // 1 = on, 0 = off
  subjectTemplate: text("subject_template").notNull().default("You are shortlisted for the {role} role"),
  bodyTemplate: text("body_template").notNull().default(""),
  // Profile (Settings top card)
  profileName: text("profile_name").notNull().default(""),
  // AI Screening rules (Settings card 2) — screening is Experience + Skill ONLY.
  minShortlistScore: integer("min_shortlist_score").notNull().default(70), // 0–100; a match below this score is not shortlisted
  autoRejectEnabled: integer("auto_reject_enabled").notNull().default(1), // 1 = unsuitable go straight to Rejected; 0 = they wait in To Screen as "Needs Review"
  duplicateCheckEnabled: integer("duplicate_check_enabled").notNull().default(1), // 1 = bulk upload skips duplicates
  // Candidate Apply rules (Settings card 3)
  applicationsOpen: integer("applications_open").notNull().default(1), // 0 = Apply page shows a closed message
  resumeRequired: integer("resume_required").notNull().default(1), // 1 = Apply must include a resume
  videoMode: text("video_mode").notNull().default("optional"), // "optional" | "required"
  // App language (Settings → Language card): a language code from the
  // client's language list — "en" (English), "hi" (Hindi), "bn" (Bengali)…
  // It only changes the app's own menus/buttons/headings; candidate data,
  // resumes and AI screening text are never translated.
  language: text("language").notNull().default("en"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

// One row per shortlist email: Queued → Sent / Failed (reason in `error`).
export const emailLogs = sqliteTable("email_logs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  candidateId: integer("candidate_id").notNull(),
  candidateName: text("candidate_name").notNull().default(""),
  candidateEmail: text("candidate_email").notNull().default(""),
  role: text("role").notNull().default(""),
  subject: text("subject").notNull().default(""),
  body: text("body").notNull().default(""),
  status: text("status").notNull().default("Queued"), // Queued | Sent | Failed
  error: text("error").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

export const scorecards = sqliteTable("scorecards", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  candidateId: integer("candidate_id").notNull(),
  interviewer: text("interviewer").notNull().default(""),
  round: text("round").notNull().default("Phone"),
  technical: real("technical").notNull().default(0),
  communication: real("communication").notNull().default(0),
  problemSolving: real("problem_solving").notNull().default(0),
  cultureFit: real("culture_fit").notNull().default(0),
  overall: real("overall").notNull().default(0),
  recommendation: text("recommendation").notNull().default("Hire"),
  feedback: text("feedback").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});
