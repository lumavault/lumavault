CREATE TYPE "cinema"."download_job_event_kind" AS ENUM('ranked', 'requeued', 'requested', 'joined', 'claimed', 'attempt_started', 'step_changed', 'race_finished', 'file_chosen', 'attempt_failed', 'released', 'serving_started', 'stall_started', 'stall_ended', 'finished', 'unavailable', 'cancelled', 'first_frame', 'buffering');--> statement-breakpoint
CREATE TYPE "cinema"."download_step" AS ENUM('connecting', 'downloading', 'preparing_playback', 'converting', 'saving');--> statement-breakpoint
CREATE TABLE "cinema"."download_job_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "cinema"."download_job_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"job_id" uuid NOT NULL,
	"kind" "cinema"."download_job_event_kind" NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"user_id" text
);
--> statement-breakpoint
ALTER TABLE "cinema"."download_jobs" ADD COLUMN "downloader_step" "cinema"."download_step";--> statement-breakpoint
ALTER TABLE "cinema"."download_job_events" ADD CONSTRAINT "download_job_events_job_id_download_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "cinema"."download_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cinema"."download_job_events" ADD CONSTRAINT "download_job_events_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "download_job_events_job_id_occurred_at_idx" ON "cinema"."download_job_events" USING btree ("job_id","occurred_at","id");