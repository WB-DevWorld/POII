-- ADR-0027 work apps (GitHub, Slack, Jira, Google Drive, email). Expand only: one new table with its checks and indexes; no
-- existing row changes. A row is one connection: where it reads, its key encrypted with the server's
-- POII_WORK_APPS_ENCRYPTION_KEY, how far it has read and when it reads next. Background reading and sending to AI are
-- both off by default. Not in a backup: a restored workspace connects its apps again; what they brought in is sources.
-- Self-contained. Numbered 0026 because 0024 and 0025 belong to other branches; if the merge order changes, generate it again.
CREATE TABLE "connector_app" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	"app" text NOT NULL,
	"name" text NOT NULL,
	"settings" jsonb NOT NULL,
	"account" text NOT NULL,
	"sealed_secret" text NOT NULL,
	"ai_allowed" boolean DEFAULT false NOT NULL,
	"background" boolean DEFAULT false NOT NULL,
	"every_minutes" integer DEFAULT 1440 NOT NULL,
	"read_from" timestamp with time zone NOT NULL,
	"cursors" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"totals" jsonb NOT NULL,
	"job_id" uuid,
	"problem" jsonb,
	"needs_attention" boolean DEFAULT false NOT NULL,
	"last_read_at" timestamp with time zone,
	"next_read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "connector_app_kind" CHECK ("connector_app"."app" IN ('github', 'slack', 'jira', 'google_drive', 'email')),
	CONSTRAINT "connector_app_interval" CHECK ("connector_app"."every_minutes" BETWEEN 15 AND 10080)
);
--> statement-breakpoint
ALTER TABLE "connector_app" ADD CONSTRAINT "connector_app_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connector_app" ADD CONSTRAINT "connector_app_created_by_actor_id_actor_id_fk" FOREIGN KEY ("created_by_actor_id") REFERENCES "public"."actor"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "connector_app_workspace_idx" ON "connector_app" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "connector_app_creator_idx" ON "connector_app" USING btree ("created_by_actor_id");--> statement-breakpoint
CREATE INDEX "connector_app_due_idx" ON "connector_app" USING btree ("next_read_at");
