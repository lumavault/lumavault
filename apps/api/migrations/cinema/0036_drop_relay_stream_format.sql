ALTER TABLE "cinema"."download_jobs" DROP CONSTRAINT "download_jobs_serving_set_together";--> statement-breakpoint
ALTER TABLE "cinema"."release_history" DROP COLUMN "serving_format";--> statement-breakpoint
ALTER TABLE "cinema"."download_jobs" DROP COLUMN "serving_format";--> statement-breakpoint
DROP TYPE "cinema"."relay_stream_format";