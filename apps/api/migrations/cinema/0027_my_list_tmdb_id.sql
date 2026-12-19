-- Hand-written: re-keys My List by kind and TMDB ID and fills the new columns from each save's
-- movie or series, so every existing save is kept.
ALTER TABLE "cinema"."my_list" ADD COLUMN "kind" "cinema"."title_kind";--> statement-breakpoint
ALTER TABLE "cinema"."my_list" ADD COLUMN "tmdb_id" integer;--> statement-breakpoint
UPDATE "cinema"."my_list" AS l SET "kind" = 'movie', "tmdb_id" = m."tmdb_id" FROM "cinema"."movies" AS m WHERE m."id" = l."movie_id";--> statement-breakpoint
UPDATE "cinema"."my_list" AS l SET "kind" = 'series', "tmdb_id" = s."tmdb_id" FROM "cinema"."series" AS s WHERE s."id" = l."series_id";--> statement-breakpoint
ALTER TABLE "cinema"."my_list" ALTER COLUMN "kind" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "cinema"."my_list" ALTER COLUMN "tmdb_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "cinema"."my_list" ADD CONSTRAINT "my_list_tmdb_id_positive" CHECK ("cinema"."my_list"."tmdb_id" > 0);--> statement-breakpoint
CREATE UNIQUE INDEX "my_list_user_kind_tmdb_id_unique" ON "cinema"."my_list" USING btree ("user_id","kind","tmdb_id");--> statement-breakpoint
ALTER TABLE "cinema"."my_list" DROP CONSTRAINT "my_list_exactly_one_title";--> statement-breakpoint
ALTER TABLE "cinema"."my_list" DROP CONSTRAINT "my_list_movie_id_movies_id_fk";--> statement-breakpoint
ALTER TABLE "cinema"."my_list" DROP CONSTRAINT "my_list_series_id_series_id_fk";--> statement-breakpoint
DROP INDEX "cinema"."my_list_user_movie_unique";--> statement-breakpoint
DROP INDEX "cinema"."my_list_user_series_unique";--> statement-breakpoint
ALTER TABLE "cinema"."my_list" DROP COLUMN "movie_id";--> statement-breakpoint
ALTER TABLE "cinema"."my_list" DROP COLUMN "series_id";
