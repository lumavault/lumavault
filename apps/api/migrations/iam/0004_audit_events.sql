CREATE TYPE "iam"."audit_action" AS ENUM('instance.storage_limit_set', 'instance.library_cap_set', 'setup.complete', 'household.invite_create', 'household.invite_revoke', 'household.allowance_update', 'member.invite_create', 'member.invite_cancel', 'member.role_update', 'member.ownership_transfer', 'api_key.create', 'api_key.revoke', 'worker.run', 'user.password_set', 'auth.sign_in', 'auth.sign_in_failed', 'auth.magic_link_request', 'auth.password_reset_request', 'auth.password_reset', 'cinema.media_file_delete', 'cinema.media_file_evict', 'cinema.source_add', 'cinema.source_enable', 'cinema.source_remove');--> statement-breakpoint
CREATE TABLE "iam"."audit_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_user_id" text,
	"actor_email" text,
	"household_id" text,
	"action" "iam"."audit_action" NOT NULL,
	"target_type" text,
	"target_id" text,
	"before" jsonb,
	"after" jsonb,
	"request_id" text,
	"ip" text,
	"user_agent" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "iam"."audit_events" ADD CONSTRAINT "audit_events_actor_user_id_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "auth"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "iam"."audit_events" ADD CONSTRAINT "audit_events_household_id_organization_id_fk" FOREIGN KEY ("household_id") REFERENCES "auth"."organization"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_events_created_at_idx" ON "iam"."audit_events" USING btree ("created_at","id");--> statement-breakpoint
CREATE INDEX "audit_events_actor_idx" ON "iam"."audit_events" USING btree ("actor_user_id","created_at");