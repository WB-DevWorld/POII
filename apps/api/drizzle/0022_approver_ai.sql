-- ADR-0022: the approver's own AI allowance, off by default. Expand only: two new tables, their checks and indexes; no
-- existing row changes. member_ai_allowance holds, per workspace and approver, whether the owner allows them AI
-- (`allowed`, false by default), whether the top tier too, and when it was last turned on; member_ai_cap holds the
-- approver's own daily cap per provider in micro-USD (0, or no row, sends nothing to that provider). Both apply on top of
-- the workspace's caps (ai_cap). Neither is in a backup: a restore never gives anyone permission to spend.
-- Numbered 0022: 0020 is organising suggestions and 0021 the Ask POII data model, both merged before it. Its journal
-- entry's `when` is later than 0021's: drizzle skips a migration whose timestamp is older than the last one applied.
CREATE TABLE "member_ai_allowance" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"allowed" boolean DEFAULT false NOT NULL,
	"top_tier_allowed" boolean DEFAULT false NOT NULL,
	"allowed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by_actor_id" uuid NOT NULL,
	CONSTRAINT "member_ai_allowance_allowed_at_check" CHECK (NOT "member_ai_allowance"."allowed" OR "member_ai_allowance"."allowed_at" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "member_ai_cap" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"daily_cap_micro_usd" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by_actor_id" uuid NOT NULL,
	CONSTRAINT "member_ai_cap_provider_check" CHECK ("member_ai_cap"."provider" IN ('anthropic', 'openai')),
	CONSTRAINT "member_ai_cap_amount_check" CHECK ("member_ai_cap"."daily_cap_micro_usd" >= 0)
);
--> statement-breakpoint
ALTER TABLE "member_ai_allowance" ADD CONSTRAINT "member_ai_allowance_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_ai_allowance" ADD CONSTRAINT "member_ai_allowance_actor_id_actor_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actor"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_ai_allowance" ADD CONSTRAINT "member_ai_allowance_created_by_actor_id_actor_id_fk" FOREIGN KEY ("created_by_actor_id") REFERENCES "public"."actor"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_ai_allowance" ADD CONSTRAINT "member_ai_allowance_updated_by_actor_id_actor_id_fk" FOREIGN KEY ("updated_by_actor_id") REFERENCES "public"."actor"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_ai_cap" ADD CONSTRAINT "member_ai_cap_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_ai_cap" ADD CONSTRAINT "member_ai_cap_actor_id_actor_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actor"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_ai_cap" ADD CONSTRAINT "member_ai_cap_created_by_actor_id_actor_id_fk" FOREIGN KEY ("created_by_actor_id") REFERENCES "public"."actor"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_ai_cap" ADD CONSTRAINT "member_ai_cap_updated_by_actor_id_actor_id_fk" FOREIGN KEY ("updated_by_actor_id") REFERENCES "public"."actor"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "member_ai_allowance_actor_unique" ON "member_ai_allowance" USING btree ("workspace_id","actor_id");--> statement-breakpoint
CREATE UNIQUE INDEX "member_ai_cap_actor_provider_unique" ON "member_ai_cap" USING btree ("workspace_id","actor_id","provider");
