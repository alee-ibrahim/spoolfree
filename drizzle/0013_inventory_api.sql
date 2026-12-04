CREATE TABLE "api_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"token_hash" text NOT NULL,
	"token_prefix" text NOT NULL,
	"scopes" jsonb DEFAULT '["inventory:read"]'::jsonb NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	"last_used_ip" text,
	"revoked_at" timestamp with time zone,
	"revoked_by" text
);
--> statement-breakpoint
ALTER TABLE "printer_status" ADD COLUMN "page_count_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "printer_status" ADD COLUMN "changed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "printers" ADD COLUMN "serial_number" text;--> statement-breakpoint
ALTER TABLE "printers" ADD COLUMN "serial_number_source" text;--> statement-breakpoint
ALTER TABLE "printers" ADD COLUMN "inventory_changed_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "api_tokens_token_unique" ON "api_tokens" USING btree ("token_hash");