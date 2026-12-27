CREATE TYPE "cinema"."title_availability_answer" AS ENUM('unchecked', 'yes', 'no');--> statement-breakpoint
CREATE TABLE "cinema"."title_availability" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" "cinema"."title_kind" NOT NULL,
	"tmdb_id" integer NOT NULL,
	"answer" "cinema"."title_availability_answer" DEFAULT 'unchecked' NOT NULL,
	"checked_at" timestamp with time zone,
	"due_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "title_availability_tmdb_id_positive" CHECK ("cinema"."title_availability"."tmdb_id" > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "title_availability_kind_tmdb_id_unique" ON "cinema"."title_availability" USING btree ("kind","tmdb_id");--> statement-breakpoint
CREATE INDEX "title_availability_due_at_idx" ON "cinema"."title_availability" USING btree ("due_at");