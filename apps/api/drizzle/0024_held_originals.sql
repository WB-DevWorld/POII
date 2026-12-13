-- HAND-WRITTEN: this comment block only. Every statement below is the output of
-- `pnpm --filter @poii/api exec drizzle-kit generate --name held_originals` from the schema files
-- (src/db/schema/index.ts and library.ts). To renumber at a rebase: delete this file, its snapshot and its journal
-- entry, generate again, and put this comment block back on top.
-- ADR-0023 §8 (and ADR-0025, files that are not text, after it): a revision whose text was made from held bytes. Expand
-- only: nullable columns on source_revision naming the original (its SHA-256, size and media type; storage_key says where
-- it is), how the text was made from it (the importer or extractor and its version) and where the bytes sat when they
-- arrived. All null for every revision that exists: a paste or a text upload is its own original. The import library's
-- items gain where each conversation's bytes sat in its upload, so the import can say so. Nothing is changed or removed.
ALTER TABLE "source_revision" ADD COLUMN "original_sha256" text;--> statement-breakpoint
ALTER TABLE "source_revision" ADD COLUMN "original_byte_length" bigint;--> statement-breakpoint
ALTER TABLE "source_revision" ADD COLUMN "original_media_type" text;--> statement-breakpoint
ALTER TABLE "source_revision" ADD COLUMN "text_made_by" text;--> statement-breakpoint
ALTER TABLE "source_revision" ADD COLUMN "text_made_by_version" integer;--> statement-breakpoint
ALTER TABLE "source_revision" ADD COLUMN "original_from" jsonb;--> statement-breakpoint
ALTER TABLE "import_item" ADD COLUMN "upload_sha256" text;--> statement-breakpoint
ALTER TABLE "import_item" ADD COLUMN "upload_member" text;--> statement-breakpoint
ALTER TABLE "import_item" ADD COLUMN "raw_byte_start" bigint;--> statement-breakpoint
ALTER TABLE "import_item" ADD COLUMN "raw_byte_end" bigint;--> statement-breakpoint
ALTER TABLE "source_revision" ADD CONSTRAINT "source_revision_original" CHECK ("source_revision"."original_sha256" IS NULL OR ("source_revision"."original_byte_length" > 0 AND "source_revision"."original_media_type" IS NOT NULL AND "source_revision"."storage_key" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "source_revision" ADD CONSTRAINT "source_revision_original_parts" CHECK ("source_revision"."original_sha256" IS NOT NULL OR ("source_revision"."original_byte_length" IS NULL AND "source_revision"."original_media_type" IS NULL AND "source_revision"."original_from" IS NULL));--> statement-breakpoint
ALTER TABLE "source_revision" ADD CONSTRAINT "source_revision_text_made_by" CHECK (("source_revision"."text_made_by" IS NULL) = ("source_revision"."text_made_by_version" IS NULL));