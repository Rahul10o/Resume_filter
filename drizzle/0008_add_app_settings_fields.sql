ALTER TABLE `email_settings` ADD COLUMN `profile_name` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `email_settings` ADD COLUMN `min_shortlist_score` integer DEFAULT 70 NOT NULL;
--> statement-breakpoint
ALTER TABLE `email_settings` ADD COLUMN `auto_reject_enabled` integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE `email_settings` ADD COLUMN `duplicate_check_enabled` integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE `email_settings` ADD COLUMN `applications_open` integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE `email_settings` ADD COLUMN `resume_required` integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE `email_settings` ADD COLUMN `video_mode` text DEFAULT 'optional' NOT NULL;
