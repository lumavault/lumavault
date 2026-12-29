-- Dropping the columns would lose track of a stored MP4, so this stops while any file has one.
-- All pending migrations run in one transaction, so stopping changes nothing.
LOCK TABLE "cinema"."media_files" IN ACCESS EXCLUSIVE MODE;
--> statement-breakpoint
DO $$
DECLARE
  stored bigint;
BEGIN
  SELECT count(*) INTO stored FROM "cinema"."media_files" WHERE "object_id" IS NOT NULL;
  IF stored > 0 THEN
    RAISE EXCEPTION '% media file(s) still store a whole MP4, so nothing was changed. Start the previous version, delete those MP4s with its delete-duplicate-mp4s command, then upgrade again.', stored;
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "cinema"."media_files" DROP CONSTRAINT "media_files_object_id_unique";--> statement-breakpoint
ALTER TABLE "cinema"."media_files" DROP CONSTRAINT "media_files_object_id_object_claims_object_id_fk";
--> statement-breakpoint
ALTER TABLE "cinema"."media_files" DROP COLUMN "object_id";--> statement-breakpoint
ALTER TABLE "cinema"."media_files" DROP COLUMN "container";--> statement-breakpoint
ALTER TABLE "cinema"."release_history" DROP COLUMN "container";--> statement-breakpoint
DROP TYPE "cinema"."media_container";