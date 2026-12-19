-- Art was copied at TMDB original size. Forgetting which path each slot synced makes the art
-- worker copy every image again at its fixed size tier and release the original.
UPDATE "cinema"."movies" SET "poster_synced_path" = NULL, "backdrop_synced_path" = NULL;--> statement-breakpoint
UPDATE "cinema"."series" SET "poster_synced_path" = NULL, "backdrop_synced_path" = NULL;--> statement-breakpoint
UPDATE "cinema"."episodes" SET "still_synced_path" = NULL;
