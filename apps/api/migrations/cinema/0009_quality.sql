CREATE TYPE "cinema"."quality_preset" AS ENUM('4k_remux', '4k', '1080p', '720p', 'play_now');--> statement-breakpoint
CREATE TYPE "cinema"."video_codec" AS ENUM('h264', 'hevc', 'av1');--> statement-breakpoint
ALTER TYPE "cinema"."request_mode" ADD VALUE 'wait_for_quality';--> statement-breakpoint
CREATE TABLE "cinema"."pending_releases" (
	"object_id" text PRIMARY KEY NOT NULL,
	"release_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cinema"."quality_settings" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"when_ready_preset" "cinema"."quality_preset" DEFAULT '4k' NOT NULL,
	"wait_for_quality_preset" "cinema"."quality_preset" DEFAULT '1080p' NOT NULL,
	"upgrade_preset" "cinema"."quality_preset" DEFAULT '4k' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quality_settings_single_row" CHECK ("cinema"."quality_settings"."id"),
	CONSTRAINT "quality_settings_no_play_now" CHECK ('play_now' not in ("cinema"."quality_settings"."when_ready_preset", "cinema"."quality_settings"."wait_for_quality_preset", "cinema"."quality_settings"."upgrade_preset"))
);
--> statement-breakpoint
DROP INDEX "cinema"."download_jobs_claim_idx";--> statement-breakpoint
ALTER TABLE "cinema"."media_files" ADD COLUMN "height" integer;--> statement-breakpoint
ALTER TABLE "cinema"."media_files" ADD COLUMN "video_codec" "cinema"."video_codec";--> statement-breakpoint
ALTER TABLE "cinema"."media_files" ADD COLUMN "duration_ms" bigint;--> statement-breakpoint
ALTER TABLE "cinema"."media_files" ADD COLUMN "matched_preset" "cinema"."quality_preset";--> statement-breakpoint
ALTER TABLE "cinema"."media_files" ADD COLUMN "upgrade_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cinema"."pending_releases" ADD CONSTRAINT "pending_releases_object_id_object_claims_object_id_fk" FOREIGN KEY ("object_id") REFERENCES "iam"."object_claims"("object_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pending_releases_release_at_idx" ON "cinema"."pending_releases" USING btree ("release_at");--> statement-breakpoint
CREATE INDEX "download_jobs_claim_idx" ON "cinema"."download_jobs" USING btree (("mode" = 'when_ready'),"priority","created_at") WHERE "cinema"."download_jobs"."status" = 'queued';--> statement-breakpoint
ALTER TABLE "cinema"."media_files" ADD CONSTRAINT "media_files_quality_set_together" CHECK (("cinema"."media_files"."height" is null) = ("cinema"."media_files"."video_codec" is null)
        and ("cinema"."media_files"."height" is null) = ("cinema"."media_files"."duration_ms" is null)
        and ("cinema"."media_files"."height" is null) = ("cinema"."media_files"."matched_preset" is null));--> statement-breakpoint
ALTER TABLE "cinema"."media_files" ADD CONSTRAINT "media_files_height_positive" CHECK ("cinema"."media_files"."height" is null or "cinema"."media_files"."height" > 0);--> statement-breakpoint
ALTER TABLE "cinema"."media_files" ADD CONSTRAINT "media_files_duration_ms_positive" CHECK ("cinema"."media_files"."duration_ms" is null or "cinema"."media_files"."duration_ms" > 0);--> statement-breakpoint
INSERT INTO "cinema"."quality_settings" DEFAULT VALUES;