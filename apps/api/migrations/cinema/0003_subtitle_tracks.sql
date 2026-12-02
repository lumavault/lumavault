CREATE TABLE "cinema"."subtitle_tracks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"media_file_id" uuid NOT NULL,
	"object_id" text NOT NULL,
	"language" text,
	"label" text DEFAULT '' NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"is_forced" boolean DEFAULT false NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "subtitle_tracks_object_id_unique" UNIQUE("object_id"),
	CONSTRAINT "subtitle_tracks_language_nonempty" CHECK ("cinema"."subtitle_tracks"."language" is null or length(btrim("cinema"."subtitle_tracks"."language")) > 0)
);
--> statement-breakpoint
ALTER TABLE "cinema"."subtitle_tracks" ADD CONSTRAINT "subtitle_tracks_media_file_id_media_files_id_fk" FOREIGN KEY ("media_file_id") REFERENCES "cinema"."media_files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cinema"."subtitle_tracks" ADD CONSTRAINT "subtitle_tracks_object_id_object_claims_object_id_fk" FOREIGN KEY ("object_id") REFERENCES "iam"."object_claims"("object_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "subtitle_tracks_media_file_id_idx" ON "cinema"."subtitle_tracks" USING btree ("media_file_id");