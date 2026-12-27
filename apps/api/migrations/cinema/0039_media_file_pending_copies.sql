ALTER TABLE "cinema"."media_files" ADD COLUMN "pending_copy_kinds" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "cinema"."media_files" ALTER COLUMN "pending_copy_kinds" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "cinema"."media_files" ADD COLUMN "pending_copies_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cinema"."media_files" ADD CONSTRAINT "media_files_pending_copy_kinds_known" CHECK ("cinema"."media_files"."pending_copy_kinds" <@ array['h264_1080p', 'h264_720p', 'h264_480p', 'hevc_4k']::text[]);
