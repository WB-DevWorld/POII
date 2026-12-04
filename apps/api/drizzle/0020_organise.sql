-- ADR-0021 slice 1 (release one, step 7): AI organising suggestions, the data model. Expand only: two new tables, one
-- new enum, nine new columns, eleven new checks, two loosened checks and eight indexes; no data rewritten.
-- label_assignment gains an AI suggestion's provenance (provider, preview, reused result, the person who asked, the
-- evidence span and a passage's normalised hash), empty on every existing row: nothing has written made_by = 'ai' yet,
-- so the new check holds for them. organise_suggestion holds the suggestions no label row can hold yet (a new tag or
-- mention) and filings (a source in a project or folder), with match_key saying what "the same suggestion" is, so a
-- decided one never comes back. organise_passage_done records which passage texts of a source were organised; it holds
-- no text. Both are workspace data and go with their source (cascade). ai_preview gains task_input (ids and offsets of
-- what an organise request held; null for every existing row). ai_consent accepts the subject kind 'run' and the end
-- reason 'run_finished': the two checks are replaced by looser ones, so every existing row still passes.
-- Numbered 0020 after the result cache's 0019_ai_result (ADR-0018 §6); its snapshot and journal entry are generated on
-- top of 0019.
CREATE TYPE "public"."organise_suggestion_kind" AS ENUM('new_label', 'filing');--> statement-breakpoint
CREATE TABLE "organise_passage_done" (
	"workspace_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"passage_sha256" text NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	"ai_preview_id" uuid,
	"ai_result_id" uuid,
	"done_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "organise_passage_done_source_id_passage_sha256_pk" PRIMARY KEY("source_id","passage_sha256"),
	CONSTRAINT "organise_passage_done_by" CHECK ("organise_passage_done"."ai_preview_id" IS NOT NULL OR "organise_passage_done"."ai_result_id" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "organise_suggestion" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	"made_by_actor_id" uuid NOT NULL,
	"kind" "organise_suggestion_kind" NOT NULL,
	"source_id" uuid NOT NULL,
	"target" "assignment_target" NOT NULL,
	"revision_id" uuid,
	"start_char" integer,
	"end_char" integer,
	"passage_sha256" text,
	"label_kind" "label_kind",
	"label_name" text,
	"mention_type" "mention_type",
	"project_id" uuid,
	"folder_id" uuid,
	"match_key" text NOT NULL,
	"ai_provider" text NOT NULL,
	"ai_model" text NOT NULL,
	"ai_preview_id" uuid,
	"ai_result_id" uuid,
	"confidence" real NOT NULL,
	"evidence_revision_id" uuid NOT NULL,
	"evidence_start_char" integer NOT NULL,
	"evidence_end_char" integer NOT NULL,
	"state" "assignment_state" DEFAULT 'suggested' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	"decided_by_actor_id" uuid,
	"result_label_id" uuid,
	"result_assignment_id" uuid,
	CONSTRAINT "organise_suggestion_target" CHECK (
    ("organise_suggestion"."target" = 'source' AND "organise_suggestion"."revision_id" IS NULL AND "organise_suggestion"."start_char" IS NULL AND "organise_suggestion"."end_char" IS NULL
      AND "organise_suggestion"."passage_sha256" IS NULL)
    OR ("organise_suggestion"."target" = 'passage' AND "organise_suggestion"."kind" = 'new_label' AND "organise_suggestion"."revision_id" IS NOT NULL AND "organise_suggestion"."start_char" >= 0
      AND "organise_suggestion"."end_char" > "organise_suggestion"."start_char" AND "organise_suggestion"."passage_sha256" IS NOT NULL)),
	CONSTRAINT "organise_suggestion_shape" CHECK (
    ("organise_suggestion"."kind" = 'new_label' AND "organise_suggestion"."label_kind" IN ('tag', 'mention') AND "organise_suggestion"."label_name" IS NOT NULL
      AND ("organise_suggestion"."label_kind" = 'mention') = ("organise_suggestion"."mention_type" IS NOT NULL) AND "organise_suggestion"."project_id" IS NULL AND "organise_suggestion"."folder_id" IS NULL)
    OR ("organise_suggestion"."kind" = 'filing' AND "organise_suggestion"."label_kind" IS NULL AND "organise_suggestion"."label_name" IS NULL AND "organise_suggestion"."mention_type" IS NULL
      AND ("organise_suggestion"."project_id" IS NULL) <> ("organise_suggestion"."folder_id" IS NULL) AND "organise_suggestion"."result_label_id" IS NULL AND "organise_suggestion"."result_assignment_id" IS NULL)),
	CONSTRAINT "organise_suggestion_provider" CHECK ("organise_suggestion"."ai_provider" IN ('anthropic', 'openai')),
	CONSTRAINT "organise_suggestion_confidence" CHECK ("organise_suggestion"."confidence" >= 0 AND "organise_suggestion"."confidence" <= 1),
	CONSTRAINT "organise_suggestion_evidence" CHECK ("organise_suggestion"."evidence_start_char" >= 0 AND "organise_suggestion"."evidence_end_char" > "organise_suggestion"."evidence_start_char"),
	CONSTRAINT "organise_suggestion_decided" CHECK (("organise_suggestion"."state" = 'suggested') = ("organise_suggestion"."decided_at" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "ai_consent" DROP CONSTRAINT "ai_consent_subject_kind_check";--> statement-breakpoint
ALTER TABLE "ai_consent" DROP CONSTRAINT "ai_consent_end_reason_check";--> statement-breakpoint
ALTER TABLE "ai_preview" ADD COLUMN "task_input" jsonb;--> statement-breakpoint
ALTER TABLE "label_assignment" ADD COLUMN "ai_provider" text;--> statement-breakpoint
ALTER TABLE "label_assignment" ADD COLUMN "ai_preview_id" uuid;--> statement-breakpoint
ALTER TABLE "label_assignment" ADD COLUMN "ai_result_id" uuid;--> statement-breakpoint
ALTER TABLE "label_assignment" ADD COLUMN "requested_by_actor_id" uuid;--> statement-breakpoint
ALTER TABLE "label_assignment" ADD COLUMN "evidence_revision_id" uuid;--> statement-breakpoint
ALTER TABLE "label_assignment" ADD COLUMN "evidence_start_char" integer;--> statement-breakpoint
ALTER TABLE "label_assignment" ADD COLUMN "evidence_end_char" integer;--> statement-breakpoint
ALTER TABLE "label_assignment" ADD COLUMN "passage_sha256" text;--> statement-breakpoint
ALTER TABLE "organise_passage_done" ADD CONSTRAINT "organise_passage_done_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organise_passage_done" ADD CONSTRAINT "organise_passage_done_source_id_source_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."source"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organise_passage_done" ADD CONSTRAINT "organise_passage_done_created_by_actor_id_actor_id_fk" FOREIGN KEY ("created_by_actor_id") REFERENCES "public"."actor"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organise_suggestion" ADD CONSTRAINT "organise_suggestion_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organise_suggestion" ADD CONSTRAINT "organise_suggestion_created_by_actor_id_actor_id_fk" FOREIGN KEY ("created_by_actor_id") REFERENCES "public"."actor"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organise_suggestion" ADD CONSTRAINT "organise_suggestion_made_by_actor_id_actor_id_fk" FOREIGN KEY ("made_by_actor_id") REFERENCES "public"."actor"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organise_suggestion" ADD CONSTRAINT "organise_suggestion_source_id_source_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."source"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organise_suggestion" ADD CONSTRAINT "organise_suggestion_revision_id_source_revision_id_fk" FOREIGN KEY ("revision_id") REFERENCES "public"."source_revision"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organise_suggestion" ADD CONSTRAINT "organise_suggestion_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organise_suggestion" ADD CONSTRAINT "organise_suggestion_folder_id_folder_id_fk" FOREIGN KEY ("folder_id") REFERENCES "public"."folder"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organise_suggestion" ADD CONSTRAINT "organise_suggestion_evidence_revision_id_source_revision_id_fk" FOREIGN KEY ("evidence_revision_id") REFERENCES "public"."source_revision"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organise_suggestion" ADD CONSTRAINT "organise_suggestion_decided_by_actor_id_actor_id_fk" FOREIGN KEY ("decided_by_actor_id") REFERENCES "public"."actor"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organise_suggestion" ADD CONSTRAINT "organise_suggestion_result_label_id_label_id_fk" FOREIGN KEY ("result_label_id") REFERENCES "public"."label"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organise_suggestion" ADD CONSTRAINT "organise_suggestion_result_assignment_id_label_assignment_id_fk" FOREIGN KEY ("result_assignment_id") REFERENCES "public"."label_assignment"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "organise_suggestion_match_unique" ON "organise_suggestion" USING btree ("workspace_id","match_key");--> statement-breakpoint
CREATE INDEX "organise_suggestion_source_idx" ON "organise_suggestion" USING btree ("source_id");--> statement-breakpoint
CREATE INDEX "organise_suggestion_workspace_state_idx" ON "organise_suggestion" USING btree ("workspace_id","state","created_at");--> statement-breakpoint
CREATE INDEX "organise_suggestion_project_idx" ON "organise_suggestion" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "organise_suggestion_folder_idx" ON "organise_suggestion" USING btree ("folder_id");--> statement-breakpoint
CREATE INDEX "organise_suggestion_result_label_idx" ON "organise_suggestion" USING btree ("result_label_id");--> statement-breakpoint
CREATE INDEX "organise_suggestion_result_assignment_idx" ON "organise_suggestion" USING btree ("result_assignment_id");--> statement-breakpoint
ALTER TABLE "label_assignment" ADD CONSTRAINT "label_assignment_requested_by_actor_id_actor_id_fk" FOREIGN KEY ("requested_by_actor_id") REFERENCES "public"."actor"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "label_assignment" ADD CONSTRAINT "label_assignment_evidence_revision_id_source_revision_id_fk" FOREIGN KEY ("evidence_revision_id") REFERENCES "public"."source_revision"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "label_assignment_passage_hash_idx" ON "label_assignment" USING btree ("label_id","source_id","passage_sha256");--> statement-breakpoint
ALTER TABLE "ai_consent" ADD CONSTRAINT "ai_consent_subject_kind_check" CHECK ("ai_consent"."subject_kind" IN ('source', 'chat', 'workspace', 'run'));--> statement-breakpoint
ALTER TABLE "ai_consent" ADD CONSTRAINT "ai_consent_end_reason_check" CHECK ("ai_consent"."end_reason" IN ('withdrawn', 'replaced', 'never_send', 'subject_deleted', 'run_finished'));--> statement-breakpoint
ALTER TABLE "label_assignment" ADD CONSTRAINT "label_assignment_ai_provider" CHECK ("label_assignment"."ai_provider" IS NULL OR "label_assignment"."ai_provider" IN ('anthropic', 'openai'));--> statement-breakpoint
ALTER TABLE "label_assignment" ADD CONSTRAINT "label_assignment_evidence" CHECK (
    ("label_assignment"."evidence_revision_id" IS NULL AND "label_assignment"."evidence_start_char" IS NULL AND "label_assignment"."evidence_end_char" IS NULL)
    OR ("label_assignment"."evidence_revision_id" IS NOT NULL AND "label_assignment"."evidence_start_char" >= 0 AND "label_assignment"."evidence_end_char" > "label_assignment"."evidence_start_char"));--> statement-breakpoint
ALTER TABLE "label_assignment" ADD CONSTRAINT "label_assignment_passage_sha256" CHECK ("label_assignment"."passage_sha256" IS NULL OR "label_assignment"."target" = 'passage');--> statement-breakpoint
ALTER TABLE "label_assignment" ADD CONSTRAINT "label_assignment_ai" CHECK ("label_assignment"."made_by" <> 'ai' OR (
    "label_assignment"."ai_provider" IS NOT NULL AND "label_assignment"."ai_model" IS NOT NULL AND "label_assignment"."confidence" IS NOT NULL
    AND "label_assignment"."evidence_revision_id" IS NOT NULL AND "label_assignment"."requested_by_actor_id" IS NOT NULL
    AND ("label_assignment"."target" <> 'passage' OR "label_assignment"."passage_sha256" IS NOT NULL)));