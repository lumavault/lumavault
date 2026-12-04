CREATE TABLE "iam"."shared_library_caps" (
	"app" "iam"."app" PRIMARY KEY NOT NULL,
	"cap_bytes" bigint NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shared_library_caps_cap_bytes_nonnegative" CHECK ("iam"."shared_library_caps"."cap_bytes" >= 0)
);
--> statement-breakpoint
ALTER TABLE "iam"."instance_settings" DROP CONSTRAINT "instance_settings_cinema_library_cap_bytes_nonnegative";--> statement-breakpoint
ALTER TABLE "iam"."instance_settings" ADD COLUMN "storage_limit_bytes" bigint;--> statement-breakpoint
INSERT INTO "iam"."shared_library_caps" ("app", "cap_bytes")
SELECT 'cinema', "cinema_library_cap_bytes" FROM "iam"."instance_settings"
WHERE "cinema_library_cap_bytes" IS NOT NULL;--> statement-breakpoint
UPDATE "iam"."households"
SET "storage_cap_bytes" = "used_bytes" + "reserved_bytes"
WHERE "storage_cap_bytes" < "used_bytes" + "reserved_bytes";--> statement-breakpoint
UPDATE "iam"."shared_library_caps" AS c
SET "cap_bytes" = h."held_bytes"
FROM (
	SELECT "app", sum("bytes") AS "held_bytes" FROM (
		SELECT "app", "bytes" FROM "iam"."object_claims"
		WHERE "household_id" IS NULL AND "released_at" IS NULL
		UNION ALL
		SELECT "app", "bytes" FROM "iam"."upload_reservations"
		WHERE "household_id" IS NULL AND "status" = 'pending'
	) AS shared
	GROUP BY "app"
) AS h
WHERE c."app" = h."app" AND c."cap_bytes" < h."held_bytes";--> statement-breakpoint
ALTER TABLE "iam"."instance_settings" DROP COLUMN "cinema_library_cap_bytes";--> statement-breakpoint
ALTER TABLE "iam"."instance_settings" ADD CONSTRAINT "instance_settings_storage_limit_bytes_nonnegative" CHECK ("iam"."instance_settings"."storage_limit_bytes" >= 0);