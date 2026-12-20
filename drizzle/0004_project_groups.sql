CREATE TABLE groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
ALTER TABLE projects ADD COLUMN group_id INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE materials ADD COLUMN group_id INTEGER NOT NULL DEFAULT 0;
