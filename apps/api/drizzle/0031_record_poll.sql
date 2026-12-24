CREATE TYPE "public"."vote_choice" AS ENUM('agree', 'disagree', 'abstain');--> statement-breakpoint
CREATE TABLE "record_poll" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"record_id" uuid NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"question" text,
	"closes_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"closed_by_actor_id" uuid
);
--> statement-breakpoint
CREATE TABLE "record_poll_vote" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"poll_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"authority" "authority" NOT NULL,
	"choice" "vote_choice" NOT NULL,
	"reason" text,
	"cast_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "record_poll" ADD CONSTRAINT "record_poll_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "record_poll" ADD CONSTRAINT "record_poll_record_id_record_id_fk" FOREIGN KEY ("record_id") REFERENCES "public"."record"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "record_poll" ADD CONSTRAINT "record_poll_created_by_actor_id_actor_id_fk" FOREIGN KEY ("created_by_actor_id") REFERENCES "public"."actor"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "record_poll" ADD CONSTRAINT "record_poll_closed_by_actor_id_actor_id_fk" FOREIGN KEY ("closed_by_actor_id") REFERENCES "public"."actor"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "record_poll_vote" ADD CONSTRAINT "record_poll_vote_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "record_poll_vote" ADD CONSTRAINT "record_poll_vote_poll_id_record_poll_id_fk" FOREIGN KEY ("poll_id") REFERENCES "public"."record_poll"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "record_poll_vote" ADD CONSTRAINT "record_poll_vote_actor_id_actor_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actor"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "record_poll_record_idx" ON "record_poll" USING btree ("record_id");--> statement-breakpoint
CREATE INDEX "record_poll_workspace_idx" ON "record_poll" USING btree ("workspace_id","closed_at");--> statement-breakpoint
CREATE UNIQUE INDEX "record_poll_one_open" ON "record_poll" USING btree ("record_id") WHERE closed_at IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "record_poll_vote_unique" ON "record_poll_vote" USING btree ("poll_id","actor_id");