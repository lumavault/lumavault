CREATE TYPE "cinema"."backfill_state" AS ENUM('queued', 'failed', 'done');--> statement-breakpoint
ALTER TABLE "cinema"."media_files" ADD COLUMN "conversion_rule_version" integer;--> statement-breakpoint
ALTER TABLE "cinema"."media_files" ADD COLUMN "backfill_state" "cinema"."backfill_state";--> statement-breakpoint
ALTER TABLE "cinema"."media_files" ADD CONSTRAINT "media_files_conversion_rule_version_positive" CHECK ("cinema"."media_files"."conversion_rule_version" is null or "cinema"."media_files"."conversion_rule_version" > 0);