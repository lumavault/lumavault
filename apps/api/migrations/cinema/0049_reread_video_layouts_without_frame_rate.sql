-- Video layouts saved before frame rate was read have none, and Apple players never start an
-- HDR video whose playlist line lacks one. Deleting them makes the layout sweep, or the next
-- play, read each video again and save its frame rate.
DELETE FROM "cinema"."object_layouts" WHERE "video_range" IS NOT NULL AND "frame_rate" IS NULL;
