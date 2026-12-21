ALTER TABLE materials ADD COLUMN prompt TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE materials ADD COLUMN prompt_by TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE materials ADD COLUMN prompt_updated_at INTEGER;
