-- ADR-0019 (release one, step 6): AI consent modes. Expand only: one new table, six new columns, four checks and four
-- indexes; no data rewritten. ai_consent holds a person's consent ("Ask once" for one source, "Standing approval" for the
-- workspace) to send to one provider within a stated scope; at most one in force per person, provider and subject (two
-- partial unique indexes, because a workspace subject has no id). ai_preview and ai_usage record the consent a call was
-- sent under and how the person asked (consent_mode); every existing row gets 'every_request' from the column default,
-- which is how it was sent. ai_preview also records the instructions' version and each context record's version, from
-- which GET /v1/ai/sent/:previewId rebuilds what was sent; previews made before this migration keep nulls (they used the
-- instructions that became version 1). ai_usage is in v2 backups: its two new columns are carried from now on, and a
-- backup made before restores them as 'every_request' and null. ai_consent is never in a backup.
-- Self-contained: if another branch also takes 0018, whichever merges second renumbers this file and its snapshot.
CREATE TABLE "ai_consent" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"granted_by_actor_id" uuid NOT NULL,
	"mode" text NOT NULL,
	"subject_kind" text NOT NULL,
	"subject_id" uuid,
	"provider" text NOT NULL,
	"tasks" jsonb NOT NULL,
	"price_version" text NOT NULL,
	"ceiling_micro_usd" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"ended_by_actor_id" uuid,
	"end_reason" text,
	"replaces_consent_id" uuid,
	CONSTRAINT "ai_consent_mode_check" CHECK ("ai_consent"."mode" IN ('once', 'standing')),
	CONSTRAINT "ai_consent_subject_kind_check" CHECK ("ai_consent"."subject_kind" IN ('source', 'chat', 'workspace')),
	CONSTRAINT "ai_consent_subject_check" CHECK (("ai_consent"."subject_kind" = 'workspace') = ("ai_consent"."subject_id" IS NULL)),
	CONSTRAINT "ai_consent_mode_subject_check" CHECK (("ai_consent"."mode" = 'standing') = ("ai_consent"."subject_kind" = 'workspace')),
	CONSTRAINT "ai_consent_provider_check" CHECK ("ai_consent"."provider" IN ('anthropic', 'openai')),
	CONSTRAINT "ai_consent_ceiling_check" CHECK ("ai_consent"."ceiling_micro_usd" IS NULL OR "ai_consent"."ceiling_micro_usd" >= 10000),
	CONSTRAINT "ai_consent_end_reason_check" CHECK ("ai_consent"."end_reason" IN ('withdrawn', 'replaced', 'never_send', 'subject_deleted')),
	CONSTRAINT "ai_consent_ended_check" CHECK (("ai_consent"."ended_at" IS NULL) = ("ai_consent"."end_reason" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "ai_preview" ADD COLUMN "consent_id" uuid;--> statement-breakpoint
ALTER TABLE "ai_preview" ADD COLUMN "consent_mode" text DEFAULT 'every_request' NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_preview" ADD COLUMN "instructions_version" integer;--> statement-breakpoint
ALTER TABLE "ai_preview" ADD COLUMN "record_versions" jsonb;--> statement-breakpoint
ALTER TABLE "ai_usage" ADD COLUMN "consent_id" uuid;--> statement-breakpoint
ALTER TABLE "ai_usage" ADD COLUMN "consent_mode" text DEFAULT 'every_request' NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_consent" ADD CONSTRAINT "ai_consent_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_consent" ADD CONSTRAINT "ai_consent_granted_by_actor_id_actor_id_fk" FOREIGN KEY ("granted_by_actor_id") REFERENCES "public"."actor"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_consent" ADD CONSTRAINT "ai_consent_ended_by_actor_id_actor_id_fk" FOREIGN KEY ("ended_by_actor_id") REFERENCES "public"."actor"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_consent_in_force_subject_unique" ON "ai_consent" USING btree ("workspace_id","granted_by_actor_id","provider","subject_kind","subject_id") WHERE "ai_consent"."ended_at" IS NULL AND "ai_consent"."subject_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_consent_in_force_workspace_unique" ON "ai_consent" USING btree ("workspace_id","granted_by_actor_id","provider") WHERE "ai_consent"."ended_at" IS NULL AND "ai_consent"."subject_kind" = 'workspace';--> statement-breakpoint
CREATE INDEX "ai_consent_subject_idx" ON "ai_consent" USING btree ("subject_kind","subject_id");--> statement-breakpoint
CREATE INDEX "ai_usage_consent_idx" ON "ai_usage" USING btree ("consent_id");--> statement-breakpoint
ALTER TABLE "ai_preview" ADD CONSTRAINT "ai_preview_consent_mode_check" CHECK ("ai_preview"."consent_mode" IN ('every_request', 'once', 'standing'));--> statement-breakpoint
ALTER TABLE "ai_preview" ADD CONSTRAINT "ai_preview_consent_check" CHECK (("ai_preview"."consent_mode" = 'every_request') = ("ai_preview"."consent_id" IS NULL));--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_consent_mode_check" CHECK ("ai_usage"."consent_mode" IN ('every_request', 'once', 'standing'));--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_consent_check" CHECK (("ai_usage"."consent_mode" = 'every_request') = ("ai_usage"."consent_id" IS NULL));