ALTER TABLE materials ADD COLUMN source_project_id INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE materials ADD COLUMN source_material_id INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE materials ADD COLUMN link_page INTEGER NOT NULL DEFAULT -1;
--> statement-breakpoint
ALTER TABLE materials ADD COLUMN link_block INTEGER NOT NULL DEFAULT -1;
