-- ADR-0015 §11 (release one, step 6, first slice): caps the owner stores per workspace, and the daily window. Expand only:
-- one new table and one new index. ai_cap holds a cap per workspace, provider and period ('daily' or 'monthly') in
-- micro-USD; without a row the setting applies (POII_AI_DAILY_CAP_USD_*, POII_AI_MONTHLY_CAP_USD_*). Each change is
-- audited (ai.cap_changed). The daily cap counts ai_usage rows by created_at (the moment of the reservation) within the
-- UTC day, so no column is added to the ledger and backups made before this migration restore unchanged.
-- Self-contained: if another branch also takes 0015, whichever merges second renumbers this file and its snapshot.
CREATE TABLE "ai_cap" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"period" text NOT NULL,
	"cap_micro_usd" bigint NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by_actor_id" uuid NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_cap_provider_check" CHECK ("ai_cap"."provider" IN ('anthropic', 'openai')),
	CONSTRAINT "ai_cap_period_check" CHECK ("ai_cap"."period" IN ('daily', 'monthly')),
	CONSTRAINT "ai_cap_amount_check" CHECK ("ai_cap"."cap_micro_usd" >= 0)
);
--> statement-breakpoint
ALTER TABLE "ai_cap" ADD CONSTRAINT "ai_cap_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_cap" ADD CONSTRAINT "ai_cap_created_by_actor_id_actor_id_fk" FOREIGN KEY ("created_by_actor_id") REFERENCES "public"."actor"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_cap" ADD CONSTRAINT "ai_cap_updated_by_actor_id_actor_id_fk" FOREIGN KEY ("updated_by_actor_id") REFERENCES "public"."actor"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_cap_workspace_provider_period_unique" ON "ai_cap" USING btree ("workspace_id","provider","period");--> statement-breakpoint
CREATE INDEX "ai_usage_provider_created_idx" ON "ai_usage" USING btree ("provider","created_at");