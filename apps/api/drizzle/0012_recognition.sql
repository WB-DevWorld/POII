CREATE TYPE "public"."identifier_kind" AS ENUM('url', 'doi', 'isbn', 'title_author');--> statement-breakpoint
CREATE TYPE "public"."link_kind" AS ENUM('same_as', 'replaces', 'supports', 'contradicts', 'mentions', 'comes_from');--> statement-breakpoint
CREATE TYPE "public"."link_made_by" AS ENUM('person', 'agent', 'recognition', 'ai');--> statement-breakpoint
CREATE TABLE "source_identifier" (
	"workspace_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"revision_id" uuid NOT NULL,
	"kind" "identifier_kind" NOT NULL,
	"value" text NOT NULL,
	CONSTRAINT "source_identifier_revision_id_kind_value_pk" PRIMARY KEY("revision_id","kind","value")
);
--> statement-breakpoint
CREATE TABLE "source_link" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"from_source_id" uuid NOT NULL,
	"to_source_id" uuid NOT NULL,
	"kind" "link_kind" NOT NULL,
	"made_by" "link_made_by" NOT NULL,
	"made_by_actor_id" uuid NOT NULL,
	"state" "assignment_state" NOT NULL,
	"basis" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	"decided_by_actor_id" uuid,
	CONSTRAINT "source_link_not_itself" CHECK ("source_link"."from_source_id" <> "source_link"."to_source_id"),
	CONSTRAINT "source_link_same_as_ordered" CHECK ("source_link"."kind" <> 'same_as' OR "source_link"."from_source_id" < "source_link"."to_source_id")
);
--> statement-breakpoint
ALTER TABLE "source_identifier" ADD CONSTRAINT "source_identifier_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_identifier" ADD CONSTRAINT "source_identifier_source_id_source_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."source"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_identifier" ADD CONSTRAINT "source_identifier_revision_id_source_revision_id_fk" FOREIGN KEY ("revision_id") REFERENCES "public"."source_revision"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_link" ADD CONSTRAINT "source_link_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_link" ADD CONSTRAINT "source_link_from_source_id_source_id_fk" FOREIGN KEY ("from_source_id") REFERENCES "public"."source"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_link" ADD CONSTRAINT "source_link_to_source_id_source_id_fk" FOREIGN KEY ("to_source_id") REFERENCES "public"."source"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_link" ADD CONSTRAINT "source_link_made_by_actor_id_actor_id_fk" FOREIGN KEY ("made_by_actor_id") REFERENCES "public"."actor"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_link" ADD CONSTRAINT "source_link_decided_by_actor_id_actor_id_fk" FOREIGN KEY ("decided_by_actor_id") REFERENCES "public"."actor"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "source_identifier_lookup_idx" ON "source_identifier" USING btree ("workspace_id","kind","value");--> statement-breakpoint
CREATE INDEX "source_identifier_source_idx" ON "source_identifier" USING btree ("source_id");--> statement-breakpoint
CREATE UNIQUE INDEX "source_link_unique" ON "source_link" USING btree ("from_source_id","to_source_id","kind");--> statement-breakpoint
CREATE INDEX "source_link_to_idx" ON "source_link" USING btree ("to_source_id");--> statement-breakpoint
CREATE INDEX "source_link_workspace_idx" ON "source_link" USING btree ("workspace_id","state");