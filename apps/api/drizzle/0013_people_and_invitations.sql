-- ADR-0016 slice 1: people with the roles owner, approver and viewer, invitations and removal. Expand only, except the
-- index swap at the end: the unique index auth_user_single_owner (one sign-in user per install, ADR-0009) gives way to
-- workspace_member_one_owner (exactly one active owner per workspace). Every existing workspace gets an owner membership
-- for its owner person, so nothing changes for the owner.
CREATE TYPE "public"."member_role" AS ENUM('owner', 'approver', 'viewer');--> statement-breakpoint
CREATE TABLE "invitation" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"role" "member_role" NOT NULL,
	"secret_sha256" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	"used_at" timestamp with time zone,
	"used_by_actor_id" uuid,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "invitation_role_not_owner" CHECK ("invitation"."role" <> 'owner')
);
--> statement-breakpoint
CREATE TABLE "workspace_member" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"role" "member_role" NOT NULL,
	"invited_by_actor_id" uuid,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL
);
--> statement-breakpoint
ALTER TABLE "invitation" ADD CONSTRAINT "invitation_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitation" ADD CONSTRAINT "invitation_created_by_actor_id_actor_id_fk" FOREIGN KEY ("created_by_actor_id") REFERENCES "public"."actor"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitation" ADD CONSTRAINT "invitation_used_by_actor_id_actor_id_fk" FOREIGN KEY ("used_by_actor_id") REFERENCES "public"."actor"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_member" ADD CONSTRAINT "workspace_member_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_member" ADD CONSTRAINT "workspace_member_actor_id_actor_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actor"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_member" ADD CONSTRAINT "workspace_member_invited_by_actor_id_actor_id_fk" FOREIGN KEY ("invited_by_actor_id") REFERENCES "public"."actor"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_member" ADD CONSTRAINT "workspace_member_created_by_actor_id_actor_id_fk" FOREIGN KEY ("created_by_actor_id") REFERENCES "public"."actor"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "invitation_secret_unique" ON "invitation" USING btree ("secret_sha256");--> statement-breakpoint
CREATE INDEX "invitation_workspace_idx" ON "invitation" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_member_actor_unique" ON "workspace_member" USING btree ("workspace_id","actor_id");--> statement-breakpoint
CREATE INDEX "workspace_member_actor_idx" ON "workspace_member" USING btree ("actor_id");--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_member_one_owner" ON "workspace_member" USING btree ("workspace_id") WHERE "workspace_member"."role" = 'owner' AND "workspace_member"."removed_at" IS NULL;--> statement-breakpoint
-- The owner membership of every existing workspace: its earliest person with authority `owner` that is not revoked
-- (the person the identity adapters resolve as the owner). Ids are UUIDv7 from the API, never from the database, so the
-- membership takes the id of the owner actor it describes (one row per actor). It is created by the workspace's system
-- actor, as the bootstrap creates the owner, or by the owner when there is none.
INSERT INTO "workspace_member" ("id", "workspace_id", "actor_id", "role", "invited_by_actor_id", "joined_at", "removed_at", "created_by_actor_id")
SELECT DISTINCT ON (a."workspace_id")
	a."id", a."workspace_id", a."id", 'owner'::"member_role", NULL, a."created_at", NULL,
	COALESCE((
		SELECT s."id" FROM "actor" s
		WHERE s."workspace_id" = a."workspace_id" AND s."kind" = 'system'
		ORDER BY s."created_at", s."id" LIMIT 1
	), a."id")
FROM "actor" a
WHERE a."kind" = 'person' AND a."authority" = 'owner' AND a."revoked_at" IS NULL
ORDER BY a."workspace_id", a."created_at", a."id";--> statement-breakpoint
-- The index swap: one sign-in user per person from now on, no longer one per install.
DROP INDEX "auth_user_single_owner";
