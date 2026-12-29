CREATE TYPE "cinema"."upcoming_series_status" AS ENUM('returning', 'planned', 'in_production', 'ended', 'canceled', 'pilot');--> statement-breakpoint
CREATE TABLE "cinema"."upcoming_series" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tmdb_id" integer NOT NULL,
	"title" text NOT NULL,
	"poster_path" text,
	"status" "cinema"."upcoming_series_status",
	"due_at" timestamp with time zone DEFAULT now() NOT NULL,
	"episodes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"baseline_seasons" integer[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "upcoming_series_tmdb_id_positive" CHECK ("cinema"."upcoming_series"."tmdb_id" > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "upcoming_series_tmdb_id_unique" ON "cinema"."upcoming_series" USING btree ("tmdb_id");--> statement-breakpoint
CREATE INDEX "upcoming_series_due_at_idx" ON "cinema"."upcoming_series" USING btree ("due_at");