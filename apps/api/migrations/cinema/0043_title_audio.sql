CREATE TABLE "cinema"."title_audio" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" "cinema"."title_kind" NOT NULL,
	"tmdb_id" integer NOT NULL,
	"language" text NOT NULL,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "title_audio_tmdb_id_positive" CHECK ("cinema"."title_audio"."tmdb_id" > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "title_audio_kind_tmdb_id_unique" ON "cinema"."title_audio" USING btree ("kind","tmdb_id");