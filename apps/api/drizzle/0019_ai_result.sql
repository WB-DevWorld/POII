-- ADR-0018 §6 (release one, step 7): reused results. Expand only: two new tables, their checks and indexes, one trigger
-- function and one trigger; no existing row is read or rewritten. ai_result keeps one complete AI answer (outcome ok, not
-- stopped early) per workspace and key, the sha256 of exactly the same task, provider, model, output limit, instructions
-- and text sent; ai_result_input links it to each source revision span, passage and context record whose text went into
-- it. Every reference cascades, and the trigger below deletes an entry whenever one of its input rows goes, so an entry
-- never outlives a deleted source, revision, passage or record, in the same transaction and whatever path deletes it.
-- When a source or record becomes never send to AI, the API deletes the entries that used it in that transaction.
-- Neither table is ever in a backup. A daily sweep removes entries 90 days after they were made.
-- Self-contained: if another branch also takes 0019, whichever merges second renumbers this file and its snapshot.
CREATE TABLE "ai_result" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	"key" text NOT NULL,
	"task" text NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"tier" text NOT NULL,
	"instructions_version" integer NOT NULL,
	"max_output_tokens" integer NOT NULL,
	"prompt_sha256" text NOT NULL,
	"price_version" text NOT NULL,
	"cost_micro_usd" bigint NOT NULL,
	"cost_basis" text NOT NULL,
	"preview_id" uuid NOT NULL,
	"result" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	CONSTRAINT "ai_result_provider_check" CHECK ("ai_result"."provider" IN ('anthropic', 'openai')),
	CONSTRAINT "ai_result_tier_check" CHECK ("ai_result"."tier" IN ('small', 'mid', 'top')),
	CONSTRAINT "ai_result_cost_basis_check" CHECK ("ai_result"."cost_basis" IN ('reported', 'estimate'))
);
--> statement-breakpoint
CREATE TABLE "ai_result_input" (
	"id" uuid PRIMARY KEY NOT NULL,
	"result_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"source_id" uuid,
	"revision_id" uuid,
	"start_char" integer,
	"end_char" integer,
	"passage_id" uuid,
	"record_id" uuid,
	"record_version_no" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_result_input_kind_check" CHECK ("ai_result_input"."kind" IN ('revision', 'passage', 'record')),
	CONSTRAINT "ai_result_input_revision_check" CHECK ("ai_result_input"."kind" <> 'revision' OR ("ai_result_input"."source_id" IS NOT NULL AND "ai_result_input"."revision_id" IS NOT NULL AND "ai_result_input"."start_char" IS NOT NULL AND "ai_result_input"."end_char" IS NOT NULL)),
	CONSTRAINT "ai_result_input_passage_check" CHECK ("ai_result_input"."kind" <> 'passage' OR ("ai_result_input"."passage_id" IS NOT NULL AND "ai_result_input"."source_id" IS NOT NULL AND "ai_result_input"."revision_id" IS NOT NULL)),
	CONSTRAINT "ai_result_input_record_check" CHECK ("ai_result_input"."kind" <> 'record' OR ("ai_result_input"."record_id" IS NOT NULL AND "ai_result_input"."record_version_no" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "ai_result" ADD CONSTRAINT "ai_result_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_result" ADD CONSTRAINT "ai_result_created_by_actor_id_actor_id_fk" FOREIGN KEY ("created_by_actor_id") REFERENCES "public"."actor"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_result_input" ADD CONSTRAINT "ai_result_input_result_id_ai_result_id_fk" FOREIGN KEY ("result_id") REFERENCES "public"."ai_result"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_result_input" ADD CONSTRAINT "ai_result_input_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_result_input" ADD CONSTRAINT "ai_result_input_source_id_source_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."source"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_result_input" ADD CONSTRAINT "ai_result_input_revision_id_source_revision_id_fk" FOREIGN KEY ("revision_id") REFERENCES "public"."source_revision"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_result_input" ADD CONSTRAINT "ai_result_input_passage_id_source_passage_id_fk" FOREIGN KEY ("passage_id") REFERENCES "public"."source_passage"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_result_input" ADD CONSTRAINT "ai_result_input_record_id_record_id_fk" FOREIGN KEY ("record_id") REFERENCES "public"."record"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_result_workspace_key_unique" ON "ai_result" USING btree ("workspace_id","key");--> statement-breakpoint
CREATE INDEX "ai_result_created_idx" ON "ai_result" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "ai_result_input_result_idx" ON "ai_result_input" USING btree ("result_id");--> statement-breakpoint
CREATE INDEX "ai_result_input_source_idx" ON "ai_result_input" USING btree ("source_id");--> statement-breakpoint
CREATE INDEX "ai_result_input_revision_idx" ON "ai_result_input" USING btree ("revision_id");--> statement-breakpoint
CREATE INDEX "ai_result_input_passage_idx" ON "ai_result_input" USING btree ("passage_id");--> statement-breakpoint
CREATE INDEX "ai_result_input_record_idx" ON "ai_result_input" USING btree ("record_id");--> statement-breakpoint
-- Hand-written (drizzle-kit does not model triggers): an entry goes with any of its inputs. Deleting the entry cascades to
-- its other input rows, whose own firing then finds nothing left to delete.
CREATE FUNCTION "poii_ai_result_input_gone"() RETURNS trigger
	LANGUAGE plpgsql
	AS $$
BEGIN
	DELETE FROM "ai_result" WHERE "id" = OLD."result_id";
	RETURN OLD;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "ai_result_input_gone" AFTER DELETE ON "ai_result_input" FOR EACH ROW EXECUTE FUNCTION "poii_ai_result_input_gone"();
