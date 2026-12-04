CREATE TABLE email_settings (
  id INTEGER PRIMARY KEY,
  sender_email TEXT NOT NULL DEFAULT '',
  sender_name TEXT NOT NULL DEFAULT '',
  company_name TEXT NOT NULL DEFAULT '',
  auto_send_enabled INTEGER NOT NULL DEFAULT 1,
  subject_template TEXT NOT NULL DEFAULT 'You are shortlisted for the {role} role',
  body_template TEXT NOT NULL DEFAULT 'Hi {name},\n\nGood news — you have been shortlisted for the {role} role. Our hiring team will contact you soon about the next steps.\n\nThank you for applying.\n\n{senderName}',
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE email_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  candidate_id INTEGER NOT NULL,
  candidate_name TEXT NOT NULL DEFAULT '',
  candidate_email TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Queued',
  error TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
ALTER TABLE candidates ADD COLUMN shortlist_email_status TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE candidates ADD COLUMN shortlist_email_at INTEGER;
