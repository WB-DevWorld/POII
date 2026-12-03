-- ADR-0016 slice 2 (ADR-0015 §9): read-only share links. Expand only: two new types, two new tables, their indexes.
-- share_link stores only the SHA-256 of a link's secret. share_link_view logs each successful read with a coarse client
-- class; it has no creator actor because the viewer is anonymous (the ADR-0016 §1 exception), and it never holds a user
-- agent or an address. target_id and project_id have no foreign key: a deleted target answers 410 share_link_target_gone.
CREATE TYPE "public"."share_link_kind" AS ENUM('conversation', 'story', 'picture', 'context_pack');--> statement-breakpoint
CREATE TYPE "public"."share_viewer_client" AS ENUM('browser_desktop', 'browser_mobile', 'bot', 'other');--> statement-breakpoint
CREATE TABLE "share_link" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	"kind" "share_link_kind" NOT NULL,
	"target_id" uuid,
	"project_id" uuid,
	"secret_sha256" text NOT NULL,
	"include_never_send" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_by_actor_id" uuid
);
--> statement-breakpoint
CREATE TABLE "share_link_view" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"share_link_id" uuid NOT NULL,
	"viewed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"client" "share_viewer_client" NOT NULL
);
--> statement-breakpoint
ALTER TABLE "share_link" ADD CONSTRAINT "share_link_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "share_link" ADD CONSTRAINT "share_link_created_by_actor_id_actor_id_fk" FOREIGN KEY ("created_by_actor_id") REFERENCES "public"."actor"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "share_link" ADD CONSTRAINT "share_link_revoked_by_actor_id_actor_id_fk" FOREIGN KEY ("revoked_by_actor_id") REFERENCES "public"."actor"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "share_link_view" ADD CONSTRAINT "share_link_view_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "share_link_view" ADD CONSTRAINT "share_link_view_share_link_id_share_link_id_fk" FOREIGN KEY ("share_link_id") REFERENCES "public"."share_link"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "share_link_secret_unique" ON "share_link" USING btree ("secret_sha256");--> statement-breakpoint
CREATE INDEX "share_link_workspace_idx" ON "share_link" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "share_link_target_idx" ON "share_link" USING btree ("workspace_id","kind","target_id");--> statement-breakpoint
CREATE INDEX "share_link_creator_idx" ON "share_link" USING btree ("created_by_actor_id");--> statement-breakpoint
CREATE INDEX "share_link_view_link_idx" ON "share_link_view" USING btree ("share_link_id","viewed_at");--> statement-breakpoint
CREATE INDEX "share_link_view_workspace_idx" ON "share_link_view" USING btree ("workspace_id");
