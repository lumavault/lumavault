CREATE TYPE "cinema"."playback_event_kind" AS ENUM('playback', 'offline_download');--> statement-breakpoint
CREATE TABLE "cinema"."evictions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"movie_id" uuid,
	"episode_id" uuid,
	"display_title" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"last_activity_at" timestamp with time zone NOT NULL,
	"evicted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "evictions_at_most_one_target" CHECK (not ("cinema"."evictions"."movie_id" is not null and "cinema"."evictions"."episode_id" is not null)),
	CONSTRAINT "evictions_size_bytes_nonnegative" CHECK ("cinema"."evictions"."size_bytes" >= 0)
);
--> statement-breakpoint
CREATE TABLE "cinema"."playback_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"movie_id" uuid,
	"episode_id" uuid,
	"media_file_id" uuid,
	"kind" "cinema"."playback_event_kind" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "playback_events_exactly_one_target" CHECK (("cinema"."playback_events"."movie_id" is not null) <> ("cinema"."playback_events"."episode_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "cinema"."evictions" ADD CONSTRAINT "evictions_movie_id_movies_id_fk" FOREIGN KEY ("movie_id") REFERENCES "cinema"."movies"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cinema"."evictions" ADD CONSTRAINT "evictions_episode_id_episodes_id_fk" FOREIGN KEY ("episode_id") REFERENCES "cinema"."episodes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cinema"."playback_events" ADD CONSTRAINT "playback_events_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cinema"."playback_events" ADD CONSTRAINT "playback_events_movie_id_movies_id_fk" FOREIGN KEY ("movie_id") REFERENCES "cinema"."movies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cinema"."playback_events" ADD CONSTRAINT "playback_events_episode_id_episodes_id_fk" FOREIGN KEY ("episode_id") REFERENCES "cinema"."episodes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cinema"."playback_events" ADD CONSTRAINT "playback_events_media_file_id_media_files_id_fk" FOREIGN KEY ("media_file_id") REFERENCES "cinema"."media_files"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "evictions_evicted_at_idx" ON "cinema"."evictions" USING btree ("evicted_at","id");--> statement-breakpoint
CREATE INDEX "playback_events_media_file_created_at_idx" ON "cinema"."playback_events" USING btree ("media_file_id","created_at" DESC NULLS LAST) WHERE "cinema"."playback_events"."media_file_id" is not null;