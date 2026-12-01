CREATE TYPE "public"."import_batch_status" AS ENUM('reading', 'ready', 'failed');--> statement-breakpoint
CREATE TYPE "public"."import_decision" AS ENUM('undecided', 'bring_in', 'skip', 'later');--> statement-breakpoint
CREATE TYPE "public"."import_item_kind" AS ENUM('conversation', 'document');--> statement-breakpoint
CREATE TYPE "public"."import_item_status" AS ENUM('not_imported', 'queued', 'imported', 'failed');--> statement-breakpoint
CREATE TABLE "import_batch" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	"uploads" jsonb NOT NULL,
	"status" "import_batch_status" DEFAULT 'reading' NOT NULL,
	"read_job_id" uuid,
	"counts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"not_read" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"problems" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"projects" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"read_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "import_item" (
	"id" uuid PRIMARY KEY NOT NULL,
	"batch_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"kind" "import_item_kind" NOT NULL,
	"provider" text,
	"external_id" text,
	"origin_key" text,
	"title" text NOT NULL,
	"file_name" text,
	"source_created_at" timestamp with time zone,
	"source_updated_at" timestamp with time zone,
	"project_id" text,
	"message_count" integer,
	"char_length" integer NOT NULL,
	"preview" text NOT NULL,
	"storage_key" text NOT NULL,
	"existing_state" text NOT NULL,
	"existing_source_id" uuid,
	"decision" "import_decision" DEFAULT 'undecided' NOT NULL,
	"decided_at" timestamp with time zone,
	"decided_by_actor_id" uuid,
	"import_status" "import_item_status" DEFAULT 'not_imported' NOT NULL,
	"import_job_id" uuid,
	"source_id" uuid,
	"import_outcome" text,
	"import_error" text,
	"imported_at" timestamp with time zone,
	"reviewed_at" timestamp with time zone,
	CONSTRAINT "import_item_position" CHECK ("import_item"."position" >= 0)
);
--> statement-breakpoint
ALTER TABLE "import_item" ADD CONSTRAINT "import_item_batch_id_import_batch_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."import_batch"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "import_batch_workspace_idx" ON "import_batch" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "import_item_batch_idx" ON "import_item" USING btree ("batch_id","position");--> statement-breakpoint
CREATE INDEX "import_item_decision_idx" ON "import_item" USING btree ("batch_id","decision");--> statement-breakpoint
CREATE INDEX "import_item_origin_idx" ON "import_item" USING btree ("workspace_id","origin_key");