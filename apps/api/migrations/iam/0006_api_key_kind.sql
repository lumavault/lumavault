CREATE TYPE "iam"."api_key_kind" AS ENUM('super_admin', 'downloader');--> statement-breakpoint
-- Keys made before kinds existed act as their Super-Admin owner, so they become Super-Admin keys.
ALTER TABLE "iam"."api_keys" ADD COLUMN "kind" "iam"."api_key_kind" NOT NULL DEFAULT 'super_admin';--> statement-breakpoint
ALTER TABLE "iam"."api_keys" ALTER COLUMN "kind" DROP DEFAULT;
