CREATE TABLE "cinema"."new_season_queue" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"tmdb_series_id" integer NOT NULL,
	"season_number" integer NOT NULL,
	"episode_number" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "new_season_queue_user_episode_unique" UNIQUE("user_id","tmdb_series_id","season_number","episode_number")
);
--> statement-breakpoint
CREATE TABLE "cinema"."skipped_episodes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text,
	"tmdb_series_id" integer NOT NULL,
	"season_number" integer NOT NULL,
	"episode_number" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "cinema"."new_season_queue" ADD CONSTRAINT "new_season_queue_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cinema"."skipped_episodes" ADD CONSTRAINT "skipped_episodes_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "skipped_episodes_viewer_unique" ON "cinema"."skipped_episodes" USING btree ("user_id","tmdb_series_id","season_number","episode_number") WHERE "cinema"."skipped_episodes"."user_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "skipped_episodes_everyone_unique" ON "cinema"."skipped_episodes" USING btree ("tmdb_series_id","season_number","episode_number") WHERE "cinema"."skipped_episodes"."user_id" is null;