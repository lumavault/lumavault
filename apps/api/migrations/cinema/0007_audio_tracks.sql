CREATE TABLE "cinema"."audio_tracks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"media_file_id" uuid NOT NULL,
	"stream_index" integer NOT NULL,
	"language" text,
	"label" text DEFAULT '' NOT NULL,
	"codec" text DEFAULT '' NOT NULL,
	"channels" integer DEFAULT 2 NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"object_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audio_tracks_object_id_unique" UNIQUE("object_id"),
	CONSTRAINT "audio_tracks_stream_index_nonnegative" CHECK ("cinema"."audio_tracks"."stream_index" >= 0),
	CONSTRAINT "audio_tracks_channels_positive" CHECK ("cinema"."audio_tracks"."channels" > 0)
);
--> statement-breakpoint
ALTER TABLE "cinema"."audio_tracks" ADD CONSTRAINT "audio_tracks_media_file_id_media_files_id_fk" FOREIGN KEY ("media_file_id") REFERENCES "cinema"."media_files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cinema"."audio_tracks" ADD CONSTRAINT "audio_tracks_object_id_object_claims_object_id_fk" FOREIGN KEY ("object_id") REFERENCES "iam"."object_claims"("object_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "audio_tracks_media_file_stream_index_unique" ON "cinema"."audio_tracks" USING btree ("media_file_id","stream_index");--> statement-breakpoint
CREATE INDEX "audio_tracks_media_file_id_idx" ON "cinema"."audio_tracks" USING btree ("media_file_id");