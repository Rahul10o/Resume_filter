ALTER TABLE jobs ADD COLUMN required_experience TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE candidates ADD COLUMN screening_experience_verdict TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE candidates ADD COLUMN screening_experience_found TEXT NOT NULL DEFAULT '';
