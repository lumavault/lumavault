ALTER TYPE "cinema"."download_job_event_kind" ADD VALUE 'copy_started';--> statement-breakpoint
ALTER TYPE "cinema"."download_step" ADD VALUE 'copying';--> statement-breakpoint
ALTER TABLE "cinema"."download_jobs" ADD COLUMN "copy_ticket_bytes" bigint DEFAULT '0' NOT NULL;