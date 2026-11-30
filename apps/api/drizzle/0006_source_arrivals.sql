CREATE TYPE "public"."arrival_outcome" AS ENUM('created', 'same_origin', 'same_content', 'revision_added');--> statement-breakpoint
CREATE TABLE "source_arrival" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"revision_id" uuid,
	"outcome" "arrival_outcome" NOT NULL,
	"arrived_at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor_id" uuid NOT NULL,
	"request_id" text,
	"kind" "source_kind" NOT NULL,
	"title" text NOT NULL,
	"file_name" text,
	"origin_key" text,
	"origin" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"content_sha256" text NOT NULL,
	"byte_length" integer NOT NULL,
	"ai_allowed_requested" boolean NOT NULL,
	"never_send_tightened" boolean DEFAULT false NOT NULL,
	"backfilled" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
ALTER TABLE "source_arrival" ADD CONSTRAINT "source_arrival_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_arrival" ADD CONSTRAINT "source_arrival_source_id_source_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."source"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_arrival" ADD CONSTRAINT "source_arrival_revision_id_source_revision_id_fk" FOREIGN KEY ("revision_id") REFERENCES "public"."source_revision"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_arrival" ADD CONSTRAINT "source_arrival_actor_id_actor_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actor"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "source_arrival_source_idx" ON "source_arrival" USING btree ("source_id","arrived_at");--> statement-breakpoint
CREATE INDEX "source_arrival_content_idx" ON "source_arrival" USING btree ("workspace_id","content_sha256");--> statement-breakpoint
-- ADR-0015 §6: one arrival per existing revision, reconstructed from what the database already knew (backfilled = true).
-- Ids are UUIDv7 from the API, never from the database, so each backfilled arrival takes the id of the revision it
-- describes (one row per revision; ids only need to be unique within this table). For a first revision, what the
-- arrival asked for (ai_allowed_requested) comes from its source.created audit event when present.
INSERT INTO "source_arrival" (
	"id", "workspace_id", "source_id", "revision_id", "outcome", "arrived_at", "actor_id", "request_id", "kind", "title",
	"file_name", "origin_key", "origin", "content_sha256", "byte_length", "ai_allowed_requested", "never_send_tightened", "backfilled"
)
SELECT
	r."id", s."workspace_id", s."id", r."id",
	(CASE WHEN r."revision_no" = 1 THEN 'created' ELSE 'revision_added' END)::"arrival_outcome",
	r."created_at", r."created_by_actor_id", NULL, s."kind", s."title",
	(CASE WHEN r."revision_no" = 1 THEN s."origin" ->> 'fileName' ELSE NULL END),
	s."origin_key",
	(CASE WHEN r."revision_no" = 1 THEN s."origin" ELSE '{}'::jsonb END),
	r."content_sha256", r."byte_length",
	COALESCE(
		(CASE WHEN r."revision_no" = 1 THEN (
			SELECT (e."details" ->> 'aiAllowed')::boolean FROM "audit_event" e
			WHERE e."action" = 'source.created' AND e."target_id" = s."id" AND e."details" ? 'aiAllowed'
			ORDER BY e."at" LIMIT 1
		) ELSE NULL END),
		s."ai_allowed"
	),
	false, true
FROM "source_revision" r
JOIN "source" s ON s."id" = r."source_id";
