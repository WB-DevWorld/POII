CREATE TYPE "public"."assignment_made_by" AS ENUM('person', 'agent', 'rule', 'ai');--> statement-breakpoint
CREATE TYPE "public"."assignment_state" AS ENUM('suggested', 'confirmed', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."assignment_target" AS ENUM('source', 'passage', 'record');--> statement-breakpoint
CREATE TYPE "public"."label_kind" AS ENUM('topic', 'tag', 'mention');--> statement-breakpoint
CREATE TYPE "public"."mention_type" AS ENUM('person', 'app', 'technology', 'organisation', 'link', 'publication');--> statement-breakpoint
CREATE TABLE "organise_rule" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"condition" jsonb NOT NULL,
	"action" jsonb NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_applied_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "label" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"kind" "label_kind" NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"parent_label_id" uuid,
	"synonyms" text[] DEFAULT '{}'::text[] NOT NULL,
	"mention_type" "mention_type",
	"url" text,
	"merged_into_label_id" uuid,
	"created_by_actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "label_parent_is_topic" CHECK ("label"."parent_label_id" IS NULL OR "label"."kind" = 'topic'),
	CONSTRAINT "label_not_own_parent" CHECK ("label"."parent_label_id" IS NULL OR "label"."parent_label_id" <> "label"."id"),
	CONSTRAINT "label_mention_type" CHECK (("label"."kind" = 'mention') = ("label"."mention_type" IS NOT NULL)),
	CONSTRAINT "label_not_merged_into_itself" CHECK ("label"."merged_into_label_id" IS NULL OR "label"."merged_into_label_id" <> "label"."id")
);
--> statement-breakpoint
CREATE TABLE "label_assignment" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"label_id" uuid NOT NULL,
	"target" "assignment_target" NOT NULL,
	"source_id" uuid,
	"revision_id" uuid,
	"start_char" integer,
	"end_char" integer,
	"record_id" uuid,
	"target_key" text NOT NULL,
	"made_by" "assignment_made_by" NOT NULL,
	"made_by_actor_id" uuid NOT NULL,
	"rule_id" uuid,
	"ai_model" text,
	"state" "assignment_state" NOT NULL,
	"confidence" real,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	"decided_by_actor_id" uuid,
	CONSTRAINT "label_assignment_shape" CHECK (
    ("label_assignment"."target" = 'source' AND "label_assignment"."source_id" IS NOT NULL AND "label_assignment"."record_id" IS NULL AND "label_assignment"."revision_id" IS NULL)
    OR ("label_assignment"."target" = 'passage' AND "label_assignment"."source_id" IS NOT NULL AND "label_assignment"."revision_id" IS NOT NULL
        AND "label_assignment"."start_char" >= 0 AND "label_assignment"."end_char" > "label_assignment"."start_char" AND "label_assignment"."record_id" IS NULL)
    OR ("label_assignment"."target" = 'record' AND "label_assignment"."record_id" IS NOT NULL AND "label_assignment"."source_id" IS NULL AND "label_assignment"."revision_id" IS NULL)),
	CONSTRAINT "label_assignment_confidence" CHECK ("label_assignment"."confidence" IS NULL OR ("label_assignment"."confidence" >= 0 AND "label_assignment"."confidence" <= 1))
);
--> statement-breakpoint
ALTER TABLE "folder_source" ADD COLUMN "rule_id" uuid;--> statement-breakpoint
ALTER TABLE "source_project" ADD COLUMN "rule_id" uuid;--> statement-breakpoint
ALTER TABLE "organise_rule" ADD CONSTRAINT "organise_rule_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organise_rule" ADD CONSTRAINT "organise_rule_created_by_actor_id_actor_id_fk" FOREIGN KEY ("created_by_actor_id") REFERENCES "public"."actor"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "label" ADD CONSTRAINT "label_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "label" ADD CONSTRAINT "label_parent_label_id_label_id_fk" FOREIGN KEY ("parent_label_id") REFERENCES "public"."label"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "label" ADD CONSTRAINT "label_merged_into_label_id_label_id_fk" FOREIGN KEY ("merged_into_label_id") REFERENCES "public"."label"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "label" ADD CONSTRAINT "label_created_by_actor_id_actor_id_fk" FOREIGN KEY ("created_by_actor_id") REFERENCES "public"."actor"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "label_assignment" ADD CONSTRAINT "label_assignment_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "label_assignment" ADD CONSTRAINT "label_assignment_label_id_label_id_fk" FOREIGN KEY ("label_id") REFERENCES "public"."label"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "label_assignment" ADD CONSTRAINT "label_assignment_source_id_source_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."source"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "label_assignment" ADD CONSTRAINT "label_assignment_revision_id_source_revision_id_fk" FOREIGN KEY ("revision_id") REFERENCES "public"."source_revision"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "label_assignment" ADD CONSTRAINT "label_assignment_record_id_record_id_fk" FOREIGN KEY ("record_id") REFERENCES "public"."record"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "label_assignment" ADD CONSTRAINT "label_assignment_made_by_actor_id_actor_id_fk" FOREIGN KEY ("made_by_actor_id") REFERENCES "public"."actor"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "label_assignment" ADD CONSTRAINT "label_assignment_rule_id_organise_rule_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."organise_rule"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "label_assignment" ADD CONSTRAINT "label_assignment_decided_by_actor_id_actor_id_fk" FOREIGN KEY ("decided_by_actor_id") REFERENCES "public"."actor"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "organise_rule_workspace_idx" ON "organise_rule" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "label_workspace_kind_idx" ON "label" USING btree ("workspace_id","kind");--> statement-breakpoint
CREATE UNIQUE INDEX "label_name_unique" ON "label" USING btree ("workspace_id","kind",lower("name")) WHERE "label"."merged_into_label_id" IS NULL AND "label"."archived_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "label_assignment_unique" ON "label_assignment" USING btree ("label_id","target_key");--> statement-breakpoint
CREATE INDEX "label_assignment_source_idx" ON "label_assignment" USING btree ("source_id");--> statement-breakpoint
CREATE INDEX "label_assignment_record_idx" ON "label_assignment" USING btree ("record_id");--> statement-breakpoint
CREATE INDEX "label_assignment_rule_idx" ON "label_assignment" USING btree ("rule_id");--> statement-breakpoint
ALTER TABLE "folder_source" ADD CONSTRAINT "folder_source_rule_id_organise_rule_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."organise_rule"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_project" ADD CONSTRAINT "source_project_rule_id_organise_rule_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."organise_rule"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "folder_source_rule_idx" ON "folder_source" USING btree ("rule_id");--> statement-breakpoint
CREATE INDEX "source_project_rule_idx" ON "source_project" USING btree ("rule_id");