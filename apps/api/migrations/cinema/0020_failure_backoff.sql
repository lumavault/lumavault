ALTER TABLE "cinema"."episodes" ADD COLUMN "still_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "cinema"."episodes" ADD COLUMN "still_next_try_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cinema"."episodes" ADD COLUMN "still_gave_up_path" text;--> statement-breakpoint
ALTER TABLE "cinema"."media_files" ADD COLUMN "match_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "cinema"."media_files" ADD COLUMN "next_match_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cinema"."movies" ADD COLUMN "poster_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "cinema"."movies" ADD COLUMN "poster_next_try_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cinema"."movies" ADD COLUMN "poster_gave_up_path" text;--> statement-breakpoint
ALTER TABLE "cinema"."movies" ADD COLUMN "backdrop_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "cinema"."movies" ADD COLUMN "backdrop_next_try_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cinema"."movies" ADD COLUMN "backdrop_gave_up_path" text;--> statement-breakpoint
ALTER TABLE "cinema"."series" ADD COLUMN "poster_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "cinema"."series" ADD COLUMN "poster_next_try_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cinema"."series" ADD COLUMN "poster_gave_up_path" text;--> statement-breakpoint
ALTER TABLE "cinema"."series" ADD COLUMN "backdrop_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "cinema"."series" ADD COLUMN "backdrop_next_try_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cinema"."series" ADD COLUMN "backdrop_gave_up_path" text;--> statement-breakpoint
ALTER TABLE "cinema"."download_jobs" ADD COLUMN "rank_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "cinema"."download_jobs" ADD COLUMN "next_rank_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cinema"."episodes" ADD CONSTRAINT "episodes_still_failures_nonnegative" CHECK ("cinema"."episodes"."still_failures" >= 0);--> statement-breakpoint
ALTER TABLE "cinema"."media_files" ADD CONSTRAINT "media_files_match_failures_nonnegative" CHECK ("cinema"."media_files"."match_failures" >= 0);--> statement-breakpoint
ALTER TABLE "cinema"."movies" ADD CONSTRAINT "movies_poster_failures_nonnegative" CHECK ("cinema"."movies"."poster_failures" >= 0);--> statement-breakpoint
ALTER TABLE "cinema"."movies" ADD CONSTRAINT "movies_backdrop_failures_nonnegative" CHECK ("cinema"."movies"."backdrop_failures" >= 0);--> statement-breakpoint
ALTER TABLE "cinema"."series" ADD CONSTRAINT "series_poster_failures_nonnegative" CHECK ("cinema"."series"."poster_failures" >= 0);--> statement-breakpoint
ALTER TABLE "cinema"."series" ADD CONSTRAINT "series_backdrop_failures_nonnegative" CHECK ("cinema"."series"."backdrop_failures" >= 0);--> statement-breakpoint
ALTER TABLE "cinema"."download_jobs" ADD CONSTRAINT "download_jobs_rank_failures_nonnegative" CHECK ("cinema"."download_jobs"."rank_failures" >= 0);