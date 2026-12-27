CREATE TYPE "cinema"."subtitle_source" AS ENUM('download', 'manual');--> statement-breakpoint
ALTER TABLE "cinema"."subtitle_tracks" ADD COLUMN "source" "cinema"."subtitle_source" DEFAULT 'manual' NOT NULL;--> statement-breakpoint
UPDATE "cinema"."subtitle_tracks" AS s SET "source" = 'download' FROM "cinema"."media_files" AS f WHERE f."id" = s."media_file_id" AND f."matched_preset" IS NOT NULL;