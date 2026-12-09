CREATE TYPE "cinema"."download_wait_reason" AS ENUM('low_storage');--> statement-breakpoint
ALTER TYPE "cinema"."download_job_event_kind" ADD VALUE 'storage_wait';--> statement-breakpoint
ALTER TABLE "cinema"."download_jobs" ADD COLUMN "wait_reason" "cinema"."download_wait_reason";--> statement-breakpoint
ALTER TABLE "cinema"."download_jobs" ADD COLUMN "waiting_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cinema"."download_jobs" ADD COLUMN "not_before" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cinema"."download_jobs" ADD CONSTRAINT "download_jobs_wait_set_together" CHECK (("cinema"."download_jobs"."wait_reason" is null) = ("cinema"."download_jobs"."waiting_since" is null));