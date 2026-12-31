ALTER TABLE "devices" ADD COLUMN "agent_session" text;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "agent_seq" integer DEFAULT 0 NOT NULL;