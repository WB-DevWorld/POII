CREATE TYPE "public"."review_outcome" AS ENUM('still_holds', 'partly_holds', 'did_not_hold', 'could_not_tell');--> statement-breakpoint
CREATE TABLE "record_review" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"record_id" uuid NOT NULL,
	"reviewed_by_actor_id" uuid NOT NULL,
	"authority" "authority" NOT NULL,
	"reviewed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"outcome" "review_outcome",
	"note" text,
	"next_review_at" timestamp with time zone,
	"checked_source_id" uuid,
	"checked_revision_id" uuid,
	"checked_start_char" integer,
	"checked_end_char" integer,
	"checked_url" text,
	"checked_seen" text
);
--> statement-breakpoint
ALTER TABLE "record_review" ADD CONSTRAINT "record_review_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "record_review" ADD CONSTRAINT "record_review_record_id_record_id_fk" FOREIGN KEY ("record_id") REFERENCES "public"."record"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "record_review" ADD CONSTRAINT "record_review_reviewed_by_actor_id_actor_id_fk" FOREIGN KEY ("reviewed_by_actor_id") REFERENCES "public"."actor"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "record_review" ADD CONSTRAINT "record_review_checked_source_id_source_id_fk" FOREIGN KEY ("checked_source_id") REFERENCES "public"."source"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "record_review" ADD CONSTRAINT "record_review_checked_revision_id_source_revision_id_fk" FOREIGN KEY ("checked_revision_id") REFERENCES "public"."source_revision"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "record_review_record_idx" ON "record_review" USING btree ("record_id","reviewed_at");--> statement-breakpoint
CREATE INDEX "record_review_workspace_idx" ON "record_review" USING btree ("workspace_id");