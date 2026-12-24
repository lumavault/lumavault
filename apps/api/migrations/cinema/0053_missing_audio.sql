CREATE TYPE "cinema"."redownload_reason" AS ENUM('conversion_rule', 'missing_audio');--> statement-breakpoint
ALTER TABLE "cinema"."release_history" ALTER COLUMN "status" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "cinema"."release_history" ADD COLUMN "missing_audio" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "cinema"."release_history" ALTER COLUMN "missing_audio" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "cinema"."download_jobs" ADD COLUMN "redownload_reason" "cinema"."redownload_reason";