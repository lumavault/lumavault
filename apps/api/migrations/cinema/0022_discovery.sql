-- Hand-added: drizzle-kit does not emit extensions. people_name_trgm_idx needs pg_trgm.
CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
CREATE TYPE "cinema"."credit_role" AS ENUM('cast', 'director', 'creator');--> statement-breakpoint
CREATE TYPE "cinema"."title_kind" AS ENUM('movie', 'series');--> statement-breakpoint
CREATE TABLE "cinema"."credits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"person_id" uuid NOT NULL,
	"movie_id" uuid,
	"series_id" uuid,
	"role" "cinema"."credit_role" NOT NULL,
	"character" text,
	"position" integer NOT NULL,
	CONSTRAINT "credits_exactly_one_title" CHECK (("cinema"."credits"."movie_id" is not null) <> ("cinema"."credits"."series_id" is not null)),
	CONSTRAINT "credits_character_only_for_cast" CHECK ("cinema"."credits"."character" is null or "cinema"."credits"."role" = 'cast'),
	CONSTRAINT "credits_position_nonnegative" CHECK ("cinema"."credits"."position" >= 0)
);
--> statement-breakpoint
CREATE TABLE "cinema"."genres" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tmdb_id" integer NOT NULL,
	"name" text NOT NULL,
	CONSTRAINT "genres_tmdb_id_unique" UNIQUE("tmdb_id"),
	CONSTRAINT "genres_tmdb_id_positive" CHECK ("cinema"."genres"."tmdb_id" > 0),
	CONSTRAINT "genres_name_nonempty" CHECK (length(btrim("cinema"."genres"."name")) > 0)
);
--> statement-breakpoint
CREATE TABLE "cinema"."my_list" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"movie_id" uuid,
	"series_id" uuid,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "my_list_exactly_one_title" CHECK (("cinema"."my_list"."movie_id" is not null) <> ("cinema"."my_list"."series_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "cinema"."people" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tmdb_id" integer NOT NULL,
	"name" text NOT NULL,
	"photo_path" text,
	"photo_synced_path" text,
	"photo_failures" integer DEFAULT 0 NOT NULL,
	"photo_next_try_at" timestamp with time zone,
	"photo_gave_up_path" text,
	"photo_object_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "people_tmdb_id_unique" UNIQUE("tmdb_id"),
	CONSTRAINT "people_tmdb_id_positive" CHECK ("cinema"."people"."tmdb_id" > 0),
	CONSTRAINT "people_name_nonempty" CHECK (length(btrim("cinema"."people"."name")) > 0),
	CONSTRAINT "people_photo_failures_nonnegative" CHECK ("cinema"."people"."photo_failures" >= 0)
);
--> statement-breakpoint
CREATE TABLE "cinema"."similar_titles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"movie_id" uuid,
	"series_id" uuid,
	"position" integer NOT NULL,
	"kind" "cinema"."title_kind" NOT NULL,
	"tmdb_id" integer NOT NULL,
	"title" text NOT NULL,
	"year" integer,
	"overview" text DEFAULT '' NOT NULL,
	"poster_path" text,
	"backdrop_path" text,
	CONSTRAINT "similar_titles_exactly_one_title" CHECK (("cinema"."similar_titles"."movie_id" is not null) <> ("cinema"."similar_titles"."series_id" is not null)),
	CONSTRAINT "similar_titles_position_nonnegative" CHECK ("cinema"."similar_titles"."position" >= 0),
	CONSTRAINT "similar_titles_tmdb_id_positive" CHECK ("cinema"."similar_titles"."tmdb_id" > 0),
	CONSTRAINT "similar_titles_year_positive" CHECK ("cinema"."similar_titles"."year" is null or "cinema"."similar_titles"."year" > 0)
);
--> statement-breakpoint
CREATE TABLE "cinema"."title_genres" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"genre_id" uuid NOT NULL,
	"movie_id" uuid,
	"series_id" uuid,
	CONSTRAINT "title_genres_exactly_one_title" CHECK (("cinema"."title_genres"."movie_id" is not null) <> ("cinema"."title_genres"."series_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "cinema"."movies" ADD COLUMN "age_rating" text;--> statement-breakpoint
ALTER TABLE "cinema"."movies" ADD COLUMN "tmdb_score" real;--> statement-breakpoint
ALTER TABLE "cinema"."movies" ADD COLUMN "trailers" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "cinema"."movies" ADD COLUMN "details_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "cinema"."movies" ADD COLUMN "details_next_fetch_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cinema"."series" ADD COLUMN "age_rating" text;--> statement-breakpoint
ALTER TABLE "cinema"."series" ADD COLUMN "tmdb_score" real;--> statement-breakpoint
ALTER TABLE "cinema"."series" ADD COLUMN "trailers" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "cinema"."series" ADD COLUMN "details_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "cinema"."series" ADD COLUMN "details_next_fetch_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cinema"."credits" ADD CONSTRAINT "credits_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "cinema"."people"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cinema"."credits" ADD CONSTRAINT "credits_movie_id_movies_id_fk" FOREIGN KEY ("movie_id") REFERENCES "cinema"."movies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cinema"."credits" ADD CONSTRAINT "credits_series_id_series_id_fk" FOREIGN KEY ("series_id") REFERENCES "cinema"."series"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cinema"."my_list" ADD CONSTRAINT "my_list_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cinema"."my_list" ADD CONSTRAINT "my_list_movie_id_movies_id_fk" FOREIGN KEY ("movie_id") REFERENCES "cinema"."movies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cinema"."my_list" ADD CONSTRAINT "my_list_series_id_series_id_fk" FOREIGN KEY ("series_id") REFERENCES "cinema"."series"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cinema"."people" ADD CONSTRAINT "people_photo_object_id_object_claims_object_id_fk" FOREIGN KEY ("photo_object_id") REFERENCES "iam"."object_claims"("object_id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cinema"."similar_titles" ADD CONSTRAINT "similar_titles_movie_id_movies_id_fk" FOREIGN KEY ("movie_id") REFERENCES "cinema"."movies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cinema"."similar_titles" ADD CONSTRAINT "similar_titles_series_id_series_id_fk" FOREIGN KEY ("series_id") REFERENCES "cinema"."series"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cinema"."title_genres" ADD CONSTRAINT "title_genres_genre_id_genres_id_fk" FOREIGN KEY ("genre_id") REFERENCES "cinema"."genres"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cinema"."title_genres" ADD CONSTRAINT "title_genres_movie_id_movies_id_fk" FOREIGN KEY ("movie_id") REFERENCES "cinema"."movies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cinema"."title_genres" ADD CONSTRAINT "title_genres_series_id_series_id_fk" FOREIGN KEY ("series_id") REFERENCES "cinema"."series"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "credits_movie_person_role_unique" ON "cinema"."credits" USING btree ("movie_id","person_id","role") WHERE "cinema"."credits"."movie_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "credits_series_person_role_unique" ON "cinema"."credits" USING btree ("series_id","person_id","role") WHERE "cinema"."credits"."series_id" is not null;--> statement-breakpoint
CREATE INDEX "credits_person_id_idx" ON "cinema"."credits" USING btree ("person_id");--> statement-breakpoint
CREATE UNIQUE INDEX "my_list_user_movie_unique" ON "cinema"."my_list" USING btree ("user_id","movie_id") WHERE "cinema"."my_list"."movie_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "my_list_user_series_unique" ON "cinema"."my_list" USING btree ("user_id","series_id") WHERE "cinema"."my_list"."series_id" is not null;--> statement-breakpoint
CREATE INDEX "my_list_user_added_at_idx" ON "cinema"."my_list" USING btree ("user_id","added_at","id");--> statement-breakpoint
CREATE INDEX "people_name_trgm_idx" ON "cinema"."people" USING gin ("name" gin_trgm_ops);--> statement-breakpoint
CREATE UNIQUE INDEX "similar_titles_movie_position_unique" ON "cinema"."similar_titles" USING btree ("movie_id","position") WHERE "cinema"."similar_titles"."movie_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "similar_titles_series_position_unique" ON "cinema"."similar_titles" USING btree ("series_id","position") WHERE "cinema"."similar_titles"."series_id" is not null;--> statement-breakpoint
CREATE INDEX "similar_titles_kind_tmdb_id_idx" ON "cinema"."similar_titles" USING btree ("kind","tmdb_id");--> statement-breakpoint
CREATE UNIQUE INDEX "title_genres_movie_genre_unique" ON "cinema"."title_genres" USING btree ("movie_id","genre_id") WHERE "cinema"."title_genres"."movie_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "title_genres_series_genre_unique" ON "cinema"."title_genres" USING btree ("series_id","genre_id") WHERE "cinema"."title_genres"."series_id" is not null;--> statement-breakpoint
CREATE INDEX "title_genres_genre_id_idx" ON "cinema"."title_genres" USING btree ("genre_id");--> statement-breakpoint
CREATE INDEX "movies_details_never_fetched_idx" ON "cinema"."movies" USING btree ("created_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "cinema"."movies"."details_next_fetch_at" is null;--> statement-breakpoint
CREATE INDEX "movies_details_next_fetch_at_idx" ON "cinema"."movies" USING btree ("details_next_fetch_at") WHERE "cinema"."movies"."details_next_fetch_at" is not null;--> statement-breakpoint
CREATE INDEX "series_details_never_fetched_idx" ON "cinema"."series" USING btree ("created_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "cinema"."series"."details_next_fetch_at" is null;--> statement-breakpoint
CREATE INDEX "series_details_next_fetch_at_idx" ON "cinema"."series" USING btree ("details_next_fetch_at") WHERE "cinema"."series"."details_next_fetch_at" is not null;--> statement-breakpoint
ALTER TABLE "cinema"."movies" ADD CONSTRAINT "movies_age_rating_nonempty" CHECK ("cinema"."movies"."age_rating" is null or length(btrim("cinema"."movies"."age_rating")) > 0);--> statement-breakpoint
ALTER TABLE "cinema"."movies" ADD CONSTRAINT "movies_tmdb_score_range" CHECK ("cinema"."movies"."tmdb_score" is null or "cinema"."movies"."tmdb_score" between 0 and 10);--> statement-breakpoint
ALTER TABLE "cinema"."movies" ADD CONSTRAINT "movies_details_failures_nonnegative" CHECK ("cinema"."movies"."details_failures" >= 0);--> statement-breakpoint
ALTER TABLE "cinema"."series" ADD CONSTRAINT "series_age_rating_nonempty" CHECK ("cinema"."series"."age_rating" is null or length(btrim("cinema"."series"."age_rating")) > 0);--> statement-breakpoint
ALTER TABLE "cinema"."series" ADD CONSTRAINT "series_tmdb_score_range" CHECK ("cinema"."series"."tmdb_score" is null or "cinema"."series"."tmdb_score" between 0 and 10);--> statement-breakpoint
ALTER TABLE "cinema"."series" ADD CONSTRAINT "series_details_failures_nonnegative" CHECK ("cinema"."series"."details_failures" >= 0);