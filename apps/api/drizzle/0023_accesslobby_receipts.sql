-- ADR-0012 Amendment 1 (AccessLobby December contract). Expand only: nullable columns on accesslobby_session for the
-- peer-session receipt, its check schedule, the sealed access and refresh tokens, and the session's absolute deadline.
-- Nothing existing changes; rows written before this have no receipt and their sessions end at their next request.
ALTER TABLE "accesslobby_session" ADD COLUMN "person_id" text;--> statement-breakpoint
ALTER TABLE "accesslobby_session" ADD COLUMN "receipt_ciphertext" text;--> statement-breakpoint
ALTER TABLE "accesslobby_session" ADD COLUMN "receipt_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "accesslobby_session" ADD COLUMN "check_after_seconds" integer;--> statement-breakpoint
ALTER TABLE "accesslobby_session" ADD COLUMN "offline_grace_seconds" integer;--> statement-breakpoint
ALTER TABLE "accesslobby_session" ADD COLUMN "last_good_check_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "accesslobby_session" ADD COLUMN "next_check_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "accesslobby_session" ADD COLUMN "check_claimed_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "accesslobby_session" ADD COLUMN "access_token_ciphertext" text;--> statement-breakpoint
ALTER TABLE "accesslobby_session" ADD COLUMN "access_token_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "accesslobby_session" ADD COLUMN "refresh_token_ciphertext" text;--> statement-breakpoint
ALTER TABLE "accesslobby_session" ADD COLUMN "refresh_claimed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "accesslobby_session" ADD COLUMN "signed_in_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "accesslobby_session" ADD COLUMN "deadline_at" timestamp with time zone;