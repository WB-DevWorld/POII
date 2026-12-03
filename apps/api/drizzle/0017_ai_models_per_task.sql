-- ADR-0018 §4 (release one, step 6): AI models per task. Expand only: eight nullable columns and two checks, no data
-- rewritten. ai_preview and ai_usage record the price table's version (the date its prices were read, YYYY-MM-DD), the
-- task (find_decisions) and the tier (small, mid or top); ai_usage also the parts of input_tokens settled at the
-- cache-read and the cache-write price. Rows made before this migration keep nulls: one task, one model per provider and
-- no cache split, and their cost stays what it was settled at. A preview without a price version is refused at execute
-- as stale, so an unused preview made before the deploy cannot be sent after it. ai_usage is in v2 backups: its new
-- columns are carried from now on, and a backup made before restores with nulls.
-- Self-contained: if another branch also takes 0017, whichever merges second renumbers this file and its snapshot.
ALTER TABLE "ai_preview" ADD COLUMN "price_version" text;--> statement-breakpoint
ALTER TABLE "ai_preview" ADD COLUMN "task" text;--> statement-breakpoint
ALTER TABLE "ai_preview" ADD COLUMN "tier" text;--> statement-breakpoint
ALTER TABLE "ai_usage" ADD COLUMN "price_version" text;--> statement-breakpoint
ALTER TABLE "ai_usage" ADD COLUMN "task" text;--> statement-breakpoint
ALTER TABLE "ai_usage" ADD COLUMN "tier" text;--> statement-breakpoint
ALTER TABLE "ai_usage" ADD COLUMN "cache_read_tokens" integer;--> statement-breakpoint
ALTER TABLE "ai_usage" ADD COLUMN "cache_write_tokens" integer;--> statement-breakpoint
ALTER TABLE "ai_preview" ADD CONSTRAINT "ai_preview_tier_check" CHECK ("ai_preview"."tier" IN ('small', 'mid', 'top'));--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_tier_check" CHECK ("ai_usage"."tier" IN ('small', 'mid', 'top'));