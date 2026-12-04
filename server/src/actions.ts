// Server actions — kept deliberately simple and readable.
// Data: jobs (roles), candidates, scorecards (interview scores).
// AI screening uses ONLY two criteria: Experience + Skill. Never location/education.

import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { desc, eq } from "drizzle-orm";
import * as schema from "./schema";

const Stage = z.enum(["Applied", "Screening", "Phone", "Technical", "Panel", "Offer", "Hired", "Rejected"]);
const Rec = z.enum(["Strong Hire", "Hire", "Lean Hire", "Lean No Hire", "No Hire", "Strong No Hire"]);
const CandStatus = z.enum(["New", "Sent", "Responded", "Evaluated", "Expired"]);
const RecruiterStatus = z.enum(["", "KIVed", "Shortlisted", "Rejected"]);
const TypeFilter = z.enum(["All", "Total", "Yet to Respond", "Responded", "Rated", "New Responses", "Shortlisted", "Hired"]);

// --- Small shapes returned to the client ---
const jobShape = z.object({
  id: z.number(), title: z.string(), department: z.string(), location: z.string(),
  description: z.string(), requiredExperience: z.string(), requiredSkills: z.string(),
  createdAt: z.string(), updatedAt: z.string(),
});
const candidateShape = z.object({
  id: z.number(), name: z.string(), email: z.string(), phone: z.string(), role: z.string(),
  jobId: z.number().nullable(), stage: z.string(), source: z.string(), location: z.string(), notes: z.string(),
  resumeFilename: z.string(), resumeText: z.string(), hasResumeFile: z.boolean(),
  screeningStatus: z.string(), screeningScore: z.number(), screeningSummary: z.string(), screeningReason: z.string(),
  screeningMatched: z.string(), screeningMissing: z.string(),
  screeningExperienceVerdict: z.string(), screeningSkillVerdict: z.string(), screeningExperienceFound: z.string(),
  candidateStatus: z.string(), recruiterStatus: z.string(),
  shortlistEmailStatus: z.string(),
  hasVideo: z.boolean(), videoFilename: z.string(), respondedAt: z.string(),
  screenedAt: z.string(), createdAt: z.string(), updatedAt: z.string(),
  avgScore: z.number(), scorecardCount: z.number(), latestRecommendation: z.string(),
});
const cardShape = z.object({
  id: z.number(), candidateId: z.number(), interviewer: z.string(), round: z.string(),
  technical: z.number(), communication: z.number(), problemSolving: z.number(), cultureFit: z.number(),
  overall: z.number(), recommendation: z.string(), feedback: z.string(), createdAt: z.string(),
});
// AI Chat reply — one plain-text answer.
const chatResponse = z.object({ reply: z.string() });

type JobRow = typeof schema.jobs.$inferSelect;
type CandRow = typeof schema.candidates.$inferSelect;

const toJob = (r: JobRow) => ({
  id: r.id, title: r.title, department: r.department, location: r.location, description: r.description,
  requiredExperience: r.requiredExperience, requiredSkills: r.requiredSkills,
  createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(),
});
const toCard = (r: typeof schema.scorecards.$inferSelect) => ({
  id: r.id, candidateId: r.candidateId, interviewer: r.interviewer, round: r.round,
  technical: r.technical, communication: r.communication, problemSolving: r.problemSolving,
  cultureFit: r.cultureFit, overall: r.overall, recommendation: r.recommendation,
  feedback: r.feedback, createdAt: r.createdAt.toISOString(),
});
function toCand(r: CandRow, cards: { overall: number; recommendation: string }[]) {
  const avg = cards.length ? Math.round((cards.reduce((s, c) => s + c.overall, 0) / cards.length) * 10) / 10 : 0;
  return {
    id: r.id, name: r.name, email: r.email, phone: r.phone, role: r.role, jobId: r.jobId,
    stage: r.stage, source: r.source, location: r.location, notes: r.notes,
    resumeFilename: r.resumeFilename, resumeText: r.resumeText, hasResumeFile: !!r.resumeBlobKey,
    screeningStatus: r.screeningStatus, screeningScore: r.screeningScore, screeningSummary: r.screeningSummary,
    screeningReason: r.screeningReason, screeningMatched: r.screeningMatched, screeningMissing: r.screeningMissing,
    screeningExperienceVerdict: r.screeningExperienceVerdict, screeningSkillVerdict: r.screeningSkillVerdict,
    screeningExperienceFound: r.screeningExperienceFound,
    candidateStatus: r.candidateStatus || "New", recruiterStatus: r.recruiterStatus || "",
    shortlistEmailStatus: r.shortlistEmailStatus || "",
    hasVideo: !!r.videoBlobKey, videoFilename: r.videoFilename || "",
    respondedAt: r.respondedAt ? r.respondedAt.toISOString() : "",
    screenedAt: r.screenedAt ? r.screenedAt.toISOString() : "", createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(),
    avgScore: avg, scorecardCount: cards.length, latestRecommendation: cards[0]?.recommendation ?? "",
  };
}

// --- App Settings (single row, id = 1) -----------------------------------
// Holds the office Gmail + templates AND the Settings-page rules:
// profile name, minimum shortlist score, auto-reject on/off, duplicate
// check on/off, and the Candidate Apply rules. getSettings creates the
// row with defaults on first use.
const DEFAULT_SUBJECT = "You are shortlisted for the {role} role";
const DEFAULT_BODY = "Hi {name},\n\nGood news — you have been shortlisted for the {role} role. Our hiring team will contact you soon about the next steps.\n\nThank you for applying.\n\n{senderName}";

type EmailSettingsRow = typeof schema.emailSettings.$inferSelect;
async function getSettings(ctx: Ctx): Promise<EmailSettingsRow> {
  const db = ctx.db<typeof schema>();
  const [row] = await db.select().from(schema.emailSettings).where(eq(schema.emailSettings.id, 1));
  if (row) return row;
  // First use: create the single settings row with defaults.
  const fresh = {
    id: 1, senderEmail: "", senderName: "", companyName: "", autoSendEnabled: 1,
    subjectTemplate: DEFAULT_SUBJECT, bodyTemplate: DEFAULT_BODY,
    profileName: "", minShortlistScore: 70, autoRejectEnabled: 1, duplicateCheckEnabled: 1,
    applicationsOpen: 1, resumeRequired: 1, videoMode: "optional", language: "en", updatedAt: new Date(),
  };
  await db.insert(schema.emailSettings).values(fresh);
  return fresh as EmailSettingsRow;
}
const fillTemplate = (tpl: string, c: CandRow, s: EmailSettingsRow) =>
  tpl.replaceAll("{name}", c.name).replaceAll("{role}", c.role || "the role")
     .replaceAll("{senderName}", s.senderName || s.companyName || "Hiring Team").replaceAll("{company}", s.companyName);

// --- AI screening: Experience + Skill ONLY ---
// Returns the fields to save on the candidate. Fails open to "Pending" on error
// so a model hiccup never auto-rejects someone.
// Settings rules applied here (Settings → AI Screening card):
// - A candidate is shortlisted only when experience AND skills match AND
//   the score reaches the minimum shortlist score (default 70).
// - Auto-reject ON: unsuitable → "Not Suitable" + stage Rejected.
//   Auto-reject OFF: unsuitable → "Needs Review" and stays in To Screen
//   for Rahul to decide — never auto-rejected.
async function runScreening(ctx: Ctx, cand: CandRow, job: JobRow, settings: EmailSettingsRow) {
  const out = await ctx.inference.complete(
    `Screen this resume using ONLY two criteria. Ignore location, education, age, and everything else completely — they must not affect the result in any way.

REQUIRED EXPERIENCE (set by the hiring manager for this role):
${job.requiredExperience || "(not set)"}

REQUIRED SKILLS (set by the hiring manager for this role):
${job.requiredSkills || "(not set)"}

RESUME:
${cand.resumeText.slice(0, 12000)}

Rules:
- experienceMatch = true only if the resume clearly shows experience meeting the required experience above.
- skillMatch = true only if the resume clearly shows the required skills above.
- suitable = true ONLY if BOTH experienceMatch and skillMatch are true.
- score = 0-100 based only on these two: experience is worth 50 points, skills are worth 50 points.
- experienceFound = short quote/summary of the experience evidence you found in the resume.
- reason = if not suitable, one clear sentence naming exactly what failed (experience and/or skills). If suitable, one sentence confirming both match.
- matchedSkills / missingSkills = split the required skills by what the resume shows.`,
    {
      schema: z.object({
        score: z.number(), suitable: z.boolean(),
        experienceMatch: z.boolean(), skillMatch: z.boolean(), experienceFound: z.string(),
        summary: z.string(), reason: z.string(),
        matchedSkills: z.array(z.string()), missingSkills: z.array(z.string()),
      }),
    },
  );
  const score = Math.max(0, Math.min(100, Math.round(out.score)));
  const minScore = Math.max(0, Math.min(100, settings.minShortlistScore ?? 70));
  // Shortlisted = BOTH criteria match AND the score reaches the minimum.
  const suitable = out.suitable && out.experienceMatch && out.skillMatch && score >= minScore;
  const autoReject = !!settings.autoRejectEnabled;
  // If both criteria matched but the score is under the minimum, say so
  // plainly instead of using the model's "suitable" wording.
  const reason = !suitable && out.experienceMatch && out.skillMatch && score < minScore
    ? `Experience and skills match, but the AI score is ${score}/100 — below the minimum shortlist score of ${minScore} set in Settings.`
    : out.reason;
  return {
    screeningStatus: suitable ? "Suitable" : autoReject ? "Not Suitable" : "Needs Review",
    screeningScore: score,
    screeningSummary: out.summary,
    screeningReason: reason,
    screeningMatched: out.matchedSkills.join(", "),
    screeningMissing: out.missingSkills.join(", "),
    screeningExperienceVerdict: out.experienceMatch ? "Match" : "No match",
    screeningSkillVerdict: out.skillMatch ? "Match" : "No match",
    screeningExperienceFound: out.experienceFound,
    screeningStrengths: "", screeningGaps: "", screeningLocationVerdict: "", screeningLocationFound: "",
    // Suitable candidates keep their stage (un-rejected if needed). With
    // auto-reject OFF an unsuitable candidate keeps their stage too — they
    // wait in To Screen as "Needs Review" instead of being rejected.
    stage: (suitable ? (cand.stage === "Rejected" ? "Applied" : cand.stage) : autoReject ? "Rejected" : cand.stage) as CandRow["stage"],
    screenedAt: new Date(), updatedAt: new Date(),
  };
}

// Screen one candidate if it has a job + resume text; otherwise just mark its status.
async function screenIfPossible(ctx: Ctx, candidateId: number) {
  const db = ctx.db<typeof schema>();
  const [cand] = await db.select().from(schema.candidates).where(eq(schema.candidates.id, candidateId));
  if (!cand) return;
  if (!cand.resumeText.trim()) {
    await db.update(schema.candidates).set({ screeningStatus: "No Resume" }).where(eq(schema.candidates.id, candidateId));
    return;
  }
  if (!cand.jobId) {
    await db.update(schema.candidates).set({ screeningStatus: "Pending", screeningReason: "No role selected yet — pick a role with required experience + skills to screen against." }).where(eq(schema.candidates.id, candidateId));
    return;
  }
  const [job] = await db.select().from(schema.jobs).where(eq(schema.jobs.id, cand.jobId));
  if (!job) return;
  if (!job.requiredExperience.trim() && !job.requiredSkills.trim()) {
    await db.update(schema.candidates).set({ screeningStatus: "Pending", screeningReason: "This role has no required experience / skills set yet." }).where(eq(schema.candidates.id, candidateId));
    return;
  }
  try {
    const settings = await getSettings(ctx); // min score + auto-reject rules
    const patch = await runScreening(ctx, cand, job, settings);
    await db.update(schema.candidates).set(patch).where(eq(schema.candidates.id, candidateId));
  } catch {
    await db.update(schema.candidates).set({ screeningStatus: "Pending", screeningReason: "AI screening failed to run — try Re-screen." }).where(eq(schema.candidates.id, candidateId));
  }
}

// --- Auto shortlist email -------------------------------------------------
// When a candidate is shortlisted (AI Suitable / Manual Pass, an override
// pass, or recruiter status = Shortlisted) and auto-send is ON in Email
// Settings, we queue ONE email in email_logs and ask the user's own agent
// (ctx.agent.spawnTask) to send it through the Gmail account connected to
// Muse — the office Gmail saved in Email Settings. The agent reports back
// through markEmailResult. If Gmail is not connected, the log ends as
// Failed with that reason, and Rahul can resend from Settings.
// Plain {name} / {role} / {senderName} / {company} placeholders are filled
// in from the candidate + settings (getSettings / fillTemplate are defined
// above, with the rest of the Settings helpers).

// Queue (once) + dispatch the shortlist email for a candidate. Safe to call
// after every screening/status change: it no-ops unless the candidate is
// shortlisted, has an email, auto-send is on, and no email is queued/sent yet.
async function maybeQueueShortlistEmail(ctx: Ctx, candidateId: number, force = false) {
  const db = ctx.db<typeof schema>();
  const [cand] = await db.select().from(schema.candidates).where(eq(schema.candidates.id, candidateId));
  if (!cand) return;
  const shortlisted = cand.screeningStatus === "Suitable" || cand.screeningStatus === "Manual Pass" || cand.recruiterStatus === "Shortlisted";
  if (!shortlisted || cand.stage === "Rejected" || cand.recruiterStatus === "Rejected") return;
  if (!cand.email.trim()) return; // nowhere to send — nothing queued
  if (cand.shortlistEmailStatus === "Queued" || cand.shortlistEmailStatus === "Sent") return; // never email twice
  const settings = await getSettings(ctx);
  if (!settings.autoSendEnabled && !force) return; // force = Rahul tapped Resend himself
  if (!settings.senderEmail.trim()) return; // no office Gmail saved yet — Email Settings tab explains this
  const [log] = await db.insert(schema.emailLogs).values({
    candidateId: cand.id, candidateName: cand.name, candidateEmail: cand.email, role: cand.role,
    subject: fillTemplate(settings.subjectTemplate || DEFAULT_SUBJECT, cand, settings),
    body: fillTemplate(settings.bodyTemplate || DEFAULT_BODY, cand, settings),
    status: "Queued", createdAt: new Date(), updatedAt: new Date(),
  }).returning({ id: schema.emailLogs.id });
  if (!log) return;
  await db.update(schema.candidates).set({ shortlistEmailStatus: "Queued", updatedAt: new Date() }).where(eq(schema.candidates.id, cand.id));
  // Hand the actual send to the user's agent, which holds the Gmail
  // connection. It reads the job via getEmailJob and reports via markEmailResult.
  try {
    await ctx.agent.spawnTask(
      `Send one queued shortlist email from the Interview Selection App. Call the app's getEmailJob action with emailLogId ${log.id} to get the recipient, subject, body and the office Gmail address it must come from. Send it with the Gmail connector (+send) from the connected Gmail account matching that office address; if a different account is connected, still send from the connected account only if it matches the office address — otherwise do not send. If Gmail is not connected, or no connected account matches the office address, do not send anything. Either way, finish by calling the app's markEmailResult action with emailLogId ${log.id}, status "Sent" if the email was actually sent, otherwise status "Failed" with a short plain reason (for example "Gmail not connected" or "Connected Gmail is a different address").`,
      { expectsAction: "markEmailResult", dedupeKey: `shortlist-email-${log.id}` },
    );
  } catch {
    // Task could not start — leave the log Queued; it can be resent from Email Settings.
  }
}

export const Actions = {
  // ---------- Jobs / roles ----------
  listJobs: defineAction({
    description: "List all roles with their required experience and required skills.",
    request: z.object({}),
    response: z.object({ jobs: z.array(jobShape) }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.jobs).orderBy(desc(schema.jobs.updatedAt));
      return { jobs: rows.map(toJob) };
    },
  }),

  saveJob: defineAction({
    description: "Create a role, or update it when id is given. Screening uses only requiredExperience + requiredSkills.",
    request: z.object({
      id: z.number().optional(),
      title: z.string().trim().min(1).max(120),
      department: z.string().max(80).default(""),
      location: z.string().max(120).default(""),
      description: z.string().max(4000).default(""),
      requiredExperience: z.string().max(1000).default(""),
      requiredSkills: z.string().max(1000).default(""),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      // mustHaves/requirements are older column names for the same two fields — keep them in sync.
      const clean = {
        title: args.title, department: args.department, location: args.location, description: args.description,
        requiredExperience: args.requiredExperience, requiredSkills: args.requiredSkills,
        mustHaves: args.requiredSkills, requirements: args.requiredExperience, updatedAt: new Date(),
      };
      if (args.id) {
        await db.update(schema.jobs).set(clean).where(eq(schema.jobs.id, args.id));
        ctx.invalidateQueries();
        return { id: args.id };
      }
      const [row] = await db.insert(schema.jobs).values({ ...clean, createdAt: new Date() }).returning({ id: schema.jobs.id });
      if (!row) throw new Error("Could not save role");
      ctx.invalidateQueries();
      return { id: row.id };
    },
  }),

  deleteJob: defineAction({
    description: "Delete a role. Candidates keep their role name text.",
    request: z.object({ id: z.number() }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.jobs).where(eq(schema.jobs.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  // ---------- Candidates ----------
  listCandidates: defineAction({
    description: "List candidates with Interviewer.AI filters: type, candidate status, recruiter status, date range, plus AI screening (Experience + Skill only).",
    request: z.object({
      search: z.string().optional(), view: z.string().optional(),
      typeFilter: TypeFilter.optional(), candidateStatus: z.string().optional(),
      recruiterStatus: z.string().optional(), dateFrom: z.string().optional(), dateTo: z.string().optional(),
    }),
    response: z.object({ candidates: z.array(candidateShape) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.candidates).orderBy(desc(schema.candidates.updatedAt));
      const cards = await db.select().from(schema.scorecards).orderBy(desc(schema.scorecards.createdAt));
      const byCand = new Map<number, typeof cards>();
      for (const c of cards) byCand.set(c.candidateId, [...(byCand.get(c.candidateId) ?? []), c]);
      let out = rows.map((r) => toCand(r, byCand.get(r.id) ?? []));
      // Old views still work (shortlist / rejected / queue tabs).
      if (args.view === "shortlist") out = out.filter((c) => c.screeningStatus === "Suitable" || c.screeningStatus === "Manual Pass" || c.recruiterStatus === "Shortlisted");
      if (args.view === "rejected") out = out.filter((c) => c.screeningStatus === "Not Suitable" || c.recruiterStatus === "Rejected");
      if (args.view === "queue") out = out.filter((c) => c.screeningStatus === "Pending" || c.screeningStatus === "No Resume" || c.screeningStatus === "Needs Review");
      // --- Interviewer.AI Type filter ---
      const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
      if (args.typeFilter === "Yet to Respond") out = out.filter((c) => c.candidateStatus === "New" || c.candidateStatus === "Sent");
      if (args.typeFilter === "Responded") out = out.filter((c) => c.candidateStatus === "Responded" || c.candidateStatus === "Evaluated" || !!c.respondedAt);
      if (args.typeFilter === "Rated") out = out.filter((c) => c.scorecardCount > 0);
      if (args.typeFilter === "New Responses") out = out.filter((c) => (c.respondedAt && new Date(c.respondedAt).getTime() >= sevenDaysAgo) || (c.candidateStatus === "Responded" && new Date(c.updatedAt).getTime() >= sevenDaysAgo));
      if (args.typeFilter === "Shortlisted") out = out.filter((c) => c.recruiterStatus === "Shortlisted" || c.screeningStatus === "Suitable" || c.screeningStatus === "Manual Pass");
      if (args.typeFilter === "Hired") out = out.filter((c) => c.stage === "Hired");
      // --- Candidate Status + Recruiter Status ---
      if (args.candidateStatus) out = out.filter((c) => c.candidateStatus === args.candidateStatus);
      if (args.recruiterStatus) out = out.filter((c) => c.recruiterStatus === args.recruiterStatus);
      // --- Time of Application (createdAt) date range ---
      if (args.dateFrom) { const from = new Date(`${args.dateFrom}T00:00:00`).getTime(); out = out.filter((c) => new Date(c.createdAt).getTime() >= from); }
      if (args.dateTo) { const to = new Date(`${args.dateTo}T23:59:59`).getTime(); out = out.filter((c) => new Date(c.createdAt).getTime() <= to); }
      if (args.search) {
        const q = args.search.toLowerCase();
        out = out.filter((c) => (c.name + c.role + c.email).toLowerCase().includes(q));
      }
      return { candidates: out };
    },
  }),

  getStats: defineAction({
    description: "Dashboard counts: funnel, Interviewer.AI types/statuses, recruiter statuses, hired, average score.",
    request: z.object({}),
    response: z.object({
      total: z.number(), suitable: z.number(), notSuitable: z.number(), pending: z.number(),
      jobs: z.number(), hired: z.number(), avgScore: z.number(),
      yetToRespond: z.number(), responded: z.number(), rated: z.number(), newResponses: z.number(), kiv: z.number(), withVideo: z.number(),
      emailSent: z.number(), emailAttention: z.number(),
      byStage: z.record(z.string(), z.number()),
      byCandidateStatus: z.record(z.string(), z.number()),
      byRecruiterStatus: z.record(z.string(), z.number()),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.candidates);
      const cards = await db.select().from(schema.scorecards);
      const jobs = await db.select().from(schema.jobs);
      const byStage: Record<string, number> = {};
      for (const s of schema.STAGES) byStage[s] = 0;
      for (const r of rows) byStage[r.stage] = (byStage[r.stage] ?? 0) + 1;
      const byCandidateStatus: Record<string, number> = { New: 0, Sent: 0, Responded: 0, Evaluated: 0, Expired: 0 };
      for (const r of rows) byCandidateStatus[r.candidateStatus || "New"] = (byCandidateStatus[r.candidateStatus || "New"] ?? 0) + 1;
      const byRecruiterStatus: Record<string, number> = { KIVed: 0, Shortlisted: 0, Rejected: 0, None: 0 };
      for (const r of rows) { const k = r.recruiterStatus || "None"; byRecruiterStatus[k] = (byRecruiterStatus[k] ?? 0) + 1; }
      const ratedIds = new Set(cards.map((c) => c.candidateId));
      const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
      return {
        total: rows.length,
        suitable: rows.filter((r) => r.screeningStatus === "Suitable" || r.screeningStatus === "Manual Pass").length,
        notSuitable: rows.filter((r) => r.screeningStatus === "Not Suitable").length,
        pending: rows.filter((r) => r.screeningStatus === "Pending" || r.screeningStatus === "No Resume" || r.screeningStatus === "Needs Review").length,
        jobs: jobs.length, hired: byStage["Hired"] ?? 0,
        avgScore: cards.length ? Math.round((cards.reduce((s, c) => s + c.overall, 0) / cards.length) * 10) / 10 : 0,
        yetToRespond: rows.filter((r) => r.candidateStatus === "New" || r.candidateStatus === "Sent").length,
        responded: rows.filter((r) => r.candidateStatus === "Responded" || r.candidateStatus === "Evaluated" || !!r.respondedAt).length,
        rated: ratedIds.size,
        newResponses: rows.filter((r) => (r.respondedAt && r.respondedAt.getTime() >= sevenDaysAgo)).length,
        kiv: rows.filter((r) => r.recruiterStatus === "KIVed").length,
        withVideo: rows.filter((r) => !!r.videoBlobKey).length,
        emailSent: rows.filter((r) => r.shortlistEmailStatus === "Sent").length,
        emailAttention: rows.filter((r) => r.shortlistEmailStatus === "Queued" || r.shortlistEmailStatus === "Failed").length,
        byStage, byCandidateStatus, byRecruiterStatus,
      };
    },
  }),

  getCandidate: defineAction({
    description: "Get one candidate with all its interview scorecards.",
    request: z.object({ id: z.number() }),
    response: z.object({ candidate: candidateShape, scorecards: z.array(cardShape) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.candidates).where(eq(schema.candidates.id, args.id));
      if (!row) throw new Error("Candidate not found");
      const cards = await db.select().from(schema.scorecards).where(eq(schema.scorecards.candidateId, args.id)).orderBy(desc(schema.scorecards.createdAt));
      return { candidate: toCand(row, cards), scorecards: cards.map(toCard) };
    },
  }),

  // Create or update a candidate. Resume file (base64) is stored as a blob;
  // resumeText is what the AI screens. Screening runs automatically after save.
  saveCandidate: defineAction({
    description: "Create a candidate (or update with id), optionally with a resume, then AI-screen on Experience + Skill.",
    request: z.object({
      id: z.number().optional(),
      name: z.string().trim().min(1).max(120),
      email: z.string().max(200).default(""),
      phone: z.string().max(40).default(""),
      jobId: z.number().nullable().default(null),
      stage: Stage.default("Applied"),
      source: z.string().max(80).default(""),
      location: z.string().max(120).default(""),
      notes: z.string().max(4000).default(""),
      resumeText: z.string().max(60000).default(""),
      resumeFilename: z.string().max(200).default(""),
      resumeMimeType: z.string().max(100).default(""),
      resumeBase64: z.string().max(8000000).default(""),
      candidateStatus: CandStatus.default("New"),
      recruiterStatus: RecruiterStatus.default(""),
      videoFilename: z.string().max(200).default(""),
      videoMimeType: z.string().max(100).default(""),
      videoBase64: z.string().max(20000000).default(""),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      // Role name text comes from the selected job, so lists stay readable.
      let role = "";
      if (args.jobId) {
        const [job] = await db.select().from(schema.jobs).where(eq(schema.jobs.id, args.jobId));
        role = job?.title ?? "";
      }
      let id = args.id ?? 0;
      const respondedAt = (args.candidateStatus === "Responded" || args.candidateStatus === "Evaluated") ? new Date() : undefined;
      const base = {
        name: args.name, email: args.email, phone: args.phone, role, jobId: args.jobId,
        source: args.source, location: args.location, notes: args.notes,
        resumeText: args.resumeText, candidateStatus: args.candidateStatus, recruiterStatus: args.recruiterStatus,
        ...(respondedAt ? { respondedAt } : {}), updatedAt: new Date(),
      };
      if (args.id) {
        await db.update(schema.candidates).set({ ...base, stage: args.stage }).where(eq(schema.candidates.id, args.id));
      } else {
        const [row] = await db.insert(schema.candidates).values({
          ...base, stage: args.stage, createdAt: new Date(),
          screeningStatus: args.resumeText.trim() ? "Pending" : "No Resume",
        }).returning({ id: schema.candidates.id });
        if (!row) throw new Error("Could not save candidate");
        id = row.id;
      }
      // Store the uploaded file itself, if one was sent.
      if (args.resumeBase64) {
        const key = `resumes/${id}/${args.resumeFilename || "resume"}`;
        const bytes = Uint8Array.from(atob(args.resumeBase64), (ch) => ch.charCodeAt(0));
        await ctx.blobs.put(key, bytes, { contentType: args.resumeMimeType || "application/octet-stream" });
        await db.update(schema.candidates).set({ resumeBlobKey: key, resumeFilename: args.resumeFilename, resumeMimeType: args.resumeMimeType }).where(eq(schema.candidates.id, id));
      } else if (args.resumeFilename) {
        await db.update(schema.candidates).set({ resumeFilename: args.resumeFilename }).where(eq(schema.candidates.id, id));
      }
      // Video response file (mp4/webm/mov) — stored the same way as resumes.
      if (args.videoBase64) {
        const vkey = `videos/${id}/${args.videoFilename || "response.mp4"}`;
        const vbytes = Uint8Array.from(atob(args.videoBase64), (ch) => ch.charCodeAt(0));
        await ctx.blobs.put(vkey, vbytes, { contentType: args.videoMimeType || "video/mp4" });
        await db.update(schema.candidates).set({ videoBlobKey: vkey, videoFilename: args.videoFilename, videoMimeType: args.videoMimeType }).where(eq(schema.candidates.id, id));
      }
      // Now screen (Experience + Skill only). New candidates start from Applied/Rejected per verdict.
      await screenIfPossible(ctx, id);
      await maybeQueueShortlistEmail(ctx, id); // auto-email if shortlisted (Email Settings)
      ctx.invalidateQueries();
      return { id };
    },
  }),

  moveStage: defineAction({
    description: "Move a shortlisted candidate to a different pipeline stage.",
    request: z.object({ id: z.number(), stage: Stage }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const db = ctx.db<typeof schema>();
      await db.update(schema.candidates).set({ stage: args.stage, updatedAt: new Date() }).where(eq(schema.candidates.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteCandidate: defineAction({
    description: "Delete a candidate and its scorecards.",
    request: z.object({ id: z.number() }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.scorecards).where(eq(schema.scorecards.candidateId, args.id));
      await db.delete(schema.candidates).where(eq(schema.candidates.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  // ---------- AI screening controls ----------
  rescreenCandidate: defineAction({
    description: "Re-run AI screening (Experience + Skill only) for one candidate.",
    request: z.object({ id: z.number() }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      await screenIfPossible(ctx, args.id);
      await maybeQueueShortlistEmail(ctx, args.id);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  overrideScreening: defineAction({
    description: "Manually override screening: pass an auto-rejected candidate into the shortlist, or reject one manually.",
    request: z.object({ id: z.number(), pass: z.boolean() }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const db = ctx.db<typeof schema>();
      await db.update(schema.candidates).set({
        screeningStatus: args.pass ? "Manual Pass" : "Not Suitable",
        screeningReason: args.pass ? "Manually passed by Rahul (override of AI screening)." : "Manually rejected by Rahul.",
        stage: args.pass ? "Applied" : "Rejected", updatedAt: new Date(),
      }).where(eq(schema.candidates.id, args.id));
      if (args.pass) await maybeQueueShortlistEmail(ctx, args.id); // selected → auto-email
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  getResumeUrl: defineAction({
    description: "Get a viewable URL for a candidate's uploaded resume file, if any.",
    request: z.object({ id: z.number() }),
    response: z.object({ url: z.string(), filename: z.string(), mimeType: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.candidates).where(eq(schema.candidates.id, args.id));
      if (!row?.resumeBlobKey) return { url: "", filename: "", mimeType: "" };
      return { url: await ctx.blobs.getUrl(row.resumeBlobKey), filename: row.resumeFilename, mimeType: row.resumeMimeType };
    },
  }),

  // Update Interviewer.AI statuses from the list or detail (KIV, Shortlisted, etc.)
  updateCandidateMeta: defineAction({
    description: "Update a candidate's Candidate Status and/or Recruiter Status (including KIVed).",
    request: z.object({ id: z.number(), candidateStatus: CandStatus.optional(), recruiterStatus: RecruiterStatus.optional() }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const db = ctx.db<typeof schema>();
      const patch: Record<string, unknown> = { updatedAt: new Date() };
      if (args.candidateStatus) { patch.candidateStatus = args.candidateStatus; if (args.candidateStatus === "Responded" || args.candidateStatus === "Evaluated") patch.respondedAt = new Date(); }
      if (args.recruiterStatus !== undefined) patch.recruiterStatus = args.recruiterStatus;
      await db.update(schema.candidates).set(patch).where(eq(schema.candidates.id, args.id));
      if (args.recruiterStatus === "Shortlisted") await maybeQueueShortlistEmail(ctx, args.id); // selected → auto-email
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  getVideoUrl: defineAction({
    description: "Get a playable URL for a candidate's video response, if any.",
    request: z.object({ id: z.number() }),
    response: z.object({ url: z.string(), filename: z.string(), mimeType: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.candidates).where(eq(schema.candidates.id, args.id));
      if (!row?.videoBlobKey) return { url: "", filename: "", mimeType: "" };
      return { url: await ctx.blobs.getUrl(row.videoBlobKey), filename: row.videoFilename, mimeType: row.videoMimeType };
    },
  }),

  getShareProfile: defineAction({
    description: "Build a plain-text shareable profile for one candidate (used by Share button).",
    request: z.object({ id: z.number() }),
    response: z.object({ title: z.string(), text: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.candidates).where(eq(schema.candidates.id, args.id));
      if (!row) throw new Error("Candidate not found");
      const cards = await db.select().from(schema.scorecards).where(eq(schema.scorecards.candidateId, args.id));
      const avg = cards.length ? (cards.reduce((s, c) => s + c.overall, 0) / cards.length).toFixed(1) : "—";
      const text = [
        `${row.name} — ${row.role || "Candidate"}`,
        row.email ? `Email: ${row.email}` : "", row.phone ? `Phone: ${row.phone}` : "",
        `Stage: ${row.stage} · Status: ${row.candidateStatus}${row.recruiterStatus ? ` · Recruiter: ${row.recruiterStatus}` : ""}`,
        `AI Screening (Experience + Skills): ${row.screeningStatus} ${row.screeningScore ? `(${row.screeningScore}/100)` : ""}`,
        row.screeningReason ? `Reason: ${row.screeningReason}` : "",
        `Interview average: ${avg}/5 (${cards.length} scorecard${cards.length === 1 ? "" : "s"})`,
        row.screeningMatched ? `Skills found: ${row.screeningMatched}` : "",
      ].filter(Boolean).join("\n");
      return { title: `${row.name} — ${row.role || "Candidate"} profile`, text };
    },
  }),

  // ---------- Candidate self-apply + track (candidate-facing, limited view) ----------
  // The Apply page reads these three rules so it can show the closed
  // message and mark resume / video required before the candidate starts.
  getApplySettings: defineAction({
    description: "Get the Candidate Apply rules from Settings: whether applications are open, whether a resume is required, and whether a video response is required or optional.",
    request: z.object({}),
    response: z.object({ applicationsOpen: z.boolean(), resumeRequired: z.boolean(), videoRequired: z.boolean() }),
    async handler(ctx) {
      const s = await getSettings(ctx);
      return { applicationsOpen: !!s.applicationsOpen, resumeRequired: !!s.resumeRequired, videoRequired: s.videoMode === "required" };
    },
  }),

  // Apply: a candidate applies themselves. Same save + screening as the recruiter
  // form (Experience + Skill ONLY), but source is marked "Applied online".
  // Returns the Application ID the candidate needs on the Track page.
  applyCandidate: defineAction({
    description: "Candidate self-applies for a role with resume (+ optional video); runs AI screening on Experience + Skill only and returns the Application ID.",
    request: z.object({
      name: z.string().trim().min(1).max(120),
      email: z.string().trim().min(1).max(200),
      phone: z.string().max(40).default(""),
      jobId: z.number(),
      resumeText: z.string().max(60000).default(""),
      resumeFilename: z.string().max(200).default(""),
      resumeMimeType: z.string().max(100).default(""),
      resumeBase64: z.string().max(8000000).default(""),
      videoFilename: z.string().max(200).default(""),
      videoMimeType: z.string().max(100).default(""),
      videoBase64: z.string().max(20000000).default(""),
    }),
    response: z.object({ id: z.number(), role: z.string(), screeningStatus: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      // Candidate Apply rules from Settings — enforced here on the server
      // too, so a closed / resume-required / video-required rule always holds.
      const settings = await getSettings(ctx);
      if (!settings.applicationsOpen) throw new Error("Applications are closed right now. Please check back later, or use Track to see an application you already sent.");
      if (settings.resumeRequired && !args.resumeText.trim() && !args.resumeBase64) throw new Error("A resume is required for this application — please upload your resume file or paste your resume text.");
      if (settings.videoMode === "required" && !args.videoBase64) throw new Error("A video response is required for this application — please attach a short video before submitting.");
      const [job] = await db.select().from(schema.jobs).where(eq(schema.jobs.id, args.jobId));
      if (!job) throw new Error("Please choose a role — that role no longer exists.");
      const [row] = await db.insert(schema.candidates).values({
        name: args.name, email: args.email, phone: args.phone, role: job.title, jobId: args.jobId,
        stage: "Applied", source: "Applied online", location: "", notes: "",
        resumeText: args.resumeText, candidateStatus: "New", recruiterStatus: "",
        screeningStatus: args.resumeText.trim() ? "Pending" : "No Resume",
        createdAt: new Date(), updatedAt: new Date(),
      }).returning({ id: schema.candidates.id });
      if (!row) throw new Error("Could not submit your application — please try again.");
      const id = row.id;
      // Store the resume file itself, if one was uploaded (same as recruiter form).
      if (args.resumeBase64) {
        const key = `resumes/${id}/${args.resumeFilename || "resume"}`;
        const bytes = Uint8Array.from(atob(args.resumeBase64), (ch) => ch.charCodeAt(0));
        await ctx.blobs.put(key, bytes, { contentType: args.resumeMimeType || "application/octet-stream" });
        await db.update(schema.candidates).set({ resumeBlobKey: key, resumeFilename: args.resumeFilename, resumeMimeType: args.resumeMimeType }).where(eq(schema.candidates.id, id));
      } else if (args.resumeFilename) {
        await db.update(schema.candidates).set({ resumeFilename: args.resumeFilename }).where(eq(schema.candidates.id, id));
      }
      // Optional video response, stored the same way.
      if (args.videoBase64) {
        const vkey = `videos/${id}/${args.videoFilename || "response.mp4"}`;
        const vbytes = Uint8Array.from(atob(args.videoBase64), (ch) => ch.charCodeAt(0));
        await ctx.blobs.put(vkey, vbytes, { contentType: args.videoMimeType || "video/mp4" });
        await db.update(schema.candidates).set({ videoBlobKey: vkey, videoFilename: args.videoFilename, videoMimeType: args.videoMimeType }).where(eq(schema.candidates.id, id));
      }
      // Run the existing AI screening (Experience + Skill only).
      await screenIfPossible(ctx, id);
      await maybeQueueShortlistEmail(ctx, id); // auto-email if shortlisted (Email Settings)
      const [saved] = await db.select().from(schema.candidates).where(eq(schema.candidates.id, id));
      ctx.invalidateQueries();
      return { id, role: job.title, screeningStatus: saved?.screeningStatus ?? "Pending" };
    },
  }),

  // Track: a candidate looks up ONLY their own application with email + Application ID.
  // Deliberately returns no scores, no notes, no other candidates — just stage,
  // a simple category (Shortlisted / In progress / Rejected by AI / …), the AI
  // rejection reason when rejected, and a plain-language next step.
  trackApplication: defineAction({
    description: "Candidate tracks their own application by email + Application ID. Returns only their stage, status category, rejection reason if any, and next step — no scores or recruiter notes.",
    request: z.object({
      email: z.string().trim().min(1).max(200),
      applicationId: z.number().int().positive(),
    }),
    response: z.object({
      found: z.boolean(), name: z.string(), role: z.string(), stage: z.string(),
      category: z.string(), screeningStatus: z.string(), screeningReason: z.string(),
      nextStep: z.string(), appliedAt: z.string(),
    }),
    async handler(ctx, args) {
      const empty = { found: false, name: "", role: "", stage: "", category: "", screeningStatus: "", screeningReason: "", nextStep: "", appliedAt: "" };
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.candidates).where(eq(schema.candidates.id, args.applicationId));
      // Email must match the application — otherwise say "not found" (never reveal which part was wrong).
      if (!row || row.email.trim().toLowerCase() !== args.email.trim().toLowerCase()) return empty;
      const rejected = row.screeningStatus === "Not Suitable" || row.stage === "Rejected" || row.recruiterStatus === "Rejected";
      const shortlisted = !rejected && (row.screeningStatus === "Suitable" || row.screeningStatus === "Manual Pass" || row.recruiterStatus === "Shortlisted");
      const hired = row.stage === "Hired";
      const category = hired ? "Hired" : rejected ? "Rejected by AI" : shortlisted ? "Shortlisted" : row.screeningStatus === "No Resume" ? "Resume needed" : "In progress";
      // Plain-language next step for each situation.
      let nextStep = "Your application is with the hiring team. Please keep an eye on your email — they will contact you if you move to the next stage.";
      if (hired) nextStep = "Congratulations — you have been hired for this role. The hiring team will contact you about joining and next steps.";
      else if (rejected) nextStep = "This application did not pass screening on experience or skills for this role. You are welcome to apply again for a role that matches your experience and skills.";
      else if (row.screeningStatus === "No Resume") nextStep = "We could not read a resume for this application. Please contact the hiring team, or apply again and paste your resume text.";
      else if (row.screeningStatus === "Pending") nextStep = "Your resume is waiting to be screened against this role's required experience and skills. Please check back soon.";
      else if (shortlisted && row.stage === "Applied") nextStep = "You passed AI screening and are on the shortlist. The hiring team will contact you to arrange the next step.";
      else if (shortlisted) nextStep = `You are shortlisted and currently at the “${row.stage}” stage. The hiring team will contact you about what happens next.`;
      return {
        found: true, name: row.name, role: row.role, stage: row.stage, category,
        screeningStatus: row.screeningStatus,
        // Only a rejected candidate sees the screening reason; others don't need it.
        screeningReason: rejected ? row.screeningReason : "",
        nextStep, appliedAt: row.createdAt.toISOString(),
      };
    },
  }),

  // ---------- Bulk resume upload ----------
  // One role for the whole batch, up to 20 resumes. Each file is screened
  // exactly like a single upload (Experience + Skill ONLY). Duplicates are
  // skipped — by email when an email is known, else by name + phone — and
  // reported back instead of being added twice. Shortlisted candidates in
  // the batch also get the auto shortlist email (Email Settings).
  bulkAddCandidates: defineAction({
    description: "Add up to 20 resumes for one role at once; AI-screens each on Experience + Skill only, skips duplicates by email or name+phone, and returns a per-file summary.",
    request: z.object({
      jobId: z.number(),
      items: z.array(z.object({
        name: z.string().max(120).default(""),
        email: z.string().max(200).default(""),
        phone: z.string().max(40).default(""),
        resumeText: z.string().max(60000).default(""),
        resumeFilename: z.string().max(200).default(""),
        resumeMimeType: z.string().max(100).default(""),
        resumeBase64: z.string().max(8000000).default(""),
      })).min(1).max(20),
    }),
    response: z.object({
      shortlisted: z.array(z.object({ name: z.string(), score: z.number(), emailStatus: z.string() })),
      rejected: z.array(z.object({ name: z.string(), reason: z.string() })),
      pending: z.array(z.object({ name: z.string(), reason: z.string() })),
      duplicates: z.array(z.object({ name: z.string(), detail: z.string() })),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [job] = await db.select().from(schema.jobs).where(eq(schema.jobs.id, args.jobId));
      if (!job) throw new Error("Please choose a role — that role no longer exists.");
      // Duplicate check can be turned off in Settings → AI Screening.
      const settings = await getSettings(ctx);
      const checkDuplicates = !!settings.duplicateCheckEnabled;
      const out = { shortlisted: [] as { name: string; score: number; emailStatus: string }[], rejected: [] as { name: string; reason: string }[], pending: [] as { name: string; reason: string }[], duplicates: [] as { name: string; detail: string }[] };
      for (const item of args.items) {
        const name = item.name.trim() || item.resumeFilename.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ").trim() || "Unnamed candidate";
        const email = item.email.trim().toLowerCase();
        const phone = item.phone.trim();
        // Duplicate check against everyone already saved (including files
        // added earlier in this same batch, since we insert as we go).
        if (checkDuplicates) {
          const existing = await db.select().from(schema.candidates);
          const dup = existing.find((c) =>
            (email && c.email.trim().toLowerCase() === email) ||
            (!email && phone && c.name.trim().toLowerCase() === name.toLowerCase() && c.phone.trim() === phone));
          if (dup) {
            out.duplicates.push({ name, detail: email ? `Same email as ${dup.name} (#${dup.id})` : `Same name + phone as ${dup.name} (#${dup.id})` });
            continue;
          }
        }
        const [row] = await db.insert(schema.candidates).values({
          name, email: item.email.trim(), phone, role: job.title, jobId: job.id,
          stage: "Applied", source: "Bulk upload", location: "", notes: "",
          resumeText: item.resumeText, candidateStatus: "New", recruiterStatus: "",
          screeningStatus: item.resumeText.trim() ? "Pending" : "No Resume",
          createdAt: new Date(), updatedAt: new Date(),
        }).returning({ id: schema.candidates.id });
        if (!row) { out.pending.push({ name, reason: "Could not save this resume — try adding it singly." }); continue; }
        if (item.resumeBase64) {
          const key = `resumes/${row.id}/${item.resumeFilename || "resume"}`;
          const bytes = Uint8Array.from(atob(item.resumeBase64), (ch) => ch.charCodeAt(0));
          await ctx.blobs.put(key, bytes, { contentType: item.resumeMimeType || "application/octet-stream" });
          await db.update(schema.candidates).set({ resumeBlobKey: key, resumeFilename: item.resumeFilename, resumeMimeType: item.resumeMimeType }).where(eq(schema.candidates.id, row.id));
        } else if (item.resumeFilename) {
          await db.update(schema.candidates).set({ resumeFilename: item.resumeFilename }).where(eq(schema.candidates.id, row.id));
        }
        await screenIfPossible(ctx, row.id);
        await maybeQueueShortlistEmail(ctx, row.id);
        const [saved] = await db.select().from(schema.candidates).where(eq(schema.candidates.id, row.id));
        if (!saved) continue;
        if (saved.screeningStatus === "Suitable" || saved.screeningStatus === "Manual Pass") out.shortlisted.push({ name: saved.name, score: saved.screeningScore, emailStatus: saved.shortlistEmailStatus || "" });
        else if (saved.screeningStatus === "Not Suitable") out.rejected.push({ name: saved.name, reason: saved.screeningReason });
        else if (saved.screeningStatus === "No Resume") out.pending.push({ name: saved.name, reason: "No readable resume text — the file is saved, but its text could not be extracted. Add this candidate singly and paste the resume text, then re-screen." });
        else out.pending.push({ name: saved.name, reason: saved.screeningReason || saved.screeningStatus });
      }
      ctx.invalidateQueries();
      return out;
    },
  }),

  // ---------- Settings + auto shortlist email ----------
  getEmailSettings: defineAction({
    description: "Get the Email Settings: office Gmail address, sender name, company, auto-send on/off, the shortlist email templates, whether Gmail looks connected, plus recent email log entries.",
    request: z.object({}),
    response: z.object({
      senderEmail: z.string(), senderName: z.string(), companyName: z.string(), autoSendEnabled: z.boolean(),
      subjectTemplate: z.string(), bodyTemplate: z.string(), gmailConnected: z.boolean(),
      logs: z.array(z.object({
        id: z.number(), candidateId: z.number(), candidateName: z.string(), candidateEmail: z.string(),
        role: z.string(), subject: z.string(), status: z.string(), error: z.string(), createdAt: z.string(),
      })),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const s = await getSettings(ctx);
      const logs = await db.select().from(schema.emailLogs).orderBy(desc(schema.emailLogs.createdAt));
      return {
        senderEmail: s.senderEmail, senderName: s.senderName, companyName: s.companyName,
        autoSendEnabled: !!s.autoSendEnabled, subjectTemplate: s.subjectTemplate, bodyTemplate: s.bodyTemplate,
        // "Connected" is proven by real sends: once any email (shortlist or
        // test) has been reported Sent from this Gmail, sending works.
        gmailConnected: logs.some((l) => l.status === "Sent"),
        logs: logs.slice(0, 50).map((l) => ({
          id: l.id, candidateId: l.candidateId, candidateName: l.candidateName, candidateEmail: l.candidateEmail,
          role: l.role, subject: l.subject, status: l.status, error: l.error, createdAt: l.createdAt.toISOString(),
        })),
      };
    },
  }),

  saveEmailSettings: defineAction({
    description: "Save the Email Settings: the office Gmail used to send shortlist emails, sender/company name, auto-send on/off, and email templates.",
    request: z.object({
      senderEmail: z.string().trim().max(200).default(""),
      senderName: z.string().max(120).default(""),
      companyName: z.string().max(120).default(""),
      autoSendEnabled: z.boolean().default(true),
      subjectTemplate: z.string().max(300).default(""),
      bodyTemplate: z.string().max(4000).default(""),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      if (args.senderEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(args.senderEmail)) throw new Error("Enter a valid office Gmail address, or leave it blank.");
      const db = ctx.db<typeof schema>();
      await getSettings(ctx); // make sure the single row exists
      await db.update(schema.emailSettings).set({
        senderEmail: args.senderEmail, senderName: args.senderName, companyName: args.companyName,
        autoSendEnabled: args.autoSendEnabled ? 1 : 0,
        subjectTemplate: args.subjectTemplate || DEFAULT_SUBJECT, bodyTemplate: args.bodyTemplate || DEFAULT_BODY,
        updatedAt: new Date(),
      }).where(eq(schema.emailSettings.id, 1));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  // All Settings-page rules in one read/write pair (profile, AI Screening,
  // Candidate Apply). The Gmail fields above stay in get/saveEmailSettings.
  getAppSettings: defineAction({
    description: "Get the Settings-page rules: profile name, AI screening rules (minimum shortlist score, auto-reject, duplicate check) and Candidate Apply rules (applications open, resume required, video required or optional).",
    request: z.object({}),
    response: z.object({
      profileName: z.string(), minShortlistScore: z.number(),
      autoRejectEnabled: z.boolean(), duplicateCheckEnabled: z.boolean(),
      applicationsOpen: z.boolean(), resumeRequired: z.boolean(), videoMode: z.string(),
      language: z.string(),
    }),
    async handler(ctx) {
      const s = await getSettings(ctx);
      return {
        profileName: s.profileName, minShortlistScore: s.minShortlistScore,
        autoRejectEnabled: !!s.autoRejectEnabled, duplicateCheckEnabled: !!s.duplicateCheckEnabled,
        applicationsOpen: !!s.applicationsOpen, resumeRequired: !!s.resumeRequired, videoMode: s.videoMode || "optional",
        language: s.language || "en",
      };
    },
  }),

  saveAppSettings: defineAction({
    description: "Save the Settings-page rules: profile name, minimum shortlist score (0-100), auto-reject on/off, duplicate check on/off, applications open/closed, resume required on/off, video required or optional.",
    request: z.object({
      profileName: z.string().max(120).default(""),
      minShortlistScore: z.number().int().min(0).max(100).default(70),
      autoRejectEnabled: z.boolean().default(true),
      duplicateCheckEnabled: z.boolean().default(true),
      applicationsOpen: z.boolean().default(true),
      resumeRequired: z.boolean().default(true),
      videoMode: z.enum(["optional", "required"]).default("optional"),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const db = ctx.db<typeof schema>();
      await getSettings(ctx); // make sure the single row exists
      await db.update(schema.emailSettings).set({
        profileName: args.profileName, minShortlistScore: args.minShortlistScore,
        autoRejectEnabled: args.autoRejectEnabled ? 1 : 0, duplicateCheckEnabled: args.duplicateCheckEnabled ? 1 : 0,
        applicationsOpen: args.applicationsOpen ? 1 : 0, resumeRequired: args.resumeRequired ? 1 : 0,
        videoMode: args.videoMode, updatedAt: new Date(),
      }).where(eq(schema.emailSettings.id, 1));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  // App language: saved on its own (not through saveAppSettings) so picking
  // a language in Settings applies instantly and can never reset the other
  // settings fields to their defaults. The client translates its own menus,
  // buttons and headings with this code; data is never translated.
  setLanguage: defineAction({
    description: "Save the app language chosen in Settings (a language code such as en, hi, bn, te, mr, ta, ur, gu, kn, ml, or, pa, as). The app's menus, buttons and headings are then shown in that language.",
    request: z.object({
      language: z.enum(["en", "hi", "bn", "te", "mr", "ta", "ur", "gu", "kn", "ml", "or", "pa", "as"]),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const db = ctx.db<typeof schema>();
      await getSettings(ctx); // make sure the single row exists
      await db.update(schema.emailSettings).set({ language: args.language, updatedAt: new Date() })
        .where(eq(schema.emailSettings.id, 1));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  // Test email: sends one short email TO the office Gmail FROM the office
  // Gmail, through the same agent/Gmail path as shortlist emails. It lands
  // in the email log (candidateId 0 = not a candidate), so Sent in the log
  // also proves the Gmail connection works.
  sendTestEmail: defineAction({
    description: "Send a test email to the office Gmail saved in Settings, through the connected Gmail account, and record it in the email log.",
    request: z.object({}),
    response: z.object({ ok: z.literal(true), queued: z.boolean() }),
    async handler(ctx): Promise<{ ok: true; queued: boolean }> {
      const db = ctx.db<typeof schema>();
      const s = await getSettings(ctx);
      if (!s.senderEmail.trim()) throw new Error("Add the office Gmail address first, then send a test email.");
      const [log] = await db.insert(schema.emailLogs).values({
        candidateId: 0, candidateName: "Test email", candidateEmail: s.senderEmail, role: "",
        subject: "Test email — Interview Selection App",
        body: `Hi ${s.senderName || "there"},\n\nThis is a test email from your Interview Selection App. If you received it, your office Gmail is connected and shortlist emails to candidates will send from this address.\n\n${s.companyName || ""}`,
        status: "Queued", createdAt: new Date(), updatedAt: new Date(),
      }).returning({ id: schema.emailLogs.id });
      if (!log) return { ok: true, queued: false };
      try {
        await ctx.agent.spawnTask(
          `Send one test email from the Interview Selection App. Call the app's getEmailJob action with emailLogId ${log.id} to get the recipient, subject, body and the office Gmail address it must come from. Send it with the Gmail connector (+send) from the connected Gmail account matching that office address; if Gmail is not connected, or no connected account matches the office address, do not send anything. Either way, finish by calling the app's markEmailResult action with emailLogId ${log.id}, status "Sent" if the email was actually sent, otherwise status "Failed" with a short plain reason (for example "Gmail not connected" or "Connected Gmail is a different address").`,
          { expectsAction: "markEmailResult", dedupeKey: `test-email-${log.id}` },
        );
      } catch {
        // Task could not start — the log stays Queued.
      }
      ctx.invalidateQueries();
      return { ok: true, queued: true };
    },
  }),

  // Used by the spawned sending task: read one queued email job.
  getEmailJob: defineAction({
    description: "Get one queued shortlist email job (recipient, subject, body, office Gmail it must be sent from) by email log id.",
    request: z.object({ emailLogId: z.number() }),
    response: z.object({
      found: z.boolean(), candidateName: z.string(), candidateEmail: z.string(), role: z.string(),
      subject: z.string(), body: z.string(), fromEmail: z.string(), status: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const empty = { found: false, candidateName: "", candidateEmail: "", role: "", subject: "", body: "", fromEmail: "", status: "" };
      const [log] = await db.select().from(schema.emailLogs).where(eq(schema.emailLogs.id, args.emailLogId));
      if (!log) return empty;
      const s = await getSettings(ctx);
      return { found: true, candidateName: log.candidateName, candidateEmail: log.candidateEmail, role: log.role, subject: log.subject, body: log.body, fromEmail: s.senderEmail, status: log.status };
    },
  }),

  // Used by the spawned sending task to report the result of a send.
  markEmailResult: defineAction({
    description: "Record the result of a shortlist email send: Sent, or Failed with a short reason. Updates the email log and the candidate's email status.",
    request: z.object({ emailLogId: z.number(), status: z.enum(["Sent", "Failed"]), error: z.string().max(500).default("") }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const db = ctx.db<typeof schema>();
      const [log] = await db.select().from(schema.emailLogs).where(eq(schema.emailLogs.id, args.emailLogId));
      if (!log) return { ok: true };
      await db.update(schema.emailLogs).set({ status: args.status, error: args.status === "Failed" ? args.error : "", updatedAt: new Date() }).where(eq(schema.emailLogs.id, args.emailLogId));
      await db.update(schema.candidates).set({
        shortlistEmailStatus: args.status, shortlistEmailAt: args.status === "Sent" ? new Date() : undefined, updatedAt: new Date(),
      }).where(eq(schema.candidates.id, log.candidateId));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  // Manual (re)send: clears a Failed status so the email queues + dispatches again.
  resendShortlistEmail: defineAction({
    description: "Queue and dispatch the shortlist email again for one candidate (used after connecting Gmail or fixing Email Settings).",
    request: z.object({ candidateId: z.number() }),
    response: z.object({ ok: z.literal(true), queued: z.boolean() }),
    async handler(ctx, args): Promise<{ ok: true; queued: boolean }> {
      const db = ctx.db<typeof schema>();
      const [cand] = await db.select().from(schema.candidates).where(eq(schema.candidates.id, args.candidateId));
      if (!cand) throw new Error("Candidate not found");
      if (cand.shortlistEmailStatus === "Sent") return { ok: true, queued: false };
      // Allow one retry: reset the status and queue again (force = manual resend).
      await db.update(schema.candidates).set({ shortlistEmailStatus: "" }).where(eq(schema.candidates.id, args.candidateId));
      await maybeQueueShortlistEmail(ctx, args.candidateId, true);
      const [after] = await db.select().from(schema.candidates).where(eq(schema.candidates.id, args.candidateId));
      ctx.invalidateQueries();
      return { ok: true, queued: after?.shortlistEmailStatus === "Queued" };
    },
  }),

  // ---------- Interview scorecards ----------
  addScorecard: defineAction({
    description: "Add an interview scorecard (scores out of 5) for a candidate.",
    request: z.object({
      candidateId: z.number(), interviewer: z.string().max(120).default(""), round: z.string().max(40).default("Phone"),
      technical: z.number().min(0).max(5).default(0), communication: z.number().min(0).max(5).default(0),
      problemSolving: z.number().min(0).max(5).default(0), cultureFit: z.number().min(0).max(5).default(0),
      recommendation: Rec.default("Hire"), feedback: z.string().max(4000).default(""),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const overall = Math.round(((args.technical + args.communication + args.problemSolving + args.cultureFit) / 4) * 10) / 10;
      const [row] = await db.insert(schema.scorecards).values({ ...args, overall, createdAt: new Date() }).returning({ id: schema.scorecards.id });
      // Rating a candidate marks them Evaluated (Interviewer.AI status).
      await db.update(schema.candidates).set({ updatedAt: new Date(), candidateStatus: "Evaluated" }).where(eq(schema.candidates.id, args.candidateId));
      if (!row) throw new Error("Could not add scorecard");
      ctx.invalidateQueries();
      return { id: row.id };
    },
  }),

  deleteScorecard: defineAction({
    description: "Delete an interview scorecard.",
    request: z.object({ id: z.number() }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.scorecards).where(eq(schema.scorecards.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  // ---------- AI Chat (right-side panel) ----------
  // Rahul asks questions in plain words; the assistant answers from the
  // app's own data (roles, candidates, screening results, counts) plus
  // general hiring help. It is READ-ONLY: it never changes any data —
  // Rahul still does every action himself on the pages.
  askAiChat: defineAction({
    description: "Answer a question in the AI Chat panel using the app's own hiring data (roles, candidates, AI screening results and counts). Read-only — it never changes data.",
    request: z.object({
      question: z.string().trim().min(1).max(1000),
      history: z.array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().max(2000) })).max(12).default([]),
    }),
    response: chatResponse,
    async handler(ctx, args): Promise<z.infer<typeof chatResponse>> {
      const db = ctx.db<typeof schema>();
      const jobRows = await db.select().from(schema.jobs).orderBy(desc(schema.jobs.updatedAt));
      const candRows = await db.select().from(schema.candidates).orderBy(desc(schema.candidates.updatedAt));
      const cardRows = await db.select().from(schema.scorecards);
      // Compact snapshot of the app's data for the model to answer from.
      const count = (fn: (c: CandRow) => boolean) => candRows.filter(fn).length;
      const lines: string[] = [
        `ROLES (${jobRows.length}):`,
        ...jobRows.map((j) => `- ${j.title} — required experience: ${j.requiredExperience || "(not set)"} — required skills: ${j.requiredSkills || "(not set)"}`),
        "",
        `COUNTS: total candidates ${candRows.length} · shortlisted (AI Suitable / Manual Pass) ${count((c) => c.screeningStatus === "Suitable" || c.screeningStatus === "Manual Pass")} · rejected by AI ${count((c) => c.screeningStatus === "Not Suitable")} · waiting to screen / needs review ${count((c) => c.screeningStatus === "Pending" || c.screeningStatus === "No Resume" || c.screeningStatus === "Needs Review")} · KIVed ${count((c) => c.recruiterStatus === "KIVed")} · hired ${count((c) => c.stage === "Hired")} · interview scorecards given ${cardRows.length}`,
        "",
        "CANDIDATES (most recently updated first):",
        ...candRows.slice(0, 60).map((c) => `- ${c.name} — role: ${c.role || "(none)"} — stage: ${c.stage} — AI screening: ${c.screeningStatus}${c.screeningScore ? ` ${Math.round(c.screeningScore)}/100` : ""}${c.screeningReason ? ` — reason: ${c.screeningReason.slice(0, 220)}` : ""}${c.screeningMatched ? ` — skills found: ${c.screeningMatched}` : ""}${c.screeningMissing ? ` — skills missing: ${c.screeningMissing}` : ""} — candidate status: ${c.candidateStatus}${c.recruiterStatus ? ` — recruiter status: ${c.recruiterStatus}` : ""} — applied: ${c.createdAt.toISOString().slice(0, 10)}`),
      ];
      const transcript = args.history.map((m) => `${m.role === "user" ? "Rahul" : "Assistant"}: ${m.text}`).join("\n");
      const reply = await ctx.inference.complete(
        `${transcript ? `EARLIER IN THIS CHAT:\n${transcript}\n\n` : ""}APP DATA (the only source of facts about candidates, roles and counts):\n${lines.join("\n")}\n\nRAHUL'S QUESTION:\n${args.question}`,
        {
          system: "You are the AI assistant inside the Interview Selection App, a hiring tool. Answer Rahul's questions using ONLY the app data provided for anything about his candidates, roles, screening results or counts — never invent a candidate, score, date or number that is not in the data. If the data does not contain the answer, say so plainly and suggest where in the app he can check. You may also give general hiring advice (interview questions, how to judge experience or skills) when asked. Remember: AI screening in this app uses ONLY experience and skills — never location or education. Keep answers short, clear and in plain words. Use simple lists when naming several candidates. You cannot change any data yourself; if Rahul asks you to do something in the app, explain the steps for him to do it.",
          schema: z.string(),
        },
      );
      return { reply: reply.trim() || "I could not prepare an answer — please try asking again." };
    },
  }),
} satisfies ActionsModule;
