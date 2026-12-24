CREATE TABLE "meaning_item" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"model" text NOT NULL,
	"source_id" uuid,
	"revision_id" uuid,
	"record_id" uuid,
	"record_version_no" integer,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "meaning_item_one_subject" CHECK (("meaning_item"."revision_id" IS NOT NULL AND "meaning_item"."source_id" IS NOT NULL AND "meaning_item"."record_id" IS NULL AND "meaning_item"."record_version_no" IS NULL)
    OR ("meaning_item"."revision_id" IS NULL AND "meaning_item"."source_id" IS NULL AND "meaning_item"."record_id" IS NOT NULL AND "meaning_item"."record_version_no" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "meaning_vector" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"passage_id" uuid,
	"part" integer NOT NULL,
	"signs" bit(384) NOT NULL,
	"numbers" "bytea" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "meaning_vector_numbers" CHECK (octet_length("meaning_vector"."numbers") = 384)
);
--> statement-breakpoint
ALTER TABLE "meaning_item" ADD CONSTRAINT "meaning_item_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meaning_item" ADD CONSTRAINT "meaning_item_source_id_source_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."source"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meaning_item" ADD CONSTRAINT "meaning_item_revision_id_source_revision_id_fk" FOREIGN KEY ("revision_id") REFERENCES "public"."source_revision"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meaning_item" ADD CONSTRAINT "meaning_item_record_id_record_id_fk" FOREIGN KEY ("record_id") REFERENCES "public"."record"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meaning_item" ADD CONSTRAINT "meaning_item_created_by_actor_id_actor_id_fk" FOREIGN KEY ("created_by_actor_id") REFERENCES "public"."actor"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meaning_vector" ADD CONSTRAINT "meaning_vector_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meaning_vector" ADD CONSTRAINT "meaning_vector_item_id_meaning_item_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."meaning_item"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meaning_vector" ADD CONSTRAINT "meaning_vector_passage_id_source_passage_id_fk" FOREIGN KEY ("passage_id") REFERENCES "public"."source_passage"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meaning_vector" ADD CONSTRAINT "meaning_vector_created_by_actor_id_actor_id_fk" FOREIGN KEY ("created_by_actor_id") REFERENCES "public"."actor"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "meaning_item_revision_unique" ON "meaning_item" USING btree ("revision_id");--> statement-breakpoint
CREATE UNIQUE INDEX "meaning_item_record_unique" ON "meaning_item" USING btree ("record_id");--> statement-breakpoint
CREATE INDEX "meaning_item_source_idx" ON "meaning_item" USING btree ("source_id");--> statement-breakpoint
CREATE INDEX "meaning_vector_item_idx" ON "meaning_vector" USING btree ("item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "meaning_vector_passage_unique" ON "meaning_vector" USING btree ("passage_id","part");