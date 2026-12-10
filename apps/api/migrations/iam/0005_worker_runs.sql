CREATE TYPE "iam"."worker_run_status" AS ENUM('succeeded', 'failed');--> statement-breakpoint
CREATE TYPE "iam"."worker_run_trigger" AS ENUM('scheduled', 'manual');--> statement-breakpoint
CREATE TABLE "iam"."worker_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"worker_id" text NOT NULL,
	"trigger" "iam"."worker_run_trigger" NOT NULL,
	"status" "iam"."worker_run_status" NOT NULL,
	"summary" text NOT NULL,
	"actor_user_id" text,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "iam"."worker_runs" ADD CONSTRAINT "worker_runs_actor_user_id_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "auth"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "worker_runs_worker_started_idx" ON "iam"."worker_runs" USING btree ("worker_id","started_at");