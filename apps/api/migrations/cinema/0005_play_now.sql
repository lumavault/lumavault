CREATE TYPE "cinema"."relay_stream_format" AS ENUM('file', 'hls');--> statement-breakpoint
ALTER TYPE "cinema"."request_mode" ADD VALUE 'asap';--> statement-breakpoint
DROP INDEX "cinema"."download_jobs_claim_idx";--> statement-breakpoint
ALTER TABLE "cinema"."download_jobs" ADD COLUMN "mode" "cinema"."request_mode" DEFAULT 'when_ready' NOT NULL;--> statement-breakpoint
ALTER TABLE "cinema"."download_jobs" ADD COLUMN "race_winner" integer;--> statement-breakpoint
ALTER TABLE "cinema"."download_jobs" ADD COLUMN "serving_format" "cinema"."relay_stream_format";--> statement-breakpoint
ALTER TABLE "cinema"."download_jobs" ADD COLUMN "serving_started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cinema"."download_jobs" ADD COLUMN "stalled_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "download_jobs_claim_idx" ON "cinema"."download_jobs" USING btree ("mode" DESC NULLS LAST,"priority","created_at") WHERE "cinema"."download_jobs"."status" = 'queued';--> statement-breakpoint
ALTER TABLE "cinema"."download_jobs" ADD CONSTRAINT "download_jobs_race_winner_range" CHECK ("cinema"."download_jobs"."race_winner" is null or "cinema"."download_jobs"."race_winner" between 0 and 2);--> statement-breakpoint
ALTER TABLE "cinema"."download_jobs" ADD CONSTRAINT "download_jobs_serving_set_together" CHECK (("cinema"."download_jobs"."serving_format" is null) = ("cinema"."download_jobs"."serving_started_at" is null));