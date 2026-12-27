CREATE TYPE "cinema"."backfill_reason" AS ENUM('old_rule', 'missing_copies');--> statement-breakpoint
ALTER TYPE "cinema"."redownload_reason" ADD VALUE 'missing_copies';--> statement-breakpoint
ALTER TABLE "cinema"."media_files" ADD COLUMN "backfill_reason" "cinema"."backfill_reason";--> statement-breakpoint
UPDATE "cinema"."media_files" SET "backfill_reason" = 'old_rule' WHERE "backfill_state" IS NOT NULL;
