-- ADR-0020 (release one, step 7, build step 2): Ask POII's data model. Expand only: one enum value, five new tables with
-- their checks and indexes, and three new columns of ai_preview with their checks and index; no existing row is read or
-- rewritten. A chat is a source of the new kind `chat` (ADR-0003: an enum value added; nothing in this migration uses
-- it, so it runs in one transaction). `chat` is keyed by its source's id and goes with it; its turns go with the chat,
-- and material, citations and proposals with their turn. The ids of what a turn sent, cited or proposed from (another
-- source, revision or record) and of its preview and job carry no foreign key, like the ledger: they record what was
-- sent and outlive what they name. A one-source chat's scope is set null when that source is deleted. ai_preview rows of
-- task `ask` name their turn, the first turn sent and what was left out; every other row keeps the three null. All five
-- tables are in v2 backups (no change of format version); ai_preview stays out.
-- Follows 0020_organise (ADR-0021). Self-contained: if another branch also takes 0021, whichever merges second renumbers it.
ALTER TYPE "public"."source_kind" ADD VALUE 'chat';--> statement-breakpoint
CREATE TABLE "chat" (
	"source_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	"scope_kind" text NOT NULL,
	"scope_source_id" uuid,
	"provider" text,
	"tier" text,
	"ai_allowed_requested" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chat_scope_kind_check" CHECK ("chat"."scope_kind" IN ('workspace', 'source')),
	CONSTRAINT "chat_scope_check" CHECK ("chat"."scope_kind" = 'source' OR "chat"."scope_source_id" IS NULL),
	CONSTRAINT "chat_scope_self_check" CHECK ("chat"."scope_source_id" IS NULL OR "chat"."scope_source_id" <> "chat"."source_id"),
	CONSTRAINT "chat_provider_check" CHECK ("chat"."provider" IN ('anthropic', 'openai')),
	CONSTRAINT "chat_tier_check" CHECK ("chat"."tier" IN ('small', 'mid', 'top')),
	CONSTRAINT "chat_provider_tier_check" CHECK (("chat"."provider" IS NULL) = ("chat"."tier" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "chat_citation" (
	"id" uuid PRIMARY KEY NOT NULL,
	"chat_turn_id" uuid NOT NULL,
	"statement_no" integer NOT NULL,
	"citation_no" integer NOT NULL,
	"item_key" text NOT NULL,
	"label" text NOT NULL,
	"record_id" uuid,
	"record_version_no" integer,
	"source_id" uuid,
	"revision_id" uuid,
	"start_char" integer,
	"end_char" integer,
	"quote_sha256" text NOT NULL,
	CONSTRAINT "chat_citation_statement_no_check" CHECK ("chat_citation"."statement_no" BETWEEN 1 AND 20),
	CONSTRAINT "chat_citation_no_check" CHECK ("chat_citation"."citation_no" BETWEEN 1 AND 5),
	CONSTRAINT "chat_citation_item_key_check" CHECK ("chat_citation"."item_key" ~ '^[A-Z][1-9][0-9]{0,3}$'),
	CONSTRAINT "chat_citation_label_check" CHECK ("chat_citation"."label" IN ('confirmed', 'replaced', 'candidate', 'source')),
	CONSTRAINT "chat_citation_record_check" CHECK ("chat_citation"."label" = 'source' OR ("chat_citation"."record_id" IS NOT NULL AND "chat_citation"."record_version_no" IS NOT NULL AND "chat_citation"."record_version_no" >= 1 AND "chat_citation"."source_id" IS NULL AND "chat_citation"."revision_id" IS NULL AND "chat_citation"."start_char" IS NULL AND "chat_citation"."end_char" IS NULL)),
	CONSTRAINT "chat_citation_passage_check" CHECK ("chat_citation"."label" <> 'source' OR ("chat_citation"."source_id" IS NOT NULL AND "chat_citation"."revision_id" IS NOT NULL AND "chat_citation"."start_char" IS NOT NULL AND "chat_citation"."end_char" IS NOT NULL AND "chat_citation"."start_char" >= 0 AND "chat_citation"."end_char" > "chat_citation"."start_char" AND "chat_citation"."record_id" IS NULL AND "chat_citation"."record_version_no" IS NULL)),
	CONSTRAINT "chat_citation_quote_sha256_check" CHECK ("chat_citation"."quote_sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "chat_material" (
	"id" uuid PRIMARY KEY NOT NULL,
	"chat_turn_id" uuid NOT NULL,
	"preview_id" uuid NOT NULL,
	"item_key" text NOT NULL,
	"item_kind" text NOT NULL,
	"label" text NOT NULL,
	"record_id" uuid,
	"record_version_no" integer,
	"source_id" uuid,
	"revision_id" uuid,
	"start_char" integer,
	"end_char" integer,
	"text_sha256" text NOT NULL,
	CONSTRAINT "chat_material_item_key_check" CHECK ("chat_material"."item_key" ~ '^[A-Z][1-9][0-9]{0,3}$'),
	CONSTRAINT "chat_material_item_kind_check" CHECK ("chat_material"."item_kind" IN ('record', 'passage')),
	CONSTRAINT "chat_material_label_check" CHECK ("chat_material"."label" IN ('confirmed', 'replaced', 'candidate', 'source')),
	CONSTRAINT "chat_material_label_kind_check" CHECK (("chat_material"."item_kind" = 'passage') = ("chat_material"."label" = 'source')),
	CONSTRAINT "chat_material_record_check" CHECK ("chat_material"."item_kind" <> 'record' OR ("chat_material"."record_id" IS NOT NULL AND "chat_material"."record_version_no" IS NOT NULL AND "chat_material"."record_version_no" >= 1 AND "chat_material"."source_id" IS NULL AND "chat_material"."revision_id" IS NULL AND "chat_material"."start_char" IS NULL AND "chat_material"."end_char" IS NULL)),
	CONSTRAINT "chat_material_passage_check" CHECK ("chat_material"."item_kind" <> 'passage' OR ("chat_material"."source_id" IS NOT NULL AND "chat_material"."revision_id" IS NOT NULL AND "chat_material"."start_char" IS NOT NULL AND "chat_material"."end_char" IS NOT NULL AND "chat_material"."start_char" >= 0 AND "chat_material"."end_char" > "chat_material"."start_char" AND "chat_material"."record_id" IS NULL AND "chat_material"."record_version_no" IS NULL)),
	CONSTRAINT "chat_material_text_sha256_check" CHECK ("chat_material"."text_sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "chat_proposal" (
	"id" uuid PRIMARY KEY NOT NULL,
	"chat_turn_id" uuid NOT NULL,
	"proposal_no" integer NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"item_key" text NOT NULL,
	"source_id" uuid NOT NULL,
	"revision_id" uuid NOT NULL,
	"start_char" integer NOT NULL,
	"end_char" integer NOT NULL,
	"record_id" uuid,
	"proposed_by_actor_id" uuid,
	"proposed_at" timestamp with time zone,
	CONSTRAINT "chat_proposal_no_check" CHECK ("chat_proposal"."proposal_no" BETWEEN 1 AND 5),
	CONSTRAINT "chat_proposal_kind_check" CHECK ("chat_proposal"."kind" IN ('fact', 'requirement', 'decision', 'question')),
	CONSTRAINT "chat_proposal_title_check" CHECK (char_length("chat_proposal"."title") > 0),
	CONSTRAINT "chat_proposal_item_key_check" CHECK ("chat_proposal"."item_key" ~ '^[A-Z][1-9][0-9]{0,3}$'),
	CONSTRAINT "chat_proposal_span_check" CHECK ("chat_proposal"."start_char" >= 0 AND "chat_proposal"."end_char" > "chat_proposal"."start_char"),
	CONSTRAINT "chat_proposal_proposed_check" CHECK (("chat_proposal"."record_id" IS NULL) = ("chat_proposal"."proposed_at" IS NULL) AND ("chat_proposal"."record_id" IS NULL) = ("chat_proposal"."proposed_by_actor_id" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "chat_turn" (
	"id" uuid PRIMARY KEY NOT NULL,
	"chat_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"turn_no" integer NOT NULL,
	"asked_by_actor_id" uuid NOT NULL,
	"message_revision_id" uuid NOT NULL,
	"message_start_char" integer NOT NULL,
	"message_end_char" integer NOT NULL,
	"state" text DEFAULT 'unsent' NOT NULL,
	"failure_code" text,
	"preview_id" uuid,
	"job_id" uuid,
	"answered_by_actor_id" uuid,
	"answer_revision_id" uuid,
	"answer_start_char" integer,
	"answer_end_char" integer,
	"poii_start_char" integer,
	"poii_end_char" integer,
	"coverage" text,
	"statements_kept" integer DEFAULT 0 NOT NULL,
	"statements_removed" integer DEFAULT 0 NOT NULL,
	"citations_kept" integer DEFAULT 0 NOT NULL,
	"citations_removed" integer DEFAULT 0 NOT NULL,
	"found_confirmed" integer DEFAULT 0 NOT NULL,
	"found_replaced" integer DEFAULT 0 NOT NULL,
	"found_candidate" integer DEFAULT 0 NOT NULL,
	"found_source" integer DEFAULT 0 NOT NULL,
	"sent_confirmed" integer DEFAULT 0 NOT NULL,
	"sent_replaced" integer DEFAULT 0 NOT NULL,
	"sent_candidate" integer DEFAULT 0 NOT NULL,
	"sent_source" integer DEFAULT 0 NOT NULL,
	"never_send_left_out" integer DEFAULT 0 NOT NULL,
	"search_words" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"answer_ai_allowed" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"answered_at" timestamp with time zone,
	CONSTRAINT "chat_turn_no_check" CHECK ("chat_turn"."turn_no" BETWEEN 1 AND 50),
	CONSTRAINT "chat_turn_message_span_check" CHECK ("chat_turn"."message_start_char" >= 0 AND "chat_turn"."message_end_char" > "chat_turn"."message_start_char"),
	CONSTRAINT "chat_turn_state_check" CHECK ("chat_turn"."state" IN ('unsent', 'waiting', 'answered', 'answered_without_ai', 'failed')),
	CONSTRAINT "chat_turn_failure_check" CHECK (("chat_turn"."state" = 'failed') = ("chat_turn"."failure_code" IS NOT NULL)),
	CONSTRAINT "chat_turn_waiting_check" CHECK ("chat_turn"."state" <> 'waiting' OR "chat_turn"."job_id" IS NOT NULL),
	CONSTRAINT "chat_turn_answered_check" CHECK ("chat_turn"."state" <> 'answered' OR "chat_turn"."preview_id" IS NOT NULL),
	CONSTRAINT "chat_turn_answer_check" CHECK (("chat_turn"."state" IN ('answered', 'answered_without_ai')) = ("chat_turn"."answer_revision_id" IS NOT NULL)),
	CONSTRAINT "chat_turn_answer_by_check" CHECK (("chat_turn"."answer_revision_id" IS NULL) = ("chat_turn"."answered_by_actor_id" IS NULL)),
	CONSTRAINT "chat_turn_answer_at_check" CHECK (("chat_turn"."answer_revision_id" IS NULL) = ("chat_turn"."answered_at" IS NULL)),
	CONSTRAINT "chat_turn_answer_span_check" CHECK (("chat_turn"."answer_start_char" IS NULL) = ("chat_turn"."answer_end_char" IS NULL) AND ("chat_turn"."answer_start_char" IS NULL OR ("chat_turn"."answer_revision_id" IS NOT NULL AND "chat_turn"."answer_start_char" >= 0 AND "chat_turn"."answer_end_char" > "chat_turn"."answer_start_char"))),
	CONSTRAINT "chat_turn_poii_span_check" CHECK (("chat_turn"."poii_start_char" IS NULL) = ("chat_turn"."poii_end_char" IS NULL) AND ("chat_turn"."poii_start_char" IS NULL OR ("chat_turn"."answer_revision_id" IS NOT NULL AND "chat_turn"."poii_start_char" >= 0 AND "chat_turn"."poii_end_char" > "chat_turn"."poii_start_char"))),
	CONSTRAINT "chat_turn_coverage_check" CHECK ("chat_turn"."coverage" IN ('answered', 'partly', 'not_covered')),
	CONSTRAINT "chat_turn_coverage_state_check" CHECK (("chat_turn"."state" <> 'answered' OR "chat_turn"."coverage" IS NOT NULL) AND ("chat_turn"."coverage" IS NULL OR "chat_turn"."state" IN ('answered', 'answered_without_ai'))),
	CONSTRAINT "chat_turn_counts_check" CHECK ("chat_turn"."statements_kept" >= 0 AND "chat_turn"."statements_removed" >= 0 AND "chat_turn"."citations_kept" >= 0 AND "chat_turn"."citations_removed" >= 0 AND "chat_turn"."found_confirmed" >= 0 AND "chat_turn"."found_replaced" >= 0 AND "chat_turn"."found_candidate" >= 0 AND "chat_turn"."found_source" >= 0 AND "chat_turn"."sent_confirmed" >= 0 AND "chat_turn"."sent_replaced" >= 0 AND "chat_turn"."sent_candidate" >= 0 AND "chat_turn"."sent_source" >= 0 AND "chat_turn"."never_send_left_out" >= 0),
	CONSTRAINT "chat_turn_search_words_check" CHECK (jsonb_typeof("chat_turn"."search_words") = 'array')
);
--> statement-breakpoint
ALTER TABLE "ai_preview" ADD COLUMN "chat_turn_id" uuid;--> statement-breakpoint
ALTER TABLE "ai_preview" ADD COLUMN "history_from" integer;--> statement-breakpoint
ALTER TABLE "ai_preview" ADD COLUMN "left_out" jsonb;--> statement-breakpoint
ALTER TABLE "chat" ADD CONSTRAINT "chat_source_id_source_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."source"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat" ADD CONSTRAINT "chat_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat" ADD CONSTRAINT "chat_created_by_actor_id_actor_id_fk" FOREIGN KEY ("created_by_actor_id") REFERENCES "public"."actor"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat" ADD CONSTRAINT "chat_scope_source_id_source_id_fk" FOREIGN KEY ("scope_source_id") REFERENCES "public"."source"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_citation" ADD CONSTRAINT "chat_citation_chat_turn_id_chat_turn_id_fk" FOREIGN KEY ("chat_turn_id") REFERENCES "public"."chat_turn"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_material" ADD CONSTRAINT "chat_material_chat_turn_id_chat_turn_id_fk" FOREIGN KEY ("chat_turn_id") REFERENCES "public"."chat_turn"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_proposal" ADD CONSTRAINT "chat_proposal_chat_turn_id_chat_turn_id_fk" FOREIGN KEY ("chat_turn_id") REFERENCES "public"."chat_turn"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_proposal" ADD CONSTRAINT "chat_proposal_proposed_by_actor_id_actor_id_fk" FOREIGN KEY ("proposed_by_actor_id") REFERENCES "public"."actor"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_turn" ADD CONSTRAINT "chat_turn_chat_id_chat_source_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chat"("source_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_turn" ADD CONSTRAINT "chat_turn_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_turn" ADD CONSTRAINT "chat_turn_asked_by_actor_id_actor_id_fk" FOREIGN KEY ("asked_by_actor_id") REFERENCES "public"."actor"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_turn" ADD CONSTRAINT "chat_turn_message_revision_id_source_revision_id_fk" FOREIGN KEY ("message_revision_id") REFERENCES "public"."source_revision"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_turn" ADD CONSTRAINT "chat_turn_answered_by_actor_id_actor_id_fk" FOREIGN KEY ("answered_by_actor_id") REFERENCES "public"."actor"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_turn" ADD CONSTRAINT "chat_turn_answer_revision_id_source_revision_id_fk" FOREIGN KEY ("answer_revision_id") REFERENCES "public"."source_revision"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "chat_workspace_created_idx" ON "chat" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "chat_created_by_idx" ON "chat" USING btree ("created_by_actor_id");--> statement-breakpoint
CREATE INDEX "chat_scope_source_idx" ON "chat" USING btree ("scope_source_id");--> statement-breakpoint
CREATE UNIQUE INDEX "chat_citation_unique" ON "chat_citation" USING btree ("chat_turn_id","statement_no","citation_no");--> statement-breakpoint
CREATE UNIQUE INDEX "chat_material_preview_key_unique" ON "chat_material" USING btree ("preview_id","item_key");--> statement-breakpoint
CREATE INDEX "chat_material_turn_idx" ON "chat_material" USING btree ("chat_turn_id");--> statement-breakpoint
CREATE INDEX "chat_material_record_idx" ON "chat_material" USING btree ("record_id");--> statement-breakpoint
CREATE INDEX "chat_material_source_idx" ON "chat_material" USING btree ("source_id");--> statement-breakpoint
CREATE UNIQUE INDEX "chat_proposal_unique" ON "chat_proposal" USING btree ("chat_turn_id","proposal_no");--> statement-breakpoint
CREATE UNIQUE INDEX "chat_turn_no_unique" ON "chat_turn" USING btree ("chat_id","turn_no");--> statement-breakpoint
CREATE UNIQUE INDEX "chat_turn_waiting_unique" ON "chat_turn" USING btree ("chat_id") WHERE "chat_turn"."state" = 'waiting';--> statement-breakpoint
CREATE INDEX "chat_turn_workspace_idx" ON "chat_turn" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "chat_turn_message_revision_idx" ON "chat_turn" USING btree ("message_revision_id");--> statement-breakpoint
CREATE INDEX "chat_turn_answer_revision_idx" ON "chat_turn" USING btree ("answer_revision_id");--> statement-breakpoint
ALTER TABLE "ai_preview" ADD CONSTRAINT "ai_preview_chat_turn_id_chat_turn_id_fk" FOREIGN KEY ("chat_turn_id") REFERENCES "public"."chat_turn"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_preview_chat_turn_idx" ON "ai_preview" USING btree ("chat_turn_id");--> statement-breakpoint
ALTER TABLE "ai_preview" ADD CONSTRAINT "ai_preview_chat_check" CHECK (COALESCE("ai_preview"."task" = 'ask', false) = ("ai_preview"."chat_turn_id" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "ai_preview" ADD CONSTRAINT "ai_preview_chat_fields_check" CHECK (("ai_preview"."chat_turn_id" IS NULL) = ("ai_preview"."history_from" IS NULL) AND ("ai_preview"."chat_turn_id" IS NULL) = ("ai_preview"."left_out" IS NULL));--> statement-breakpoint
ALTER TABLE "ai_preview" ADD CONSTRAINT "ai_preview_history_from_check" CHECK ("ai_preview"."history_from" BETWEEN 1 AND 50);--> statement-breakpoint
ALTER TABLE "ai_preview" ADD CONSTRAINT "ai_preview_left_out_check" CHECK (jsonb_typeof("ai_preview"."left_out") = 'array');