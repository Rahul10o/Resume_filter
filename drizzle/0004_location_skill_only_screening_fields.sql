ALTER TABLE jobs ADD COLUMN required_location TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE jobs ADD COLUMN required_skills TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE candidates ADD COLUMN screening_location_verdict TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE candidates ADD COLUMN screening_skill_verdict TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE candidates ADD COLUMN screening_location_found TEXT NOT NULL DEFAULT '';
