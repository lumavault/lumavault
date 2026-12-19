CREATE TABLE "cinema"."video_variants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"media_file_id" uuid NOT NULL,
	"object_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "video_variants_object_id_unique" UNIQUE("object_id")
);
--> statement-breakpoint
ALTER TABLE "cinema"."media_files" DROP CONSTRAINT "media_files_hls_video_object_id_unique";--> statement-breakpoint
ALTER TABLE "cinema"."media_files" DROP CONSTRAINT "media_files_hls_video_object_id_object_claims_object_id_fk";
--> statement-breakpoint
ALTER TABLE "cinema"."audio_tracks" ADD COLUMN "aac_fallback_object_id" text;--> statement-breakpoint
ALTER TABLE "cinema"."video_variants" ADD CONSTRAINT "video_variants_media_file_id_media_files_id_fk" FOREIGN KEY ("media_file_id") REFERENCES "cinema"."media_files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cinema"."video_variants" ADD CONSTRAINT "video_variants_object_id_object_claims_object_id_fk" FOREIGN KEY ("object_id") REFERENCES "iam"."object_claims"("object_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "video_variants_media_file_id_idx" ON "cinema"."video_variants" USING btree ("media_file_id","created_at");--> statement-breakpoint
ALTER TABLE "cinema"."audio_tracks" ADD CONSTRAINT "audio_tracks_aac_fallback_object_id_object_claims_object_id_fk" FOREIGN KEY ("aac_fallback_object_id") REFERENCES "iam"."object_claims"("object_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
INSERT INTO "cinema"."video_variants" ("media_file_id", "object_id", "created_at")
SELECT "id", "hls_video_object_id", "added_at" FROM "cinema"."media_files"
WHERE "hls_video_object_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "cinema"."media_files" DROP COLUMN "hls_video_object_id";--> statement-breakpoint
ALTER TABLE "cinema"."audio_tracks" ADD CONSTRAINT "audio_tracks_aac_fallback_object_id_unique" UNIQUE("aac_fallback_object_id");--> statement-breakpoint
ALTER TABLE "cinema"."audio_tracks" ADD CONSTRAINT "audio_tracks_fallback_needs_object" CHECK ("cinema"."audio_tracks"."aac_fallback_object_id" is null or "cinema"."audio_tracks"."object_id" is not null);