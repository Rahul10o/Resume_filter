CREATE TABLE jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  department TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  requirements TEXT NOT NULL DEFAULT '',
  must_haves TEXT NOT NULL DEFAULT '',
  nice_to_haves TEXT NOT NULL DEFAULT '',
  min_years INTEGER NOT NULL DEFAULT 0,
  threshold INTEGER NOT NULL DEFAULT 60,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
ALTER TABLE candidates ADD COLUMN job_id INTEGER;
--> statement-breakpoint
ALTER TABLE candidates ADD COLUMN resume_text TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE candidates ADD COLUMN resume_blob_key TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE candidates ADD COLUMN resume_filename TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE candidates ADD COLUMN resume_mime_type TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE candidates ADD COLUMN screening_status TEXT NOT NULL DEFAULT 'No Resume';
--> statement-breakpoint
ALTER TABLE candidates ADD COLUMN screening_score REAL NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE candidates ADD COLUMN screening_summary TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE candidates ADD COLUMN screening_reason TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE candidates ADD COLUMN screening_strengths TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE candidates ADD COLUMN screening_gaps TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE candidates ADD COLUMN screening_matched TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE candidates ADD COLUMN screening_missing TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE candidates ADD COLUMN screened_at INTEGER;
