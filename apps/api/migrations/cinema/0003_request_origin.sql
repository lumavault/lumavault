CREATE TYPE "cinema"."request_origin" AS ENUM('viewer', 'automatic');--> statement-breakpoint
ALTER TABLE "cinema"."requests" ADD COLUMN "origin" "cinema"."request_origin" DEFAULT 'viewer' NOT NULL;