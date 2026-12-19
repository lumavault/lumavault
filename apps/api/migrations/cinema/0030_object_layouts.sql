CREATE TYPE "cinema"."video_range" AS ENUM('sdr', 'pq', 'hlg');--> statement-breakpoint
CREATE TABLE "cinema"."object_layouts" (
	"object_id" text PRIMARY KEY NOT NULL,
	"size_bytes" bigint NOT NULL,
	"init_length" integer,
	"codec" text,
	"width" integer,
	"height" integer,
	"video_range" "cinema"."video_range",
	"fragments" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "cinema"."object_layouts" ADD CONSTRAINT "object_layouts_object_id_object_claims_object_id_fk" FOREIGN KEY ("object_id") REFERENCES "iam"."object_claims"("object_id") ON DELETE cascade ON UPDATE no action;