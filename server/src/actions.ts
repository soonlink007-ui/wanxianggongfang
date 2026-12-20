// 办公文档生成器 server actions.
// 双通道编辑与同步：用户在界面点选编辑、Muse 通过对话/云端任务编辑，
// 都写同一份服务端状态；projects/materials 带 version，写入时校验
// baseVersion，冲突时返回最新状态而不是互相覆盖。
import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { asc, desc, eq } from "drizzle-orm";
import * as schema from "./schema";

export const FORMATS = [
"pdf", "pptx", "docx", "xlsx", "markdown", "text", "csv",
"image", "mindmap", "video", "audio",
] as const;
const formatEnum = z.enum(FORMATS);

const blockSchema = z.object({
type: z.enum(["heading", "paragraph", "bullets", "table", "image", "video", "audio", "quote", "callout", "divider"]),
text: z.string().max(4000).default(""),
items: z.array(z.string().max(1000)).max(30).default([]),
rows: z.array(z.array(z.string().max(500)).max(12)).max(60).default([]),
materialId: z.number().int().nullable().default(null),
caption: z.string().max(500).default(""),
align: z.enum(["left", "center", "right"]).default("left"),
widthPct: z.number().min(20).max(100).default(100),
});
const pageSchema = z.object({
heading: z.string().max(200).default(""),
blocks: z.array(blockSchema).max(40).default([]),
});
const docSchema = z.object({
title: z.string().max(200),
subtitle: z.string().max(300).default(""),
accent: z.string().max(20).default("#1e3a5f"),
font: z.enum(["songti", "heiti", "kaiti"]).default("songti"),
pages: z.array(pageSchema).min(1).max(40),
});
export type DocModel = z.infer<typeof docSchema>;

const regionSchema = z.object({
pageIndex: z.number().int().min(0),
x: z.number().min(0).max(1), y: z.number().min(0).max(1),
w: z.number().min(0).max(1), h: z.number().min(0).max(1),
});

function base64ToBytes(base64: string): Uint8Array {
const clean = base64.replace(/^data:[^,]+,/, "");
const bin = atob(clean);
const bytes = new Uint8Array(bin.length);
for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
return bytes;
}
function bytesToBase64(bytes: Uint8Array): string {
let bin = "";
const chunk = 0x8000;
for (let i = 0; i < bytes.length; i += chunk) {
bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
}
return btoa(bin);
}
const now = () => new Date();
const FORMAT_LABEL: Record<string, string> = {
pdf: "PDF 文档", pptx: "PPT 演示文稿", docx: "Word 文档", xlsx: "Excel 表格",
markdown: "Markdown 文档", text: "纯文本", csv: "CSV 表格", image: "图片/海报",
mindmap: "思维导图大纲", video: "视频", audio: "音频/声音",
};
const FORMAT_RULES: Record<string, string> = {
pdf: "A4 纵向页面，每页是一个章节：标题+正文段落+可插入图片块（image，引用素材 id）。视频/音频不能嵌入 PDF，如需提及用 video/audio 块占位并在 caption 说明（导出时以封面和说明呈现）。注意字体与版式正式。",
pptx: "16:9 幻灯片，每页一张：第一页封面（标题页），其余每页一个观点，heading 是页标题，bullets 简洁（每条不超过 30 字）。图片、视频、音频都可以嵌入（image/video/audio 块引用素材 id）。",
docx: "Word 文档，每页是一个章节：标题、段落、列表、表格、图片。视频/音频不能真正嵌入，用占位块加说明。",
xlsx: "Excel 工作簿，每页是一张工作表（heading 是表名），主体是 table 块（第一行是表头），数字写纯数字字符串。图片可放在表后。不要长段落。",
markdown: "Markdown 文档，结构清晰的标题层级与列表，可引用图片。",
text: "纯文本，只用段落和列表，不要表格和图片块。",
csv: "CSV 数据，每页一张表，主体 table 块，第一行表头，数据规整。",
image: "一张图片/海报的版面：通常 1 页，大标题、少量文字、图片块排版，文字精炼醒目。",
mindmap: "思维导图大纲：第一页 heading 是中心主题，bullets 是分支，分支下层级用「分支 / 子项 / 细节」的斜杠路径写法或缩进两空格表示层级。只用 bullets，不要段落。",
video: "视频项目：每页是一个分镜/段落，写清画面、旁白/字幕文字，并引用视频/图片/音频素材块。说明剪辑顺序与时长建议。",
audio: "音频项目：每页是一个段落，写清旁白稿/歌词/音效说明，并引用音频素材块。说明语速、情绪与配乐建议。",
};

async function loadProject(ctx: Ctx, id: number) {
const db = ctx.db<typeof schema>();
const [p] = await db.select().from(schema.projects).where(eq(schema.projects.id, id));
return p?? null;
}

type MaterialRow = typeof schema.materials.$inferSelect;
// 跨文档活链接：引用行本身不存文件，读取时解析源头最新状态，
// 源文档/源素材改了，引用处自动同步；源头被删则标记失效。
async function resolveMaterials(ctx: Ctx, mats: MaterialRow[]): Promise<MaterialRow[]> {
  const db = ctx.db<typeof schema>();
  const out: MaterialRow[] = [];
  for (const m of mats) {
    if (m.sourceMaterialId > 0) {
      const [src] = await db.select().from(schema.materials).where(eq(schema.materials.id, m.sourceMaterialId));
      const [srcProject] = src
        ? await db.select().from(schema.projects).where(eq(schema.projects.id, src.projectId))
        : [undefined];
      if (!src) {
        out.push({ ...m, name: `${m.name}（源素材已删除）`, blobKey: "",
          metaJson: JSON.stringify({ ...safeJson(m.metaJson), linkedFrom: "已删除的源素材", linkBroken: true }) });
      } else {
        out.push({ ...m, name: src.name, mime: src.mime, size: src.size, blobKey: src.blobKey,
          textContent: src.textContent,
          metaJson: JSON.stringify({ ...safeJson(src.metaJson), ...safeJson(m.metaJson),
            linkedFrom: `「${srcProject?.title ?? "其他项目"}」`, sourceVersion: src.version }) });
      }
    } else if (m.sourceProjectId > 0 && m.linkPage >= 0) {
      const [srcProject] = await db.select().from(schema.projects).where(eq(schema.projects.id, m.sourceProjectId));
      const srcDoc = srcProject?.docJson ? safeDoc(srcProject.docJson) : null;
      const block = srcDoc?.pages[m.linkPage]?.blocks[m.linkBlock];
      if (!srcProject || !block || block.type !== "table") {
        out.push({ ...m, textContent: "（源表格已不存在）",
          metaJson: JSON.stringify({ ...safeJson(m.metaJson), linkedFrom: "已删除的源表格", linkBroken: true }) });
      } else {
        out.push({ ...m,
          textContent: block.rows.map((r) => r.join("\t")).join("\n"),
          metaJson: JSON.stringify({ ...safeJson(m.metaJson),
            linkedFrom: `「${srcProject.title}」的表格`, sourceVersion: srcProject.version }) });
      }
    } else out.push(m);
  }
  return out;
}


async function groupMaterials(ctx: Ctx, groupId: number): Promise<MaterialRow[]> {
const db = ctx.db<typeof schema>();
const docs = await db.select().from(schema.projects).where(eq(schema.projects.groupId, groupId));
const docIds = new Set(docs.map((d) => d.id));
const all = await db.select().from(schema.materials).orderBy(asc(schema.materials.id));
const rows = all.filter((m) => m.groupId === groupId || docIds.has(m.projectId));
return resolveMaterials(ctx, rows);
}

async function projectPayload(ctx: Ctx, id: number) {
const db = ctx.db<typeof schema>();
const p = await loadProject(ctx, id);
if (!p) return null;
const mats = p.groupId > 0 ? await groupMaterials(ctx, p.groupId)
: await resolveMaterials(ctx, await db.select().from(schema.materials)
.where(eq(schema.materials.projectId, id)).orderBy(asc(schema.materials.id)));
const [group] = p.groupId > 0
? await db.select().from(schema.groups).where(eq(schema.groups.id, p.groupId)) : [undefined];
const msgs = await db.select().from(schema.messages)
.where(eq(schema.messages.projectId, id)).orderBy(asc(schema.messages.id));
const materials = await Promise.all(mats.map(async (m) => ({
id: m.id, kind: m.kind, name: m.name, mime: m.mime, size: m.size,
textContent: m.textContent.slice(0, 20000),
meta: safeJson(m.metaJson), version: m.version,
url: m.blobKey? await ctx.blobs.getUrl(m.blobKey).catch(() => ""): "",
createdAt: m.createdAt.toISOString(), updatedAt: m.updatedAt.toISOString(),
})));
return {
project: {
id: p.id, title: p.title, format: p.format, version: p.version,
groupId: p.groupId, groupTitle: group?.title ?? "",
doc: p.docJson? safeDoc(p.docJson): null,
createdAt: p.createdAt.toISOString(), updatedAt: p.updatedAt.toISOString(),
},
materials,
messages: msgs.map((m) => ({
id: m.id, role: m.role, text: m.text,
region: m.regionJson? safeJson(m.regionJson): null,
createdAt: m.createdAt.toISOString(),
})),
};
}
function safeJson(s: string): Record<string, unknown> {
try { const v = JSON.parse(s); return v && typeof v === "object"? v: {};} catch { return {};}
}
function safeDoc(s: string): DocModel | null {
try { const r = docSchema.safeParse(JSON.parse(s)); return r.success? r.data: null;} catch { return null;}
}

const projectPayloadSchema = z.object({
project: z.object({
id: z.number(), title: z.string(), format: z.string(), version: z.number(),
groupId: z.number(), groupTitle: z.string(),
doc: docSchema.nullable(), createdAt: z.string(), updatedAt: z.string(),
}),
materials: z.array(z.object({
id: z.number(), kind: z.string(), name: z.string(), mime: z.string(), size: z.number(),
textContent: z.string(), meta: z.record(z.string(), z.unknown()), version: z.number(),
url: z.string(), createdAt: z.string(), updatedAt: z.string(),
})),
messages: z.array(z.object({
id: z.number(), role: z.string(), text: z.string(),
region: z.record(z.string(), z.unknown()).nullable(), createdAt: z.string(),
})),
});

export const Actions = {
listGroups: defineAction({
description: "列出全部项目（一个项目组织素材库、范例库和多份不同格式的文档）。",
request: z.object({}),
response: z.object({
groups: z.array(z.object({
id: z.number(), title: z.string(), docCount: z.number(), materialCount: z.number(),
formats: z.array(z.string()), updatedAt: z.string(),
})),
}),
async handler(ctx) {
const db = ctx.db<typeof schema>();
const gs = await db.select().from(schema.groups).orderBy(desc(schema.groups.updatedAt));
const docs = await db.select().from(schema.projects);
const mats = await db.select().from(schema.materials);
return { groups: gs.map((g) => {
const gDocs = docs.filter((d) => d.groupId === g.id);
const docIds = new Set(gDocs.map((d) => d.id));
return {
id: g.id, title: g.title, docCount: gDocs.length,
materialCount: mats.filter((m) => m.groupId === g.id || docIds.has(m.projectId)).length,
formats: [...new Set(gDocs.map((d) => d.format))],
updatedAt: g.updatedAt.toISOString(),
};
}) };
},
}),

createGroup: defineAction({
description: "新建一个项目，把相关素材、范例和文档组织在一起。",
request: z.object({ title: z.string().trim().min(1).max(200) }),
response: z.object({ id: z.number() }),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const [row] = await db.insert(schema.groups).values({ title: args.title }).returning();
if (!row) throw new Error("创建失败");
ctx.invalidateQueries();
return { id: row.id };
},
}),

getGroup: defineAction({
description: "读取一个项目的文档列表与共享素材库/范例库。",
request: z.object({ id: z.number().int() }),
response: z.object({
data: z.object({
group: z.object({ id: z.number(), title: z.string() }),
documents: z.array(z.object({
id: z.number(), title: z.string(), format: z.string(), version: z.number(),
hasDoc: z.boolean(), updatedAt: z.string(),
})),
materials: z.array(z.object({
id: z.number(), kind: z.string(), name: z.string(), mime: z.string(), size: z.number(),
textContent: z.string(), meta: z.record(z.string(), z.unknown()), version: z.number(),
url: z.string(), createdAt: z.string(), updatedAt: z.string(),
})),
}).nullable(),
}),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const [g] = await db.select().from(schema.groups).where(eq(schema.groups.id, args.id));
if (!g) return { data: null };
const docs = await db.select().from(schema.projects)
.where(eq(schema.projects.groupId, g.id)).orderBy(desc(schema.projects.updatedAt));
const mats = await groupMaterials(ctx, g.id);
const materials = await Promise.all(mats.map(async (m) => ({
id: m.id, kind: m.kind, name: m.name, mime: m.mime, size: m.size,
textContent: m.textContent.slice(0, 20000), meta: safeJson(m.metaJson), version: m.version,
url: m.blobKey ? await ctx.blobs.getUrl(m.blobKey).catch(() => "") : "",
createdAt: m.createdAt.toISOString(), updatedAt: m.updatedAt.toISOString(),
})));
return { data: {
group: { id: g.id, title: g.title },
documents: docs.map((d) => ({ id: d.id, title: d.title, format: d.format, version: d.version,
hasDoc: !!d.docJson, updatedAt: d.updatedAt.toISOString() })),
materials,
} };
},
}),

renameGroup: defineAction({
description: "重命名项目。",
request: z.object({ id: z.number().int(), title: z.string().trim().min(1).max(200) }),
response: z.object({ ok: z.boolean() }),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
await db.update(schema.groups).set({ title: args.title, updatedAt: now() }).where(eq(schema.groups.id, args.id));
ctx.invalidateQueries();
return { ok: true };
},
}),

deleteGroup: defineAction({
description: "删除整个项目及其全部文档与素材。",
request: z.object({ id: z.number().int() }),
response: z.object({ ok: z.boolean() }),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const docs = await db.select().from(schema.projects).where(eq(schema.projects.groupId, args.id));
const mats = await groupMaterials(ctx, args.id);
const seenKeys = new Set<string>();
for (const m of mats) {
if (m.blobKey && m.sourceMaterialId === 0 && !seenKeys.has(m.blobKey)) {
seenKeys.add(m.blobKey);
await ctx.blobs.delete(m.blobKey).catch(() => undefined);
}
}
for (const m of mats) await db.delete(schema.materials).where(eq(schema.materials.id, m.id));
for (const d of docs) {
await db.delete(schema.messages).where(eq(schema.messages.projectId, d.id));
await db.delete(schema.projects).where(eq(schema.projects.id, d.id));
}
await db.delete(schema.groups).where(eq(schema.groups.id, args.id));
ctx.invalidateQueries();
return { ok: true };
},
}),

listProjects: defineAction({
description: "列出全部文档项目（最新修改在前）。",
request: z.object({}),
response: z.object({
projects: z.array(z.object({
id: z.number(), title: z.string(), format: z.string(), version: z.number(),
hasDoc: z.boolean(), updatedAt: z.string(),
})),
}),
async handler(ctx) {
const db = ctx.db<typeof schema>();
const rows = await db.select().from(schema.projects).orderBy(desc(schema.projects.updatedAt));
return { projects: rows.map((p) => ({
id: p.id, title: p.title, format: p.format, version: p.version,
hasDoc:!!p.docJson, updatedAt: p.updatedAt.toISOString(),
}))};
},
}),

createProject: defineAction({
description: "按所选格式新建一个文档项目。",
request: z.object({ format: formatEnum, title: z.string().trim().max(200).default(""),
groupId: z.number().int().default(0)}),
response: z.object({ id: z.number(), groupId: z.number()}),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
let groupId = args.groupId;
const title = args.title || "未命名" + (FORMAT_LABEL[args.format] ?? "文档");
if (groupId === 0) {
const [g] = await db.insert(schema.groups).values({ title }).returning();
groupId = g?.id ?? 0;
}
const [row] = await db.insert(schema.projects).values({ title, format: args.format, groupId }).returning();
if (!row) throw new Error("创建失败");
if (groupId > 0) await db.update(schema.groups).set({ updatedAt: now() }).where(eq(schema.groups.id, groupId));
ctx.invalidateQueries();
return { id: row.id, groupId };
},
}),

getProject: defineAction({
description: "读取一个项目的文档、素材、范例与对话记录（界面轮询它实现双通道同步）。",
request: z.object({ id: z.number().int()}),
response: z.object({ data: projectPayloadSchema.nullable()}),
async handler(ctx, args) {
return { data: await projectPayload(ctx, args.id)};
},
}),

deleteProject: defineAction({
description: "删除一个项目及其素材文件。",
request: z.object({ id: z.number().int()}),
response: z.object({ ok: z.boolean()}),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const mats = await db.select().from(schema.materials).where(eq(schema.materials.projectId, args.id));
for (const m of mats) if (m.blobKey) await ctx.blobs.delete(m.blobKey).catch(() => undefined);
await db.batch([
db.delete(schema.materials).where(eq(schema.materials.projectId, args.id)),
db.delete(schema.messages).where(eq(schema.messages.projectId, args.id)),
db.delete(schema.projects).where(eq(schema.projects.id, args.id)),
]);
ctx.invalidateQueries();
return { ok: true};
},
}),

renameProject: defineAction({
description: "重命名项目。",
request: z.object({ id: z.number().int(), title: z.string().trim().min(1).max(200)}),
response: z.object({ ok: z.boolean()}),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
await db.update(schema.projects).set({ title: args.title, updatedAt: now()})
.where(eq(schema.projects.id, args.id));
ctx.invalidateQueries();
return { ok: true};
},
}),

uploadMaterial: defineAction({
description: "上传一个素材或范例文件（kind=material 素材 / example 范例，两者分开存放）到云端。",
request: z.object({
projectId: z.number().int().default(0),
groupId: z.number().int().default(0),
kind: z.enum(["material", "example"]),
name: z.string().min(1).max(300),
mime: z.string().max(200).default(""),
dataBase64: z.string().max(60_000_000),
textContent: z.string().max(200_000).default(""),
meta: z.record(z.string(), z.unknown()).default({}),
}),
response: z.object({ id: z.number()}),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const bytes = base64ToBytes(args.dataBase64);
const key = `projects/${args.projectId}/${args.kind}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${args.name.replace(/[^\w.\-]+/g, "_")}`;
await ctx.blobs.put(key, bytes, { contentType: args.mime || "application/octet-stream"});
const [row] = await db.insert(schema.materials).values({
projectId: args.projectId, groupId: args.groupId, kind: args.kind, name: args.name, mime: args.mime,
size: bytes.length, blobKey: key, textContent: args.textContent.slice(0, 100_000),
metaJson: JSON.stringify(args.meta),
}).returning();
if (!row) throw new Error("上传失败");
if (args.projectId > 0) await db.insert(schema.messages).values({
projectId: args.projectId, role: "system",
text: `已上传${args.kind === "example"? "范例": "素材"}「${args.name}」`,
});
ctx.invalidateQueries();
return { id: row.id};
},
}),

replaceMaterial: defineAction({
description: "用编辑后的文件替换一个素材（图片/视频/音频编辑保存时用），带版本校验防覆盖。",
request: z.object({
materialId: z.number().int(), baseVersion: z.number().int(),
name: z.string().min(1).max(300), mime: z.string().max(200),
dataBase64: z.string().max(60_000_000),
meta: z.record(z.string(), z.unknown()).default({}),
saveAsNew: z.boolean().default(false),
}),
response: z.object({ ok: z.boolean(), id: z.number(), version: z.number(), conflict: z.boolean()}),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const [m] = await db.select().from(schema.materials).where(eq(schema.materials.id, args.materialId));
if (!m) throw new Error("素材不存在");
if (!args.saveAsNew && m.version!== args.baseVersion) {
return { ok: false, id: m.id, version: m.version, conflict: true};
}
const bytes = base64ToBytes(args.dataBase64);
const key = `projects/${m.projectId}/${m.kind}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${args.name.replace(/[^\w.\-]+/g, "_")}`;
await ctx.blobs.put(key, bytes, { contentType: args.mime || "application/octet-stream"});
if (args.saveAsNew) {
const [row] = await db.insert(schema.materials).values({
projectId: m.projectId, kind: m.kind, name: args.name, mime: args.mime,
size: bytes.length, blobKey: key, metaJson: JSON.stringify({...safeJson(m.metaJson),...args.meta, derivedFrom: m.id}),
}).returning();
if (!row) throw new Error("保存失败");
ctx.invalidateQueries();
return { ok: true, id: row.id, version: row.version, conflict: false};
}
await db.update(schema.materials).set({
name: args.name, mime: args.mime, size: bytes.length, blobKey: key,
metaJson: JSON.stringify({...safeJson(m.metaJson),...args.meta}),
version: m.version + 1, updatedAt: now(),
}).where(eq(schema.materials.id, m.id));
if (m.blobKey) await ctx.blobs.delete(m.blobKey).catch(() => undefined);
ctx.invalidateQueries();
return { ok: true, id: m.id, version: m.version + 1, conflict: false};
},
}),

updateMaterialMeta: defineAction({
description: "保存素材的编辑设置（如视频裁剪起止、字幕、音频选区），带版本校验。",
request: z.object({
materialId: z.number().int(), baseVersion: z.number().int(),
meta: z.record(z.string(), z.unknown()),
}),
response: z.object({ ok: z.boolean(), version: z.number(), conflict: z.boolean()}),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const [m] = await db.select().from(schema.materials).where(eq(schema.materials.id, args.materialId));
if (!m) throw new Error("素材不存在");
if (m.version!== args.baseVersion) return { ok: false, version: m.version, conflict: true};
await db.update(schema.materials).set({
metaJson: JSON.stringify({...safeJson(m.metaJson),...args.meta}),
version: m.version + 1, updatedAt: now(),
}).where(eq(schema.materials.id, m.id));
ctx.invalidateQueries();
return { ok: true, version: m.version + 1, conflict: false};
},
}),

deleteMaterial: defineAction({
description: "删除一个素材或范例。",
request: z.object({ materialId: z.number().int()}),
response: z.object({ ok: z.boolean()}),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const [m] = await db.select().from(schema.materials).where(eq(schema.materials.id, args.materialId));
if (m?.blobKey) await ctx.blobs.delete(m.blobKey).catch(() => undefined);
await db.delete(schema.materials).where(eq(schema.materials.id, args.materialId));
ctx.invalidateQueries();
return { ok: true};
},
}),

updateDoc: defineAction({
description: "保存用户手动编辑后的文档（底部工具栏操作），带版本校验，冲突时不覆盖并返回最新版。",
request: z.object({
projectId: z.number().int(), baseVersion: z.number().int(), doc: docSchema,
}),
response: z.object({ ok: z.boolean(), version: z.number(), conflict: z.boolean(), doc: docSchema.nullable()}),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const p = await loadProject(ctx, args.projectId);
if (!p) throw new Error("项目不存在");
if (p.version!== args.baseVersion) {
return { ok: false, version: p.version, conflict: true, doc: p.docJson? safeDoc(p.docJson): null};
}
await db.update(schema.projects).set({
docJson: JSON.stringify(args.doc), title: args.doc.title || p.title,
version: p.version + 1, updatedAt: now(),
}).where(eq(schema.projects.id, p.id));
ctx.invalidateQueries();
return { ok: true, version: p.version + 1, conflict: false, doc: args.doc};
},
}),

generate: defineAction({
description: "Muse 按用户要求、素材与范例生成或修改文档；可带页面画框区域，精确修改那个位置。",
request: z.object({
projectId: z.number().int(),
instruction: z.string().trim().min(1).max(4000),
region: regionSchema.nullable().default(null),
focusMaterialId: z.number().int().nullable().default(null),
}),
response: z.object({
ok: z.boolean(), reply: z.string(), version: z.number(), conflict: z.boolean(),
}),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const p = await loadProject(ctx, args.projectId);
if (!p) throw new Error("项目不存在");
const startVersion = p.version;
const mats = p.groupId > 0 ? await groupMaterials(ctx, p.groupId)
: await resolveMaterials(ctx, await db.select().from(schema.materials)
.where(eq(schema.materials.projectId, p.id)).orderBy(asc(schema.materials.id)));
const examples = mats.filter((m) => m.kind === "example");
const materials = mats.filter((m) => m.kind === "material");
const currentDoc = p.docJson? safeDoc(p.docJson): null;

await db.insert(schema.messages).values({
projectId: p.id, role: "user", text: args.instruction,
regionJson: args.region? JSON.stringify(args.region): "",
});

const describe = (m: typeof mats[number]) => {
const meta = safeJson(m.metaJson);
const bits = [`id=${m.id}`, `文件名「${m.name}」`, m.mime || "未知类型"];
if (meta.trimStart!= null || meta.trimEnd!= null) bits.push(`已设置裁剪 ${meta.trimStart?? 0}s–${meta.trimEnd?? "结尾"}s`);
if (meta.caption) bits.push(`字幕/说明：${String(meta.caption)}`);
if (meta.linkedFrom) bits.push(`跨文档引用自${String(meta.linkedFrom)}（已同步最新版）`);
let s = `- ${bits.join("，")}`;
if (m.textContent.trim()) s += `\n 文字内容（节选）：${m.textContent.slice(0, 6000)}`;
return s;
};

// 范例图片 + 被点名的素材图片送视觉模型，让 Muse 真的“看一眼范例”。
const images: { dataBase64: string; mimeType: "image/jpeg" | "image/png"; caption: string}[] = [];
const imageCandidates = [
...examples.filter((m) => m.mime.startsWith("image/")),
...materials.filter((m) => m.mime.startsWith("image/") && (m.id === args.focusMaterialId || args.region)),
...materials.filter((m) => m.mime.startsWith("image/")),
];
const seen = new Set<number>();
for (const m of imageCandidates) {
if (images.length >= 6 || seen.has(m.id)) continue;
seen.add(m.id);
if (!m.blobKey || m.size > 4_500_000) continue;
try {
const res = await fetch(await ctx.blobs.getUrl(m.blobKey));
if (!res.ok) continue;
const bytes = new Uint8Array(await res.arrayBuffer());
images.push({
dataBase64: bytesToBase64(bytes),
mimeType: m.mime === "image/png"? "image/png": "image/jpeg",
caption: `${m.kind === "example"? "范例": "素材"} id=${m.id}「${m.name}」`,
});
} catch { /* 看不了图就只用文字说明 */}
}

const regionText = args.region
? `\n用户在第 ${args.region.pageIndex + 1} 页上画了一个框：横向 ${Math.round(args.region.x * 100)}%–${Math.round((args.region.x + args.region.w) * 100)}%，纵向 ${Math.round(args.region.y * 100)}%–${Math.round((args.region.y + args.region.h) * 100)}%（页面左上角为原点）。请只针对这个区域按要求修改/放入内容（例如把指定的照片放进这个区域、改这块文字），其余部分保持不变。`
: "";
const focusText = args.focusMaterialId
? `\n用户当前选中的素材 id=${args.focusMaterialId}，要求多半针对它。`
: "";

const prompt = `你正在和用户一起做一份${FORMAT_LABEL[p.format]?? p.format}，边聊边改。
格式要求：${FORMAT_RULES[p.format]?? ""}

${examples.length? `以下是用户给的范例，照它的版式、结构、语气和风格来做，但不要把范例的内容当素材抄进文档（除非用户明确要求）：\n${examples.map(describe).join("\n")}`: "用户没有提供范例。"}
${materials.length? `以下是用户提供的素材，内容要基于这些素材，不要编造素材里没有的事实、数字和人名；图片/视频/音频块用 materialId 引用对应素材：\n${materials.map(describe).join("\n")}`: "用户还没有上传素材，基于用户的要求写作，不要编造具体事实数据，需要数据处用占位说明。"}

${currentDoc? `在现有文档基础上修改，没有要求改动的部分原样保留：\n${JSON.stringify(currentDoc).slice(0, 24000)}`: "还没有文档，这次从零生成。"}

${args.instruction}${regionText}${focusText}

输出修改后的完整文档，并用一两句话回复用户说明你做了什么（reply）。accent 是主题色十六进制，font 选 songti/heiti/kaiti 之一贴合文档气质。`;

const result = await ctx.inference.complete(prompt, {
schema: z.object({ doc: docSchema, reply: z.string().max(1000)}),
images: images.length? images: undefined,
timeout_secs: 240,
});

// 生成期间用户可能手动改了文档：版本变了就不覆盖，提示重试。
const fresh = await loadProject(ctx, p.id);
if (!fresh) throw new Error("项目不存在");
if (fresh.version!== startVersion) {
const reply = "生成期间你手动改了文档，为避免覆盖你的修改，这次生成没有写入。请再发一次要求，我会在最新版上改。";
await db.insert(schema.messages).values({ projectId: p.id, role: "assistant", text: reply});
ctx.invalidateQueries();
return { ok: false, reply, version: fresh.version, conflict: true};
}
// 清理引用了不存在素材的媒体块
const validIds = new Set(materials.map((m) => m.id));
for (const page of result.doc.pages) {
for (const b of page.blocks) {
if ((b.type === "image" || b.type === "video" || b.type === "audio") &&
(b.materialId == null ||!validIds.has(b.materialId))) {
b.materialId = null;
}
}
}
await db.update(schema.projects).set({
docJson: JSON.stringify(result.doc),
title: result.doc.title || p.title,
version: p.version + 1, updatedAt: now(),
}).where(eq(schema.projects.id, p.id));
await db.insert(schema.messages).values({ projectId: p.id, role: "assistant", text: result.reply});
ctx.invalidateQueries();
return { ok: true, reply: result.reply, version: p.version + 1, conflict: false};
},
}),

composeAudio: defineAction({
description: "Muse 从零创作一段声音的谱子/脚本（音乐旋律、音效或语音朗读稿），界面据此合成可试听的音频。",
request: z.object({
projectId: z.number().int(),
instruction: z.string().trim().min(1).max(2000),
mode: z.enum(["music", "effect", "voice"]),
}),
response: z.object({
title: z.string(), reply: z.string(),
tempo: z.number(), script: z.string(),
notes: z.array(z.object({
midi: z.number().int().min(24).max(108),
start: z.number().min(0), dur: z.number().min(0.05).max(8),
wave: z.enum(["sine", "triangle", "square", "sawtooth"]).default("triangle"),
gain: z.number().min(0.05).max(1).default(0.6),
})).max(240),
}),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const p = await loadProject(ctx, args.projectId);
const modeText = args.mode === "music"
? "创作一段短音乐旋律（8–30 秒），notes 是音符：midi 音高、start 起始拍数、dur 拍数、wave 波形、gain 音量。可以有和声层（同一时间多个音符，gain 较小）。tempo 是每分钟拍数。"
: args.mode === "effect"
? "设计一个音效（如提示音、转场、自然感音效），用音符的音高滑动感、短促与长音组合表达，notes 的 start/dur 以拍计，tempo 给 120。"
: "写一段语音朗读稿放进 script（口语化、适合朗读），notes 给空数组，tempo 给 120。";
const result = await ctx.inference.complete(
`用户要为${p? FORMAT_LABEL[p.format]?? "文档": "文档"}项目新生成一段声音。${modeText}\n用户要求：${args.instruction}\ntitle 给这段声音起个名字，reply 一句话说明。script 仅语音模式填写，其余给空字符串。`,
{
schema: z.object({
title: z.string().max(100), reply: z.string().max(500),
tempo: z.number().min(40).max(220), script: z.string().max(4000),
notes: z.array(z.object({
midi: z.number().int().min(24).max(108),
start: z.number().min(0).max(240), dur: z.number().min(0.05).max(8),
wave: z.enum(["sine", "triangle", "square", "sawtooth"]).default("triangle"),
gain: z.number().min(0.05).max(1).default(0.6),
})).max(240),
}),
timeout_secs: 180,
},
);
await db.insert(schema.messages).values({
projectId: args.projectId, role: "user",
text: `生成${args.mode === "music"? "音乐": args.mode === "effect"? "音效": "语音"}：${args.instruction}`,
});
await db.insert(schema.messages).values({ projectId: args.projectId, role: "assistant", text: result.reply});
ctx.invalidateQueries();
return result;
},
}),

generateImageMaterial: defineAction({
description: "Muse 按要求生成一张新图片，作为素材放进项目。",
request: z.object({
projectId: z.number().int(),
instruction: z.string().trim().min(1).max(2000),
orientation: z.enum(["square", "landscape", "portrait"]).default("landscape"),
}),
response: z.object({ id: z.number(), name: z.string()}),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const media = await ctx.tool.generate_media(args.instruction, { orientation: args.orientation});
const ext = media.contentType.includes("png")? "png": "jpg";
const name = `Muse生成的图片-${new Date().toISOString().slice(5, 16).replace(/[-:T]/g, "")}.${ext}`;
const owner = await loadProject(ctx, args.projectId);
const [row] = await db.insert(schema.materials).values({
projectId: args.projectId, groupId: owner?.groupId ?? 0, kind: "material", name, mime: media.contentType,
size: media.bytes, blobKey: media.blobKey,
metaJson: JSON.stringify({ generated: true, prompt: args.instruction}),
}).returning();
if (!row) throw new Error("保存失败");
await db.batch([
db.insert(schema.messages).values({ projectId: args.projectId, role: "user", text: `生成图片：${args.instruction}`}),
db.insert(schema.messages).values({ projectId: args.projectId, role: "assistant", text: `图片已生成并放进素材「${name}」，可以预览、编辑或让我放进文档。`}),
]);
ctx.invalidateQueries();
return { id: row.id, name};
},
}),

cloudTask: defineAction({
description: "把复杂的图片/视频/音频编辑或生成交给 Muse 在云端完成，结果自动放回项目素材并通知界面同步。",
request: z.object({
projectId: z.number().int(),
instruction: z.string().trim().min(1).max(3000),
materialId: z.number().int().nullable().default(null),
taskKind: z.enum(["image-edit", "video-edit", "audio-edit", "audio-generate", "video-generate", "other"]),
}),
response: z.object({ ok: z.boolean(), message: z.string()}),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const p = await loadProject(ctx, args.projectId);
if (!p) throw new Error("项目不存在");
let materialInfo = "（没有指定源素材，可能是从零生成）";
if (args.materialId) {
const [m] = await db.select().from(schema.materials).where(eq(schema.materials.id, args.materialId));
if (m) materialInfo = `源素材 id=${m.id}，文件名「${m.name}」，类型 ${m.mime}，大小 ${m.size} 字节，编辑设置 ${m.metaJson}`;
}
const task = `你在为「办公文档生成器」空间（slug: ban-gong-wen-dang-sheng-cheng-qi）做云端媒体编辑/生成，完成后把结果放回空间，用户会在手机上预览确认。

项目 id=${p.id}（${FORMAT_LABEL[p.format]?? p.format}「${p.title}」）
任务类型：${args.taskKind}
${materialInfo}
用户要求：${args.instruction}

做法：
1. 如需源文件：调用该空间的 exportMaterialBase64 动作（materialId 见上）拿到 base64，解码保存到工作区文件再处理（视频/音频可用 ffmpeg，图片可用图片生成/编辑工具）。
2. 从零生成时直接用你的媒体生成能力（语音/音效/音乐/视频/图片）。
3. 完成后调用该空间的 saveCloudResult 动作，把结果文件以 {"$file": "<文件路径>"} 形式传给 dataBase64 字段，并填 projectId=${p.id}、name（带扩展名的文件名）、mime、note（一句话说明做了什么）。不要覆盖原素材，保存为新素材。
4. 如果做不到，也调用 saveCloudResultNote 动作（projectId=${p.id}）说明原因，不要悄悄失败。`;
const sent = await ctx.agent.spawnTask(task, { expectsAction: "saveCloudResult"});
await db.insert(schema.messages).values({
projectId: p.id, role: "user", text: `（云端任务）${args.instruction}`,
});
const message = sent.ok
? "已交给 Muse 在云端处理，做好后会自动放回素材区，你可以在这里预览确认。"
: "云端任务没能发出去，请稍后再试。";
await db.insert(schema.messages).values({ projectId: p.id, role: "assistant", text: message});
ctx.invalidateQueries();
return { ok: sent.ok, message};
},
}),

exportMaterialBase64: defineAction({
description: "把一个素材文件以 base64 取出，供 Muse 云端编辑时读取源文件。",
request: z.object({ materialId: z.number().int()}),
response: z.object({ name: z.string(), mime: z.string(), dataBase64: z.string()}),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const [m] = await db.select().from(schema.materials).where(eq(schema.materials.id, args.materialId));
if (!m ||!m.blobKey) throw new Error("素材不存在");
if (m.size > 40_000_000) throw new Error("文件太大，无法以 base64 取出");
const res = await fetch(await ctx.blobs.getUrl(m.blobKey));
if (!res.ok) throw new Error("读取素材失败");
const bytes = new Uint8Array(await res.arrayBuffer());
return { name: m.name, mime: m.mime, dataBase64: bytesToBase64(bytes)};
},
}),

saveCloudResult: defineAction({
description: "Muse 云端编辑/生成完成后，把结果文件存回项目素材区。",
request: z.object({
projectId: z.number().int(),
name: z.string().min(1).max(300),
mime: z.string().max(200),
dataBase64: z.string().max(80_000_000),
note: z.string().max(1000).default(""),
}),
response: z.object({ id: z.number()}),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const bytes = base64ToBytes(args.dataBase64);
const key = `projects/${args.projectId}/material/${Date.now()}-cloud-${args.name.replace(/[^\w.\-]+/g, "_")}`;
await ctx.blobs.put(key, bytes, { contentType: args.mime || "application/octet-stream"});
const [row] = await db.insert(schema.materials).values({
projectId: args.projectId, kind: "material", name: args.name, mime: args.mime,
size: bytes.length, blobKey: key,
metaJson: JSON.stringify({ cloudResult: true, note: args.note}),
}).returning();
if (!row) throw new Error("保存失败");
await db.insert(schema.messages).values({
projectId: args.projectId, role: "assistant",
text: `云端处理完成，结果已放回素材「${args.name}」。${args.note} 你可以预览确认，不满意再跟我说怎么改。`,
});
ctx.invalidateQueries();
return { id: row.id};
},
}),

saveCloudResultNote: defineAction({
description: "云端任务无法完成时，把原因写回项目对话。",
request: z.object({ projectId: z.number().int(), note: z.string().min(1).max(2000)}),
response: z.object({ ok: z.boolean()}),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
await db.insert(schema.messages).values({
projectId: args.projectId, role: "assistant",
text: `云端处理没能完成：${args.note}`,
});
ctx.invalidateQueries();
return { ok: true};
},
}),

listLinkable: defineAction({
description: "列出其他项目里可跨文档引用的素材与表格（Excel 表格可引用到 Word/PPT 等）。",
request: z.object({ excludeProjectId: z.number().int() }),
response: z.object({
items: z.array(z.object({
type: z.string(), id: z.number(), name: z.string(),
projectId: z.number(), projectTitle: z.string(), projectFormat: z.string(),
pageIndex: z.number(), blockIndex: z.number(),
})),
}),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const allProjects = await db.select().from(schema.projects).orderBy(desc(schema.projects.updatedAt));
const items: { type: string; id: number; name: string; projectId: number; projectTitle: string; projectFormat: string; pageIndex: number; blockIndex: number }[] = [];
for (const p of allProjects) {
if (p.id === args.excludeProjectId) continue;
const allMats = await db.select().from(schema.materials).orderBy(asc(schema.materials.id));
const mats = allMats.filter((m) => m.projectId === p.id || (p.groupId > 0 && m.groupId === p.groupId));
for (const m of mats) {
if (m.kind !== "material" || m.sourceMaterialId > 0) continue;
if (items.some((it) => it.type === "material" && it.id === m.id)) continue;
items.push({ type: "material", id: m.id, name: m.name, projectId: p.id,
projectTitle: p.title, projectFormat: p.format, pageIndex: -1, blockIndex: -1 });
}
const doc = p.docJson ? safeDoc(p.docJson) : null;
doc?.pages.forEach((page, pi) => page.blocks.forEach((b, bi) => {
if (b.type === "table" && b.rows.length) {
items.push({ type: "table", id: p.id * 10000 + pi * 100 + bi,
name: (page.heading || "第 " + (pi + 1) + " 页") + "的表格（" + b.rows.length + " 行）",
projectId: p.id, projectTitle: p.title, projectFormat: p.format,
pageIndex: pi, blockIndex: bi });
}
}));
}
return { items: items.slice(0, 80) };
},
}),

linkMaterial: defineAction({
description: "把其他项目的素材以活链接引用到本项目，源素材修改后自动同步。",
request: z.object({ projectId: z.number().int(), sourceMaterialId: z.number().int() }),
response: z.object({ id: z.number() }),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const [src] = await db.select().from(schema.materials).where(eq(schema.materials.id, args.sourceMaterialId));
if (!src) throw new Error("源素材不存在");
const [row] = await db.insert(schema.materials).values({
projectId: args.projectId, kind: "material", name: src.name, mime: src.mime,
size: src.size, sourceProjectId: src.projectId, sourceMaterialId: src.id,
}).returning();
if (!row) throw new Error("引用失败");
await db.insert(schema.messages).values({ projectId: args.projectId, role: "system",
text: "已跨文档引用素材「" + src.name + "」，源头修改会自动同步。" });
ctx.invalidateQueries();
return { id: row.id };
},
}),

linkTable: defineAction({
description: "把其他项目文档里的表格以活链接引用到本项目（如 Excel 表格用在 Word 里），源表格修改后自动同步。",
request: z.object({
projectId: z.number().int(), sourceProjectId: z.number().int(),
pageIndex: z.number().int().min(0), blockIndex: z.number().int().min(0),
}),
response: z.object({ id: z.number() }),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const src = await loadProject(ctx, args.sourceProjectId);
if (!src) throw new Error("源项目不存在");
const doc = src.docJson ? safeDoc(src.docJson) : null;
const block = doc?.pages[args.pageIndex]?.blocks[args.blockIndex];
if (!block || block.type !== "table") throw new Error("源表格不存在");
const [row] = await db.insert(schema.materials).values({
projectId: args.projectId, kind: "material",
name: "引用表格-" + src.title + ".tsv", mime: "text/tab-separated-values",
sourceProjectId: src.id, linkPage: args.pageIndex, linkBlock: args.blockIndex,
}).returning();
if (!row) throw new Error("引用失败");
await db.insert(schema.messages).values({ projectId: args.projectId, role: "system",
text: "已跨文档引用「" + src.title + "」的表格，源表格修改会自动同步，跟 Muse 说把它用进文档即可。" });
ctx.invalidateQueries();
return { id: row.id };
},
}),

addNote: defineAction({
description: "往项目对话里记一条说明（界面操作日志）。",
request: z.object({ projectId: z.number().int(), text: z.string().min(1).max(1000)}),
response: z.object({ ok: z.boolean()}),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
await db.insert(schema.messages).values({ projectId: args.projectId, role: "system", text: args.text});
ctx.invalidateQueries();
return { ok: true};
},
}),
} satisfies ActionsModule;
