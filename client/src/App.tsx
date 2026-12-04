// Interview Selection App — split into separate pages, one page at a time.
// Pages: Dashboard · Candidates · Filters · Roles · Rejected by AI ·
//        Shortlist · To Screen · Video Responses · Add Candidate · Role form · Candidate detail ·
//        Apply (candidate self-applies) · Track (candidate tracks only their own application) ·
//        Bulk Upload (up to 20 resumes for one role) · Settings (⚙️ — profile card on top,
//        then cards: Language (English + 12 Indian languages — changes the app's own
//        menus/buttons/headings, applies instantly and is saved), 1. Office Gmail +
//        templates + test email + log, 2. AI Screening rules (min score, auto-reject,
//        duplicate check), 3. Candidate Apply rules; one Save button for the rest)
// The ☰ menu in the TOP-LEFT corner opens a drawer to switch pages.
// AI Chat: a floating "AI Chat" button at the bottom-RIGHT of every page
// opens a chat panel sliding in from the right edge. It answers questions
// from the app's own data via the askAiChat action (read-only).
// The drawer keeps the Muse sidebar layout: flat grouped list, small
// section labels, thin line icons (no emoji), one soft pill highlight
// on the current page, counts as plain numbers, Settings + Log out
// pinned at the bottom. Its colours are the app's own purple theme
// tokens (see .muse-drawer in theme.css) — same panel, lavender pill,
// borders and dim text as every other page, in light and dark mode.
// AI screening (server) uses ONLY Experience + Skills.

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim, fileToBase64 } from "@hatch/space-sdk/client";
import { PdfViewer } from "@hatch/space-sdk/pdf";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import { api, type ApiResponse } from "./api";
import { LANGUAGES, LangContext, tr, useLang, type LangCode, type TKey } from "./i18n";
import type { Actions } from "../../server/src/actions";

const FIELDS = actionFields<typeof Actions>();
const STAGES = ["Applied", "Screening", "Phone", "Technical", "Panel", "Offer", "Hired", "Rejected"];
const RECS = ["Strong Hire", "Hire", "Lean Hire", "Lean No Hire", "No Hire", "Strong No Hire"];
const CAND_STATUSES = ["New", "Sent", "Responded", "Evaluated", "Expired"] as const;
const REC_STATUSES = ["KIVed", "Shortlisted", "Rejected"] as const;
const TYPE_FILTERS = ["All", "Total", "Yet to Respond", "Responded", "Rated", "New Responses", "Shortlisted", "Hired"] as const;
type Job = ApiResponse<typeof api, "listJobs">["jobs"][number];
type Cand = ApiResponse<typeof api, "listCandidates">["candidates"][number];

// ---------- Helpers ----------
const initials = (n: string) => n.split(" ").map((w) => w[0]).slice(0, 2).join("").toUpperCase() || "?";
const stars = (s: number) => (s ? `${s.toFixed(1)} / 5` : "Not scored yet");
const fmtDate = (iso: string) => iso ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "";
const inputCls = "w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-base";
const labelCls = "block text-sm font-semibold mt-4 mb-1";
// Shared button styles — content is centred on both axes (theme.css also
// centres every <button> app-wide; these classes keep it explicit here).
const pillBtn = "inline-flex items-center justify-center rounded-full px-4 py-2 text-center text-sm font-semibold";
const primaryBtn = "inline-flex items-center justify-center rounded-full bg-[var(--accent)] px-5 py-2 text-center font-semibold text-white";
const cardCls = "rounded-2xl bg-[var(--surface)] p-4 shadow-sm ring-1 ring-[var(--border)]";

function Badge({ text }: { text: string }) {
  const color =
    text === "Suitable" || text === "Manual Pass" || text === "Hired" || text === "Shortlisted" || text === "Evaluated" ? "bg-[var(--accent)] text-white" :
    text === "Not Suitable" || text === "Rejected" || text === "Rejected by AI" || text === "Expired" ? "bg-red-800 text-white" :
    text === "KIVed" ? "bg-fuchsia-700 text-white" :
    text === "Pending" || text === "Needs Review" || text === "New" || text === "Sent" || text === "In progress" || text === "Resume needed" ? "bg-amber-500 text-white" :
    text === "Responded" ? "bg-sky-700 text-white" : "bg-[var(--surface2)] text-[var(--text)]";
  if (!text) return null;
  return <span className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold ${color}`}>{text}</span>;
}

function ScorePicker({ label, value, onChange }: { label: string; value: number; onChange: (n: number) => void }) {
  return (
    <div><span className="text-sm font-medium">{label}</span>
      <div className="mt-1 flex gap-1.5">{[1, 2, 3, 4, 5].map((n) => (
        <button key={n} type="button" aria-label={`${label} ${n} of 5`} onClick={() => onChange(n)}
          className={`h-10 w-10 rounded-full text-sm font-bold ${value >= n ? "bg-[var(--accent)] text-white" : "bg-[var(--surface2)]"}`}>{n}</button>))}
      </div></div>
  );
}

// ---------- Menu icons (thin line icons, Muse-sidebar style — no emoji) ----------
const MENU_ICONS: Record<string, ReactNode> = {
  dashboard: (<><rect x="3.5" y="3.5" width="7" height="7" rx="2" /><rect x="13.5" y="3.5" width="7" height="7" rx="2" /><rect x="3.5" y="13.5" width="7" height="7" rx="2" /><rect x="13.5" y="13.5" width="7" height="7" rx="2" /></>),
  candidates: (<><circle cx="9" cy="8" r="3.4" /><path d="M3.6 19.2c.6-3 2.7-4.6 5.4-4.6s4.8 1.6 5.4 4.6" /><circle cx="17.2" cy="9" r="2.5" /><path d="M15.8 14.8c2.2.3 3.9 1.7 4.5 4.2" /></>),
  filters: (<><path d="M4 5h16l-6.1 7.1V19l-3.8 2v-8.9L4 5z" /></>),
  shortlist: (<><path d="M12 4l2.3 4.9 5.3.6-3.9 3.6 1 5.3L12 15.8l-4.7 2.6 1-5.3L4.4 9.5l5.3-.6L12 4z" /></>),
  queue: (<><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>),
  rejected: (<><circle cx="12" cy="12" r="8.5" /><path d="M6.2 6.2l11.6 11.6" /></>),
  kiv: (<><path d="M2.8 12S6 5.8 12 5.8 21.2 12 21.2 12 18 18.2 12 18.2 2.8 12 2.8 12z" /><circle cx="12" cy="12" r="3" /></>),
  newresp: (<><path d="M6 9.5a6 6 0 0 1 12 0c0 4 1.5 5.5 1.5 5.5h-15S6 13.5 6 9.5" /><path d="M10 19a2.2 2.2 0 0 0 4 0" /></>),
  videos: (<><rect x="3" y="6.5" width="12.5" height="11" rx="2.5" /><path d="M15.5 10.8l5-3v8.4l-5-3" /></>),
  roles: (<><rect x="3" y="7.5" width="18" height="12" rx="2.5" /><path d="M9 7.5V6a3 3 0 0 1 6 0v1.5M3 12.5h18" /></>),
  addcand: (<><circle cx="10" cy="8" r="3.4" /><path d="M4.2 19.2c.5-3 2.6-4.6 5.3-4.6 1.5 0 2.9.5 3.9 1.5M18.5 15v6M15.5 18h6" /></>),
  bulk: (<><path d="M12 15V4M7.5 8L12 3.5 16.5 8" /><path d="M4 15v3.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V15" /></>),
  addrole: (<><rect x="3.5" y="3.5" width="17" height="17" rx="4" /><path d="M12 8.5v7M8.5 12h7" /></>),
  apply: (<><path d="M14.5 4.5h-8A2 2 0 0 0 4.5 6.5v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-8" /><path d="M18.8 3.2a1.8 1.8 0 0 1 2.5 2.5l-9.3 9.3-3.7 1 1-3.7 9.5-9.1z" /></>),
  track: (<><path d="M12 21s-6.5-5.3-6.5-10.5a6.5 6.5 0 0 1 13 0C18.5 15.7 12 21 12 21z" /><circle cx="12" cy="10.3" r="2.3" /></>),
  settings: (<><path d="M4.5 7h8M17.5 7h2M4.5 12h3M12.5 12h7M4.5 17h11" /><circle cx="15" cy="7" r="2.2" /><circle cx="10" cy="12" r="2.2" /><circle cx="18" cy="17" r="2.2" /></>),
  globe: (<><circle cx="12" cy="12" r="8.5" /><path d="M3.5 12h17M12 3.5c2.5 2.3 3.8 5.2 3.8 8.5s-1.3 6.2-3.8 8.5c-2.5-2.3-3.8-5.2-3.8-8.5s1.3-6.2 3.8-8.5z" /></>),
  mail: (<><rect x="3" y="5.5" width="18" height="13" rx="2.5" /><path d="M3.8 7.2L12 13l8.2-5.8" /></>),
  ai: (<><rect x="5" y="5" width="14" height="14" rx="3" /><path d="M9 2.8V5M15 2.8V5M9 19v2.2M15 19v2.2M2.8 9H5M2.8 15H5M19 9h2.2M19 15h2.2" /><circle cx="12" cy="12" r="2.2" /></>),
  chat: (<><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H12l-5 4.2V16H6.5A2.5 2.5 0 0 1 4 13.5v-8z" /><path d="M8 8.5h8M8 12h5" /></>),
  logout: (<><path d="M14 4h4.5A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5H14M10 8l-4 4 4 4M6 12h11" /></>),
  close: (<><path d="M6 6l12 12M18 6L6 18" /></>),
  menu: (<><path d="M4 8.5h16M4 15.5h10" /></>),
};
function MenuIcon({ name, size = 21 }: { name: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{MENU_ICONS[name]}</svg>
  );
}

// ---------- Bulk upload helpers ----------
// Pull contact details out of resume text with simple patterns — the server
// uses email (or name + phone) to skip duplicates.
const findEmail = (t: string) => t.match(/[^\s@]+@[^\s@]+\.[^\s@]+/)?.[0] ?? "";
const findPhone = (t: string) => t.match(/(\+?\d[\d\s()-]{7,}\d)/)?.[0]?.trim() ?? "";
// Name guess: first line of the resume when it looks like a person's name,
// otherwise the file name cleaned up ("Priya-Sharma.pdf" → "Priya Sharma").
function guessName(text: string, filename: string) {
  const first = text.split("\n").map((l) => l.trim()).find((l) => l.length > 2) ?? "";
  if (first && first.length <= 40 && !first.includes("@") && !/resume|curriculum|vitae|profile|objective/i.test(first)) return first;
  return filename.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ").trim();
}
// Read a resume file: TXT/MD text directly; PDF text via pdf.js (best effort,
// main-thread fallback); anything else returns "" and is stored as a file only.
async function readResumeText(file: File): Promise<string> {
  if (file.type.startsWith("text/") || /\.(txt|md)$/i.test(file.name)) return await file.text();
  if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) {
    try {
      const pdfjs = await import("pdfjs-dist");
      const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
      let text = "";
      for (let p = 1; p <= doc.numPages; p++) {
        const page = await doc.getPage(p);
        const content = await page.getTextContent();
        text += content.items.map((it) => ("str" in it ? it.str : "")).join(" ") + "\n";
      }
      return text.slice(0, 60000);
    } catch { return ""; }
  }
  return "";
}

// Share a profile: phone share sheet when available, else copy the text.
async function shareCandidate(id: number, setMsg: (m: string) => void) {
  try {
    const p = await api.getShareProfile({ id });
    if (navigator.share) { await navigator.share({ title: p.title, text: p.text }); setMsg("Shared"); }
    else { await navigator.clipboard.writeText(`${p.title}\n\n${p.text}`); setMsg("Profile copied — paste it anywhere to share"); }
  } catch { setMsg("Could not share — try again"); }
  setTimeout(() => setMsg(""), 3000);
}

// ---------- Login page (local device gate — remembered on this device only) ----------
function LoginPage({ onLogin }: { onLogin: (email: string) => void }) {
  const lang = useLang();
  const t = (k: TKey, v?: Record<string, string | number>) => tr(lang, k, v);
  const [email, setEmail] = useState(""); const [pw, setPw] = useState(""); const [err, setErr] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) { setErr(t("errValidEmail")); return; }
    if (pw.length < 4) { setErr(t("errPassword")); return; }
    localStorage.setItem("isa_user", email.trim());
    onLogin(email.trim());
  };
  return (
    <div className="flex min-h-screen items-center justify-center bg-[var(--bg)] px-4 text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <form onSubmit={submit} className="w-full max-w-sm rounded-3xl bg-[var(--surface)] p-6 shadow-lg">
        <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--accent)] text-2xl text-white">✓</div>
        <h1 className="font-serif-dossier mt-4 text-3xl font-bold">{t("welcomeBack")}</h1>
        <p className="mt-1 text-sm text-[var(--dim)]">{t("loginSub")}</p>
        <label className={labelCls} htmlFor="login-email">{t("email")}</label>
        <input id="login-email" type="email" autoComplete="email" className={inputCls} value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@company.com" />
        <label className={labelCls} htmlFor="login-pw">{t("password")}</label>
        <input id="login-pw" type="password" autoComplete="current-password" className={inputCls} value={pw} onChange={(e) => setPw(e.target.value)} placeholder="Your password" />
        {err && <p className="mt-2 text-sm font-medium text-red-700">{err}</p>}
        <button type="submit" className="mt-5 w-full rounded-full bg-[var(--accent)] py-3 font-bold text-white">{t("signIn")}</button>
        <p className="mt-3 text-center text-xs text-[var(--dim)]">{t("loginNote")}</p>
      </form>
    </div>
  );
}

// ---------- Role form page ----------
function JobForm({ job, onDone }: { job: Job | null; onDone: () => void }) {
  const qc = useQueryClient();
  const [title, setTitle] = useState(job?.title ?? ""); const [exp, setExp] = useState(job?.requiredExperience ?? "");
  const [skills, setSkills] = useState(job?.requiredSkills ?? ""); const [dept, setDept] = useState(job?.department ?? "");
  const [loc, setLoc] = useState(job?.location ?? ""); const [desc, setDesc] = useState(job?.description ?? ""); const [err, setErr] = useState("");
  const save = useMutation({
    mutationFn: async () => await api.saveJob({ id: job?.id, title: title.trim(), department: dept, location: loc, description: desc, requiredExperience: exp, requiredSkills: skills }),
    onSuccess: () => { qc.invalidateQueries(); onDone(); }, onError: (e) => setErr(e instanceof Error ? e.message : "Could not save role"),
  });
  return (
    <form className={cardCls} onSubmit={(e: FormEvent) => { e.preventDefault(); if (!title.trim()) { setErr("Role title is required"); return; } save.mutate(); }}>
      <h2 className="font-serif-dossier text-2xl font-bold">{job ? "Edit role" : "New role"}</h2>
      <p className="mt-2 rounded-xl bg-[var(--surface2)] p-3 text-sm">AI screening checks <b>only</b> the two boxes marked ★ — Required Experience and Required Skills. Location, education and everything else are <b>never</b> used to auto-reject anyone.</p>
      <label className={labelCls} htmlFor="job-title">Role title *</label>
      <input id="job-title" className={inputCls} {...FIELDS.saveJob.title} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Frontend Developer" />
      <label className={labelCls} htmlFor="job-exp">★ Required experience</label>
      <input id="job-exp" className={inputCls} {...FIELDS.saveJob.requiredExperience} value={exp} onChange={(e) => setExp(e.target.value)} placeholder="e.g. 3+ years building production web apps with React" />
      <label className={labelCls} htmlFor="job-skills">★ Required skills (comma separated)</label>
      <input id="job-skills" className={inputCls} {...FIELDS.saveJob.requiredSkills} value={skills} onChange={(e) => setSkills(e.target.value)} placeholder="e.g. React, TypeScript, Node.js" />
      <label className={labelCls} htmlFor="job-dept">Department (optional, not screened)</label>
      <input id="job-dept" className={inputCls} {...FIELDS.saveJob.department} value={dept} onChange={(e) => setDept(e.target.value)} />
      <label className={labelCls} htmlFor="job-loc">Work location (info only, NOT screened)</label>
      <input id="job-loc" className={inputCls} {...FIELDS.saveJob.location} value={loc} onChange={(e) => setLoc(e.target.value)} />
      <label className={labelCls} htmlFor="job-desc">Job description (reference only, NOT screened)</label>
      <textarea id="job-desc" className={inputCls} {...FIELDS.saveJob.description} rows={3} value={desc} onChange={(e) => setDesc(e.target.value)} />
      {err && <p className="mt-2 text-sm text-red-700">{err}</p>}
      <div className="mt-4 flex gap-2">
        <button type="submit" className={primaryBtn} disabled={save.isPending}>{save.isPending ? "Saving…" : "Save role"}</button>
        <button type="button" className="rounded-full bg-[var(--surface2)] px-5 py-2 font-semibold" onClick={onDone}>Cancel</button>
      </div>
    </form>
  );
}

// ---------- Add Candidate page: details + resume + video response ----------
// onCreateRole: jumps straight to the New Role form when no role exists yet.
function CandidateForm({ jobs, onDone, onCreateRole }: { jobs: Job[]; onDone: () => void; onCreateRole: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState(""); const [email, setEmail] = useState(""); const [phone, setPhone] = useState("");
  const [jobId, setJobId] = useState<number | null>(jobs[0]?.id ?? null);
  // Roles may finish loading after this form opens — pick the first one then,
  // so the Role dropdown is never left empty when roles do exist.
  useEffect(() => { if (jobId === null && jobs.length > 0) setJobId(jobs[0]?.id ?? null); }, [jobs, jobId]);
  const [resumeText, setResumeText] = useState(""); const [fileName, setFileName] = useState("");
  const [fileB64, setFileB64] = useState(""); const [fileMime, setFileMime] = useState("");
  const [candStatus, setCandStatus] = useState<string>("New"); const [recStatus, setRecStatus] = useState<string>("");
  const [videoName, setVideoName] = useState(""); const [videoB64, setVideoB64] = useState(""); const [videoMime, setVideoMime] = useState("");
  const [err, setErr] = useState("");
  async function onFile(file: File) {
    setFileName(file.name); const { dataBase64, mimeType } = await fileToBase64(file);
    setFileB64(dataBase64); setFileMime(mimeType);
    if (file.type.startsWith("text/") || /\.(txt|md)$/i.test(file.name)) setResumeText(await file.text());
  }
  async function onVideo(file: File) {
    if (file.size > 14_000_000) { setErr("Video is too large — please keep it under about 14 MB"); return; }
    setVideoName(file.name); const { dataBase64, mimeType } = await fileToBase64(file);
    setVideoB64(dataBase64); setVideoMime(mimeType || file.type);
  }
  const save = useMutation({
    mutationFn: async () => await api.saveCandidate({
      name: name.trim(), email, phone, jobId, stage: "Applied", source: "", location: "", notes: "",
      resumeText, resumeFilename: fileName, resumeMimeType: fileMime, resumeBase64: fileB64,
      candidateStatus: candStatus as "New", recruiterStatus: recStatus as "",
      videoFilename: videoName, videoMimeType: videoMime, videoBase64: videoB64,
    }),
    onSuccess: () => { qc.invalidateQueries(); onDone(); }, onError: (e) => setErr(e instanceof Error ? e.message : "Could not save candidate"),
  });
  return (
    <form className={cardCls} onSubmit={(e: FormEvent) => { e.preventDefault(); if (!name.trim()) { setErr("Candidate name is required"); return; } if (!jobId) { setErr("Pick a role first — create one from the Roles page if none exists"); return; } save.mutate(); }}>
      <h2 className="font-serif-dossier text-2xl font-bold">Add candidate + resume</h2>
      <p className="mt-1 text-sm text-[var(--dim)]">On save, AI screens the resume against Required Experience + Skills only. Failures go straight to the Rejected by AI page.</p>
      <label className={labelCls} htmlFor="cand-name">Full name *</label>
      <input id="cand-name" className={inputCls} {...FIELDS.saveCandidate.name} value={name} onChange={(e) => setName(e.target.value)} />
      <div className="grid grid-cols-2 gap-3">
        <div><label className={labelCls} htmlFor="cand-email">Email</label><input id="cand-email" className={inputCls} {...FIELDS.saveCandidate.email} value={email} onChange={(e) => setEmail(e.target.value)} /></div>
        <div><label className={labelCls} htmlFor="cand-phone">Phone</label><input id="cand-phone" className={inputCls} {...FIELDS.saveCandidate.phone} value={phone} onChange={(e) => setPhone(e.target.value)} /></div>
      </div>
      <label className={labelCls} htmlFor="cand-role">Role *</label>
      <select id="cand-role" className={inputCls} value={jobId ?? ""} onChange={(e) => setJobId(Number(e.target.value) || null)}>
        <option value="">{jobs.length === 0 ? "No roles created yet" : "Select a role…"}</option>{jobs.map((j) => <option key={j.id} value={j.id}>{j.title}</option>)}
      </select>
      {/* No roles yet = nothing to choose. Say so plainly and offer the fix right here. */}
      {jobs.length === 0 && (
        <div className="mt-2 rounded-xl bg-[var(--surface2)] p-3 text-sm">
          <p className="font-semibold">You can't choose a role yet — no roles exist.</p>
          <p className="mt-1">A candidate is screened against a role's Required Experience + Skills, so create the role first, then come back and add the candidate.</p>
          <button type="button" className={`${primaryBtn} mt-2`} onClick={onCreateRole}>+ Create a role now</button>
        </div>
      )}
      <div className="grid grid-cols-2 gap-3">
        <div><label className={labelCls} htmlFor="cand-status">Candidate status</label>
          <select id="cand-status" className={inputCls} value={candStatus} onChange={(e) => setCandStatus(e.target.value)}>{CAND_STATUSES.map((s) => <option key={s}>{s}</option>)}</select></div>
        <div><label className={labelCls} htmlFor="cand-rec-status">Recruiter status</label>
          <select id="cand-rec-status" className={inputCls} value={recStatus} onChange={(e) => setRecStatus(e.target.value)}><option value="">— None —</option>{REC_STATUSES.map((s) => <option key={s}>{s}</option>)}</select></div>
      </div>
      <label className={labelCls} htmlFor="cand-file">Resume file (PDF, DOCX, TXT…)</label>
      <input id="cand-file" type="file" accept=".pdf,.doc,.docx,.txt,.md,.png,.jpg,.jpeg" className={inputCls} onChange={(e) => { const f = e.target.files?.[0]; if (f) void onFile(f); }} />
      {fileName && <p className="mt-1 text-sm text-[var(--dim)]">Attached: {fileName}</p>}
      <label className={labelCls} htmlFor="cand-video">🎥 Video response (MP4, WebM, MOV — optional)</label>
      <input id="cand-video" type="file" accept="video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov" className={inputCls} onChange={(e) => { const f = e.target.files?.[0]; if (f) void onVideo(f); }} />
      {videoName && <p className="mt-1 text-sm text-[var(--dim)]">Video attached: {videoName}</p>}
      <label className={labelCls} htmlFor="cand-resume">Resume text (auto-filled for .txt — paste it for PDF/DOCX)</label>
      <textarea id="cand-resume" className={inputCls} {...FIELDS.saveCandidate.resumeText} rows={7} value={resumeText} onChange={(e) => setResumeText(e.target.value)} placeholder="Paste the resume text here — this is what the AI reads." />
      {err && <p className="mt-2 text-sm text-red-700">{err}</p>}
      <div className="mt-4 flex flex-wrap gap-2">
        <button type="submit" className={primaryBtn} disabled={save.isPending}>{save.isPending ? "Saving + screening…" : "Save & run AI screening"}</button>
        <button type="button" className="rounded-full bg-[var(--surface2)] px-5 py-2 font-semibold" onClick={onDone}>Cancel</button>
      </div>
    </form>
  );
}

// ---------- Candidate Apply page: a candidate applies themselves ----------
// Same fields as the recruiter Add Candidate form, but candidate-facing.
// On submit the server creates the candidate and runs AI screening
// (Experience + Skill only). The success screen shows the Application ID —
// the candidate needs it, with their email, on the Track page.
function ApplyForm({ jobs, onCreateRole, onGoTrack }: { jobs: Job[]; onCreateRole: () => void; onGoTrack: (email: string, id: number) => void }) {
  // Apply rules from Settings (card 3): open/closed, resume required, video required.
  const applySettings = useQuery({ queryKey: ["apply-settings"], queryFn: () => api.getApplySettings({}) });
  const resumeRequired = applySettings.data?.resumeRequired ?? true;
  const videoRequired = applySettings.data?.videoRequired ?? false;
  const [name, setName] = useState(""); const [email, setEmail] = useState(""); const [phone, setPhone] = useState("");
  const [jobId, setJobId] = useState<number | null>(jobs[0]?.id ?? null);
  // Roles may finish loading after this page opens — pick the first one then.
  useEffect(() => { if (jobId === null && jobs.length > 0) setJobId(jobs[0]?.id ?? null); }, [jobs, jobId]);
  const [resumeText, setResumeText] = useState(""); const [fileName, setFileName] = useState("");
  const [fileB64, setFileB64] = useState(""); const [fileMime, setFileMime] = useState("");
  const [videoName, setVideoName] = useState(""); const [videoB64, setVideoB64] = useState(""); const [videoMime, setVideoMime] = useState("");
  const [err, setErr] = useState("");
  const [done, setDone] = useState<{ id: number; role: string; screeningStatus: string } | null>(null);
  async function onFile(file: File) {
    setFileName(file.name); const { dataBase64, mimeType } = await fileToBase64(file);
    setFileB64(dataBase64); setFileMime(mimeType);
    if (file.type.startsWith("text/") || /\.(txt|md)$/i.test(file.name)) setResumeText(await file.text());
  }
  async function onVideo(file: File) {
    if (file.size > 14_000_000) { setErr("Video is too large — please keep it under about 14 MB"); return; }
    setVideoName(file.name); const { dataBase64, mimeType } = await fileToBase64(file);
    setVideoB64(dataBase64); setVideoMime(mimeType || file.type);
  }
  const apply = useMutation({
    mutationFn: async () => await api.applyCandidate({
      name: name.trim(), email: email.trim(), phone, jobId: jobId ?? 0,
      resumeText, resumeFilename: fileName, resumeMimeType: fileMime, resumeBase64: fileB64,
      videoFilename: videoName, videoMimeType: videoMime, videoBase64: videoB64,
    }),
    onSuccess: (r) => setDone(r),
    onError: (e) => setErr(e instanceof Error ? e.message : "Could not submit your application — please try again"),
  });
  // Applications closed (Settings): a clear closed message instead of the form.
  if (applySettings.data && !applySettings.data.applicationsOpen) return (
    <section className={cardCls}>
      <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--surface2)] text-2xl">🔒</div>
      <h2 className="font-serif-dossier mt-4 text-2xl font-bold">Applications are closed</h2>
      <p className="mt-1 text-sm text-[var(--dim)]">We are not accepting new applications right now. Please check back later.</p>
      <p className="mt-3 text-sm">Already applied? You can still check your status any time on the <b>Track</b> page with your email and Application ID.</p>
    </section>
  );
  // Success screen: show the Application ID clearly — it is the tracking key.
  if (done) return (
    <section className={cardCls}>
      <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--accent)] text-2xl text-white">✓</div>
      <h2 className="font-serif-dossier mt-4 text-2xl font-bold">Application submitted</h2>
      <p className="mt-1 text-sm text-[var(--dim)]">Thank you, {name.trim()}. Your application for <b>{done.role}</b> has been received and screened by AI on experience and skills only.</p>
      <div className="mt-4 rounded-2xl bg-[var(--surface2)] p-4 text-center">
        <p className="text-sm font-semibold">Your Application ID — save this</p>
        <p className="font-serif-dossier mt-1 text-4xl font-bold text-[var(--accent)]">{done.id}</p>
        <p className="mt-1 text-sm text-[var(--dim)]">Use this ID with your email ({email.trim()}) on the Track page to see your status.</p>
      </div>
      <p className="mt-3 text-sm"><b>Screening result:</b> {done.screeningStatus === "Suitable" ? "You passed screening and are on the shortlist." : done.screeningStatus === "Not Suitable" ? "Not suitable for this role — open the Track page to see the reason." : done.screeningStatus}</p>
      <div className="mt-4 flex flex-wrap gap-2">
        <button type="button" className={primaryBtn} onClick={() => onGoTrack(email.trim(), done.id)}>Track my application →</button>
        <button type="button" className="rounded-full bg-[var(--surface2)] px-5 py-2 font-semibold" onClick={() => { setDone(null); setName(""); setResumeText(""); setFileName(""); setFileB64(""); setVideoName(""); setVideoB64(""); }}>Apply for another role</button>
      </div>
    </section>
  );
  return (
    <form className={cardCls} onSubmit={(e: FormEvent) => {
      e.preventDefault();
      if (!name.trim()) { setErr("Please enter your full name"); return; }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) { setErr("Please enter a valid email address — you will need it to track your application"); return; }
      if (!jobId) { setErr("Please choose a role — if no roles are listed, none are open yet"); return; }
      if (resumeRequired && !resumeText.trim() && !fileName) { setErr("A resume is required — please upload your resume file or paste your resume text. Screening reads your experience and skills from it"); return; }
      if (videoRequired && !videoB64) { setErr("A video response is required — please attach a short video before submitting"); return; }
      setErr(""); apply.mutate();
    }}>
      <h2 className="font-serif-dossier text-2xl font-bold">Apply for a role</h2>
      <p className="mt-1 text-sm text-[var(--dim)]">Fill this in yourself to apply. Your resume is screened by AI on <b>experience and skills only</b> for the role you choose. After you submit, you will get an <b>Application ID</b> — save it to track your application.</p>
      <label className={labelCls} htmlFor="apply-role">Role you are applying for *</label>
      <select id="apply-role" className={inputCls} value={jobId ?? ""} onChange={(e) => setJobId(Number(e.target.value) || null)}>
        <option value="">{jobs.length === 0 ? "No roles open yet" : "Select a role…"}</option>{jobs.map((j) => <option key={j.id} value={j.id}>{j.title}</option>)}
      </select>
      {jobs.length === 0 && (
        <div className="mt-2 rounded-xl bg-[var(--surface2)] p-3 text-sm">
          <p className="font-semibold">No roles are open yet.</p>
          <p className="mt-1">Applications are screened against a role's required experience and skills, so a role has to exist first.</p>
          <button type="button" className={`${primaryBtn} mt-2`} onClick={onCreateRole}>+ Create a role now</button>
        </div>
      )}
      {/* Show what the chosen role asks for, so the candidate knows what is screened. */}
      {jobs.filter((j) => j.id === jobId).map((j) => (
        <div key={j.id} className="mt-2 rounded-xl bg-[var(--surface2)] p-3 text-sm">
          {j.requiredExperience && <p><b>Required experience:</b> {j.requiredExperience}</p>}
          {j.requiredSkills && <p><b>Required skills:</b> {j.requiredSkills}</p>}
          {j.description && <p className="mt-1 text-[var(--dim)]">{j.description}</p>}
        </div>
      ))}
      <label className={labelCls} htmlFor="apply-name">Your full name *</label>
      <input id="apply-name" className={inputCls} {...FIELDS.applyCandidate.name} value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
      <div className="grid grid-cols-2 gap-3">
        <div><label className={labelCls} htmlFor="apply-email">Your email *</label><input id="apply-email" type="email" className={inputCls} {...FIELDS.applyCandidate.email} value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" placeholder="you@example.com" /></div>
        <div><label className={labelCls} htmlFor="apply-phone">Your phone</label><input id="apply-phone" className={inputCls} {...FIELDS.applyCandidate.phone} value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="tel" /></div>
      </div>
      <label className={labelCls} htmlFor="apply-file">Your resume file (PDF, DOCX, TXT…){resumeRequired ? " *" : ""}</label>
      <input id="apply-file" type="file" accept=".pdf,.doc,.docx,.txt,.md,.png,.jpg,.jpeg" className={inputCls} onChange={(e) => { const f = e.target.files?.[0]; if (f) void onFile(f); }} />
      {fileName && <p className="mt-1 text-sm text-[var(--dim)]">Attached: {fileName}</p>}
      <label className={labelCls} htmlFor="apply-resume">Resume text (auto-filled for .txt — paste it for PDF/DOCX){resumeRequired ? " *" : " (optional)"}</label>
      <textarea id="apply-resume" className={inputCls} {...FIELDS.applyCandidate.resumeText} rows={7} value={resumeText} onChange={(e) => setResumeText(e.target.value)} placeholder="Paste your resume text here — this is what the AI reads for your experience and skills." />
      <label className={labelCls} htmlFor="apply-video">🎥 Video response (MP4, WebM, MOV{videoRequired ? ", required" : ", optional"}){videoRequired ? " *" : ""}</label>
      <input id="apply-video" type="file" accept="video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov" className={inputCls} onChange={(e) => { const f = e.target.files?.[0]; if (f) void onVideo(f); }} />
      {videoName && <p className="mt-1 text-sm text-[var(--dim)]">Video attached: {videoName}</p>}
      {err && <p className="mt-2 text-sm font-medium text-red-700">{err}</p>}
      <button type="submit" className={`${primaryBtn} mt-4`} disabled={apply.isPending}>{apply.isPending ? "Submitting + screening…" : "Submit application"}</button>
    </form>
  );
}

// ---------- Candidate Track page: a candidate sees ONLY their own status ----------
// Lookup is email + Application ID. The server returns no scores, no notes and
// no other candidates — just stage, category, rejection reason (if rejected)
// and the next step.
function TrackPage({ initialEmail, initialId }: { initialEmail: string; initialId: number | null }) {
  const [email, setEmail] = useState(initialEmail); const [idText, setIdText] = useState(initialId ? String(initialId) : "");
  const [err, setErr] = useState(""); const [searched, setSearched] = useState(false);
  // Arriving from the Apply success screen pre-fills email + ID and searches at once.
  useEffect(() => { if (initialEmail && initialId) { setEmail(initialEmail); setIdText(String(initialId)); setSearched(true); } }, [initialEmail, initialId]);
  const id = Number(idText) || 0;
  const result = useQuery({
    queryKey: ["track", email.trim().toLowerCase(), id],
    queryFn: () => api.trackApplication({ email: email.trim(), applicationId: id }),
    enabled: searched && id > 0 && !!email.trim(),
  });
  const r = result.data;
  // Simple progress steps for the pipeline, up to the candidate's current stage.
  const steps = ["Applied", "Screening", "Phone", "Technical", "Panel", "Offer", "Hired"];
  const stepIdx = r?.found ? steps.indexOf(r.stage) : -1;
  return (
    <section className="space-y-4">
      <form className={cardCls} onSubmit={(e: FormEvent) => {
        e.preventDefault();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) { setErr("Enter the email you applied with"); return; }
        if (!id) { setErr("Enter your Application ID — it was shown right after you applied"); return; }
        setErr(""); setSearched(true);
      }}>
        <h2 className="font-serif-dossier text-2xl font-bold">Track your application</h2>
        <p className="mt-1 text-sm text-[var(--dim)]">Enter the email you applied with and your Application ID. You will see only your own application — no one else's.</p>
        <label className={labelCls} htmlFor="track-email">Your email</label>
        <input id="track-email" type="email" className={inputCls} {...FIELDS.trackApplication.email} value={email} onChange={(e) => { setEmail(e.target.value); setSearched(false); }} autoComplete="email" placeholder="you@example.com" />
        <label className={labelCls} htmlFor="track-id">Application ID</label>
        <input id="track-id" type="number" inputMode="numeric" className={inputCls} {...FIELDS.trackApplication.applicationId} value={idText} onChange={(e) => { setIdText(e.target.value); setSearched(false); }} placeholder="e.g. 12" />
        {err && <p className="mt-2 text-sm font-medium text-red-700">{err}</p>}
        <button type="submit" className={`${primaryBtn} mt-4`} disabled={result.isFetching}>{result.isFetching ? "Looking up…" : "See my status"}</button>
      </form>

      {searched && result.isPending && <p className={cardCls}>Looking up your application…</p>}
      {searched && result.error && <p className={`${cardCls} text-sm text-red-700`}>Could not look that up — please try again.</p>}
      {searched && r && !r.found && (
        <p className={`${cardCls} text-sm`}><b>No application found.</b> Check that the email is the one you applied with and the Application ID is correct, then try again.</p>
      )}
      {searched && r?.found && (
        <article className={cardCls}>
          <div className="flex items-start gap-3">
            <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] font-bold text-white">{initials(r.name)}</span>
            <div className="min-w-0 flex-1">
              <h3 className="font-serif-dossier text-xl font-bold">{r.name}</h3>
              <p className="text-sm text-[var(--dim)]">{r.role || "Role"} · Applied {fmtDate(r.appliedAt)}</p>
              <div className="mt-2 flex flex-wrap gap-2"><Badge text={r.category} /><Badge text={r.stage} /></div>
            </div>
          </div>
          {/* Pipeline progress — simple dots, no scores or internal details. */}
          {r.category !== "Rejected by AI" && stepIdx >= 0 && (
            <div className="mt-4" aria-label={`Current stage: ${r.stage}`}>
              <div className="flex items-center">
                {steps.map((s, i) => (
                  <div key={s} className="flex flex-1 items-center last:flex-none">
                    <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold ${i <= stepIdx ? "bg-[var(--accent)] text-white" : "bg-[var(--surface2)] text-[var(--dim)]"}`}>{i < stepIdx ? "✓" : i + 1}</span>
                    {i < steps.length - 1 && <span className={`h-1 flex-1 ${i < stepIdx ? "bg-[var(--accent)]" : "bg-[var(--surface2)]"}`} />}
                  </div>
                ))}
              </div>
              <div className="mt-1 flex justify-between text-xs text-[var(--dim)]"><span>Applied</span><span>Current: <b className="text-[var(--text)]">{r.stage}</b></span><span>Hired</span></div>
            </div>
          )}
          {r.category === "Shortlisted" && <p className="mt-4 rounded-xl bg-[var(--surface2)] p-3 text-sm">⭐ <b>You are shortlisted.</b> You passed AI screening on experience and skills for this role.</p>}
          {r.category === "Rejected by AI" && (
            <div className="mt-4 rounded-xl bg-red-50 p-3 text-sm text-red-900 dark:bg-red-950 dark:text-red-100">
              <p><b>Rejected by AI screening</b> — screening checks experience and skills only.</p>
              {r.screeningReason && <p className="mt-1"><b>Reason:</b> {r.screeningReason}</p>}
            </div>
          )}
          {r.category === "In progress" && <p className="mt-4 rounded-xl bg-[var(--surface2)] p-3 text-sm">⏳ <b>In progress.</b> Your application is moving through the hiring pipeline at the <b>{r.stage}</b> stage.</p>}
          <div className="mt-4 border-t border-[var(--border)] pt-3">
            <p className="text-sm font-semibold">Your next step</p>
            <p className="mt-1 text-sm">{r.nextStep}</p>
          </div>
        </article>
      )}
    </section>
  );
}

// ---------- Bulk Upload page: up to 20 resumes for ONE role ----------
// Pick the role once, choose many files, and the server screens each one
// (Experience + Skill only), skipping duplicates by email / name+phone.
// The summary then shows Shortlisted (with scores), Rejected by AI (with
// reasons), To Screen, and Skipped duplicates — each by name.
type BulkItem = { name: string; email: string; phone: string; resumeText: string; resumeFilename: string; resumeMimeType: string; resumeBase64: string };
function BulkUpload({ jobs, onCreateRole, onGo }: { jobs: Job[]; onCreateRole: () => void; onGo: (v: "candidates" | "shortlist") => void }) {
  const qc = useQueryClient();
  const [jobId, setJobId] = useState<number | null>(jobs[0]?.id ?? null);
  useEffect(() => { if (jobId === null && jobs.length > 0) setJobId(jobs[0]?.id ?? null); }, [jobs, jobId]);
  const [items, setItems] = useState<BulkItem[]>([]);
  const [reading, setReading] = useState(false);
  const [err, setErr] = useState("");
  type BulkResult = ApiResponse<typeof api, "bulkAddCandidates">;
  const [result, setResult] = useState<BulkResult | null>(null);
  async function onFiles(files: FileList) {
    setErr(""); setResult(null); setReading(true);
    const list = Array.from(files).slice(0, 20);
    if (files.length > 20) setErr("Only the first 20 files were taken — bulk upload is up to 20 resumes at a time.");
    const built: BulkItem[] = [];
    for (const f of list) {
      const text = await readResumeText(f);
      const { dataBase64, mimeType } = await fileToBase64(f);
      built.push({
        name: guessName(text, f.name), email: findEmail(text), phone: findPhone(text),
        resumeText: text, resumeFilename: f.name, resumeMimeType: mimeType || f.type, resumeBase64: dataBase64,
      });
    }
    setItems(built); setReading(false);
  }
  const run = useMutation({
    mutationFn: async () => await api.bulkAddCandidates({ jobId: jobId ?? 0, items }),
    onSuccess: (r) => { setResult(r); setItems([]); qc.invalidateQueries(); },
    onError: (e) => setErr(e instanceof Error ? e.message : "Bulk upload failed — please try again"),
  });
  // After a run: the summary screen.
  if (result) {
    const total = result.shortlisted.length + result.rejected.length + result.pending.length + result.duplicates.length;
    return (
      <section className="space-y-4">
        <div className={cardCls}>
          <h2 className="font-serif-dossier text-2xl font-bold">Bulk upload done — {total} file{total === 1 ? "" : "s"}</h2>
          <div className="mt-3 grid grid-cols-3 gap-2 text-center">
            <div className="rounded-2xl bg-[var(--surface2)] p-3"><p className="font-serif-dossier text-2xl font-bold text-[var(--accent)]">{result.shortlisted.length}</p><p className="text-xs">Shortlisted</p></div>
            <div className="rounded-2xl bg-[var(--surface2)] p-3"><p className="font-serif-dossier text-2xl font-bold text-red-800 dark:text-red-300">{result.rejected.length}</p><p className="text-xs">Rejected by AI</p></div>
            <div className="rounded-2xl bg-[var(--surface2)] p-3"><p className="font-serif-dossier text-2xl font-bold">{result.duplicates.length}</p><p className="text-xs">Duplicates skipped</p></div>
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            <button type="button" className={primaryBtn} onClick={() => onGo("shortlist")}>See Shortlist →</button>
            <button type="button" className="rounded-full bg-[var(--surface2)] px-5 py-2 font-semibold" onClick={() => onGo("candidates")}>See all Candidates →</button>
            <button type="button" className="rounded-full bg-[var(--surface2)] px-5 py-2 font-semibold" onClick={() => setResult(null)}>Upload more</button>
          </div>
        </div>
        {result.shortlisted.length > 0 && (
          <div className={cardCls}><h3 className="font-serif-dossier font-bold">⭐ Shortlisted</h3>
            {result.shortlisted.map((s, i) => <p key={i} className="mt-1.5 text-sm"><b>{s.name}</b> — AI {s.score}/100{s.emailStatus === "Queued" ? " · ✉ shortlist email queued" : s.emailStatus === "Sent" ? " · ✉ shortlist email sent" : ""}</p>)}
          </div>)}
        {result.rejected.length > 0 && (
          <div className={cardCls}><h3 className="font-serif-dossier font-bold">🚫 Rejected by AI (Experience / Skills)</h3>
            {result.rejected.map((s, i) => <p key={i} className="mt-1.5 text-sm"><b>{s.name}</b> — {s.reason || "Did not match the required experience or skills."}</p>)}
          </div>)}
        {result.pending.length > 0 && (
          <div className={cardCls}><h3 className="font-serif-dossier font-bold">⏳ To screen</h3>
            {result.pending.map((s, i) => <p key={i} className="mt-1.5 text-sm"><b>{s.name}</b> — {s.reason}</p>)}
          </div>)}
        {result.duplicates.length > 0 && (
          <div className={cardCls}><h3 className="font-serif-dossier font-bold">⏭ Skipped duplicates (not added again)</h3>
            {result.duplicates.map((s, i) => <p key={i} className="mt-1.5 text-sm"><b>{s.name}</b> — {s.detail}</p>)}
          </div>)}
      </section>
    );
  }
  return (
    <form className={cardCls} onSubmit={(e: FormEvent) => {
      e.preventDefault();
      if (!jobId) { setErr("Pick a role first — create one if none exists"); return; }
      if (items.length === 0) { setErr("Choose at least one resume file"); return; }
      setErr(""); run.mutate();
    }}>
      <h2 className="font-serif-dossier text-2xl font-bold">Bulk resume upload</h2>
      <p className="mt-1 text-sm text-[var(--dim)]">Pick the role once, then upload up to <b>20 resumes</b>. Each is screened on <b>experience + skills only</b>. Duplicates (same email, or same name + phone) are skipped and listed, never added twice. Shortlisted candidates also get the auto email from the Gmail saved in Settings.</p>
      <label className={labelCls} htmlFor="bulk-role">Role for the whole batch *</label>
      <select id="bulk-role" className={inputCls} value={jobId ?? ""} onChange={(e) => setJobId(Number(e.target.value) || null)}>
        <option value="">{jobs.length === 0 ? "No roles created yet" : "Select a role…"}</option>{jobs.map((j) => <option key={j.id} value={j.id}>{j.title}</option>)}
      </select>
      {jobs.length === 0 && (
        <div className="mt-2 rounded-xl bg-[var(--surface2)] p-3 text-sm">
          <p className="font-semibold">You can't choose a role yet — no roles exist.</p>
          <p className="mt-1">Bulk screening checks every resume against a role's Required Experience + Skills, so create the role first.</p>
          <button type="button" className={`${primaryBtn} mt-2`} onClick={onCreateRole}>+ Create a role now</button>
        </div>
      )}
      <label className={labelCls} htmlFor="bulk-files">Resume files (PDF, TXT, MD, DOCX — up to 20)</label>
      <input id="bulk-files" type="file" multiple accept=".pdf,.doc,.docx,.txt,.md" className={inputCls}
        onChange={(e) => { if (e.target.files?.length) void onFiles(e.target.files); }} />
      {reading && <p className="mt-2 text-sm text-[var(--dim)]">Reading files…</p>}
      {items.length > 0 && (
        <div className="mt-3 space-y-1.5">
          <p className="text-sm font-semibold">{items.length} resume{items.length === 1 ? "" : "s"} ready — check the name/email found in each, fix any that look wrong:</p>
          {items.map((it, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2 rounded-xl bg-[var(--surface2)] p-2 text-sm">
              <span className="font-medium">📄 {it.resumeFilename}</span>
              <input aria-label={`Name for ${it.resumeFilename}`} className="min-w-28 flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1" value={it.name}
                onChange={(e) => setItems(items.map((x, xi) => xi === i ? { ...x, name: e.target.value } : x))} placeholder="Candidate name" />
              <input aria-label={`Email for ${it.resumeFilename}`} className="min-w-36 flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1" value={it.email}
                onChange={(e) => setItems(items.map((x, xi) => xi === i ? { ...x, email: e.target.value } : x))} placeholder="Email (for duplicates + auto email)" />
              {!it.resumeText && <span className="text-xs font-semibold text-amber-700 dark:text-amber-300">No text read — will land in To Screen</span>}
            </div>
          ))}
        </div>
      )}
      {err && <p className="mt-2 text-sm font-medium text-red-700">{err}</p>}
      <button type="submit" className={`${primaryBtn} mt-4`} disabled={run.isPending || reading || items.length === 0}>
        {run.isPending ? "Uploading + screening…" : `Upload & screen ${items.length || ""} resume${items.length === 1 ? "" : "s"}`}
      </button>
    </form>
  );
}

// ---------- Settings page ----------
// One clean page of cards, saved by the single "Save Settings" button at
// the bottom — except Language, which applies and saves the moment it is
// picked (its own setLanguage action, so it can never reset other fields):
//   • Profile card (top) — your name, company name, signed-in email, Log out.
//   • Language card — English + 12 Indian languages for the app's own
//        menus, buttons and headings. Candidate data is never translated.
//   • 1. Office Gmail — the Gmail candidate emails are sent FROM, connected
//        status, auto-send toggle, templates, test email, email log + Resend.
//        Sending goes through the Gmail account connected to Muse, so the
//        address saved here must be that account. "Connected" below means
//        an email has actually been sent from it (see the log).
//   • 2. AI Screening — the rule is Experience + Skill ONLY (never
//        location), minimum shortlist score, auto-reject and duplicate
//        check toggles. These are enforced by the server when screening.
//   • 3. Candidate Apply — applications open/closed, resume required,
//        video required or optional. Enforced by the server on Apply.

// Toggle switch used on the right side of a settings row.
// `min-h-0` matters: theme.css gives every button a 2.25rem minimum height,
// which is TALLER than this switch's h-7 track — it stretched the track and
// pushed the knob off-centre (knob pinned to the top). min-h-0 (a utility,
// so it beats the base rule) lets the track stay exactly h-7, and the knob
// (h-6 at top-0.5) is then centred with 2px above and below.
function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)}
      className={`relative h-7 min-h-0 w-12 shrink-0 rounded-full transition-colors ${checked ? "bg-[var(--accent)]" : "bg-[var(--border)]"}`}>
      <span className={`absolute top-0.5 h-6 w-6 rounded-full bg-white shadow transition-all ${checked ? "left-[22px]" : "left-0.5"}`} />
    </button>
  );
}

// Card header: small purple icon on the left, title next to it.
function SettingsCardHead({ icon, title, sub }: { icon: string; title: string; sub?: string }) {
  return (
    <div className="flex items-center gap-3">
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--surface2)] text-[var(--accent)]"><MenuIcon name={icon} size={20} /></span>
      <div className="min-w-0">
        <h3 className="font-serif-dossier text-lg font-bold leading-tight">{title}</h3>
        {sub && <p className="text-xs text-[var(--dim)]">{sub}</p>}
      </div>
    </div>
  );
}

// One row inside a settings card: label + hint on the left, control (toggle) on the right.
function SettingRow({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 border-t border-[var(--border)] py-3 first:border-t-0">
      <div className="min-w-0">
        <p className="text-sm font-semibold">{label}</p>
        {hint && <p className="mt-0.5 text-xs text-[var(--dim)]">{hint}</p>}
      </div>
      {children}
    </div>
  );
}

function SettingsPage({ user, onLogout, onOpenCandidate }: { user: string; onLogout: () => void; onOpenCandidate: (id: number) => void }) {
  const qc = useQueryClient();
  const lang = useLang();
  const t = (k: TKey, v?: Record<string, string | number>) => tr(lang, k, v);
  const emailQ = useQuery({ queryKey: ["email-settings"], queryFn: () => api.getEmailSettings({}) });
  const appQ = useQuery({ queryKey: ["app-settings"], queryFn: () => api.getAppSettings({}) });
  // Gmail card fields
  const [email, setEmail] = useState(""); const [senderName, setSenderName] = useState("");
  const [company, setCompany] = useState(""); const [auto, setAuto] = useState(true);
  const [subject, setSubject] = useState(""); const [body, setBody] = useState("");
  // Profile + screening + apply fields
  const [profileName, setProfileName] = useState(""); const [minScore, setMinScore] = useState("70");
  const [autoReject, setAutoReject] = useState(true); const [dupCheck, setDupCheck] = useState(true);
  const [appsOpen, setAppsOpen] = useState(true); const [resumeReq, setResumeReq] = useState(true);
  const [videoMode, setVideoMode] = useState("optional");
  // Language is NOT part of the big Save below — it has its own action and
  // applies the moment a language is picked in the Language card.
  const [langSel, setLangSel] = useState<string>("en");
  const [msg, setMsg] = useState(""); const [err, setErr] = useState("");
  // Fill each form once its settings load (and don't overwrite typing afterwards).
  const [filledEmail, setFilledEmail] = useState(false);
  useEffect(() => {
    if (emailQ.data && !filledEmail) {
      setEmail(emailQ.data.senderEmail); setSenderName(emailQ.data.senderName); setCompany(emailQ.data.companyName);
      setAuto(emailQ.data.autoSendEnabled); setSubject(emailQ.data.subjectTemplate); setBody(emailQ.data.bodyTemplate);
      setFilledEmail(true);
    }
  }, [emailQ.data, filledEmail]);
  const [filledApp, setFilledApp] = useState(false);
  useEffect(() => {
    if (appQ.data && !filledApp) {
      setProfileName(appQ.data.profileName); setMinScore(String(appQ.data.minShortlistScore));
      setAutoReject(appQ.data.autoRejectEnabled); setDupCheck(appQ.data.duplicateCheckEnabled);
      setAppsOpen(appQ.data.applicationsOpen); setResumeReq(appQ.data.resumeRequired); setVideoMode(appQ.data.videoMode);
      setLangSel(appQ.data.language || "en");
      setFilledApp(true);
    }
  }, [appQ.data, filledApp]);
  // One Save button saves every card (Gmail settings + app settings).
  const save = useMutation({
    mutationFn: async () => {
      await api.saveEmailSettings({ senderEmail: email.trim(), senderName, companyName: company, autoSendEnabled: auto, subjectTemplate: subject, bodyTemplate: body });
      return await api.saveAppSettings({
        profileName, minShortlistScore: Number(minScore),
        autoRejectEnabled: autoReject, duplicateCheckEnabled: dupCheck,
        applicationsOpen: appsOpen, resumeRequired: resumeReq, videoMode: videoMode as "optional",
      });
    },
    onSuccess: () => { qc.invalidateQueries(); setMsg(t("settingsSaved")); setTimeout(() => setMsg(""), 3000); },
    onError: (e) => setErr(e instanceof Error ? e.message : "Could not save settings"),
  });
  // Picking a language saves it right away; invalidating refreshes the
  // app-settings query, so the whole app (this page included) re-renders
  // in the new language without waiting for the Save button.
  const setLanguage = useMutation({
    mutationFn: async (code: string) => await api.setLanguage({ language: code as "en" }),
    onSuccess: () => qc.invalidateQueries(),
    onError: (e) => setErr(e instanceof Error ? e.message : "Could not save the language"),
  });
  const test = useMutation({
    mutationFn: async () => await api.sendTestEmail({}),
    onSuccess: () => { qc.invalidateQueries(); setMsg("Test email queued — watch the email log below; it will show Sent when it goes out from your office Gmail."); setTimeout(() => setMsg(""), 5000); },
    onError: (e) => setErr(e instanceof Error ? e.message : "Could not send a test email"),
  });
  const resend = useMutation({
    mutationFn: async (candidateId: number) => await api.resendShortlistEmail({ candidateId }),
    onSuccess: (r) => { qc.invalidateQueries(); setMsg(r.queued ? "Email queued — it will be sent from your office Gmail" : "That email was already sent, or the candidate is not shortlisted / has no email"); setTimeout(() => setMsg(""), 4000); },
    onError: (e) => setErr(e instanceof Error ? e.message : "Could not resend"),
  });
  if (emailQ.isPending || appQ.isPending) return <p className={cardCls}>Loading settings…</p>;
  const logs = emailQ.data?.logs ?? [];
  const connected = !!emailQ.data?.gmailConnected;
  const gmailStatus = !email.trim() ? "Not set up" : connected ? "Connected" : "Not connected yet";
  return (
    <form className="space-y-4" onSubmit={(e: FormEvent) => {
      e.preventDefault();
      if (email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) { setErr("Enter a valid Gmail address, or leave it blank"); return; }
      const n = Number(minScore);
      if (!Number.isFinite(n) || n < 0 || n > 100) { setErr("Minimum shortlist score must be a number between 0 and 100"); return; }
      setErr(""); save.mutate();
    }}>
      {/* ===== Profile card (top) — name, company, signed-in email, Log out ===== */}
      <div className={cardCls}>
        <div className="flex items-center gap-3">
          <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] font-bold text-white">{initials(profileName || user.split("@")[0] || user)}</span>
          <div className="min-w-0">
            <h2 className="font-serif-dossier text-2xl font-bold leading-tight">{t("settings")}</h2>
            <p className="truncate text-sm text-[var(--dim)]">{t("signedInAs", { user })}</p>
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div><label className={labelCls} htmlFor="set-name">{t("yourName")}</label>
            <input id="set-name" className={inputCls} {...FIELDS.saveAppSettings.profileName} value={profileName} onChange={(e) => setProfileName(e.target.value)} placeholder="e.g. Rahul Sharma" /></div>
          <div><label className={labelCls} htmlFor="set-company">{t("companyName")}</label>
            <input id="set-company" className={inputCls} {...FIELDS.saveEmailSettings.companyName} value={company} onChange={(e) => setCompany(e.target.value)} placeholder="e.g. Acme Ltd" /></div>
        </div>
        <button type="button" onClick={onLogout} aria-label={t("logOut")} className="mt-4 rounded-full bg-red-800 px-5 py-2 font-semibold text-white">{t("logOut")}</button>
        <p className="mt-2 text-xs text-[var(--dim)]">{t("logoutHint")}</p>
      </div>

      {/* ===== Language card — applies + saves the moment a language is picked ===== */}
      <div className={cardCls}>
        <SettingsCardHead icon="globe" title={t("language")} sub={t("appLanguage")} />
        <label className={labelCls} htmlFor="set-language">{t("appLanguage")}</label>
        <select id="set-language" className={inputCls} value={langSel} disabled={setLanguage.isPending}
          onChange={(e) => { setLangSel(e.target.value); setLanguage.mutate(e.target.value); }}>
          {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.code === "en" ? l.native : `${l.native} — ${l.name}`}</option>)}
        </select>
        <p className="mt-2 text-sm text-[var(--dim)]">{t("languageHint")}</p>
      </div>

      {/* ===== Card 1: Office Gmail ===== */}
      <div className={cardCls}>
        <div className="flex items-start justify-between gap-3">
          <SettingsCardHead icon="mail" title={t("officeGmail")} sub="Emails to shortlisted candidates are sent from this Gmail" />
          <span className={`shrink-0 rounded-full px-3 py-1 text-xs font-bold ${!email.trim() ? "bg-[var(--surface2)] text-[var(--dim)]" : connected ? "bg-[var(--accent)] text-white" : "bg-amber-500 text-white"}`}>{gmailStatus}</span>
        </div>
        <p className="mt-3 text-sm text-[var(--dim)]">When a candidate is <b>shortlisted</b> — by AI screening or when you shortlist them — the app automatically emails them from this Gmail. No email is ever sent to rejected candidates.</p>
        <div className="mt-3 rounded-xl bg-[var(--surface2)] p-3 text-sm">
          <p>Sending goes through the Gmail account connected to Muse, so this address must be that connected account. <b>“Connected”</b> above means an email has actually been sent from it — use <b>Send test email</b> to check. If it isn't connected yet, emails wait as <b>Queued</b> or show <b>Failed</b> in the log below; tell Muse <b>“connect Gmail”</b>, sign in with this office Gmail, then resend.</p>
        </div>
        <label className={labelCls} htmlFor="es-email">Office Gmail address (emails are sent from this)</label>
        <input id="es-email" type="email" className={inputCls} {...FIELDS.saveEmailSettings.senderEmail} value={email} onChange={(e) => setEmail(e.target.value)} placeholder="hr@yourcompany.com" autoComplete="email" />
        <label className={labelCls} htmlFor="es-name">Sender name</label>
        <input id="es-name" className={inputCls} {...FIELDS.saveEmailSettings.senderName} value={senderName} onChange={(e) => setSenderName(e.target.value)} placeholder="e.g. Priya from HR" />
        <div className="mt-2">
          <SettingRow label="Auto-send email to shortlisted candidates" hint="When off, no automatic emails go out. You can still resend one-by-one from the log below.">
            <Toggle checked={auto} onChange={setAuto} label="Auto-send email when a candidate is shortlisted" />
          </SettingRow>
        </div>
        <label className={labelCls} htmlFor="es-subject">Email subject — use {"{name}"}, {"{role}"}, {"{company}"}</label>
        <input id="es-subject" className={inputCls} {...FIELDS.saveEmailSettings.subjectTemplate} value={subject} onChange={(e) => setSubject(e.target.value)} />
        <label className={labelCls} htmlFor="es-body">Email body — use {"{name}"}, {"{role}"}, {"{senderName}"}, {"{company}"}</label>
        <textarea id="es-body" className={inputCls} {...FIELDS.saveEmailSettings.bodyTemplate} rows={7} value={body} onChange={(e) => setBody(e.target.value)} />
        <button type="button" className="mt-4 rounded-full bg-[var(--surface2)] px-5 py-2 font-semibold" disabled={test.isPending}
          onClick={() => { setErr(""); test.mutate(); }}>{test.isPending ? "Queuing test email…" : "Send test email"}</button>
        <p className="mt-1 text-xs text-[var(--dim)]">Sends one test email to your office Gmail itself, so you can see it arrives and check the connection.</p>

        <h4 className="font-serif-dossier mt-5 border-t border-[var(--border)] pt-4 text-base font-bold">Email log</h4>
        {logs.length === 0 && <p className="mt-1 text-sm text-[var(--dim)]">No emails yet. When a candidate is shortlisted and an office Gmail is saved above, their email appears here as Queued, then Sent or Failed.</p>}
        {logs.map((l) => (
          <div key={l.id} className="mt-3 rounded-xl bg-[var(--surface2)] p-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              {l.candidateId > 0
                ? <button type="button" className="font-bold text-[var(--accent)] underline" onClick={() => onOpenCandidate(l.candidateId)}>{l.candidateName}</button>
                : <span className="font-bold">{l.candidateName}</span>}
              <span className="text-[var(--dim)]">{l.candidateEmail}{l.role ? ` · ${l.role}` : ""}</span>
              <Badge text={l.status === "Queued" ? "Pending" : l.status} />
              <span className="text-xs text-[var(--dim)]">{fmtDate(l.createdAt)}</span>
            </div>
            <p className="mt-1"><b>Subject:</b> {l.subject}</p>
            {l.status === "Failed" && l.error && <p className="mt-1 text-red-800 dark:text-red-300"><b>Why it failed:</b> {l.error}</p>}
            {l.status !== "Sent" && l.candidateId > 0 && (
              <button type="button" className={`${pillBtn} mt-2 bg-[var(--accent)] text-white`} disabled={resend.isPending}
                onClick={() => resend.mutate(l.candidateId)}>↻ Resend email</button>
            )}
          </div>
        ))}
      </div>

      {/* ===== Card 2: AI Screening ===== */}
      <div className={cardCls}>
        <SettingsCardHead icon="ai" title={t("aiScreening")} sub="How resumes are screened before they reach you" />
        <div className="mt-3 rounded-xl bg-[var(--surface2)] p-3 text-sm">
          <p><b>Screening rule:</b> AI checks <b>Experience + Skill only</b> — the role's required experience and required skills. Location, education and everything else are <b>never</b> used.</p>
        </div>
        <label className={labelCls} htmlFor="set-minscore">Minimum shortlist score (%)</label>
        <input id="set-minscore" type="number" className={inputCls} {...FIELDS.saveAppSettings.minShortlistScore} value={minScore} onChange={(e) => setMinScore(e.target.value)} />
        <p className="mt-1 text-xs text-[var(--dim)]">A candidate must match on experience AND skills <b>and</b> score at least this much to be shortlisted. Default 70.</p>
        <div className="mt-2">
          <SettingRow label="Auto-reject unsuitable candidates" hint="On: unsuitable candidates go straight to Rejected by AI. Off: they wait in To Screen as “Needs Review” for you to decide — nothing is auto-rejected.">
            <Toggle checked={autoReject} onChange={setAutoReject} label="Auto-reject unsuitable candidates" />
          </SettingRow>
          <SettingRow label="Duplicate candidate check" hint="On: Bulk Upload skips a resume whose email (or name + phone) is already saved, and lists it as a duplicate.">
            <Toggle checked={dupCheck} onChange={setDupCheck} label="Duplicate candidate check" />
          </SettingRow>
        </div>
      </div>

      {/* ===== Card 3: Candidate Apply ===== */}
      <div className={cardCls}>
        <SettingsCardHead icon="apply" title={t("candidateApply")} sub="Rules for the Apply for a Role page candidates use" />
        <div className="mt-2">
          <SettingRow label="Applications open" hint="Off: the Apply page shows a clear “Applications are closed” message and no application can be submitted. Track keeps working.">
            <Toggle checked={appsOpen} onChange={setAppsOpen} label="Applications open" />
          </SettingRow>
          <SettingRow label="Resume required" hint="On: a candidate must upload a resume file or paste resume text to apply — screening reads experience and skills from it.">
            <Toggle checked={resumeReq} onChange={setResumeReq} label="Resume required" />
          </SettingRow>
          <SettingRow label="Video response" hint="Required: the candidate must attach a video to apply. Optional: they can skip it.">
            <div className="flex shrink-0 gap-1.5" role="group" aria-label="Video response">
              {(["optional", "required"] as const).map((m) => (
                <button key={m} type="button" aria-pressed={videoMode === m} onClick={() => setVideoMode(m)}
                  className={`${pillBtn} ${videoMode === m ? "bg-[var(--accent)] text-white" : "bg-[var(--surface2)]"}`}>{m === "optional" ? "Optional" : "Required"}</button>
              ))}
            </div>
          </SettingRow>
        </div>
      </div>

      {msg && <p className="rounded-lg bg-[var(--surface2)] p-3 text-sm font-medium">{msg}</p>}
      {err && <p className="text-sm font-medium text-red-700">{err}</p>}
      <button type="submit" className={`${primaryBtn} w-full py-3`} disabled={save.isPending}>{save.isPending ? t("savingSettings") : t("saveSettings")}</button>
    </form>
  );
}

// ---------- Candidate detail page ----------
function CandidateDetail({ id, onBack }: { id: number; onBack: () => void }) {
  const qc = useQueryClient();
  const detail = useQuery({ queryKey: ["candidate", id], queryFn: () => api.getCandidate({ id }) });
  const resume = useQuery({ queryKey: ["resume", id], queryFn: () => api.getResumeUrl({ id }) });
  const video = useQuery({ queryKey: ["video", id], queryFn: () => api.getVideoUrl({ id }) });
  const [interviewer, setInterviewer] = useState(""); const [round, setRound] = useState("Phone");
  const [rec, setRec] = useState("Hire"); const [feedback, setFeedback] = useState(""); const [shareMsg, setShareMsg] = useState("");
  const [scores, setScores] = useState({ technical: 0, communication: 0, problemSolving: 0, cultureFit: 0 });
  const refresh = () => { qc.invalidateQueries(); };
  type StageName = "Applied" | "Screening" | "Phone" | "Technical" | "Panel" | "Offer" | "Hired" | "Rejected";
  const move = useMutation({ mutationFn: async (stage: string) => await api.moveStage({ id, stage: stage as StageName }), onSuccess: refresh });
  const meta = useMutation({ mutationFn: async (p: { candidateStatus?: string; recruiterStatus?: string }) => await api.updateCandidateMeta({ id, candidateStatus: p.candidateStatus as "New" | undefined, recruiterStatus: p.recruiterStatus as "" | undefined }), onSuccess: refresh });
  const rescreen = useMutation({ mutationFn: async () => await api.rescreenCandidate({ id }), onSuccess: refresh });
  const resendEmail = useMutation({ mutationFn: async () => await api.resendShortlistEmail({ candidateId: id }), onSuccess: refresh });
  const override = useMutation({ mutationFn: async (pass: boolean) => await api.overrideScreening({ id, pass }), onSuccess: refresh });
  const del = useMutation({ mutationFn: async () => await api.deleteCandidate({ id }), onSuccess: () => { refresh(); onBack(); } });
  const addCard = useMutation({ mutationFn: async () => await api.addScorecard({ candidateId: id, interviewer, round, ...scores, recommendation: rec as "Hire", feedback }), onSuccess: () => { refresh(); setFeedback(""); } });
  if (detail.isPending) return <p className="p-4">Loading…</p>;
  if (detail.error || !detail.data) return <p className="p-4 text-red-700">Could not load this candidate.</p>;
  const c = detail.data.candidate;
  const isPdf = resume.data?.mimeType === "application/pdf" && resume.data.url;
  return (
    <div className="space-y-4">
      <button type="button" onClick={onBack} className="font-semibold text-[var(--accent)]">← Back to candidates</button>
      <section className={cardCls}>
        <div className="flex items-start gap-3">
          <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] font-bold text-white">{initials(c.name)}</span>
          <div className="min-w-0 flex-1">
            <h2 className="font-serif-dossier text-2xl font-bold">{c.name}</h2>
            <p className="text-sm text-[var(--dim)]">{c.role || "No role"} {c.email ? `· ${c.email}` : ""} {c.phone ? `· ${c.phone}` : ""}</p>
            <p className="text-xs text-[var(--dim)]">Applied {fmtDate(c.createdAt)}{c.respondedAt ? ` · Responded ${fmtDate(c.respondedAt)}` : ""}</p>
            <div className="mt-2 flex flex-wrap gap-2"><Badge text={c.screeningStatus} /><Badge text={c.stage} /><Badge text={c.candidateStatus} />{c.recruiterStatus && <Badge text={c.recruiterStatus} />}<span className="text-sm font-semibold">Interview avg: {stars(c.avgScore)}</span></div>
          </div>
          <button type="button" className="shrink-0 rounded-full bg-[var(--accent)] px-4 py-2 text-sm font-bold text-white" onClick={() => void shareCandidate(id, setShareMsg)}>↗ Share</button>
        </div>
        {shareMsg && <p className="mt-2 rounded-lg bg-[var(--surface2)] p-2 text-sm font-medium">{shareMsg}</p>}
        {/* Auto shortlist email status (Email Settings) */}
        {c.shortlistEmailStatus && (
          <p className="mt-2 flex flex-wrap items-center gap-2 rounded-lg bg-[var(--surface2)] p-2 text-sm font-medium">
            <span>✉ Shortlist email: {c.shortlistEmailStatus === "Sent" ? "Sent from office Gmail" : c.shortlistEmailStatus === "Queued" ? "Queued — being sent from office Gmail" : "Failed — open Settings to see why"}</span>
            {c.shortlistEmailStatus === "Failed" && <button type="button" className="font-bold text-[var(--accent)] underline" disabled={resendEmail.isPending} onClick={() => resendEmail.mutate()}>Resend</button>}
          </p>
        )}
        <div className="grid gap-3 sm:grid-cols-3">
          <div><label className={labelCls} htmlFor="stage-select">Interview stage</label>
            <select id="stage-select" className={inputCls} value={c.stage} onChange={(e) => move.mutate(e.target.value)}>{STAGES.map((s) => <option key={s}>{s}</option>)}</select></div>
          <div><label className={labelCls} htmlFor="detail-cand-status">Candidate status</label>
            <select id="detail-cand-status" className={inputCls} value={c.candidateStatus} onChange={(e) => meta.mutate({ candidateStatus: e.target.value })}>{CAND_STATUSES.map((s) => <option key={s}>{s}</option>)}</select></div>
          <div><label className={labelCls} htmlFor="detail-rec-status">Recruiter status</label>
            <select id="detail-rec-status" className={inputCls} value={c.recruiterStatus} onChange={(e) => meta.mutate({ recruiterStatus: e.target.value })}><option value="">— None —</option>{REC_STATUSES.map((s) => <option key={s}>{s}</option>)}</select></div>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className={`${pillBtn} bg-fuchsia-700 text-white`} onClick={() => meta.mutate({ recruiterStatus: "KIVed" })}>👁 KIV — Keep In View</button>
          <button type="button" className={`${pillBtn} bg-[var(--accent)] text-white`} onClick={() => meta.mutate({ recruiterStatus: "Shortlisted" })}>Shortlist</button>
          <button type="button" className={`${pillBtn} bg-red-800 text-white`} onClick={() => meta.mutate({ recruiterStatus: "Rejected" })}>Reject</button>
        </div>
      </section>

      <section className={cardCls}>
        <h3 className="font-serif-dossier text-lg font-bold">🎥 Video response</h3>
        {video.data?.url ? (
          <div className="mt-2"><video controls playsInline className="w-full rounded-xl bg-black" src={video.data.url} aria-label={`Video response of ${c.name}`} /><p className="mt-1 text-xs text-[var(--dim)]">{video.data.filename}</p></div>
        ) : <p className="mt-1 text-sm text-[var(--dim)]">No video response yet. Add one from the Add Candidate page (video file field in the form).</p>}
      </section>

      <section className={cardCls}>
        <h3 className="font-serif-dossier text-lg font-bold">AI screening — Experience + Skills only</h3>
        {c.screeningStatus === "No Resume" || c.screeningStatus === "Pending" ? (
          <p className="mt-2 text-sm">{c.screeningReason || "Not screened yet — add resume text and re-screen."}</p>
        ) : (
          <div className="mt-2 space-y-2 text-sm">
            <div className="flex items-center gap-3"><b>Suitability:</b><div className="h-2.5 flex-1 rounded-full bg-[var(--surface2)]"><div className="h-2.5 rounded-full bg-[var(--accent)]" style={{ width: `${c.screeningScore}%` }} /></div><b>{c.screeningScore}/100</b></div>
            <p><b>Experience:</b> {c.screeningExperienceVerdict || "—"}{c.screeningExperienceFound ? ` — ${c.screeningExperienceFound}` : ""}</p>
            <p><b>Skills:</b> {c.screeningSkillVerdict || "—"}</p>
            {c.screeningMatched && <p><b>Skills found:</b> {c.screeningMatched}</p>}
            {c.screeningMissing && <p><b>Skills missing:</b> {c.screeningMissing}</p>}
            {c.screeningSummary && <p>{c.screeningSummary}</p>}
            {c.screeningReason && <p className="rounded-xl bg-[var(--surface2)] p-3"><b>Reason:</b> {c.screeningReason}</p>}
          </div>
        )}
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className="rounded-full bg-[var(--surface2)] px-4 py-2 font-semibold" onClick={() => rescreen.mutate()} disabled={rescreen.isPending}>{rescreen.isPending ? "Screening…" : "Re-screen resume"}</button>
          {(c.screeningStatus === "Not Suitable" || c.screeningStatus === "Needs Review") && <button type="button" className="rounded-full bg-[var(--accent)] px-4 py-2 font-semibold text-white" onClick={() => override.mutate(true)}>Override — add to shortlist</button>}
          {c.screeningStatus === "Needs Review" && <button type="button" className="rounded-full bg-red-800 px-4 py-2 font-semibold text-white" onClick={() => override.mutate(false)}>Reject manually</button>}
          {(c.screeningStatus === "Suitable" || c.screeningStatus === "Manual Pass") && <button type="button" className="rounded-full bg-red-800 px-4 py-2 font-semibold text-white" onClick={() => override.mutate(false)}>Reject manually</button>}
        </div>
        {resume.data?.url && (isPdf
          ? <div className="mt-4"><PdfViewer src={resume.data.url} ariaLabel={`Resume of ${c.name}`} /></div>
          : <a className="mt-3 inline-block font-semibold text-[var(--accent)] underline" href={resume.data.url} target="_blank" rel="noreferrer">View resume file ({resume.data.filename})</a>)}
        {c.resumeText && <details className="mt-3"><summary className="cursor-pointer font-semibold">Resume text the AI read</summary><pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap rounded-xl bg-[var(--surface2)] p-3 text-xs">{c.resumeText}</pre></details>}
      </section>

      <section className={cardCls}>
        <h3 className="font-serif-dossier text-lg font-bold">Interview scores</h3>
        {detail.data.scorecards.length === 0 && <p className="mt-1 text-sm text-[var(--dim)]">No scorecards yet — adding one marks this candidate as Evaluated / Rated.</p>}
        {detail.data.scorecards.map((s) => (
          <div key={s.id} className="mt-3 rounded-xl bg-[var(--surface2)] p-3 text-sm">
            <p className="font-bold">{s.round} · {s.overall.toFixed(1)} / 5 · {s.recommendation}</p>
            <p className="text-[var(--dim)]">{s.interviewer || "Interviewer not named"} · Tech {s.technical} · Comms {s.communication} · Problem-solving {s.problemSolving} · Culture {s.cultureFit}</p>
            {s.feedback && <p className="mt-1">{s.feedback}</p>}
          </div>
        ))}
        <div className="mt-4 space-y-3 border-t border-[var(--border)] pt-3">
          <div className="grid grid-cols-2 gap-3">
            <div><label className={labelCls} htmlFor="sc-interviewer">Interviewer</label><input id="sc-interviewer" className={inputCls} {...FIELDS.addScorecard.interviewer} value={interviewer} onChange={(e) => setInterviewer(e.target.value)} /></div>
            <div><label className={labelCls} htmlFor="sc-round">Round</label><select id="sc-round" className={inputCls} value={round} onChange={(e) => setRound(e.target.value)}>{STAGES.slice(1, 6).map((s) => <option key={s}>{s}</option>)}</select></div>
          </div>
          <ScorePicker label="Technical" value={scores.technical} onChange={(n) => setScores({ ...scores, technical: n })} />
          <ScorePicker label="Communication" value={scores.communication} onChange={(n) => setScores({ ...scores, communication: n })} />
          <ScorePicker label="Problem solving" value={scores.problemSolving} onChange={(n) => setScores({ ...scores, problemSolving: n })} />
          <ScorePicker label="Culture fit" value={scores.cultureFit} onChange={(n) => setScores({ ...scores, cultureFit: n })} />
          <label className={labelCls} htmlFor="sc-rec">Recommendation</label>
          <select id="sc-rec" className={inputCls} value={rec} onChange={(e) => setRec(e.target.value)}>{RECS.map((r) => <option key={r}>{r}</option>)}</select>
          <label className={labelCls} htmlFor="sc-feedback">Feedback</label>
          <textarea id="sc-feedback" className={inputCls} {...FIELDS.addScorecard.feedback} rows={3} value={feedback} onChange={(e) => setFeedback(e.target.value)} />
          <button type="button" className={primaryBtn} onClick={() => addCard.mutate()} disabled={addCard.isPending}>Add scorecard</button>
        </div>
      </section>
      <button type="button" className="font-semibold text-red-800 underline" onClick={() => del.mutate()}>Delete this candidate</button>
    </div>
  );
}

// ---------- Filters (used on the Filters page only — not on the Candidates page) ----------
type Filters = { type: string; candStatus: string; recStatus: string; from: string; to: string };
const EMPTY_FILTERS: Filters = { type: "All", candStatus: "", recStatus: "", from: "", to: "" };
const filtersActive = (f: Filters) => f.type !== "All" || !!f.candStatus || !!f.recStatus || !!f.from || !!f.to;

function FiltersForm({ f, setF }: { f: Filters; setF: (f: Filters) => void }) {
  return (
    <div>
      <p className="text-sm font-semibold">Candidate Type</p>
      <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Candidate type">
        {TYPE_FILTERS.map((t) => <button key={t} type="button" onClick={() => setF({ ...f, type: t })} className={`${pillBtn} ${f.type === t ? "bg-[var(--accent)] text-white" : "bg-[var(--surface2)]"}`}>{t === "Total" ? "Total Candidates" : t}</button>)}
      </div>
      <div className="mt-1 grid grid-cols-2 gap-3">
        <div><label className={labelCls} htmlFor="flt-cand">Candidate Status</label>
          <select id="flt-cand" className={inputCls} value={f.candStatus} onChange={(e) => setF({ ...f, candStatus: e.target.value })}><option value="">All</option>{CAND_STATUSES.map((s) => <option key={s}>{s}</option>)}</select></div>
        <div><label className={labelCls} htmlFor="flt-rec">Recruiter Status</label>
          <select id="flt-rec" className={inputCls} value={f.recStatus} onChange={(e) => setF({ ...f, recStatus: e.target.value })}><option value="">All</option>{REC_STATUSES.map((s) => <option key={s}>{s}</option>)}</select></div>
        <div><label className={labelCls} htmlFor="flt-from">Time of Application — from</label><input id="flt-from" type="date" className={inputCls} value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></div>
        <div><label className={labelCls} htmlFor="flt-to">Time of Application — to</label><input id="flt-to" type="date" className={inputCls} value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></div>
      </div>
    </div>
  );
}

// ---------- Pages ----------
type View = "dashboard" | "candidates" | "filters" | "roles" | "rejected" | "shortlist" | "queue" | "videos" | "add-candidate" | "role-form" | "detail" | "apply" | "track" | "bulk" | "settings";
// Page titles are translation keys, so the top bar follows the saved language.
const PAGE_TITLE_KEYS: Record<View, TKey> = {
  dashboard: "dashboard", candidates: "candidates", filters: "filters", roles: "roles",
  rejected: "rejectedByAI", shortlist: "shortlist", queue: "toScreen", videos: "videoResponses",
  "add-candidate": "addCandidate", "role-form": "role", detail: "candidate",
  apply: "applyForRole", track: "trackTitle",
  bulk: "bulkTitle", settings: "settings",
};

// ---------- AI Chat panel (slides in from the RIGHT side) ----------
// Rahul types a question; the askAiChat server action answers from the
// app's own data (roles, candidates, screening results, counts).
// Read-only — the chat never changes anything; it only answers and
// explains. The panel stays mounted while closed (returns null) so the
// conversation is still there when Rahul reopens it.
type ChatMsg = { role: "user" | "assistant"; text: string };
const CHAT_SUGGESTIONS = [
  "How many candidates are shortlisted?",
  "Who is waiting to be screened?",
  "Why was a candidate rejected by AI?",
  "Summarize my hiring pipeline",
];
function AiChatPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [draft, setDraft] = useState("");
  const [err, setErr] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);
  const ask = useMutation({
    mutationFn: async (p: { question: string; history: ChatMsg[] }) => await api.askAiChat(p),
    onSuccess: (d) => setMessages((m) => [...m, { role: "assistant", text: d.reply }]),
    onError: (e) => setErr(e instanceof Error ? e.message : "The AI chat could not answer — try again."),
  });
  // Keep the newest message in view as the chat grows.
  useEffect(() => { const el = scrollRef.current; if (el) el.scrollTop = el.scrollHeight; }, [messages, ask.isPending, open]);
  if (!open) return null;
  const send = (text: string) => {
    const q = text.trim();
    if (!q || ask.isPending) return;
    setErr("");
    const history = messages.slice(-12); // recent turns only, for context
    setMessages((m) => [...m, { role: "user", text: q }]);
    setDraft("");
    ask.mutate({ question: q, history });
  };
  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-label="AI chat">
      <button type="button" aria-label="Close AI chat" className="absolute inset-0 h-full w-full bg-[var(--navy)]/60" onClick={onClose} />
      <aside className="absolute right-0 top-0 flex h-full w-[24rem] max-w-[92vw] flex-col rounded-l-[28px] border-l border-[var(--border)] bg-[var(--surface)] shadow-2xl">
        <div className="flex items-center gap-3 border-b border-[var(--border)] px-5 pb-3 pt-6">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-white"><MenuIcon name="ai" size={22} /></span>
          <div className="min-w-0 flex-1">
            <p className="text-lg font-bold leading-tight">AI Chat</p>
            <p className="text-xs text-[var(--dim)]">Ask about your candidates, roles and shortlist</p>
          </div>
          <button type="button" aria-label="Close AI chat" onClick={onClose} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[var(--dim)] hover:bg-[var(--surface2)]"><MenuIcon name="close" size={18} /></button>
        </div>
        <div ref={scrollRef} className="flex-1 space-y-3 overflow-y-auto px-4 py-4">
          {messages.length === 0 && (
            <div>
              <p className="rounded-2xl bg-[var(--surface2)] p-3 text-sm">Hi! I can answer questions about your hiring — who is shortlisted, who is waiting to be screened, why someone was rejected, and more. Try one of these:</p>
              <div className="mt-3 flex flex-wrap gap-2">
                {CHAT_SUGGESTIONS.map((s) => (
                  <button key={s} type="button" className="rounded-full bg-[var(--surface2)] px-3 py-2 text-left text-sm font-medium" onClick={() => send(s)}>{s}</button>
                ))}
              </div>
            </div>
          )}
          {messages.map((m, i) => (
            <div key={i} className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}>
              <p className={`max-w-[85%] whitespace-pre-wrap rounded-2xl px-3.5 py-2.5 text-sm ${m.role === "user" ? "bg-[var(--accent)] text-white" : "bg-[var(--surface2)]"}`}>{m.text}</p>
            </div>
          ))}
          {ask.isPending && <p className="text-sm text-[var(--dim)]">AI is thinking…</p>}
        </div>
        {err && <p className="px-4 pb-1 text-sm font-medium text-red-700">{err}</p>}
        <form className="flex gap-2 border-t border-[var(--border)] p-3" onSubmit={(e: FormEvent) => { e.preventDefault(); send(draft); }}>
          <input aria-label="Type your question" className={inputCls} {...FIELDS.askAiChat.question} placeholder="Ask about your hiring…" value={draft} onChange={(e) => setDraft(e.target.value)} />
          <button type="submit" disabled={ask.isPending} className={`shrink-0 ${primaryBtn} disabled:opacity-60`}>Send</button>
        </form>
      </aside>
    </div>
  );
}

export function App() {
  const [user, setUser] = useState<string | null>(() => { try { return localStorage.getItem("isa_user"); } catch { return null; } });
  const [view, setView] = useState<View>("dashboard");
  const [search, setSearch] = useState("");
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);       // applied filters
  const [draftFilters, setDraftFilters] = useState<Filters>(EMPTY_FILTERS); // edited on the Filters page
  const [selected, setSelected] = useState<number | null>(null);
  const [editingJob, setEditingJob] = useState<Job | null>(null);
  const [menuOpen, setMenuOpen] = useState(false); const [shareMsg, setShareMsg] = useState("");
  const [chatOpen, setChatOpen] = useState(false); // AI Chat panel (right side)
  // Pre-fill for the Track page when arriving from the Apply success screen.
  const [trackSeed, setTrackSeed] = useState<{ email: string; id: number | null }>({ email: "", id: null });
  const qc = useQueryClient();
  const stats = useQuery({ queryKey: ["stats"], queryFn: () => api.getStats({}), enabled: !!user });
  const jobs = useQuery({ queryKey: ["jobs"], queryFn: () => api.listJobs({}), enabled: !!user });
  // App language (Settings → Language card). Read even before sign-in so
  // the login page is translated too; "en" until it loads.
  const appSettings = useQuery({ queryKey: ["app-settings"], queryFn: () => api.getAppSettings({}) });
  const lang: LangCode = (LANGUAGES.some((l) => l.code === appSettings.data?.language) ? appSettings.data?.language : "en") as LangCode;
  const t = (k: TKey, v?: Record<string, string | number>) => tr(lang, k, v);
  // Urdu reads right-to-left: flip the page direction with the language.
  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === "ur" ? "rtl" : "ltr";
  }, [lang]);

  // Which server "view" + filters each list page uses.
  const listView = view === "shortlist" || view === "queue" || view === "rejected" ? view : undefined;
  const isListPage = view === "candidates" || view === "shortlist" || view === "queue" || view === "rejected" || view === "videos";
  const cands = useQuery({
    queryKey: ["candidates", listView, search, filters, view],
    queryFn: () => api.listCandidates({ view: listView, search, typeFilter: filters.type as "All", candidateStatus: filters.candStatus || undefined, recruiterStatus: filters.recStatus || undefined, dateFrom: filters.from || undefined, dateTo: filters.to || undefined }),
    enabled: !!user && isListPage,
  });
  const allCands = useQuery({ queryKey: ["candidates", "dashboard"], queryFn: () => api.listCandidates({}), enabled: !!user && view === "dashboard" });
  // Live match count on the Filters page, from the draft filters.
  const draftCount = useQuery({
    queryKey: ["candidates", "filter-preview", draftFilters],
    queryFn: () => api.listCandidates({ typeFilter: draftFilters.type as "All", candidateStatus: draftFilters.candStatus || undefined, recruiterStatus: draftFilters.recStatus || undefined, dateFrom: draftFilters.from || undefined, dateTo: draftFilters.to || undefined }),
    enabled: !!user && view === "filters",
  });
  const delJob = useMutation({ mutationFn: async (id: number) => await api.deleteJob({ id }), onSuccess: () => qc.invalidateQueries() });
  const metaQuick = useMutation({ mutationFn: async (p: { id: number; recruiterStatus: string }) => await api.updateCandidateMeta({ id: p.id, recruiterStatus: p.recruiterStatus as "" }), onSuccess: () => qc.invalidateQueries() });

  if (!user) return (<LangContext.Provider value={lang}><LoginPage onLogin={setUser} /></LangContext.Provider>);
  const logout = () => { localStorage.removeItem("isa_user"); setUser(null); };

  // Go to a page and close the drawer. Opening Filters copies the applied filters into the draft.
  const go = (v: View) => {
    if (v === "filters") setDraftFilters(filters);
    setView(v); setMenuOpen(false);
  };
  const openCandidate = (id: number) => { setSelected(id); setView("detail"); setMenuOpen(false); };

  // Drawer menu, grouped like the Muse sidebar: small grey section
  // labels, flat rows, Settings + Log out pinned at the drawer bottom
  // (Settings directly above Log out, as before).
  const menuItems: { key: string; section: string; icon: string; label: string; count?: number; page: View; preset?: Filters }[] = [
    { key: "dashboard", section: t("secHiring"), icon: "dashboard", label: t("dashboard"), page: "dashboard" },
    { key: "candidates", section: t("secHiring"), icon: "candidates", label: t("candidates"), count: stats.data?.total, page: "candidates", preset: EMPTY_FILTERS },
    { key: "filters", section: t("secHiring"), icon: "filters", label: t("filters"), page: "filters" },
    { key: "shortlist", section: t("secHiring"), icon: "shortlist", label: t("shortlist"), count: stats.data?.suitable, page: "shortlist" },
    { key: "queue", section: t("secHiring"), icon: "queue", label: t("toScreen"), count: stats.data?.pending, page: "queue" },
    { key: "rejected", section: t("secHiring"), icon: "rejected", label: t("rejectedByAI"), count: stats.data?.notSuitable, page: "rejected" },
    { key: "kiv", section: t("secHiring"), icon: "kiv", label: t("kived"), count: stats.data?.kiv, page: "candidates", preset: { ...EMPTY_FILTERS, recStatus: "KIVed" } },
    { key: "newresp", section: t("secHiring"), icon: "newresp", label: t("newResponses"), count: stats.data?.newResponses, page: "candidates", preset: { ...EMPTY_FILTERS, type: "New Responses" } },
    { key: "videos", section: t("secHiring"), icon: "videos", label: t("videoResponses"), count: stats.data?.withVideo, page: "videos" },
    { key: "roles", section: t("secManage"), icon: "roles", label: t("roles"), count: stats.data?.jobs, page: "roles" },
    { key: "addcand", section: t("secManage"), icon: "addcand", label: t("addCandidate"), page: "add-candidate" },
    { key: "bulk", section: t("secManage"), icon: "bulk", label: t("bulkUpload"), page: "bulk" },
    { key: "addrole", section: t("secManage"), icon: "addrole", label: t("newRole"), page: "role-form" },
    { key: "apply", section: t("secForCandidates"), icon: "apply", label: t("applyForRole"), page: "apply" },
    { key: "track", section: t("secForCandidates"), icon: "track", label: t("trackApplication"), page: "track" },
  ];
  const MENU_SECTIONS = [t("secHiring"), t("secManage"), t("secForCandidates")];
  // Which drawer row is "current": preset rows (KIVed / New Responses) are
  // current only when their filter is the one applied on the Candidates page.
  const menuActive = (m: (typeof menuItems)[number]) => {
    if (m.key === "kiv") return view === "candidates" && filters.recStatus === "KIVed";
    if (m.key === "newresp") return view === "candidates" && filters.type === "New Responses";
    if (m.key === "candidates") return view === "candidates" && filters.recStatus !== "KIVed" && filters.type !== "New Responses";
    return view === m.page;
  };

  const shownCands = view === "videos" ? (cands.data?.candidates ?? []).filter((c) => c.hasVideo) : (cands.data?.candidates ?? []);

  const renderCandidate = (c: Cand) => (
    <article key={c.id} className={`${cardCls} transition hover:shadow-md`}>
      <button type="button" onClick={() => openCandidate(c.id)} className="flex w-full items-start gap-3 text-left" aria-label={`Open ${c.name}`}>
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] font-bold text-white">{initials(c.name)}</span>
        <span className="min-w-0 flex-1">
          <span className="font-serif-dossier block text-lg font-bold">{c.name} {c.hasVideo && <span title="Has video response">🎥</span>}</span>
          <span className="block text-sm text-[var(--dim)]">{c.role || "No role"} · {c.stage} · Applied {fmtDate(c.createdAt)}</span>
          <span className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <Badge text={c.screeningStatus} /><Badge text={c.candidateStatus} />{c.recruiterStatus && <Badge text={c.recruiterStatus} />}
            {c.screeningScore > 0 && <span className="text-sm font-semibold">AI {c.screeningScore}/100</span>}
            {c.shortlistEmailStatus === "Sent" && <span className="text-sm font-semibold text-[var(--accent)]">✉ Email sent</span>}
            {c.shortlistEmailStatus === "Queued" && <span className="text-sm font-semibold text-amber-700 dark:text-amber-300">✉ Email queued</span>}
            {c.shortlistEmailStatus === "Failed" && <span className="text-sm font-semibold text-red-800 dark:text-red-300">✉ Email failed — see Settings</span>}
            {c.avgScore > 0 && <span className="text-sm font-semibold text-[var(--accent)]">★ Rated {c.avgScore.toFixed(1)}/5</span>}
          </span>
          {c.screeningStatus === "Not Suitable" && c.screeningReason && <span className="mt-1 block text-sm text-red-800 dark:text-red-300">{c.screeningReason}</span>}
          {c.screeningStatus === "Needs Review" && c.screeningReason && <span className="mt-1 block text-sm text-amber-700 dark:text-amber-300">Needs your review (auto-reject is off in Settings): {c.screeningReason}</span>}
          {(c.screeningExperienceVerdict || c.screeningSkillVerdict) && c.screeningStatus !== "Not Suitable" && <span className="mt-1 block text-xs text-[var(--dim)]">Experience: {c.screeningExperienceVerdict || "—"} · Skills: {c.screeningSkillVerdict || "—"}</span>}
        </span>
      </button>
      {/* Quick actions right from the list: Share, KIV, Shortlist */}
      <div className="mt-3 flex flex-wrap gap-2 border-t border-[var(--border)] pt-3">
        <button type="button" className={`${pillBtn} bg-[var(--accent)] text-white`} onClick={() => void shareCandidate(c.id, setShareMsg)}>↗ Share profile</button>
        <button type="button" className={`${pillBtn} bg-[var(--surface2)]`} onClick={() => metaQuick.mutate({ id: c.id, recruiterStatus: "KIVed" })}>👁 KIV</button>
        <button type="button" className={`${pillBtn} bg-[var(--surface2)]`} onClick={() => metaQuick.mutate({ id: c.id, recruiterStatus: "Shortlisted" })}>⭐ Shortlist</button>
        {c.hasVideo && <span className="self-center text-xs font-semibold text-[var(--dim)]">🎥 Video: {c.videoFilename}</span>}
      </div>
    </article>
  );

  const maxStage = Math.max(1, ...(stats.data ? Object.values(stats.data.byStage) : [1]));

  return (
    <LangContext.Provider value={lang}>
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />

      {/* ===== Top bar: ☰ hamburger in the TOP-LEFT corner ===== */}
      <header className="sticky top-0 z-40 border-b border-[var(--border)] bg-[var(--surface)]/95 backdrop-blur">
        <div className="mx-auto flex max-w-3xl items-center gap-3 px-4 py-3 lg:max-w-4xl">
          <button type="button" aria-label="Open menu" aria-expanded={menuOpen} onClick={() => setMenuOpen(true)}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--surface2)] text-[var(--text)]"><MenuIcon name="menu" size={22} /></button>
          <div className="min-w-0 flex-1">
            <h1 className="font-serif-dossier truncate text-xl font-bold leading-tight">{t(PAGE_TITLE_KEYS[view])}</h1>
            <p className="truncate text-xs text-[var(--dim)]">{t("tagline")}</p>
          </div>
          <span className="hidden shrink-0 rounded-full bg-[var(--surface2)] px-3 py-1 text-xs font-bold sm:block">{t("chipText", { total: stats.data?.total ?? 0, shortlisted: stats.data?.suitable ?? 0 })}</span>
          {/* Settings + Log out are NOT in the top bar (removed at Rahul's
              request) — they live in the ☰ drawer menu, pinned at its
              bottom, Settings directly above Log out. */}
        </div>
      </header>

      {/* ===== Left drawer menu — Muse sidebar layout, app purple theme =====
          Flat grouped list on the app's own purple panel (var(--surface),
          deep purple in dark mode) with rounded right corners: wordmark +
          signed-in email at the top, small purple-grey section labels,
          thin line icons, the current page as one lavender pill highlight
          (var(--surface2)) with a purple icon, counts as plain purple-grey
          numbers, and Settings + Log out pinned at the bottom. All colours
          come from the .muse-drawer tokens in theme.css, which point at
          the app theme — no separate white / black / grey palette. */}
      {menuOpen && (
        <div className="fixed inset-0 z-50" role="dialog" aria-label="Main menu">
          <button type="button" aria-label="Close menu" className="absolute inset-0 h-full w-full bg-[var(--navy)]/60" onClick={() => setMenuOpen(false)} />
          <nav aria-label="Main menu" className="muse-drawer absolute left-0 top-0 flex h-full w-80 max-w-[86vw] flex-col rounded-r-[28px] border-r border-[var(--d-border)] shadow-2xl">
            <div className="flex items-start justify-between px-5 pb-1 pt-6">
              <div className="min-w-0">
                <p className="text-[22px] font-bold leading-tight tracking-tight">Interview Selection</p>
                <p className="mt-1 flex items-center gap-2 text-[13px] text-[var(--d-dim)]">
                  {/* Same solid-purple avatar as candidate cards across the app. */}
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[10px] font-bold text-white">{initials(user.split("@")[0] ?? user)}</span>
                  <span className="truncate">{user}</span>
                </p>
              </div>
              <button type="button" aria-label="Close menu" onClick={() => setMenuOpen(false)} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[var(--d-dim)] hover:bg-[var(--d-hover)]"><MenuIcon name="close" size={18} /></button>
            </div>
            <div className="flex-1 overflow-y-auto px-3 pb-2">
              {MENU_SECTIONS.map((section, si) => (
                <div key={section} className={si > 0 ? "mt-2 border-t border-[var(--d-border)] pt-2" : ""}>
                  <p className="px-3 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--d-dim)]">{section}</p>
                  {menuItems.filter((m) => m.section === section).map((m) => {
                    const active = menuActive(m);
                    return (
                      <button key={m.key} type="button" aria-current={active ? "page" : undefined}
                        onClick={() => { if (m.preset) setFilters(m.preset); if (m.page === "role-form") setEditingJob(null); go(m.page); }}
                        className={`flex w-full items-center gap-3 rounded-[10px] px-3 py-2.5 text-left text-[15px] ${active ? "bg-[var(--d-active)] font-semibold" : "font-medium hover:bg-[var(--d-hover)]"}`}>
                        <span className={active ? "text-[var(--accent)]" : "text-[var(--d-dim)]"}><MenuIcon name={m.icon} /></span>
                        <span className="flex-1">{m.label}</span>
                        {!!m.count && <span className="text-[13px] font-medium text-[var(--d-dim)]">{m.count}</span>}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
            {/* Settings directly above Log out, pinned at the drawer bottom. */}
            <div className="border-t border-[var(--d-border)] px-3 py-3">
              <button type="button" onClick={() => go("settings")} aria-current={view === "settings" ? "page" : undefined}
                className={`flex w-full items-center gap-3 rounded-[10px] px-3 py-2.5 text-left text-[15px] ${view === "settings" ? "bg-[var(--d-active)] font-semibold" : "font-medium hover:bg-[var(--d-hover)]"}`}>
                <span className={view === "settings" ? "text-[var(--accent)]" : "text-[var(--d-dim)]"}><MenuIcon name="settings" /></span>
                <span className="flex-1">{t("settings")}</span>
                {!!stats.data?.emailAttention && <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-red-700 px-1.5 text-[11px] font-bold text-white">{stats.data.emailAttention}</span>}
              </button>
              <button type="button" onClick={logout} aria-label={t("logOut")} className="flex w-full items-center gap-3 rounded-[10px] px-3 py-2.5 text-left text-[15px] font-medium text-red-700 hover:bg-[var(--d-hover)] dark:text-red-400">
                <span><MenuIcon name="logout" /></span><span className="flex-1">{t("logOut")}</span>
              </button>
            </div>
          </nav>
        </div>
      )}

      <main className="mx-auto max-w-3xl px-4 pb-10 pt-4 lg:max-w-4xl">
        {shareMsg && <p className="mb-3 rounded-xl bg-[var(--surface2)] p-3 text-sm font-medium">{shareMsg}</p>}

        {view === "detail" && selected !== null ? (
          <CandidateDetail id={selected} onBack={() => go("candidates")} />
        ) : view === "dashboard" ? (
          /* ===== PAGE: Interview Dashboard (on its own page) ===== */
          <section className="space-y-4">
            <div className="rounded-3xl bg-[var(--accent)] p-5 text-white shadow-md">
              <div className="grid grid-cols-4 gap-2 text-center">
                {[[`${stats.data?.jobs ?? 0}`, t("roles")], [`${stats.data?.total ?? 0}`, t("candidates")], [`${stats.data?.suitable ?? 0}`, t("shortlist")], [`${stats.data?.hired ?? 0}`, t("hired")]].map(([n, l]) => (
                  <div key={l} className="rounded-2xl bg-white/15 p-3"><p className="font-serif-dossier text-2xl font-bold">{n}</p><p className="text-xs text-white/80">{l}</p></div>
                ))}
              </div>
              <div className="mt-2 grid grid-cols-4 gap-2 text-center">
                {[[`${stats.data?.yetToRespond ?? 0}`, t("yetToRespond")], [`${stats.data?.responded ?? 0}`, t("responded")], [`${stats.data?.rated ?? 0}`, t("rated")], [`${stats.data?.newResponses ?? 0}`, t("newResponses")]].map(([n, l]) => (
                  <div key={l} className="rounded-2xl bg-white/15 p-3"><p className="font-serif-dossier text-xl font-bold">{n}</p><p className="text-xs text-white/80">{l}</p></div>
                ))}
              </div>
            </div>
            <div className={cardCls}>
              <h2 className="font-serif-dossier text-lg font-bold">{t("pipelineByStage")}</h2>
              <div className="mt-3 space-y-2">
                {STAGES.map((s) => (
                  <div key={s} className="flex items-center gap-3 text-sm"><span className="w-20 shrink-0 font-semibold">{s}</span>
                    <div className="h-3 flex-1 rounded-full bg-[var(--surface2)]"><div className="h-3 rounded-full bg-[var(--accent)]" style={{ width: `${((stats.data?.byStage[s] ?? 0) / maxStage) * 100}%` }} /></div>
                    <span className="w-8 text-right font-bold">{stats.data?.byStage[s] ?? 0}</span></div>
                ))}
              </div>
              <p className="mt-3 text-sm text-[var(--dim)]">Avg interview score {stats.data?.avgScore || "—"}/5 · KIVed {stats.data?.kiv ?? 0} · With video {stats.data?.withVideo ?? 0} · Auto-rejected {stats.data?.notSuitable ?? 0} · ✉ Shortlist emails sent {stats.data?.emailSent ?? 0}{(stats.data?.emailAttention ?? 0) > 0 ? ` · ${stats.data?.emailAttention} email(s) queued/failed — check Settings` : ""}</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" className="rounded-full bg-[var(--surface2)] px-4 py-2 text-sm font-semibold" onClick={() => go("bulk")}>📚 {t("bulkUploadResumes")}</button>
                <button type="button" className="rounded-full bg-[var(--surface2)] px-4 py-2 text-sm font-semibold" onClick={() => go("settings")}>⚙️ {t("settingsGmailLink")}</button>
              </div>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className={cardCls}>
                <h3 className="font-serif-dossier font-bold">{t("candidateStatus")}</h3>
                {CAND_STATUSES.map((s) => <p key={s} className="mt-1.5 flex justify-between text-sm"><span>{s}</span><b>{stats.data?.byCandidateStatus[s] ?? 0}</b></p>)}
              </div>
              <div className={cardCls}>
                <h3 className="font-serif-dossier font-bold">{t("recruiterStatus")}</h3>
                {REC_STATUSES.map((s) => <p key={s} className="mt-1.5 flex justify-between text-sm"><span>{s}</span><b>{stats.data?.byRecruiterStatus[s] ?? 0}</b></p>)}
                <p className="mt-1.5 flex justify-between text-sm"><span>{t("noStatusSet")}</span><b>{stats.data?.byRecruiterStatus["None"] ?? 0}</b></p>
              </div>
            </div>
            <div>
              <h3 className="font-serif-dossier mb-2 text-lg font-bold">{t("recentCandidates")}</h3>
              <div className="space-y-3">{(allCands.data?.candidates ?? []).slice(0, 5).map(renderCandidate)}</div>
              {(allCands.data?.candidates.length ?? 0) === 0 && <p className={`${cardCls} text-sm`}>{t("noCandidatesYet")}</p>}
              {(allCands.data?.candidates.length ?? 0) > 0 && <button type="button" className={`${primaryBtn} mt-3`} onClick={() => { setFilters(EMPTY_FILTERS); go("candidates"); }}>{t("seeAllCandidates")}</button>}
            </div>
          </section>
        ) : view === "filters" ? (
          /* ===== PAGE: Filters (on its own page — pick filters here, results open on Candidates) ===== */
          <section className={cardCls}>
            <h2 className="font-serif-dossier text-2xl font-bold">🔎 Filters</h2>
            <p className="mt-1 text-sm text-[var(--dim)]">Choose filters here, then tap “Show matching candidates” — the matching list opens on the Candidates page.</p>
            <div className="mt-2"><FiltersForm f={draftFilters} setF={setDraftFilters} /></div>
            <p className="mt-4 rounded-xl bg-[var(--surface2)] p-3 text-sm font-semibold">
              {draftCount.isPending ? "Counting matches…" : `${draftCount.data?.candidates.length ?? 0} candidate${(draftCount.data?.candidates.length ?? 0) === 1 ? "" : "s"} match these filters`}
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              <button type="button" className={primaryBtn} onClick={() => { setFilters(draftFilters); go("candidates"); }}>Show matching candidates →</button>
              {filtersActive(draftFilters) && <button type="button" className="rounded-full bg-[var(--surface2)] px-5 py-2 font-semibold" onClick={() => setDraftFilters(EMPTY_FILTERS)}>Clear all filters</button>}
            </div>
          </section>
        ) : view === "roles" ? (
          /* ===== PAGE: Roles (on its own page) ===== */
          <section className="space-y-3">
            <button type="button" className={primaryBtn} onClick={() => { setEditingJob(null); go("role-form"); }}>+ New role</button>
            {(jobs.data?.jobs ?? []).map((j) => (
              <article key={j.id} className={cardCls}>
                <h3 className="font-serif-dossier text-xl font-bold">{j.title}</h3>
                <p className="mt-1 text-sm"><b>★ Required experience:</b> {j.requiredExperience || "Not set — screening can't run"}</p>
                <p className="text-sm"><b>★ Required skills:</b> {j.requiredSkills || "Not set — screening can't run"}</p>
                {(j.department || j.location) && <p className="text-sm text-[var(--dim)]">{[j.department, j.location].filter(Boolean).join(" · ")} (info only, not screened)</p>}
                {j.description && <p className="mt-1 text-sm text-[var(--dim)]">{j.description}</p>}
                <div className="mt-2 flex gap-3">
                  <button type="button" className="font-semibold text-[var(--accent)] underline" onClick={() => { setEditingJob(j); go("role-form"); }}>Edit role</button>
                  <button type="button" className="font-semibold text-red-800 underline" onClick={() => delJob.mutate(j.id)}>Delete role</button>
                </div>
              </article>
            ))}
            {jobs.data?.jobs.length === 0 && <p className={`${cardCls} text-sm`}>No roles yet. Create a role first and set its Required Experience + Required Skills.</p>}
          </section>
        ) : view === "role-form" ? (
          /* ===== PAGE: New / Edit Role form ===== */
          <JobForm job={editingJob} onDone={() => go("roles")} />
        ) : view === "add-candidate" ? (
          /* ===== PAGE: Add Candidate form ===== */
          <CandidateForm jobs={jobs.data?.jobs ?? []} onDone={() => { setFilters(EMPTY_FILTERS); go("candidates"); }} onCreateRole={() => { setEditingJob(null); go("role-form"); }} />
        ) : view === "apply" ? (
          /* ===== PAGE: Candidate Apply (candidate applies themselves) ===== */
          <ApplyForm jobs={jobs.data?.jobs ?? []} onCreateRole={() => { setEditingJob(null); go("role-form"); }}
            onGoTrack={(email, id) => { setTrackSeed({ email, id }); go("track"); }} />
        ) : view === "track" ? (
          /* ===== PAGE: Candidate Track (only their own application) ===== */
          <TrackPage initialEmail={trackSeed.email} initialId={trackSeed.id} />
        ) : view === "bulk" ? (
          /* ===== PAGE: Bulk resume upload (one role, up to 20 files) ===== */
          <BulkUpload jobs={jobs.data?.jobs ?? []} onCreateRole={() => { setEditingJob(null); go("role-form"); }}
            onGo={(v) => { setFilters(EMPTY_FILTERS); go(v); }} />
        ) : view === "settings" ? (
          /* ===== PAGE: Settings (Gmail for candidate emails + account) ===== */
          <SettingsPage user={user} onLogout={logout} onOpenCandidate={openCandidate} />
        ) : (
          /* ===== PAGES: Candidates / Shortlist / To Screen / Rejected by AI / Video Responses ===== */
          <section className="space-y-3">
            {view === "rejected" && <p className="rounded-xl bg-red-50 p-3 text-sm text-red-900 dark:bg-red-950 dark:text-red-100">These candidates were auto-rejected by AI screening on <b>Experience or Skills</b>. Open one to see the exact reason, re-screen, or override the rejection.</p>}
            {view === "videos" && <p className="rounded-xl bg-[var(--surface2)] p-3 text-sm">Only candidates with a 🎥 video response are shown here. Tap a candidate to play their video.</p>}
            {filtersActive(filters) && view === "candidates" && (
              <div className="flex flex-wrap items-center gap-2 rounded-xl bg-[var(--surface2)] p-3 text-sm">
                <span className="font-semibold">Filters on:</span>
                {filters.type !== "All" && <span className="rounded-full bg-[var(--surface)] px-2.5 py-0.5 text-xs font-bold">{filters.type === "Total" ? "Total Candidates" : filters.type}</span>}
                {filters.candStatus && <span className="rounded-full bg-[var(--surface)] px-2.5 py-0.5 text-xs font-bold">Status: {filters.candStatus}</span>}
                {filters.recStatus && <span className="rounded-full bg-[var(--surface)] px-2.5 py-0.5 text-xs font-bold">Recruiter: {filters.recStatus}</span>}
                {(filters.from || filters.to) && <span className="rounded-full bg-[var(--surface)] px-2.5 py-0.5 text-xs font-bold">Applied {filters.from || "…"} → {filters.to || "…"}</span>}
                <button type="button" className="font-bold text-[var(--accent)] underline" onClick={() => go("filters")}>Change in Filters</button>
                <button type="button" className="font-bold underline" onClick={() => setFilters(EMPTY_FILTERS)}>Clear</button>
              </div>
            )}
            <div className="flex gap-2">
              <input aria-label={t("searchCandidates")} className={inputCls} placeholder={t("searchCandidates")} value={search} onChange={(e) => setSearch(e.target.value)} />
              <button type="button" className={`shrink-0 ${primaryBtn}`} onClick={() => go("add-candidate")}>{t("addCandidateShort")}</button>
            </div>
            {cands.isPending && <p>{t("loading")}</p>}
            <p className="text-sm text-[var(--dim)]">{shownCands.length} {t("candidatesShown")}</p>
            {shownCands.map(renderCandidate)}
            {shownCands.length === 0 && !cands.isPending && (
              <p className={`${cardCls} text-sm`}>
                {view === "videos" ? "No video responses yet. Add a video file when you add a candidate."
                  : view === "rejected" ? "Nobody has been rejected by AI yet."
                  : "No candidates match. Try the Filters page from the ☰ menu, or add a candidate. Remember: the Shortlist only shows people who passed AI screening on BOTH experience and skills."}
              </p>
            )}
          </section>
        )}
      </main>

      {/* ===== AI Chat: floating button on the RIGHT side + slide-in panel =====
          The button sits at the bottom-right of every page; tapping it
          opens the chat panel from the right edge (AiChatPanel above). */}
      {!chatOpen && (
        <button type="button" aria-label="Open AI chat" onClick={() => setChatOpen(true)}
          className="fixed bottom-5 right-4 z-40 flex items-center gap-2 rounded-full bg-[var(--accent)] px-4 py-3 font-semibold text-white shadow-lg">
          <MenuIcon name="chat" size={20} /> AI Chat
        </button>
      )}
      <AiChatPanel open={chatOpen} onClose={() => setChatOpen(false)} />
    </div>
    </LangContext.Provider>
  );
}
