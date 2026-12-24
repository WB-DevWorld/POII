CREATE TYPE "public"."time_precision" AS ENUM('year', 'month', 'day', 'minute');--> statement-breakpoint
ALTER TABLE "record" ADD COLUMN "effective_at_precision" time_precision;--> statement-breakpoint
ALTER TABLE "record" ADD COLUMN "observed_at_precision" time_precision;--> statement-breakpoint
ALTER TABLE "record" ADD COLUMN "reopen_when" text;