ALTER TABLE `candidates` ADD COLUMN `candidate_status` text DEFAULT 'New' NOT NULL;
--> statement-breakpoint
ALTER TABLE `candidates` ADD COLUMN `recruiter_status` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `candidates` ADD COLUMN `video_blob_key` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `candidates` ADD COLUMN `video_filename` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `candidates` ADD COLUMN `video_mime_type` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `candidates` ADD COLUMN `responded_at` integer;
