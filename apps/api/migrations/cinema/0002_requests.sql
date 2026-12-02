CREATE TYPE "cinema"."download_job_status" AS ENUM('queued', 'downloading', 'ready', 'unavailable', 'cancelled');--> statement-breakpoint
CREATE TYPE "cinema"."request_mode" AS ENUM('when_ready');--> statement-breakpoint
CREATE TYPE "cinema"."request_priority" AS ENUM('high', 'medium', 'low');--> statement-breakpoint
CREATE TABLE "cinema"."download_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tmdb_movie_id" integer,
	"tmdb_series_id" integer,
	"season_number" integer,
	"episode_number" integer,
	"display_title" text NOT NULL,
	"priority" "cinema"."request_priority" NOT NULL,
	"status" "cinema"."download_job_status" DEFAULT 'queued' NOT NULL,
	"candidates" jsonb,
	"attempts" integer DEFAULT 0 NOT NULL,
	"downloaded_bytes" bigint DEFAULT '0' NOT NULL,
	"total_bytes" bigint,
	"error" text,
	"lease_token" uuid,
	"lease_expires_at" timestamp with time zone,
	"media_file_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "download_jobs_exactly_one_target" CHECK (("cinema"."download_jobs"."tmdb_movie_id" is not null and "cinema"."download_jobs"."tmdb_series_id" is null and "cinema"."download_jobs"."season_number" is null and "cinema"."download_jobs"."episode_number" is null)
        or ("cinema"."download_jobs"."tmdb_movie_id" is null and "cinema"."download_jobs"."tmdb_series_id" is not null and "cinema"."download_jobs"."season_number" is not null and "cinema"."download_jobs"."episode_number" is not null)),
	CONSTRAINT "download_jobs_tmdb_movie_id_positive" CHECK ("cinema"."download_jobs"."tmdb_movie_id" is null or "cinema"."download_jobs"."tmdb_movie_id" > 0),
	CONSTRAINT "download_jobs_tmdb_series_id_positive" CHECK ("cinema"."download_jobs"."tmdb_series_id" is null or "cinema"."download_jobs"."tmdb_series_id" > 0),
	CONSTRAINT "download_jobs_season_number_nonnegative" CHECK ("cinema"."download_jobs"."season_number" is null or "cinema"."download_jobs"."season_number" >= 0),
	CONSTRAINT "download_jobs_episode_number_positive" CHECK ("cinema"."download_jobs"."episode_number" is null or "cinema"."download_jobs"."episode_number" >= 1),
	CONSTRAINT "download_jobs_attempts_range" CHECK ("cinema"."download_jobs"."attempts" between 0 and 3),
	CONSTRAINT "download_jobs_downloaded_bytes_nonnegative" CHECK ("cinema"."download_jobs"."downloaded_bytes" >= 0),
	CONSTRAINT "download_jobs_total_bytes_nonnegative" CHECK ("cinema"."download_jobs"."total_bytes" is null or "cinema"."download_jobs"."total_bytes" >= 0)
);
--> statement-breakpoint
CREATE TABLE "cinema"."requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"job_id" uuid NOT NULL,
	"priority" "cinema"."request_priority" NOT NULL,
	"mode" "cinema"."request_mode" DEFAULT 'when_ready' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "requests_user_job_unique" UNIQUE("user_id","job_id")
);
--> statement-breakpoint
ALTER TABLE "cinema"."download_jobs" ADD CONSTRAINT "download_jobs_media_file_id_media_files_id_fk" FOREIGN KEY ("media_file_id") REFERENCES "cinema"."media_files"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cinema"."requests" ADD CONSTRAINT "requests_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cinema"."requests" ADD CONSTRAINT "requests_job_id_download_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "cinema"."download_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "download_jobs_one_active_per_movie" ON "cinema"."download_jobs" USING btree ("tmdb_movie_id") WHERE "cinema"."download_jobs"."tmdb_movie_id" is not null and "cinema"."download_jobs"."status" in ('queued', 'downloading');--> statement-breakpoint
CREATE UNIQUE INDEX "download_jobs_one_active_per_episode" ON "cinema"."download_jobs" USING btree ("tmdb_series_id","season_number","episode_number") WHERE "cinema"."download_jobs"."tmdb_series_id" is not null and "cinema"."download_jobs"."status" in ('queued', 'downloading');--> statement-breakpoint
CREATE INDEX "download_jobs_claim_idx" ON "cinema"."download_jobs" USING btree ("priority","created_at") WHERE "cinema"."download_jobs"."status" = 'queued';--> statement-breakpoint
CREATE INDEX "download_jobs_created_at_idx" ON "cinema"."download_jobs" USING btree ("created_at","id");--> statement-breakpoint
CREATE INDEX "requests_job_id_idx" ON "cinema"."requests" USING btree ("job_id");