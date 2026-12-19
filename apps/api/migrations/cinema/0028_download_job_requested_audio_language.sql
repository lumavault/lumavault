ALTER TABLE "cinema"."download_jobs" ADD COLUMN "requested_audio_language" text;--> statement-breakpoint
UPDATE "cinema"."download_jobs" SET "requested_audio_language" = "audio_language";
