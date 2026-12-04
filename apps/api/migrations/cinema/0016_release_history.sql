CREATE TYPE "cinema"."release_history_status" AS ENUM('good', 'bad');--> statement-breakpoint
CREATE TABLE "cinema"."release_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tmdb_movie_id" integer,
	"tmdb_series_id" integer,
	"season_number" integer,
	"info_hash" text NOT NULL,
	"status" "cinema"."release_history_status" NOT NULL,
	"success_count" integer DEFAULT 0 NOT NULL,
	"failure_count" integer DEFAULT 0 NOT NULL,
	"stall_count" integer DEFAULT 0 NOT NULL,
	"last_used_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source_id" uuid,
	"trackers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"pack_scope" text,
	"matched_preset" "cinema"."quality_preset",
	"video_codec" text,
	"container" text,
	"release_type" text,
	"release_group" text,
	"binge_group" text,
	"serving_format" "cinema"."relay_stream_format",
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "release_history_exactly_one_target" CHECK (("cinema"."release_history"."tmdb_movie_id" is not null and "cinema"."release_history"."tmdb_series_id" is null and "cinema"."release_history"."season_number" is null)
        or ("cinema"."release_history"."tmdb_movie_id" is null and "cinema"."release_history"."tmdb_series_id" is not null)),
	CONSTRAINT "release_history_tmdb_movie_id_positive" CHECK ("cinema"."release_history"."tmdb_movie_id" is null or "cinema"."release_history"."tmdb_movie_id" > 0),
	CONSTRAINT "release_history_tmdb_series_id_positive" CHECK ("cinema"."release_history"."tmdb_series_id" is null or "cinema"."release_history"."tmdb_series_id" > 0),
	CONSTRAINT "release_history_season_number_nonnegative" CHECK ("cinema"."release_history"."season_number" is null or "cinema"."release_history"."season_number" >= 0),
	CONSTRAINT "release_history_counts_nonnegative" CHECK ("cinema"."release_history"."success_count" >= 0 and "cinema"."release_history"."failure_count" >= 0 and "cinema"."release_history"."stall_count" >= 0),
	CONSTRAINT "release_history_info_hash_valid" CHECK ("cinema"."release_history"."info_hash" ~ '^[0-9a-f]{40}$'),
	CONSTRAINT "release_history_pack_scope_valid" CHECK ("cinema"."release_history"."pack_scope" is null or "cinema"."release_history"."pack_scope" in ('episode', 'season', 'series'))
);
--> statement-breakpoint
ALTER TABLE "cinema"."release_history" ADD CONSTRAINT "release_history_source_id_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "cinema"."sources"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "release_history_movie_hash_unique" ON "cinema"."release_history" USING btree ("tmdb_movie_id","info_hash") WHERE "cinema"."release_history"."tmdb_movie_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "release_history_series_season_hash_unique" ON "cinema"."release_history" USING btree ("tmdb_series_id","season_number","info_hash") WHERE "cinema"."release_history"."tmdb_series_id" is not null and "cinema"."release_history"."season_number" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "release_history_series_pack_hash_unique" ON "cinema"."release_history" USING btree ("tmdb_series_id","info_hash") WHERE "cinema"."release_history"."tmdb_series_id" is not null and "cinema"."release_history"."season_number" is null;--> statement-breakpoint
CREATE INDEX "release_history_series_status_last_used_idx" ON "cinema"."release_history" USING btree ("tmdb_series_id","status","last_used_at" DESC NULLS LAST) WHERE "cinema"."release_history"."tmdb_series_id" is not null;