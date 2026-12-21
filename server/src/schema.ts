import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const groups = sqliteTable("groups", {
id: integer("id").primaryKey({ autoIncrement: true }),
title: text("title").notNull(),
createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

export const projects = sqliteTable("projects", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  format: text("format").notNull(),
  docJson: text("doc_json").notNull().default(""),
groupId: integer("group_id").notNull().default(0),
  version: integer("version").notNull().default(1),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

export const materials = sqliteTable("materials", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  projectId: integer("project_id").notNull(),
  kind: text("kind").notNull().default("material"), // material | example
  name: text("name").notNull(),
  mime: text("mime").notNull().default(""),
  size: integer("size").notNull().default(0),
  blobKey: text("blob_key").notNull().default(""),
  textContent: text("text_content").notNull().default(""),
  metaJson: text("meta_json").notNull().default("{}"),
  version: integer("version").notNull().default(1),
  sourceProjectId: integer("source_project_id").notNull().default(0),
  sourceMaterialId: integer("source_material_id").notNull().default(0),
  linkPage: integer("link_page").notNull().default(-1),
  linkBlock: integer("link_block").notNull().default(-1),
groupId: integer("group_id").notNull().default(0),
  // 修改提示词框：素材编辑/展示界面下方，用户和 Muse 都可见、可编辑的同一条提示词。
  // 用户提修改/新建要求，Muse 把要求整理成提示词写进这里再执行；用户可亲手改，
  // Muse 执行前读这里的最新版。promptBy: user=用户写的/改的，claude=Muse 整理的。
  prompt: text("prompt").notNull().default(""),
  promptBy: text("prompt_by").notNull().default(""),
  promptUpdatedAt: integer("prompt_updated_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

export const messages = sqliteTable("messages", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  projectId: integer("project_id").notNull(),
  role: text("role").notNull(), // user | assistant | system
  text: text("text").notNull(),
  regionJson: text("region_json").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});
