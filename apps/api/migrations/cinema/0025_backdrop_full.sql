ALTER TABLE "cinema"."movies" ADD COLUMN "backdrop_full_synced_path" text;--> statement-breakpoint
ALTER TABLE "cinema"."movies" ADD COLUMN "backdrop_full_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "cinema"."movies" ADD COLUMN "backdrop_full_next_try_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cinema"."movies" ADD COLUMN "backdrop_full_gave_up_path" text;--> statement-breakpoint
ALTER TABLE "cinema"."movies" ADD COLUMN "backdrop_full_object_id" text;--> statement-breakpoint
ALTER TABLE "cinema"."series" ADD COLUMN "backdrop_full_synced_path" text;--> statement-breakpoint
ALTER TABLE "cinema"."series" ADD COLUMN "backdrop_full_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "cinema"."series" ADD COLUMN "backdrop_full_next_try_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cinema"."series" ADD COLUMN "backdrop_full_gave_up_path" text;--> statement-breakpoint
ALTER TABLE "cinema"."series" ADD COLUMN "backdrop_full_object_id" text;--> statement-breakpoint
ALTER TABLE "cinema"."movies" ADD CONSTRAINT "movies_backdrop_full_object_id_object_claims_object_id_fk" FOREIGN KEY ("backdrop_full_object_id") REFERENCES "iam"."object_claims"("object_id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cinema"."series" ADD CONSTRAINT "series_backdrop_full_object_id_object_claims_object_id_fk" FOREIGN KEY ("backdrop_full_object_id") REFERENCES "iam"."object_claims"("object_id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cinema"."movies" ADD CONSTRAINT "movies_backdrop_full_failures_nonnegative" CHECK ("cinema"."movies"."backdrop_full_failures" >= 0);--> statement-breakpoint
ALTER TABLE "cinema"."series" ADD CONSTRAINT "series_backdrop_full_failures_nonnegative" CHECK ("cinema"."series"."backdrop_full_failures" >= 0);