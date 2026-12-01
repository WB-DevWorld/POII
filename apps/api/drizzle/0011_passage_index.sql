CREATE TYPE "public"."passage_kind" AS ENUM('message', 'heading', 'paragraph', 'note');--> statement-breakpoint
CREATE TABLE "source_passage" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"revision_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"kind" "passage_kind" NOT NULL,
	"start_char" integer NOT NULL,
	"end_char" integer NOT NULL,
	"start_line" integer NOT NULL,
	"content_text" text NOT NULL,
	"normalised_sha256" text NOT NULL,
	"search_vector" "tsvector" GENERATED ALWAYS AS (to_tsvector('english', content_text)) STORED,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "source_passage_span" CHECK ("source_passage"."start_char" >= 0 AND "source_passage"."end_char" > "source_passage"."start_char")
);
--> statement-breakpoint
-- Hand-written (ADR-0015 §8, large content). drizzle-kit writes the changed generated expression of
-- source_revision.search_vector as `drop column "search_vector"` followed by `ADD COLUMN ... GENERATED ALWAYS AS
-- (poii_revision_tsvector(content_text))`; that would drop its GIN index and briefly remove a column old code reads.
-- When this file is regenerated (renumbered), replace those two statements with this block again.
--
-- A tsvector holds at most 1 MB, so to_tsvector over a long text with many distinct words fails, and the generated
-- column refused the whole revision. Search now reads source_passage; the whole-text column stays (old code reads it
-- during a deploy; removing it is a later contract migration) and is NULL exactly where it used to fail.
CREATE FUNCTION "poii_revision_tsvector"(content text) RETURNS tsvector
	LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE
	AS $$
BEGIN
	RETURN to_tsvector('english'::regconfig, content);
EXCEPTION WHEN program_limit_exceeded THEN
	-- "string is too long for tsvector": the passages index this text instead.
	RETURN NULL;
END;
$$;--> statement-breakpoint
ALTER TABLE "source_revision" ALTER COLUMN "search_vector" SET EXPRESSION AS (poii_revision_tsvector(content_text));--> statement-breakpoint
ALTER TABLE "source_revision" ADD COLUMN "normalised_sha256" text;--> statement-breakpoint
ALTER TABLE "source_passage" ADD CONSTRAINT "source_passage_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_passage" ADD CONSTRAINT "source_passage_source_id_source_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."source"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_passage" ADD CONSTRAINT "source_passage_revision_id_source_revision_id_fk" FOREIGN KEY ("revision_id") REFERENCES "public"."source_revision"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_passage" ADD CONSTRAINT "source_passage_created_by_actor_id_actor_id_fk" FOREIGN KEY ("created_by_actor_id") REFERENCES "public"."actor"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "source_passage_ordinal_unique" ON "source_passage" USING btree ("revision_id","ordinal");--> statement-breakpoint
CREATE INDEX "source_passage_source_idx" ON "source_passage" USING btree ("source_id");--> statement-breakpoint
CREATE INDEX "source_passage_normalised_idx" ON "source_passage" USING btree ("workspace_id","normalised_sha256");--> statement-breakpoint
CREATE INDEX "source_passage_search_idx" ON "source_passage" USING gin ("search_vector");--> statement-breakpoint
CREATE INDEX "source_revision_content_idx" ON "source_revision" USING btree ("content_sha256");--> statement-breakpoint
CREATE INDEX "source_revision_normalised_idx" ON "source_revision" USING btree ("normalised_sha256");