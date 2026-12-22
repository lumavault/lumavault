-- Wait for quality is gone: its requests and jobs become Download (when_ready). Queued jobs drop their candidates so they are ranked again under the Download rules. Downloading jobs go back in the queue with their candidates and attempts, so a downloader still holding the lease stops and the job is claimed again as Download.
UPDATE "cinema"."download_jobs" SET "mode" = 'when_ready', "candidates" = NULL, "attempts" = 0, "lease_expirations" = 0, "error" = NULL, "race_winner" = NULL WHERE "mode"::text = 'wait_for_quality' AND "status" = 'queued';--> statement-breakpoint
UPDATE "cinema"."download_jobs" SET "mode" = 'when_ready', "status" = 'queued', "lease_token" = NULL, "lease_expires_at" = NULL, "downloaded_bytes" = 0, "total_bytes" = NULL, "serving_started_at" = NULL, "stalled_at" = NULL, "downloader_step" = NULL, "wait_reason" = NULL, "waiting_since" = NULL, "not_before" = NULL, "race_winner" = NULL WHERE "mode"::text = 'wait_for_quality' AND "status" = 'downloading';--> statement-breakpoint
UPDATE "cinema"."download_jobs" SET "mode" = 'when_ready' WHERE "mode"::text = 'wait_for_quality';--> statement-breakpoint
UPDATE "cinema"."requests" SET "mode" = 'when_ready' WHERE "mode"::text = 'wait_for_quality';--> statement-breakpoint
UPDATE "cinema"."download_job_events" SET "details" = jsonb_set("details", '{mode}', '"REQUEST_MODE_WHEN_READY"') WHERE "details"->>'mode' = 'REQUEST_MODE_WAIT_FOR_QUALITY';--> statement-breakpoint
DROP INDEX "cinema"."download_jobs_claim_idx";--> statement-breakpoint
ALTER TABLE "cinema"."quality_settings" DROP CONSTRAINT "quality_settings_no_play_now";--> statement-breakpoint
ALTER TABLE "cinema"."download_jobs" ALTER COLUMN "mode" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "cinema"."download_jobs" ALTER COLUMN "mode" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "cinema"."requests" ALTER COLUMN "mode" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "cinema"."requests" ALTER COLUMN "mode" SET DATA TYPE text;--> statement-breakpoint
DROP TYPE "cinema"."request_mode";--> statement-breakpoint
CREATE TYPE "cinema"."request_mode" AS ENUM('when_ready', 'asap');--> statement-breakpoint
ALTER TABLE "cinema"."download_jobs" ALTER COLUMN "mode" SET DATA TYPE "cinema"."request_mode" USING "mode"::"cinema"."request_mode";--> statement-breakpoint
ALTER TABLE "cinema"."download_jobs" ALTER COLUMN "mode" SET DEFAULT 'when_ready';--> statement-breakpoint
ALTER TABLE "cinema"."requests" ALTER COLUMN "mode" SET DATA TYPE "cinema"."request_mode" USING "mode"::"cinema"."request_mode";--> statement-breakpoint
ALTER TABLE "cinema"."requests" ALTER COLUMN "mode" SET DEFAULT 'when_ready';--> statement-breakpoint
CREATE INDEX "download_jobs_claim_idx" ON "cinema"."download_jobs" USING btree ("kind",("mode" = 'when_ready'),"priority","created_at") WHERE "cinema"."download_jobs"."status" = 'queued';--> statement-breakpoint
ALTER TABLE "cinema"."quality_settings" DROP COLUMN "wait_for_quality_preset";--> statement-breakpoint
ALTER TABLE "cinema"."quality_settings" ADD CONSTRAINT "quality_settings_no_play_now" CHECK ('play_now' not in ("cinema"."quality_settings"."when_ready_preset", "cinema"."quality_settings"."upgrade_preset"));
