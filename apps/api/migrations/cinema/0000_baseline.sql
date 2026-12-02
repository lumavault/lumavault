CREATE TYPE "cinema"."media_container" AS ENUM('mp4', 'mov');--> statement-breakpoint
CREATE TYPE "cinema"."media_file_kind" AS ENUM('original');--> statement-breakpoint
CREATE TABLE "cinema"."episodes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"series_id" uuid NOT NULL,
	"tmdb_id" integer NOT NULL,
	"season_number" integer NOT NULL,
	"episode_number" integer NOT NULL,
	"title" text NOT NULL,
	"overview" text DEFAULT '' NOT NULL,
	"runtime_minutes" integer,
	"air_date" date,
	"still_path" text,
	"still_synced_path" text,
	"still_object_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "episodes_tmdb_id_unique" UNIQUE("tmdb_id"),
	CONSTRAINT "episodes_tmdb_id_positive" CHECK ("cinema"."episodes"."tmdb_id" > 0),
	CONSTRAINT "episodes_season_number_nonnegative" CHECK ("cinema"."episodes"."season_number" >= 0),
	CONSTRAINT "episodes_episode_number_positive" CHECK ("cinema"."episodes"."episode_number" >= 1),
	CONSTRAINT "episodes_runtime_minutes_positive" CHECK ("cinema"."episodes"."runtime_minutes" is null or "cinema"."episodes"."runtime_minutes" > 0)
);
--> statement-breakpoint
CREATE TABLE "cinema"."media_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"object_id" text NOT NULL,
	"filename" text NOT NULL,
	"movie_id" uuid,
	"episode_id" uuid,
	"kind" "cinema"."media_file_kind" DEFAULT 'original' NOT NULL,
	"container" "cinema"."media_container" NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "media_files_object_id_unique" UNIQUE("object_id"),
	CONSTRAINT "media_files_at_most_one_target" CHECK (not ("cinema"."media_files"."movie_id" is not null and "cinema"."media_files"."episode_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "cinema"."movies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tmdb_id" integer NOT NULL,
	"title" text NOT NULL,
	"overview" text DEFAULT '' NOT NULL,
	"release_year" integer,
	"runtime_minutes" integer,
	"poster_path" text,
	"backdrop_path" text,
	"poster_synced_path" text,
	"backdrop_synced_path" text,
	"poster_object_id" text,
	"backdrop_object_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "movies_tmdb_id_unique" UNIQUE("tmdb_id"),
	CONSTRAINT "movies_tmdb_id_positive" CHECK ("cinema"."movies"."tmdb_id" > 0),
	CONSTRAINT "movies_release_year_positive" CHECK ("cinema"."movies"."release_year" is null or "cinema"."movies"."release_year" > 0),
	CONSTRAINT "movies_runtime_minutes_positive" CHECK ("cinema"."movies"."runtime_minutes" is null or "cinema"."movies"."runtime_minutes" > 0)
);
--> statement-breakpoint
CREATE TABLE "cinema"."series" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tmdb_id" integer NOT NULL,
	"title" text NOT NULL,
	"overview" text DEFAULT '' NOT NULL,
	"first_air_year" integer,
	"poster_path" text,
	"backdrop_path" text,
	"poster_synced_path" text,
	"backdrop_synced_path" text,
	"poster_object_id" text,
	"backdrop_object_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "series_tmdb_id_unique" UNIQUE("tmdb_id"),
	CONSTRAINT "series_tmdb_id_positive" CHECK ("cinema"."series"."tmdb_id" > 0),
	CONSTRAINT "series_first_air_year_positive" CHECK ("cinema"."series"."first_air_year" is null or "cinema"."series"."first_air_year" > 0)
);
--> statement-breakpoint
CREATE TABLE "cinema"."watch_progress" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"movie_id" uuid,
	"episode_id" uuid,
	"position_ms" bigint DEFAULT '0' NOT NULL,
	"duration_ms" bigint DEFAULT '0' NOT NULL,
	"finished" boolean DEFAULT false NOT NULL,
	"watch_count" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "watch_progress_exactly_one_target" CHECK (("cinema"."watch_progress"."movie_id" is not null) <> ("cinema"."watch_progress"."episode_id" is not null)),
	CONSTRAINT "watch_progress_position_ms_nonnegative" CHECK ("cinema"."watch_progress"."position_ms" >= 0),
	CONSTRAINT "watch_progress_duration_ms_nonnegative" CHECK ("cinema"."watch_progress"."duration_ms" >= 0),
	CONSTRAINT "watch_progress_watch_count_nonnegative" CHECK ("cinema"."watch_progress"."watch_count" >= 0)
);
--> statement-breakpoint
ALTER TABLE "cinema"."episodes" ADD CONSTRAINT "episodes_series_id_series_id_fk" FOREIGN KEY ("series_id") REFERENCES "cinema"."series"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cinema"."episodes" ADD CONSTRAINT "episodes_still_object_id_object_claims_object_id_fk" FOREIGN KEY ("still_object_id") REFERENCES "iam"."object_claims"("object_id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cinema"."media_files" ADD CONSTRAINT "media_files_object_id_object_claims_object_id_fk" FOREIGN KEY ("object_id") REFERENCES "iam"."object_claims"("object_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cinema"."media_files" ADD CONSTRAINT "media_files_movie_id_movies_id_fk" FOREIGN KEY ("movie_id") REFERENCES "cinema"."movies"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cinema"."media_files" ADD CONSTRAINT "media_files_episode_id_episodes_id_fk" FOREIGN KEY ("episode_id") REFERENCES "cinema"."episodes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cinema"."movies" ADD CONSTRAINT "movies_poster_object_id_object_claims_object_id_fk" FOREIGN KEY ("poster_object_id") REFERENCES "iam"."object_claims"("object_id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cinema"."movies" ADD CONSTRAINT "movies_backdrop_object_id_object_claims_object_id_fk" FOREIGN KEY ("backdrop_object_id") REFERENCES "iam"."object_claims"("object_id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cinema"."series" ADD CONSTRAINT "series_poster_object_id_object_claims_object_id_fk" FOREIGN KEY ("poster_object_id") REFERENCES "iam"."object_claims"("object_id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cinema"."series" ADD CONSTRAINT "series_backdrop_object_id_object_claims_object_id_fk" FOREIGN KEY ("backdrop_object_id") REFERENCES "iam"."object_claims"("object_id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cinema"."watch_progress" ADD CONSTRAINT "watch_progress_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cinema"."watch_progress" ADD CONSTRAINT "watch_progress_movie_id_movies_id_fk" FOREIGN KEY ("movie_id") REFERENCES "cinema"."movies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cinema"."watch_progress" ADD CONSTRAINT "watch_progress_episode_id_episodes_id_fk" FOREIGN KEY ("episode_id") REFERENCES "cinema"."episodes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "episodes_series_season_episode_unique" ON "cinema"."episodes" USING btree ("series_id","season_number","episode_number");--> statement-breakpoint
CREATE UNIQUE INDEX "media_files_one_original_per_movie" ON "cinema"."media_files" USING btree ("movie_id") WHERE "cinema"."media_files"."movie_id" is not null and "cinema"."media_files"."kind" = 'original';--> statement-breakpoint
CREATE UNIQUE INDEX "media_files_one_original_per_episode" ON "cinema"."media_files" USING btree ("episode_id") WHERE "cinema"."media_files"."episode_id" is not null and "cinema"."media_files"."kind" = 'original';--> statement-breakpoint
CREATE INDEX "media_files_unmatched_added_at_idx" ON "cinema"."media_files" USING btree ("added_at","id") WHERE "cinema"."media_files"."movie_id" is null and "cinema"."media_files"."episode_id" is null;--> statement-breakpoint
CREATE INDEX "movies_created_at_id_idx" ON "cinema"."movies" USING btree ("created_at","id");--> statement-breakpoint
CREATE INDEX "series_created_at_id_idx" ON "cinema"."series" USING btree ("created_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "watch_progress_user_movie_unique" ON "cinema"."watch_progress" USING btree ("user_id","movie_id") WHERE "cinema"."watch_progress"."movie_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "watch_progress_user_episode_unique" ON "cinema"."watch_progress" USING btree ("user_id","episode_id") WHERE "cinema"."watch_progress"."episode_id" is not null;--> statement-breakpoint
CREATE INDEX "watch_progress_user_updated_at_idx" ON "cinema"."watch_progress" USING btree ("user_id","updated_at");