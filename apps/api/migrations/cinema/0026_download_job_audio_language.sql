CREATE TYPE "cinema"."missing_audio" AS ENUM('fall_back_to_english', 'stop');--> statement-breakpoint
ALTER TABLE "cinema"."download_jobs" ADD COLUMN "audio_language" text;--> statement-breakpoint
ALTER TABLE "cinema"."download_jobs" ADD COLUMN "when_audio_missing" "cinema"."missing_audio" DEFAULT 'fall_back_to_english' NOT NULL;--> statement-breakpoint
ALTER TABLE "cinema"."download_jobs" ADD COLUMN "audio_check" boolean DEFAULT true NOT NULL;