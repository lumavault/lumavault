-- Dropping the columns would lose track of a stored MP4, so this stops while any file has one.
-- Cinema's pending migrations run in one transaction, so stopping undoes all of them. Other
-- schemas' migrations may already be saved, so the error says to restore the dump first.
LOCK TABLE "cinema"."media_files" IN ACCESS EXCLUSIVE MODE;
--> statement-breakpoint
DO $$
DECLARE
  stored bigint;
BEGIN
  SELECT count(*) INTO stored FROM "cinema"."media_files" WHERE "object_id" IS NOT NULL;
  IF stored > 0 THEN
    RAISE EXCEPTION '% media file(s) still store a whole MP4, so Cinema was not changed. Restore the pre-migration dump and start the previous version. Run its delete-duplicate-mp4s command with --delete, then use the Portal to delete any file whose MP4 it kept. Then upgrade again.', stored;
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