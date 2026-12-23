-- Finishing conversion is now two steps. Jobs and recorded events at the old step become Converting audio, the first of the two.
ALTER TYPE "cinema"."download_step" RENAME VALUE 'finishing_conversion' TO 'converting_audio';--> statement-breakpoint
ALTER TYPE "cinema"."download_step" ADD VALUE 'extracting_subtitles';--> statement-breakpoint
UPDATE "cinema"."download_job_events" SET "details" = jsonb_set("details", '{step}', '"DOWNLOAD_STEP_CONVERTING_AUDIO"') WHERE "details"->>'step' = 'DOWNLOAD_STEP_FINISHING_CONVERSION';
