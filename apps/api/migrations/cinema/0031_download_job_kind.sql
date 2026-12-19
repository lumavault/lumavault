CREATE TYPE "cinema"."download_job_kind" AS ENUM('request', 'upgrade', 'redownload');--> statement-breakpoint
DROP INDEX "cinema"."download_jobs_claim_idx";--> statement-breakpoint
ALTER TABLE "cinema"."download_jobs" ADD COLUMN "kind" "cinema"."download_job_kind" DEFAULT 'request' NOT NULL;--> statement-breakpoint
UPDATE "cinema"."download_jobs" AS j SET "kind" = 'upgrade' WHERE NOT EXISTS (SELECT 1 FROM "cinema"."requests" AS r WHERE r."job_id" = j."id");--> statement-breakpoint
CREATE INDEX "download_jobs_claim_idx" ON "cinema"."download_jobs" USING btree ("kind",("mode" = 'when_ready'),"priority","created_at") WHERE "cinema"."download_jobs"."status" = 'queued';