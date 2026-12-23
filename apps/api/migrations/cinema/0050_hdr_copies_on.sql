-- HDR films now also get HEVC copies. A rule change clears the failed kinds, so the backfill tries
-- those copies again.
UPDATE "cinema"."media_files" SET "failed_copy_kinds" = '{}' WHERE "failed_copy_kinds" <> '{}';
