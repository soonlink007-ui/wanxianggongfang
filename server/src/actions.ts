// 办公文档生成器 server actions.
// 双通道编辑与同步：用户在界面点选编辑、Muse 通过对话/云端任务编辑，
// 都写同一份服务端状态；projects/materials 带 version，写入时校验
// baseVersion，冲突时返回最新状态而不是互相覆盖。
import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { asc, desc, eq } from "drizzle-orm";
import * as schema from "./schema";
import { contracts } from "@space/privileged";

// 从 blob 存储读文件字节。不能用 fetch(ctx.blobs.getUrl(...))：那是给
// 浏览器用的相对地址（./blobs/...），服务端 fetch 直接抛
// "fetch() URL is invalid"——图片兜底加载和看范例图之前都断在这里。
async function readBlobBase64(ctx: Ctx, blobKey: string): Promise<string> {
const r = await ctx.executePrivileged(contracts.readBlobBase64, {
spaceDir: ctx.spaceDir, slug: ctx.slug, blobKey,
});
return r.dataBase64;
}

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

// 生成图常是带 VP8X 扩展头 + XMP + C2PA 附加块的 WebP，iOS 内嵌网页
// 解码不了。存进素材库之前在服务端就把附加块剥掉、只留图像数据，
// 手机端就能直接用直链显示，不必把整张图字节拉进内存处理
// （大图进内存会被系统回收页面，表现为看图/上传时突然退出）。
// webpSafe=true 表示存下的文件是普通 WebP，客户端可走直链。
function stripWebpExtraChunks(bytes: Uint8Array): { bytes: Uint8Array; webpSafe: boolean } {
const tag = (o: number) => String.fromCharCode(bytes[o]!, bytes[o + 1]!, bytes[o + 2]!, bytes[o + 3]!);
if (bytes.length < 20 || tag(0) !== "RIFF" || tag(8) !== "WEBP") return { bytes, webpSafe: false };
const keep: Uint8Array[] = [];
let dropped = false;
let offset = 12;
while (offset + 8 <= bytes.length) {
const name = tag(offset);
const size = (bytes[offset + 4]! | (bytes[offset + 5]! << 8) |
(bytes[offset + 6]! << 16) | (bytes[offset + 7]! << 24)) >>> 0;
const end = offset + 8 + size + (size % 2);
if (end > bytes.length) return { bytes, webpSafe: false };
if (name === "ALPH" || name === "ANIM" || name === "ANMF") return { bytes, webpSafe: false };
if (name === "VP8 " || name === "VP8L") keep.push(bytes.subarray(offset, end));
else dropped = true;
offset = end;
}
if (keep.length === 0) return { bytes, webpSafe: false };
if (!dropped) return { bytes, webpSafe: true };
const body = keep.reduce((n, c) => n + c.length, 0);
const out = new Uint8Array(12 + body);
out.set(bytes.subarray(0, 12), 0);
const riffSize = 4 + body;
out[4] = riffSize & 0xff; out[5] = (riffSize >> 8) & 0xff;
out[6] = (riffSize >> 16) & 0xff; out[7] = (riffSize >> 24) & 0xff;
let pos = 12;
for (const chunk of keep) { out.set(chunk, pos); pos += chunk.length; }
return { bytes: out, webpSafe: true };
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
          // 提示词框跟随源素材：引用处看到/改的都是源头那一条
          prompt: src.prompt, promptBy: src.promptBy, promptUpdatedAt: src.promptUpdatedAt,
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
// 公共素材库所有项目共同使用：别的项目读素材时一并带上公共素材（标记 publicShared）
const publicId = await findPublicGroupId(ctx);
let publicDocIds = new Set<number>();
if (publicId > 0 && publicId !== groupId) {
const publicDocs = await db.select().from(schema.projects)
.where(eq(schema.projects.groupId, publicId));
publicDocIds = new Set(publicDocs.map((d) => d.id));
}
const all = await db.select().from(schema.materials).orderBy(asc(schema.materials.id));
const rows: MaterialRow[] = [];
for (const m of all) {
if (m.groupId === groupId || docIds.has(m.projectId)) rows.push(m);
else if (publicId > 0 && publicId !== groupId &&
(m.groupId === publicId || publicDocIds.has(m.projectId))) {
rows.push({ ...m, metaJson: JSON.stringify({ ...safeJson(m.metaJson), publicShared: true }) });
}
}
return resolveMaterials(ctx, rows);
}

// 素材对外形状统一一处：含修改提示词框的 prompt/promptBy/promptUpdatedAt，
// 界面和 Muse 读到的都是同一条提示词。
const materialOutSchema = z.object({
id: z.number(), kind: z.string(), name: z.string(), mime: z.string(), size: z.number(),
textContent: z.string(), meta: z.record(z.string(), z.unknown()), version: z.number(),
url: z.string(), createdAt: z.string(), updatedAt: z.string(),
prompt: z.string(), promptBy: z.string(), promptUpdatedAt: z.string(),
});
async function materialOut(ctx: Ctx, m: MaterialRow, textLimit: number) {
return {
id: m.id, kind: m.kind, name: m.name, mime: m.mime, size: m.size,
textContent: m.textContent.slice(0, textLimit),
meta: safeJson(m.metaJson), version: m.version,
url: m.blobKey ? await ctx.blobs.getUrl(m.blobKey).catch(() => "") : "",
createdAt: m.createdAt.toISOString(), updatedAt: m.updatedAt.toISOString(),
prompt: m.prompt, promptBy: m.promptBy,
promptUpdatedAt: m.promptUpdatedAt ? m.promptUpdatedAt.toISOString() : "",
};
}
// 提示词框的写入值：prompt 参数优先（Muse 整理好的提示词），没给就用用户的要求原文。
function promptFields(prompt: string, instruction: string, promptBy: string) {
const text = (prompt || instruction).slice(0, 4000);
return text
? { prompt: text, promptBy: promptBy === "user" ? "user" : "claude", promptUpdatedAt: now() }
: { prompt: "", promptBy: "", promptUpdatedAt: null };
}
const promptParams = {
prompt: z.string().max(4000).default(""),
promptBy: z.enum(["user", "claude"]).default("claude"),
};
// 给 Muse 的统一说明：提示词框是双通道的，执行前先把提示词放进框里给用户看。
const PROMPT_NOTE = "提示词框：每个素材/文档的编辑展示界面下方都有一个「修改提示词」框，你和用户都看得见、都能改。用户提出修改或新建素材的要求时，先把要求整理成一条清楚完整的提示词写进对应素材的提示词框（新建时随本动作的 prompt 参数带上，promptBy 传 claude；修改已有素材先用 setMaterialPrompt 写进去），再按这条提示词执行；用户提新要求时，先用 getMaterial 读框里现有提示词（用户可能亲手改过，以框里最新版为准），根据新要求编辑已有提示词、写回同一个框，再执行。用户可以只提要求、不碰框，但他能看见你要做什么，不要绕过框直接改。";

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
const materials = await Promise.all(mats.map((m) => materialOut(ctx, m, 20000)));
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
materials: z.array(materialOutSchema),
messages: z.array(z.object({
id: z.number(), role: z.string(), text: z.string(),
region: z.record(z.string(), z.unknown()).nullable(), createdAt: z.string(),
})),
});

// 生成素材按内容自动起名：用户已指明内容（如「马云两只手托着腮帮子思考」），
// 名字就概括主体+动作/场景（如「马云托腮思考」），不要只叫「Muse生成的图片-时间」。
function cleanMaterialTitle(raw: string): string {
return raw.replace(/[\\/:*?"<>|，。！？、；：,.!?;:'"“”‘’()（）【】\[\]\s]+/g, "").slice(0, 24).trim();
}
async function meaningfulMaterialTitle(ctx: Ctx, instruction: string, kindLabel: string): Promise<string> {
try {
const r = await ctx.inference.complete(
`给一个刚生成的${kindLabel}素材起文件名（不带扩展名）。用户的要求是：「${instruction}」。` +
"用 4-12 个字概括画面/内容的主体和动作或场景，例如要求「马云两只手托着腮帮子，正在思考问题的样子」就叫「马云托腮思考」。" +
"不要带时间、不要写「生成的图片」这类空话、不要标点。",
{ schema: z.object({ title: z.string().max(30) }), timeout_secs: 60 },
);
const t = cleanMaterialTitle(r.title);
if (t.length >= 2) return t;
} catch { /* 起名失败不丢素材，走下面的兜底 */ }
const fallback = cleanMaterialTitle(
instruction.replace(/^(请|帮我|麻烦)?(生成|画|做|制作|来)?(一)?(张|段|个)?(图片|照片|视频|音频|音乐|音效)?[：:，,]?\s*/, ""),
);
return fallback.length >= 2 ? fallback : `生成的${kindLabel}`;
}

// 生成结果归属规则（用户明确要求）：用户已经点进某个项目（group）时，
// 让 Muse 生成的图片/文档/视频/音频都放回当前项目当素材，不要新建项目。
// 用户在主界面（没进入具体项目）让生成时，不要每次新建一个未命名项目，
// 统一放进素材库下的「临时素材库」。
// 两个默认项目（源码部署到任何人的空间都要有，listGroups 时确保存在）：
// ①「公共素材库」所有项目共同使用，用户可上传、也可让 Muse 生成文件放进去；
//   不能删除这个项目、不能一键清空、界面不给删除按钮。
// ②「临时素材库」用户在主界面临时起意随口让 Muse 生成的图片/文档默认放这里；
//   不能删除这个项目，但可以一键清空里面的内容。
const PUBLIC_GROUP_TITLE = "公共素材库";
const TEMP_GROUP_TITLE = "临时素材库";
function defaultGroupKind(title: string): "public" | "temp" | "" {
return title === PUBLIC_GROUP_TITLE ? "public" : title === TEMP_GROUP_TITLE ? "temp" : "";
}
// 生成结果放在哪，一句话说清：界面弹出预览时显示，Muse 回复用户时也用这句。
function locationText(groupTitle: string): string {
if (groupTitle === TEMP_GROUP_TITLE) return "已放在素材库下的「临时素材库」里（你在主界面临时让 Muse 生成的东西都在这里）";
if (groupTitle === PUBLIC_GROUP_TITLE) return "已放在素材库下的「公共素材库」里（所有项目都能取用）";
return `已放在项目「${groupTitle}」里`;
}
const POPUP_NOTE = "生成完成后空间界面会自动切换到这个文件的展示+编辑界面给用户看（不用弹窗：图片进图片编辑界面、视频进视频编辑界面带播放键、音频进波形编辑界面、文字进文字编辑界面、Word/PDF/PPT/Excel 等文档进对应格式的文档界面），并标明放在哪个项目或临时素材库；用户点任何文件也是这样切换界面，在界面里既能自己用工具改，也能跟你聊天让你改，你改完界面实时刷新，用户改完你用 getMaterial/getProject 随时能看到最新版。你回复用户时也要用返回的 location 说明放在哪了。";
async function getOrCreateGroupByTitle(ctx: Ctx, title: string): Promise<number> {
const db = ctx.db<typeof schema>();
const [existing] = await db.select().from(schema.groups)
.where(eq(schema.groups.title, title));
if (existing) return existing.id;
const [row] = await db.insert(schema.groups).values({ title }).returning();
if (!row) throw new Error(`创建${title}失败`);
return row.id;
}
async function getOrCreateTempGroup(ctx: Ctx): Promise<number> {
return getOrCreateGroupByTitle(ctx, TEMP_GROUP_TITLE);
}
async function ensureDefaultGroups(ctx: Ctx): Promise<{ publicId: number; tempId: number }> {
const publicId = await getOrCreateGroupByTitle(ctx, PUBLIC_GROUP_TITLE);
const tempId = await getOrCreateGroupByTitle(ctx, TEMP_GROUP_TITLE);
return { publicId, tempId };
}
async function findPublicGroupId(ctx: Ctx): Promise<number> {
const db = ctx.db<typeof schema>();
const [g] = await db.select().from(schema.groups)
.where(eq(schema.groups.title, PUBLIC_GROUP_TITLE));
return g?.id ?? 0;
}
// 复制素材时多个素材行可共享同一 blob 文件；删素材时只有没人再引用才删文件。
async function deleteBlobIfUnreferenced(ctx: Ctx, blobKey: string, excludeMaterialId: number): Promise<void> {
if (!blobKey) return;
const db = ctx.db<typeof schema>();
const refs = await db.select().from(schema.materials).where(eq(schema.materials.blobKey, blobKey));
if (refs.some((m) => m.id !== excludeMaterialId)) return;
await ctx.blobs.delete(blobKey).catch(() => undefined);
}
// 生成的文档除了出现在项目文档列表，还登记一份素材镜像进素材库，
// 之后新建别的文档时可直接当素材采用；文档改了镜像同步更新，文档删了镜像一起删。
function docToPlainText(doc: DocModel): string {
const lines: string[] = [doc.title];
if (doc.subtitle) lines.push(doc.subtitle);
for (const page of doc.pages) {
if (page.heading) lines.push(page.heading);
for (const b of page.blocks) {
if (b.text) lines.push(b.text);
for (const item of b.items) lines.push(item);
for (const row of b.rows) lines.push(row.join("\t"));
if (b.caption) lines.push(b.caption);
}
}
return lines.filter((s) => s.trim()).join("\n").slice(0, 100_000);
}
function docHasContent(doc: DocModel): boolean {
return doc.pages.some((page) => page.blocks.some((b) =>
b.text.trim() || b.items.length || b.rows.length || b.materialId != null));
}
async function syncGeneratedDocMaterial(
ctx: Ctx, project: { id: number; groupId: number; format: string }, doc: DocModel,
generated = false,
promptInfo?: { prompt: string; promptBy: string },
): Promise<number | null> {
if (project.groupId <= 0 || !docHasContent(doc)) return null;
const db = ctx.db<typeof schema>();
const title = (doc.title || "未命名文档").trim();
const name = `${title}（${FORMAT_LABEL[project.format] ?? "文档"}素材）.txt`;
const textContent = docToPlainText(doc);
const candidates = await db.select().from(schema.materials)
.where(eq(schema.materials.sourceProjectId, project.id));
const existing = candidates.find((m) => m.linkPage < 0 && safeJson(m.metaJson).generatedDoc);
// generatedAt 是「刚生成好」的标记：只有 Muse 生成/改完文档时才刷新，
// 界面据此切换到文件界面展示；用户手动编辑（updateDoc）保留旧标记，不打扰用户。
const prevGeneratedAt = existing ? safeJson(existing.metaJson).generatedAt : undefined;
const generatedAt = generated ? now().toISOString()
: typeof prevGeneratedAt === "string" ? prevGeneratedAt : undefined;
const metaJson = JSON.stringify({
generated: true, generatedDoc: true, docFormat: project.format,
sourceDocProjectId: project.id,
...(generatedAt ? { generatedAt } : {}),
});
if (existing) {
await db.update(schema.materials).set({
name, mime: "text/plain", size: textContent.length, textContent, metaJson,
groupId: project.groupId, version: existing.version + 1, updatedAt: now(),
// 提示词框：生成/修改时带了新提示词才更新；用户手动编辑文档不带，框里内容原样保留
...(promptInfo?.prompt ? promptFields(promptInfo.prompt, "", promptInfo.promptBy) : {}),
}).where(eq(schema.materials.id, existing.id));
return existing.id;
}
const [row] = await db.insert(schema.materials).values({
projectId: 0, groupId: project.groupId, kind: "material", name, mime: "text/plain",
size: textContent.length, textContent, metaJson, sourceProjectId: project.id,
...(promptInfo?.prompt ? promptFields(promptInfo.prompt, "", promptInfo.promptBy) : {}),
}).returning();
return row?.id ?? null;
}
// 本项目里已生成的其他文档，生成新文档时直接当素材读进来（内容取最新版）。
async function siblingDocsText(ctx: Ctx, groupId: number, excludeProjectId: number): Promise<string> {
if (groupId <= 0) return "";
const db = ctx.db<typeof schema>();
const docs = await db.select().from(schema.projects).where(eq(schema.projects.groupId, groupId));
const parts: string[] = [];
for (const d of docs) {
if (d.id === excludeProjectId || !d.docJson) continue;
const doc = safeDoc(d.docJson);
if (!doc || !docHasContent(doc)) continue;
parts.push(`- 本项目已生成的${FORMAT_LABEL[d.format] ?? d.format}「${d.title}」内容（节选）：\n${docToPlainText(doc).slice(0, 6000)}`);
}
return parts.join("\n");
}

// 生成/修改一份文档的核心：读素材与范例（含图片视觉）、拼要求、调模型。
// generate（改当前文档）和 generateDocumentInGroup（在当前项目里生成新文档）共用。
async function generateDocContent(ctx: Ctx, opts: {
format: string; instruction: string; mats: MaterialRow[];
currentDoc: DocModel | null;
region: z.infer<typeof regionSchema> | null; focusMaterialId: number | null;
siblingText: string;
}): Promise<{ doc: DocModel; reply: string }> {
const examples = opts.mats.filter((m) => m.kind === "example");
// 生成文档的素材镜像不重复进提示词：内容已由 siblingText 以最新版带入。
const materials = opts.mats.filter((m) => m.kind === "material" && (!safeJson(m.metaJson).generatedDoc || safeJson(m.metaJson).publicShared));
const describe = (m: MaterialRow) => {
const meta = safeJson(m.metaJson);
const bits = [`id=${m.id}`, `文件名「${m.name}」`, m.mime || "未知类型"];
if (meta.trimStart != null || meta.trimEnd != null) bits.push(`已设置裁剪 ${meta.trimStart ?? 0}s–${meta.trimEnd ?? "结尾"}s`);
if (meta.caption) bits.push(`字幕/说明：${String(meta.caption)}`);
if (meta.linkedFrom) bits.push(`跨文档引用自${String(meta.linkedFrom)}（已同步最新版）`);
if (meta.publicShared) bits.push("来自公共素材库，所有项目共用");
let s = `- ${bits.join("，")}`;
if (m.textContent.trim()) s += `\n 文字内容（节选）：${m.textContent.slice(0, 6000)}`;
return s;
};
const images: { dataBase64: string; mimeType: "image/jpeg" | "image/png"; caption: string }[] = [];
const imageCandidates = [
...examples.filter((m) => m.mime.startsWith("image/")),
...materials.filter((m) => m.mime.startsWith("image/") && (m.id === opts.focusMaterialId || opts.region)),
...materials.filter((m) => m.mime.startsWith("image/")),
];
const seen = new Set<number>();
for (const m of imageCandidates) {
if (images.length >= 6 || seen.has(m.id)) continue;
seen.add(m.id);
if (!m.blobKey || m.size > 4_500_000) continue;
if (m.mime !== "image/jpeg" && m.mime !== "image/png") continue;
try {
images.push({
dataBase64: await readBlobBase64(ctx, m.blobKey),
mimeType: m.mime === "image/png" ? "image/png" : "image/jpeg",
caption: `${m.kind === "example" ? "范例" : "素材"} id=${m.id}「${m.name}」`,
});
} catch { /* 看不了图就只用文字说明 */ }
}
const regionText = opts.region
? `\n用户在第 ${opts.region.pageIndex + 1} 页上画了一个框：横向 ${Math.round(opts.region.x * 100)}%–${Math.round((opts.region.x + opts.region.w) * 100)}%，纵向 ${Math.round(opts.region.y * 100)}%–${Math.round((opts.region.y + opts.region.h) * 100)}%（页面左上角为原点）。请只针对这个区域按要求修改/放入内容（例如把指定的照片放进这个区域、改这块文字），其余部分保持不变。`
: "";
const focusText = opts.focusMaterialId
? `\n用户当前选中的素材 id=${opts.focusMaterialId}，要求多半针对它。`
: "";
const prompt = `你正在和用户一起做一份${FORMAT_LABEL[opts.format] ?? opts.format}，边聊边改。
格式要求：${FORMAT_RULES[opts.format] ?? ""}

${examples.length ? `以下是用户给的范例，照它的版式、结构、语气和风格来做，但不要把范例的内容当素材抄进文档（除非用户明确要求）：\n${examples.map(describe).join("\n")}` : "用户没有提供范例。"}
${materials.length ? `以下是用户提供的素材，内容要基于这些素材，不要编造素材里没有的事实、数字和人名；图片/视频/音频块用 materialId 引用对应素材：\n${materials.map(describe).join("\n")}` : "用户还没有上传素材，基于用户的要求写作，不要编造具体事实数据，需要数据处用占位说明。"}
${opts.siblingText ? `\n以下是本项目里已经生成的其他文档，它们本身也是本项目的素材，用户要求采用时直接取用其内容（不要编造其中没有的事实）：\n${opts.siblingText}` : ""}

${opts.currentDoc ? `在现有文档基础上修改，没有要求改动的部分原样保留：\n${JSON.stringify(opts.currentDoc).slice(0, 24000)}` : "还没有文档，这次从零生成。"}

${opts.instruction}${regionText}${focusText}

输出修改后的完整文档，并用一两句话回复用户说明你做了什么（reply）。accent 是主题色十六进制，font 选 songti/heiti/kaiti 之一贴合文档气质。`;
return ctx.inference.complete(prompt, {
schema: z.object({ doc: docSchema, reply: z.string().max(1000) }),
images: images.length ? images : undefined,
timeout_secs: 240,
});
}

// ===== 聊天小气泡 =====
// 所有界面上都浮着一个可拖动的小气泡，点开是聊天小窗：没有语音聊天/语音输入
// 的用户也能打字（或用手机输入法的语音输入）跟 Muse 聊天、提要求。
// 气泡对话单独存 messages.projectId=0 这一条线，跨界面连续；每条用户消息
// 在 regionJson 里记下当时所在的界面（首页/项目/文档/文件），Muse 回复时
// 带上当前上下文，知道用户正在看什么。明确要求生成/修改时直接执行：
// 改当前文档、新建文档、生成图片、改当前文字文件走服务端模型；
// 视频/音频生成与图片/视频/音频编辑交给云端任务，做好后在气泡里回报。
const BUBBLE_PROJECT_ID = 0;
type BubbleArgs = { screen: string; groupId: number; projectId: number; materialId: number };

async function bubbleContext(ctx: Ctx, args: BubbleArgs) {
const db = ctx.db<typeof schema>();
const project = args.projectId > 0 ? await loadProject(ctx, args.projectId) : null;
const [materialRow] = args.materialId > 0
? await db.select().from(schema.materials).where(eq(schema.materials.id, args.materialId))
: [undefined];
const material = materialRow
? (await resolveMaterials(ctx, [materialRow]))[0] ?? null : null;
const materialOwner = material && material.projectId > 0
? await loadProject(ctx, material.projectId) : null;
const groupId = args.groupId || project?.groupId || material?.groupId ||
materialOwner?.groupId || 0;
const [group] = groupId > 0
? await db.select().from(schema.groups).where(eq(schema.groups.id, groupId)) : [undefined];
const screenLabel = args.screen === "file" ? "文件展示+编辑界面"
: args.screen === "doc" ? "文档编辑界面"
: args.screen === "group" ? "项目主界面（文件列表）" : "首页";
const label = material ? `${screenLabel} · 文件「${material.name}」`
: project ? `${screenLabel} · ${FORMAT_LABEL[project.format] ?? project.format}「${project.title}」`
: group ? `${screenLabel} · 项目「${group.title}」` : screenLabel;
const lines = [`用户现在在：${label}。`];
if (group) lines.push(`所在项目：「${group.title}」${defaultGroupKind(group.title) === "public"
? "（公共素材库，所有项目共用）" : defaultGroupKind(group.title) === "temp"
? "（临时素材库）" : ""}，groupId=${group.id}。`);
else lines.push("用户还没进入具体项目（在首页），生成的东西按规则放进素材库下的「临时素材库」。");
if (project) {
const doc = project.docJson ? safeDoc(project.docJson) : null;
lines.push(`当前文档：${FORMAT_LABEL[project.format] ?? project.format}「${project.title}」，projectId=${project.id}。`);
if (doc && docHasContent(doc)) lines.push(`当前文档内容（节选）：\n${docToPlainText(doc).slice(0, 3000)}`);
else lines.push("当前文档还没有内容。");
const mirrors = await db.select().from(schema.materials)
.where(eq(schema.materials.sourceProjectId, project.id));
const mirror = mirrors.find((m) => m.linkPage < 0 && safeJson(m.metaJson).generatedDoc);
if (mirror?.prompt) lines.push(`文档下方提示词框现有内容：「${mirror.prompt}」`);
}
if (material) {
lines.push(`当前文件：「${material.name}」，类型 ${material.mime || "未知"}，${material.kind === "example" ? "是范例" : "是素材"}，materialId=${material.id}。`);
if (material.textContent.trim()) lines.push(`当前文件文字内容（节选）：\n${material.textContent.slice(0, 3000)}`);
if (material.prompt) lines.push(`文件下方提示词框现有内容：「${material.prompt}」`);
}
if (groupId > 0) {
const mats = await groupMaterials(ctx, groupId);
if (mats.length) lines.push(`本项目现有文件（${mats.length} 个）：${mats.slice(0, 30)
.map((m) => `「${m.name}」${m.kind === "example" ? "(范例)" : ""}`).join("、")}`);
}
return { label, groupId, group: group ?? null, project, material, text: lines.join("\n") };
}

async function bubbleEditCurrentDoc(ctx: Ctx, projectId: number, instruction: string): Promise<string> {
const db = ctx.db<typeof schema>();
const p = await loadProject(ctx, projectId);
if (!p) throw new Error("当前文档不存在了");
const startVersion = p.version;
const mats = p.groupId > 0 ? await groupMaterials(ctx, p.groupId)
: await resolveMaterials(ctx, await db.select().from(schema.materials)
.where(eq(schema.materials.projectId, p.id)).orderBy(asc(schema.materials.id)));
const result = await generateDocContent(ctx, {
format: p.format, instruction, mats,
currentDoc: p.docJson ? safeDoc(p.docJson) : null,
region: null, focusMaterialId: null,
siblingText: await siblingDocsText(ctx, p.groupId, p.id),
});
const fresh = await loadProject(ctx, p.id);
if (!fresh || fresh.version !== startVersion) {
return "生成期间文档又被改动了，为避免覆盖你的修改，这次没有写入。你再发一次要求，我会在最新版上改。";
}
const validIds = new Set(mats.filter((m) => m.kind === "material").map((m) => m.id));
for (const page of result.doc.pages) for (const b of page.blocks) {
if ((b.type === "image" || b.type === "video" || b.type === "audio") &&
(b.materialId == null || !validIds.has(b.materialId))) b.materialId = null;
}
await db.update(schema.projects).set({
docJson: JSON.stringify(result.doc), title: result.doc.title || p.title,
version: p.version + 1, updatedAt: now(),
}).where(eq(schema.projects.id, p.id));
await syncGeneratedDocMaterial(ctx, p, result.doc, true,
{ prompt: instruction, promptBy: "claude" });
await db.batch([
db.insert(schema.messages).values({ projectId: p.id, role: "user", text: instruction }),
db.insert(schema.messages).values({ projectId: p.id, role: "assistant", text: result.reply }),
]);
const [g] = p.groupId > 0
? await db.select().from(schema.groups).where(eq(schema.groups.id, p.groupId)) : [undefined];
return `${result.reply}\n${locationText(g?.title ?? "")}，界面已经刷新到最新版，你可以直接看。`;
}

async function bubbleNewDocument(ctx: Ctx, groupIdIn: number, format: string, instruction: string): Promise<string> {
const db = ctx.db<typeof schema>();
const groupId = groupIdIn > 0 ? groupIdIn : await getOrCreateTempGroup(ctx);
const [group] = await db.select().from(schema.groups).where(eq(schema.groups.id, groupId));
if (!group) throw new Error("项目不存在了");
const mats = await groupMaterials(ctx, groupId);
const result = await generateDocContent(ctx, {
format, instruction, mats, currentDoc: null, region: null, focusMaterialId: null,
siblingText: await siblingDocsText(ctx, groupId, 0),
});
const title = result.doc.title || "未命名" + (FORMAT_LABEL[format] ?? "文档");
const [row] = await db.insert(schema.projects).values({
title, format, groupId, docJson: JSON.stringify(result.doc),
}).returning();
if (!row) throw new Error("创建文档失败");
await syncGeneratedDocMaterial(ctx, row, result.doc, true,
{ prompt: instruction, promptBy: "claude" });
await db.batch([
db.insert(schema.messages).values({ projectId: row.id, role: "user", text: instruction }),
db.insert(schema.messages).values({ projectId: row.id, role: "assistant", text: result.reply }),
]);
await db.update(schema.groups).set({ updatedAt: now() }).where(eq(schema.groups.id, groupId));
return `${result.reply}\n${FORMAT_LABEL[format] ?? "文档"}「${title}」已生成，${locationText(group.title)}，界面会自动切换过去给你看。`;
}

async function bubbleGenerateImage(ctx: Ctx, projectId: number, groupIdIn: number, instruction: string): Promise<string> {
const db = ctx.db<typeof schema>();
const groupId = groupIdIn > 0 ? groupIdIn : await getOrCreateTempGroup(ctx);
const [group] = await db.select().from(schema.groups).where(eq(schema.groups.id, groupId));
if (!group) throw new Error("项目不存在了");
const media = await ctx.tool.generate_media(instruction, { orientation: "landscape" });
const extByMime: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" };
const ext = extByMime[media.contentType] ?? "jpg";
const title = await meaningfulMaterialTitle(ctx, instruction, "图片");
const existing = new Set((await db.select().from(schema.materials)).map((m) => m.name));
let name = `${title}.${ext}`;
for (let n = 2; existing.has(name); n++) name = `${title}-${n}.${ext}`;
let blobKey = media.blobKey;
let size = media.bytes;
let webpSafe = false;
if (media.contentType === "image/webp") {
try {
const raw = base64ToBytes(await readBlobBase64(ctx, media.blobKey));
const stripped = stripWebpExtraChunks(raw);
webpSafe = stripped.webpSafe;
if (stripped.bytes !== raw) {
blobKey = `projects/${projectId || `group-${groupId}`}/material/${Date.now()}-gen-${name.replace(/[^\w.\-]+/g, "_")}`;
await ctx.blobs.put(blobKey, stripped.bytes, { contentType: media.contentType });
size = stripped.bytes.length;
}
} catch { /* 剥失败就用原图，客户端还有兜底 */ }
}
const [row] = await db.insert(schema.materials).values({
projectId, groupId, kind: "material", name, mime: media.contentType, size, blobKey,
...promptFields(instruction, "", "claude"),
metaJson: JSON.stringify({ generated: true, generatedAt: now().toISOString(), prompt: instruction, webpSafe }),
}).returning();
if (!row) throw new Error("保存图片失败");
await db.update(schema.groups).set({ updatedAt: now() }).where(eq(schema.groups.id, groupId));
return `图片「${name}」已生成，${locationText(group.title)}，界面会自动切换到图片界面给你看，不满意就在这里继续跟我说怎么改。`;
}

async function bubbleCloudMedia(ctx: Ctx, opts: {
projectId: number; groupId: number; material: MaterialRow | null;
instruction: string; taskKind: string;
}): Promise<string> {
const db = ctx.db<typeof schema>();
const groupId = opts.groupId > 0 ? opts.groupId : await getOrCreateTempGroup(ctx);
const [group] = await db.select().from(schema.groups).where(eq(schema.groups.id, groupId));
if (!group) throw new Error("项目不存在了");
const p = opts.projectId > 0 ? await loadProject(ctx, opts.projectId) : null;
let materialInfo = "（没有指定源素材，可能是从零生成）";
if (opts.material) {
materialInfo = `源素材 id=${opts.material.id}，文件名「${opts.material.name}」，类型 ${opts.material.mime}，大小 ${opts.material.size} 字节，编辑设置 ${opts.material.metaJson}，提示词框现有内容：「${opts.material.prompt || "（空）"}」`;
const targetId = opts.material.sourceMaterialId > 0 ? opts.material.sourceMaterialId : opts.material.id;
await db.update(schema.materials)
.set(promptFields(opts.instruction, "", "claude"))
.where(eq(schema.materials.id, targetId));
}
const task = `你在为「万象工坊」空间（slug: ban-gong-wen-dang-sheng-cheng-qi）做云端媒体编辑/生成。用户是在空间所有界面上浮着的聊天小气泡里打字提的要求，完成后把结果放回空间，界面会自动切换到该文件的展示+编辑界面并标明存放位置，用户会在手机上查看确认、继续编辑。

当前项目 groupId=${groupId}「${group.title}」${p ? `，当前文档 projectId=${p.id}（${FORMAT_LABEL[p.format] ?? p.format}「${p.title}」）` : ""}
重要：生成/编辑的结果必须放回这个当前项目当素材，不要新建项目，也不要放到别的项目里。
任务类型：${opts.taskKind}
${materialInfo}
用户要求（已整理成提示词）：${opts.instruction}
执行前如有源素材，先用 getMaterial 再读一次提示词框：如果用户刚亲手改过提示词，以框里最新版为准执行，并把最终执行的提示词用 setMaterialPrompt 写回同一个框（by 传 claude）。

做法：
1. 如需源文件：调用该空间的 exportMaterialBase64 动作（materialId 见上）拿到 base64，解码保存到工作区文件再处理（视频/音频可用 ffmpeg，图片可用图片生成/编辑工具）。
2. 从零生成时直接用你的媒体生成能力（语音/音效/音乐/视频/图片）。
3. 完成后调用该空间的 saveCloudResult 动作，把结果文件以 {"$file": "<文件路径>"} 形式传给 dataBase64 字段，并填 projectId=${p?.id ?? 0}、groupId=${groupId}、name（带扩展名的文件名，必须按内容起有意义的名字、概括主体和动作/场景，不要只写时间戳或「生成的视频」这类空话；扩展名与真实格式一致）、mime、note（一句话说明做了什么）、prompt（你最终实际执行的提示词）。不要覆盖原素材，保存为新素材。
4. 存好后调用该空间的 appendBubbleChat 动作，在聊天小气泡里告诉用户做好了、文件叫什么、放在哪个项目，用户收起气泡也能看到未读提醒。
5. 如果做不到，调用 saveCloudResultNote 动作（projectId=${p?.id ?? 0}、groupId=${groupId}）说明原因，再用 appendBubbleChat 把原因告诉用户，不要悄悄失败。`;
const sent = await ctx.agent.spawnTask(task, { expectsAction: "saveCloudResult" });
if (!sent.ok) throw new Error("云端任务没能发出去");
return `好，我已经开始在云端处理了。做好后界面会自动切换到文件界面给你看，我也会在这个聊天里告诉你。${locationText(group.title)}。`;
}

async function bubbleEditCurrentText(ctx: Ctx, material: MaterialRow, instruction: string): Promise<string> {
const db = ctx.db<typeof schema>();
const startVersion = material.version;
const ext = (material.name.match(/\.([A-Za-z0-9]+)$/)?.[1] ?? "").toLowerCase();
const formatHint = ext === "md" || material.mime.includes("markdown")
? "这是 Markdown 文件，保持 Markdown 语法（标题、列表、加粗等）。"
: ext === "csv" || material.mime.includes("csv")
? "这是 CSV 数据文件，保持 CSV 格式：第一行表头、逗号分隔、行列规整，数字写纯数字。"
: ext === "json" ? "这是 JSON 文件，输出必须是合法 JSON。"
: "这是纯文本文件，保持纯文本，不要加 Markdown 标记。";
const result = await ctx.inference.complete(
`你正在和用户一起编辑一个文件「${material.name}」。${formatHint}
以下是文件当前全文（用户自己刚改的内容也在这里面，基于这一版改）：
---
${material.textContent.slice(0, 60_000)}
---
用户的要求：${instruction}
按要求修改，输出修改后的完整全文（text），不要解释、不要代码围栏；reply 用一两句话说明你改了什么。没有要求改动的部分原样保留，不要编造原文没有的事实和数据。`,
{ schema: z.object({ text: z.string().max(200_000), reply: z.string().max(1000) }), timeout_secs: 240 },
);
const [fresh] = await db.select().from(schema.materials).where(eq(schema.materials.id, material.id));
if (!fresh) throw new Error("文件不存在了");
if (fresh.version !== startVersion) {
return "修改期间文件又被改动了，为避免覆盖，这次没有写入。你再发一次要求，我会在最新版上改。";
}
const targetId = material.sourceMaterialId > 0 ? material.sourceMaterialId : material.id;
const bytes = new TextEncoder().encode(result.text);
const key = `projects/${material.projectId}/${material.kind}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${material.name.replace(/[^\w.\-]+/g, "_")}`;
await ctx.blobs.put(key, bytes, { contentType: material.mime || "text/plain" });
await db.update(schema.materials).set({
size: bytes.length, blobKey: key, textContent: result.text,
version: fresh.version + 1, updatedAt: now(),
...promptFields(instruction, "", "claude"),
}).where(eq(schema.materials.id, targetId));
if (material.blobKey) await deleteBlobIfUnreferenced(ctx, material.blobKey, targetId);
return `${result.reply}\n文件「${material.name}」已更新，界面几秒内自动刷新到最新版。`;
}

export const Actions = {
listGroups: defineAction({
description: "列出全部项目（一个项目组织素材库、范例库和多份不同格式的文档）；返回的 id 就是 groupId，kind 标明素材库大项下的两个库（public=公共素材库，所有项目共用；temp=临时素材库），它们不属于「我的项目」。用户在某个项目里要求生成图片/文档/视频/音频时传当前 groupId，结果放回当前项目，不要新建项目；用户在主界面没进入具体项目时不传 groupId，结果统一进「临时素材库」；用户说放进公共素材库时传 kind=public 的 groupId。",
request: z.object({}),
response: z.object({
groups: z.array(z.object({
id: z.number(), title: z.string(), kind: z.string(), docCount: z.number(), materialCount: z.number(),
formats: z.array(z.string()), updatedAt: z.string(),
})),
}),
async handler(ctx) {
const db = ctx.db<typeof schema>();
await ensureDefaultGroups(ctx);
const allGroups = await db.select().from(schema.groups).orderBy(desc(schema.groups.updatedAt));
// 默认项目排最前：公共素材库、临时素材库，然后是用户自建项目
const rank = (t: string) => t === PUBLIC_GROUP_TITLE ? 0 : t === TEMP_GROUP_TITLE ? 1 : 2;
const gs = [...allGroups].sort((a, b) => rank(a.title) - rank(b.title));
const docs = await db.select().from(schema.projects);
const mats = await db.select().from(schema.materials);
return { groups: gs.map((g) => {
const gDocs = docs.filter((d) => d.groupId === g.id);
const docIds = new Set(gDocs.map((d) => d.id));
return {
id: g.id, title: g.title, kind: defaultGroupKind(g.title), docCount: gDocs.length,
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
group: z.object({ id: z.number(), title: z.string(), kind: z.string() }),
documents: z.array(z.object({
id: z.number(), title: z.string(), format: z.string(), version: z.number(),
hasDoc: z.boolean(), updatedAt: z.string(),
})),
materials: z.array(materialOutSchema),
}).nullable(),
}),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const [g] = await db.select().from(schema.groups).where(eq(schema.groups.id, args.id));
if (!g) return { data: null };
const docs = await db.select().from(schema.projects)
.where(eq(schema.projects.groupId, g.id)).orderBy(desc(schema.projects.updatedAt));
const mats = await groupMaterials(ctx, g.id);
const materials = await Promise.all(mats.map((m) => materialOut(ctx, m, 20000)));
return { data: {
group: { id: g.id, title: g.title, kind: defaultGroupKind(g.title) },
documents: docs.map((d) => ({ id: d.id, title: d.title, format: d.format, version: d.version,
hasDoc: !!d.docJson, updatedAt: d.updatedAt.toISOString() })),
materials,
} };
},
}),

renameGroup: defineAction({
description: "重命名项目。素材库下的「公共素材库」「临时素材库」不能改名。",
request: z.object({ id: z.number().int(), title: z.string().trim().min(1).max(200) }),
response: z.object({ ok: z.boolean() }),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const [g] = await db.select().from(schema.groups).where(eq(schema.groups.id, args.id));
if (g && defaultGroupKind(g.title)) throw new Error("素材库不能改名");
await db.update(schema.groups).set({ title: args.title, updatedAt: now() }).where(eq(schema.groups.id, args.id));
ctx.invalidateQueries();
return { ok: true };
},
}),

deleteGroup: defineAction({
description: "删除整个用户自建项目及其全部文档与素材。素材库下的「公共素材库」「临时素材库」不能删除（临时素材库可用 clearGroupContents 一键清空内容）。",
request: z.object({ id: z.number().int() }),
response: z.object({ ok: z.boolean() }),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const [g] = await db.select().from(schema.groups).where(eq(schema.groups.id, args.id));
if (!g) return { ok: true };
if (defaultGroupKind(g.title)) throw new Error("素材库不能删除");
const docs = await db.select().from(schema.projects).where(eq(schema.projects.groupId, args.id));
const docIds = new Set(docs.map((d) => d.id));
const allMats = await db.select().from(schema.materials);
const mats = allMats.filter((m) => m.groupId === args.id || docIds.has(m.projectId));
const deletingIds = new Set(mats.map((m) => m.id));
const seenKeys = new Set<string>();
for (const m of mats) {
if (m.blobKey && m.sourceMaterialId === 0 && !seenKeys.has(m.blobKey)) {
seenKeys.add(m.blobKey);
// 复制到别的项目的素材可能共享同一文件，还有引用就保留
if (!allMats.some((x) => x.blobKey === m.blobKey && !deletingIds.has(x.id))) {
await ctx.blobs.delete(m.blobKey).catch(() => undefined);
}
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

clearGroupContents: defineAction({
description: "一键清空「临时素材库」里的全部文档与素材（项目本身保留）。「公共素材库」和用户自建项目不能一键清空。",
request: z.object({ id: z.number().int() }),
response: z.object({ ok: z.boolean(), clearedDocs: z.number(), clearedMaterials: z.number() }),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const [g] = await db.select().from(schema.groups).where(eq(schema.groups.id, args.id));
if (!g) throw new Error("项目不存在");
if (defaultGroupKind(g.title) !== "temp") throw new Error("只有「临时素材库」可以一键清空");
const docs = await db.select().from(schema.projects).where(eq(schema.projects.groupId, args.id));
const docIds = new Set(docs.map((d) => d.id));
const allMats = await db.select().from(schema.materials);
const mats = allMats.filter((m) => m.groupId === args.id || docIds.has(m.projectId));
const deletingIds = new Set(mats.map((m) => m.id));
const seenKeys = new Set<string>();
for (const m of mats) {
if (m.blobKey && m.sourceMaterialId === 0 && !seenKeys.has(m.blobKey)) {
seenKeys.add(m.blobKey);
if (!allMats.some((x) => x.blobKey === m.blobKey && !deletingIds.has(x.id))) {
await ctx.blobs.delete(m.blobKey).catch(() => undefined);
}
}
}
for (const m of mats) await db.delete(schema.materials).where(eq(schema.materials.id, m.id));
for (const d of docs) {
await db.delete(schema.messages).where(eq(schema.messages.projectId, d.id));
await db.delete(schema.projects).where(eq(schema.projects.id, d.id));
}
await db.update(schema.groups).set({ updatedAt: now() }).where(eq(schema.groups.id, args.id));
ctx.invalidateQueries();
return { ok: true, clearedDocs: docs.length, clearedMaterials: mats.length };
},
}),

transferMaterials: defineAction({
description: "把选中的多个素材复制或移动到另一个项目（公共素材库、临时素材库、用户自建项目之间都可以）。copy 复制一份过去、原素材保留；move 移过去、原项目不再有。",
request: z.object({
materialIds: z.array(z.number().int()).min(1).max(100),
targetGroupId: z.number().int(),
mode: z.enum(["copy", "move"]),
}),
response: z.object({ ok: z.boolean(), count: z.number() }),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const [target] = await db.select().from(schema.groups)
.where(eq(schema.groups.id, args.targetGroupId));
if (!target) throw new Error("目标项目不存在");
let count = 0;
for (const id of args.materialIds) {
const [m] = await db.select().from(schema.materials).where(eq(schema.materials.id, id));
if (!m) continue;
const meta = { ...safeJson(m.metaJson) };
delete meta.publicShared;
if (args.mode === "copy") {
// 复制成独立素材：生成文档的素材镜像复制后是普通素材，不再跟原文档同步；
// 复制是用户自己的操作，不算「刚生成」，去掉生成标记免得自动切换界面
delete meta.generatedDoc; delete meta.sourceDocProjectId;
delete meta.generated; delete meta.cloudResult; delete meta.generatedAt;
await db.insert(schema.materials).values({
projectId: 0, groupId: target.id, kind: m.kind, name: m.name, mime: m.mime,
size: m.size, blobKey: m.blobKey, textContent: m.textContent,
prompt: m.prompt, promptBy: m.promptBy, promptUpdatedAt: m.promptUpdatedAt,
metaJson: JSON.stringify({ ...meta, copiedFromMaterialId: m.id }),
sourceProjectId: m.sourceMaterialId > 0 ? m.sourceProjectId : 0,
sourceMaterialId: m.sourceMaterialId, linkPage: m.linkPage, linkBlock: m.linkBlock,
});
count++;
} else {
if (m.groupId === target.id) continue;
const wasMirror = !!meta.generatedDoc;
delete meta.generatedDoc; delete meta.sourceDocProjectId;
if (wasMirror) { delete meta.generated; delete meta.cloudResult; delete meta.generatedAt; }
await db.update(schema.materials).set({
projectId: 0, groupId: target.id, updatedAt: now(),
metaJson: JSON.stringify(meta),
...(wasMirror ? { sourceProjectId: 0 } : {}),
}).where(eq(schema.materials.id, m.id));
count++;
}
}
await db.update(schema.groups).set({ updatedAt: now() }).where(eq(schema.groups.id, target.id));
ctx.invalidateQueries();
return { ok: true, count };
},
}),

deleteMaterials: defineAction({
description: "批量删除选中的多个素材（多选删除）。",
request: z.object({ materialIds: z.array(z.number().int()).min(1).max(100) }),
response: z.object({ ok: z.boolean(), count: z.number() }),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
let count = 0;
for (const id of args.materialIds) {
const [m] = await db.select().from(schema.materials).where(eq(schema.materials.id, id));
if (!m) continue;
await db.delete(schema.materials).where(eq(schema.materials.id, id));
if (m.sourceMaterialId === 0) await deleteBlobIfUnreferenced(ctx, m.blobKey, id);
count++;
}
ctx.invalidateQueries();
return { ok: true, count };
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
description: "按所选格式新建一份文档。用户已在某个项目里时必须传该项目的 groupId，文档就建在当前项目里；用户在主界面、没进入具体项目时 groupId 传 0，文档统一放进素材库下的「临时素材库」，不要新建未命名项目（明确要开新项目用 createGroup）。生成图片/视频/音频素材不要用这个，分别用 generateImageMaterial / cloudTask 并传当前 groupId。",
request: z.object({ format: formatEnum, title: z.string().trim().max(200).default(""),
groupId: z.number().int().default(0)}),
response: z.object({ id: z.number(), groupId: z.number()}),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
let groupId = args.groupId;
if (groupId > 0) {
const [g] = await db.select().from(schema.groups).where(eq(schema.groups.id, groupId));
if (!g) throw new Error("项目不存在");
}
const title = args.title || "未命名" + (FORMAT_LABEL[args.format] ?? "文档");
if (groupId === 0) groupId = await getOrCreateTempGroup(ctx);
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
description: "删除一份文档。文档所在项目的素材库不受影响：素材留在当前项目里，只删这份文档和它登记的素材镜像。",
request: z.object({ id: z.number().int()}),
response: z.object({ ok: z.boolean()}),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const doc = await loadProject(ctx, args.id);
const mats = await db.select().from(schema.materials).where(eq(schema.materials.projectId, args.id));
if (doc && doc.groupId > 0) {
// 素材属于项目不属于单份文档：改挂到项目下，删文档不带走素材
for (const m of mats) {
await db.update(schema.materials).set({ projectId: 0, groupId: doc.groupId, updatedAt: now() })
.where(eq(schema.materials.id, m.id));
}
} else {
for (const m of mats) await deleteBlobIfUnreferenced(ctx, m.blobKey, -1);
await db.delete(schema.materials).where(eq(schema.materials.projectId, args.id));
}
// 这份生成文档登记的素材镜像随文档一起删
const mirrors = await db.select().from(schema.materials)
.where(eq(schema.materials.sourceProjectId, args.id));
for (const m of mirrors) {
if (m.linkPage < 0 && safeJson(m.metaJson).generatedDoc) {
await db.delete(schema.materials).where(eq(schema.materials.id, m.id));
}
}
await db.batch([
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
description: "上传一个素材或范例文件（kind=material 素材 / example 范例，两者分开存放）到云端。用户在某个项目里时传该项目 groupId，素材就放进当前项目，不要新建项目；在主界面没进入具体项目时不传，统一放进素材库下的「临时素材库」。如果是你刚为用户生成好的文件（图片/视频/音频/文字/Word/PDF 等真实文件），meta 里传 {generated: true}，界面会自动切换到该文件的展示+编辑界面给用户看；用户自己上传的素材不要标 generated。回复用户时用返回的 location 说明放在哪了。" + PROMPT_NOTE,
request: z.object({
projectId: z.number().int().default(0),
groupId: z.number().int().default(0),
kind: z.enum(["material", "example"]),
name: z.string().min(1).max(300),
mime: z.string().max(200).default(""),
dataBase64: z.string().max(60_000_000),
textContent: z.string().max(200_000).default(""),
meta: z.record(z.string(), z.unknown()).default({}),
...promptParams,
}),
response: z.object({ id: z.number(), groupId: z.number(), groupTitle: z.string(), location: z.string() }),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const { bytes, webpSafe } = stripWebpExtraChunks(base64ToBytes(args.dataBase64));
const key = `projects/${args.projectId}/${args.kind}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${args.name.replace(/[^\w.\-]+/g, "_")}`;
await ctx.blobs.put(key, bytes, { contentType: args.mime || "application/octet-stream"});
let groupId = args.groupId;
if (groupId <= 0 && args.projectId > 0) {
const owner = await loadProject(ctx, args.projectId);
groupId = owner?.groupId ?? 0;
}
if (groupId <= 0) groupId = await getOrCreateTempGroup(ctx);
const [row] = await db.insert(schema.materials).values({
projectId: args.projectId, groupId, kind: args.kind, name: args.name, mime: args.mime,
size: bytes.length, blobKey: key, textContent: args.textContent.slice(0, 100_000),
...promptFields(args.prompt, typeof args.meta.prompt === "string" ? args.meta.prompt : "", args.promptBy),
metaJson: JSON.stringify({
...args.meta,
...(webpSafe ? { webpSafe: true } : {}),
// Muse 生成的文件带 generated 标记时，服务端盖上生成时间，界面据此切换到文件界面展示
...(args.meta.generated ? { generatedAt: now().toISOString() } : {}),
}),
}).returning();
if (!row) throw new Error("上传失败");
if (args.projectId > 0) await db.insert(schema.messages).values({
projectId: args.projectId, role: "system",
text: `已上传${args.kind === "example"? "范例": "素材"}「${args.name}」`,
});
const [group] = await db.select().from(schema.groups).where(eq(schema.groups.id, groupId));
ctx.invalidateQueries();
return { id: row.id, groupId, groupTitle: group?.title ?? "", location: locationText(group?.title ?? "") };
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
const { bytes, webpSafe } = stripWebpExtraChunks(base64ToBytes(args.dataBase64));
const key = `projects/${m.projectId}/${m.kind}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${args.name.replace(/[^\w.\-]+/g, "_")}`;
await ctx.blobs.put(key, bytes, { contentType: args.mime || "application/octet-stream"});
if (args.saveAsNew) {
const [row] = await db.insert(schema.materials).values({
projectId: m.projectId, groupId: m.groupId, kind: m.kind, name: args.name, mime: args.mime,
size: bytes.length, blobKey: key,
prompt: m.prompt, promptBy: m.promptBy, promptUpdatedAt: m.promptUpdatedAt,
metaJson: JSON.stringify({...safeJson(m.metaJson),...args.meta, derivedFrom: m.id, webpSafe,
generated: undefined, cloudResult: undefined, generatedAt: undefined,
generatedDoc: undefined, sourceDocProjectId: undefined}),
}).returning();
if (!row) throw new Error("保存失败");
ctx.invalidateQueries();
return { ok: true, id: row.id, version: row.version, conflict: false};
}
await db.update(schema.materials).set({
name: args.name, mime: args.mime, size: bytes.length, blobKey: key,
metaJson: JSON.stringify({...safeJson(m.metaJson),...args.meta, webpSafe}),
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
await db.delete(schema.materials).where(eq(schema.materials.id, args.materialId));
if (m && m.sourceMaterialId === 0) await deleteBlobIfUnreferenced(ctx, m.blobKey, m.id);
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
await syncGeneratedDocMaterial(ctx, p, args.doc);
ctx.invalidateQueries();
return { ok: true, version: p.version + 1, conflict: false, doc: args.doc};
},
}),

generate: defineAction({
description: "Muse 按用户要求、素材与范例生成或修改当前这份文档（projectId 是文档 id）；可带页面画框区域。生成的文档会登记为所在项目的素材，可被项目里其他新文档采用。用户在某个项目里要求另生成一份新文档时用 generateDocumentInGroup 并传当前 groupId，要求生成图片用 generateImageMaterial 并传当前 groupId，不要新建项目。" + POPUP_NOTE + PROMPT_NOTE,
privileged: [contracts.readBlobBase64],
request: z.object({
projectId: z.number().int(),
instruction: z.string().trim().min(1).max(4000),
region: regionSchema.nullable().default(null),
focusMaterialId: z.number().int().nullable().default(null),
...promptParams,
}),
response: z.object({
ok: z.boolean(), reply: z.string(), version: z.number(), conflict: z.boolean(),
groupId: z.number(), groupTitle: z.string(), location: z.string(),
}),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const p = await loadProject(ctx, args.projectId);
if (!p) throw new Error("项目不存在");
const startVersion = p.version;
const mats = p.groupId > 0 ? await groupMaterials(ctx, p.groupId)
: await resolveMaterials(ctx, await db.select().from(schema.materials)
.where(eq(schema.materials.projectId, p.id)).orderBy(asc(schema.materials.id)));
const materials = mats.filter((m) => m.kind === "material");
const currentDoc = p.docJson? safeDoc(p.docJson): null;

await db.insert(schema.messages).values({
projectId: p.id, role: "user", text: args.instruction,
regionJson: args.region? JSON.stringify(args.region): "",
});

const result = await generateDocContent(ctx, {
format: p.format, instruction: args.instruction, mats, currentDoc,
region: args.region, focusMaterialId: args.focusMaterialId,
siblingText: await siblingDocsText(ctx, p.groupId, p.id),
});

// 生成期间用户可能手动改了文档：版本变了就不覆盖，提示重试。
const fresh = await loadProject(ctx, p.id);
if (!fresh) throw new Error("项目不存在");
if (fresh.version!== startVersion) {
const reply = "生成期间你手动改了文档，为避免覆盖你的修改，这次生成没有写入。请再发一次要求，我会在最新版上改。";
await db.insert(schema.messages).values({ projectId: p.id, role: "assistant", text: reply});
ctx.invalidateQueries();
const [g0] = fresh.groupId > 0 ? await db.select().from(schema.groups).where(eq(schema.groups.id, fresh.groupId)) : [undefined];
return { ok: false, reply, version: fresh.version, conflict: true,
groupId: fresh.groupId, groupTitle: g0?.title ?? "", location: locationText(g0?.title ?? "") };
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
await syncGeneratedDocMaterial(ctx, p, result.doc, true,
{ prompt: args.prompt || args.instruction, promptBy: args.promptBy });
await db.insert(schema.messages).values({ projectId: p.id, role: "assistant", text: result.reply});
const [g1] = p.groupId > 0 ? await db.select().from(schema.groups).where(eq(schema.groups.id, p.groupId)) : [undefined];
ctx.invalidateQueries();
return { ok: true, reply: result.reply, version: p.version + 1, conflict: false,
groupId: p.groupId, groupTitle: g1?.title ?? "", location: locationText(g1?.title ?? "") };
},
}),

generateDocumentInGroup: defineAction({
description: "要求生成一份新文档时用这个：用户已在某个项目里就传当前项目的 groupId，文档生成在当前项目里（不会新建项目）；用户在主界面、没进入具体项目时 groupId 传 0，统一生成到素材库下的「临时素材库」，不要新建未命名项目。生成的文档同时登记为所在项目的一个素材，之后新建其他文档时可直接当素材采用。生成图片用 generateImageMaterial，生成视频/音频用 cloudTask，同样传当前 groupId。" + POPUP_NOTE + PROMPT_NOTE,
privileged: [contracts.readBlobBase64],
request: z.object({
groupId: z.number().int().default(0),
format: formatEnum,
instruction: z.string().trim().min(1).max(4000),
...promptParams,
}),
response: z.object({
id: z.number(), groupId: z.number(), groupTitle: z.string(), location: z.string(), title: z.string(),
materialId: z.number().nullable(), reply: z.string(),
}),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const groupId = args.groupId > 0 ? args.groupId : await getOrCreateTempGroup(ctx);
const [group] = await db.select().from(schema.groups).where(eq(schema.groups.id, groupId));
if (!group) throw new Error("项目不存在");
const mats = await groupMaterials(ctx, groupId);
const result = await generateDocContent(ctx, {
format: args.format, instruction: args.instruction, mats, currentDoc: null,
region: null, focusMaterialId: null,
siblingText: await siblingDocsText(ctx, groupId, 0),
});
const title = result.doc.title || "未命名" + (FORMAT_LABEL[args.format] ?? "文档");
const [row] = await db.insert(schema.projects).values({
title, format: args.format, groupId,
docJson: JSON.stringify(result.doc),
}).returning();
if (!row) throw new Error("创建失败");
const materialId = await syncGeneratedDocMaterial(ctx, row, result.doc, true,
{ prompt: args.prompt || args.instruction, promptBy: args.promptBy });
await db.batch([
db.insert(schema.messages).values({ projectId: row.id, role: "user", text: args.instruction }),
db.insert(schema.messages).values({ projectId: row.id, role: "assistant",
text: `${result.reply} 这份文档已生成在项目「${group.title}」里，并登记为该项目素材，之后新建文档可直接采用它。` }),
]);
await db.update(schema.groups).set({ updatedAt: now() }).where(eq(schema.groups.id, groupId));
ctx.invalidateQueries();
return { id: row.id, groupId, groupTitle: group.title, location: locationText(group.title), title, materialId, reply: result.reply };
},
}),

composeAudio: defineAction({
description: "Muse 从零创作一段声音的谱子/脚本（音乐旋律、音效或语音朗读稿），界面据此合成可试听的音频；合成后用 uploadMaterial 传当前项目 groupId 存为本项目素材，不要新建项目。",
request: z.object({
projectId: z.number().int().default(0),
groupId: z.number().int().default(0),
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
const p = args.projectId > 0 ? await loadProject(ctx, args.projectId) : null;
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
if (args.projectId > 0) {
await db.insert(schema.messages).values({
projectId: args.projectId, role: "user",
text: `生成${args.mode === "music"? "音乐": args.mode === "effect"? "音效": "语音"}：${args.instruction}`,
});
await db.insert(schema.messages).values({ projectId: args.projectId, role: "assistant", text: result.reply});
}
ctx.invalidateQueries();
return result;
},
}),

generateImageMaterial: defineAction({
description: "Muse 按要求生成一张新图片，作为素材放进项目。用户已点进某个项目时传该项目 groupId（在某份文档里时也可传该文档 projectId），图片落在当前项目素材库，不要新建项目；用户在主界面、没进入具体项目时都不传，统一放进素材库下的「临时素材库」，不要新建未命名项目。" + POPUP_NOTE + PROMPT_NOTE,
request: z.object({
projectId: z.number().int().default(0),
groupId: z.number().int().default(0),
instruction: z.string().trim().min(1).max(2000),
orientation: z.enum(["square", "landscape", "portrait"]).default("landscape"),
...promptParams,
}),
response: z.object({ id: z.number(), name: z.string(), groupId: z.number(), groupTitle: z.string(), location: z.string() }),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const owner0 = args.projectId > 0 ? await loadProject(ctx, args.projectId) : null;
let groupId = args.groupId || owner0?.groupId || 0;
if (groupId <= 0) groupId = await getOrCreateTempGroup(ctx);
if (groupId > 0) {
const [g] = await db.select().from(schema.groups).where(eq(schema.groups.id, groupId));
if (!g) throw new Error("项目不存在");
}
const media = await ctx.tool.generate_media(args.instruction, { orientation: args.orientation});
// 扩展名必须和真实类型一致（生成图常是 webp）：写成 .jpg 会让手机端按错类型解码、显示空白问号
const extByMime: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" };
const ext = extByMime[media.contentType] ?? "jpg";
const title = await meaningfulMaterialTitle(ctx, args.instruction, "图片");
// 同项目里重名时才加序号区分，平时名字就是内容本身
const existing = new Set((await db.select().from(schema.materials)).map((m) => m.name));
let name = `${title}.${ext}`;
for (let n = 2; existing.has(name); n++) name = `${title}-${n}.${ext}`;
// 生成的 WebP 带附加块时先剥掉再存，手机端可直链显示（见 stripWebpExtraChunks）
let blobKey = media.blobKey;
let size = media.bytes;
let webpSafe = false;
if (media.contentType === "image/webp") {
try {
const raw = base64ToBytes(await readBlobBase64(ctx, media.blobKey));
const stripped = stripWebpExtraChunks(raw);
webpSafe = stripped.webpSafe;
if (stripped.bytes !== raw) {
blobKey = `projects/${args.projectId || `group-${groupId}`}/material/${Date.now()}-gen-${name.replace(/[^\w.\-]+/g, "_")}`;
await ctx.blobs.put(blobKey, stripped.bytes, { contentType: media.contentType });
size = stripped.bytes.length;
}
} catch { /* 剥失败就用原图，客户端还有 fetch 兜底 */ }
}
const [row] = await db.insert(schema.materials).values({
projectId: args.projectId, groupId, kind: "material", name, mime: media.contentType,
size, blobKey,
...promptFields(args.prompt, args.instruction, args.promptBy),
metaJson: JSON.stringify({ generated: true, generatedAt: now().toISOString(), prompt: args.prompt || args.instruction, webpSafe }),
}).returning();
if (!row) throw new Error("保存失败");
if (groupId > 0) await db.update(schema.groups).set({ updatedAt: now() }).where(eq(schema.groups.id, groupId));
if (args.projectId > 0) {
await db.batch([
db.insert(schema.messages).values({ projectId: args.projectId, role: "user", text: `生成图片：${args.instruction}`}),
db.insert(schema.messages).values({ projectId: args.projectId, role: "assistant", text: `图片已生成并放进当前项目素材「${name}」，可以预览、编辑或让我放进文档。`}),
]);
}
const [group] = await db.select().from(schema.groups).where(eq(schema.groups.id, groupId));
ctx.invalidateQueries();
return { id: row.id, name, groupId, groupTitle: group?.title ?? "", location: locationText(group?.title ?? "") };
},
}),

cloudTask: defineAction({
description: "把复杂的图片/视频/音频编辑或生成交给 Muse 在云端完成，结果自动放回项目素材并通知界面同步。用户已点进某个项目时传该项目 groupId（在某份文档里时也可传该文档 projectId），结果落在当前项目，不要新建项目；用户在主界面、没进入具体项目时都不传，统一放进素材库下的「临时素材库」。结果存回后界面会自动切换到该文件的展示+编辑界面并标明放在哪个项目或临时素材库，你回复用户时也要说明放在哪了。" + PROMPT_NOTE,
request: z.object({
projectId: z.number().int().default(0),
groupId: z.number().int().default(0),
instruction: z.string().trim().min(1).max(3000),
materialId: z.number().int().nullable().default(null),
taskKind: z.enum(["image-edit", "video-edit", "audio-edit", "audio-generate", "video-generate", "other"]),
...promptParams,
}),
response: z.object({ ok: z.boolean(), message: z.string()}),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const p = args.projectId > 0 ? await loadProject(ctx, args.projectId) : null;
let groupId = args.groupId || p?.groupId || 0;
if (groupId <= 0) groupId = await getOrCreateTempGroup(ctx);
const [group] = groupId > 0
? await db.select().from(schema.groups).where(eq(schema.groups.id, groupId)) : [undefined];
if (groupId > 0 && !group) throw new Error("项目不存在");
let materialInfo = "（没有指定源素材，可能是从零生成）";
const promptText = args.prompt || args.instruction;
if (args.materialId) {
const [m] = await db.select().from(schema.materials).where(eq(schema.materials.id, args.materialId));
if (m) {
materialInfo = `源素材 id=${m.id}，文件名「${m.name}」，类型 ${m.mime}，大小 ${m.size} 字节，编辑设置 ${m.metaJson}，提示词框现有内容：「${m.prompt || "（空）"}」`;
// 先把这次要执行的提示词写进源素材界面下方的提示词框，用户马上能看见要做什么、也能改
const targetId = m.sourceMaterialId > 0 ? m.sourceMaterialId : m.id;
await db.update(schema.materials)
.set(promptFields(promptText, "", args.promptBy))
.where(eq(schema.materials.id, targetId));
}
}
const task = `你在为「办公文档生成器」空间（slug: ban-gong-wen-dang-sheng-cheng-qi）做云端媒体编辑/生成，完成后把结果放回空间，界面会自动切换到该文件的展示+编辑界面（不用弹窗，图片进图片编辑界面、视频进视频编辑界面带播放键）并标明存放位置，用户会在手机上查看确认、继续编辑。

当前项目 groupId=${groupId}${group ? `「${group.title}」` : ""}${p ? `，当前文档 projectId=${p.id}（${FORMAT_LABEL[p.format] ?? p.format}「${p.title}」）` : "（用户在项目页里，还没打开具体文档）"}
重要：生成/编辑的结果必须放回这个当前项目当素材，不要新建项目，也不要放到别的项目里。
任务类型：${args.taskKind}
${materialInfo}
用户要求：${args.instruction}
这次执行的提示词（已写进源素材界面下方的提示词框，用户看得见、能改）：「${promptText}」
执行前先用 getMaterial 再读一次提示词框：如果用户刚亲手改过提示词，以框里最新版为准执行，并把最终执行的提示词用 setMaterialPrompt 写回同一个框（by 传 claude）。

做法：
1. 如需源文件：调用该空间的 exportMaterialBase64 动作（materialId 见上）拿到 base64，解码保存到工作区文件再处理（视频/音频可用 ffmpeg，图片可用图片生成/编辑工具）。
2. 从零生成时直接用你的媒体生成能力（语音/音效/音乐/视频/图片）。
3. 完成后调用该空间的 saveCloudResult 动作，把结果文件以 {"$file": "<文件路径>"} 形式传给 dataBase64 字段，并填 projectId=${p?.id ?? 0}、groupId=${groupId}、name（带扩展名的文件名，必须按内容起有意义的名字、概括主体和动作/场景，如「马云托腮思考.mp4」，不要只写时间戳或「生成的视频」这类空话；扩展名要与真实格式一致）、mime、note（一句话说明做了什么）、prompt（你最终实际执行的提示词，会进新素材界面下方的提示词框）。不要覆盖原素材，保存为新素材。
4. 如果做不到，也调用 saveCloudResultNote 动作（projectId=${p?.id ?? 0}、groupId=${groupId}）说明原因，不要悄悄失败。`;
const sent = await ctx.agent.spawnTask(task, { expectsAction: "saveCloudResult"});
const message = sent.ok
? `已交给 Muse 在云端处理，做好后会自动切换到文件界面给你看，${locationText(group?.title ?? "")}。`
: "云端任务没能发出去，请稍后再试。";
if (p) {
await db.insert(schema.messages).values({
projectId: p.id, role: "user", text: `（云端任务）${args.instruction}`,
});
await db.insert(schema.messages).values({ projectId: p.id, role: "assistant", text: message});
}
ctx.invalidateQueries();
return { ok: sent.ok, message};
},
}),

exportMaterialBase64: defineAction({
description: "把一个素材文件以 base64 取出，供 Muse 云端编辑读取源文件，也供界面在图片直链加载失败时兜底显示。",
privileged: [contracts.readBlobBase64],
request: z.object({ materialId: z.number().int()}),
response: z.object({ name: z.string(), mime: z.string(), dataBase64: z.string()}),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const [row] = await db.select().from(schema.materials).where(eq(schema.materials.id, args.materialId));
if (!row) throw new Error("素材不存在");
// 跨文档引用行本身不存文件，取源头素材的文件（界面图片直链加载失败时也走这里兜底）
const [m] = row.sourceMaterialId > 0
? await db.select().from(schema.materials).where(eq(schema.materials.id, row.sourceMaterialId))
: [row];
if (!m ||!m.blobKey) throw new Error("素材不存在");
if (m.size > 40_000_000) throw new Error("文件太大，无法以 base64 取出");
return { name: m.name, mime: m.mime, dataBase64: await readBlobBase64(ctx, m.blobKey)};
},
}),

saveCloudResult: defineAction({
description: "Muse 云端编辑/生成完成后，把结果文件存回项目素材区：传当前项目 groupId（有当前文档时再传 projectId），不要新建项目、不要放到别的项目；没指明项目时统一放进素材库下的「临时素材库」。name 按内容起有意义的名字（如「马云托腮思考.mp4」），不要只写时间戳。prompt 传你这次实际执行的提示词，它会进这个新素材界面下方的提示词框，用户看得见、能改，下次提新要求时你先读框里最新版再编辑它。" + POPUP_NOTE,
request: z.object({
projectId: z.number().int().default(0),
groupId: z.number().int().default(0),
name: z.string().min(1).max(300),
mime: z.string().max(200),
dataBase64: z.string().max(80_000_000),
note: z.string().max(1000).default(""),
...promptParams,
}),
response: z.object({ id: z.number(), groupId: z.number(), groupTitle: z.string(), location: z.string() }),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const owner = args.projectId > 0 ? await loadProject(ctx, args.projectId) : null;
let groupId = args.groupId || owner?.groupId || 0;
if (groupId <= 0) groupId = await getOrCreateTempGroup(ctx);
if (groupId > 0) {
const [g] = await db.select().from(schema.groups).where(eq(schema.groups.id, groupId));
if (!g) throw new Error("项目不存在");
}
const { bytes, webpSafe } = stripWebpExtraChunks(base64ToBytes(args.dataBase64));
const key = `projects/${args.projectId || `group-${groupId}`}/material/${Date.now()}-cloud-${args.name.replace(/[^\w.\-]+/g, "_")}`;
await ctx.blobs.put(key, bytes, { contentType: args.mime || "application/octet-stream"});
const [row] = await db.insert(schema.materials).values({
projectId: args.projectId, groupId, kind: "material", name: args.name, mime: args.mime,
size: bytes.length, blobKey: key,
...promptFields(args.prompt, "", args.promptBy),
metaJson: JSON.stringify({ cloudResult: true, generated: true, generatedAt: now().toISOString(), note: args.note, webpSafe }),
}).returning();
if (!row) throw new Error("保存失败");
if (groupId > 0) await db.update(schema.groups).set({ updatedAt: now() }).where(eq(schema.groups.id, groupId));
if (args.projectId > 0) {
await db.insert(schema.messages).values({
projectId: args.projectId, role: "assistant",
text: `云端处理完成，结果已放回当前项目素材「${args.name}」。${args.note} 你可以预览确认，不满意再跟我说怎么改。`,
});
}
const [group] = await db.select().from(schema.groups).where(eq(schema.groups.id, groupId));
ctx.invalidateQueries();
return { id: row.id, groupId, groupTitle: group?.title ?? "", location: locationText(group?.title ?? "") };
},
}),

saveCloudResultNote: defineAction({
description: "云端任务无法完成时，把原因写回项目对话。",
request: z.object({ projectId: z.number().int().default(0), groupId: z.number().int().default(0), note: z.string().min(1).max(2000)}),
response: z.object({ ok: z.boolean()}),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
if (args.projectId > 0) {
await db.insert(schema.messages).values({
projectId: args.projectId, role: "assistant",
text: `云端处理没能完成：${args.note}`,
});
}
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
const dest = await loadProject(ctx, args.projectId);
const [row] = await db.insert(schema.materials).values({
projectId: args.projectId, groupId: dest?.groupId ?? 0, kind: "material", name: src.name, mime: src.mime,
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
const dest = await loadProject(ctx, args.projectId);
const [row] = await db.insert(schema.materials).values({
projectId: args.projectId, groupId: dest?.groupId ?? 0, kind: "material",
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


getMaterial: defineAction({
description: "读取单个文件（素材/范例）的最新内容与所在项目：文件界面轮询它实现实时同步，Muse 改完用户界面几秒内刷新；用户自己改完，Muse 用这个动作随时能看到最新版（文字类文件 textContent 就是全文，图片/视频/音频用 exportMaterialBase64 取文件）。返回的 material.prompt 是文件界面下方提示词框里的当前提示词（promptBy 标明最后是用户还是 Muse 改的）：用户提新要求时先读它，用户亲手改过的以框里为准，再根据新要求编辑这条提示词、用 setMaterialPrompt 写回同一个框后执行。",
request: z.object({ id: z.number().int() }),
response: z.object({
data: z.object({
material: materialOutSchema,
group: z.object({ id: z.number(), title: z.string(), kind: z.string() }),
projectId: z.number(),
}).nullable(),
}),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const [row] = await db.select().from(schema.materials).where(eq(schema.materials.id, args.id));
if (!row) return { data: null };
const [m] = await resolveMaterials(ctx, [row]);
if (!m) return { data: null };
const owner = m.projectId > 0 ? await loadProject(ctx, m.projectId) : null;
const groupId = m.groupId > 0 ? m.groupId : owner?.groupId ?? 0;
const [group] = groupId > 0
? await db.select().from(schema.groups).where(eq(schema.groups.id, groupId)) : [undefined];
return { data: {
material: await materialOut(ctx, m, 200_000),
group: { id: groupId, title: group?.title ?? "", kind: group ? defaultGroupKind(group.title) : "" },
projectId: m.projectId,
} };
},
}),

renameMaterial: defineAction({
description: "重命名一个文件（素材/范例），扩展名保持不变时只改名字部分也可以传完整新文件名。",
request: z.object({ materialId: z.number().int(), name: z.string().trim().min(1).max(300) }),
response: z.object({ ok: z.boolean(), version: z.number() }),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const [m] = await db.select().from(schema.materials).where(eq(schema.materials.id, args.materialId));
if (!m) throw new Error("文件不存在");
await db.update(schema.materials).set({ name: args.name, version: m.version + 1, updatedAt: now() })
.where(eq(schema.materials.id, m.id));
ctx.invalidateQueries();
return { ok: true, version: m.version + 1 };
},
}),

updateMaterialText: defineAction({
description: "保存用户在文字/Markdown/CSV 编辑界面里改好的全文（同步更新文件字节与 textContent），带版本校验防覆盖；saveAsNew 时另存为新文件。",
request: z.object({
materialId: z.number().int(), baseVersion: z.number().int(),
text: z.string().max(200_000), saveAsNew: z.boolean().default(false),
}),
response: z.object({ ok: z.boolean(), id: z.number(), version: z.number(), conflict: z.boolean() }),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const [m] = await db.select().from(schema.materials).where(eq(schema.materials.id, args.materialId));
if (!m) throw new Error("文件不存在");
if (!args.saveAsNew && m.version !== args.baseVersion) {
return { ok: false, id: m.id, version: m.version, conflict: true };
}
const bytes = new TextEncoder().encode(args.text);
const key = `projects/${m.projectId}/${m.kind}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${m.name.replace(/[^\w.\-]+/g, "_")}`;
await ctx.blobs.put(key, bytes, { contentType: m.mime || "text/plain" });
if (args.saveAsNew) {
const base = m.name.replace(/(\.[^.]+)?$/, (ext) => `-编辑${ext}`);
const [row] = await db.insert(schema.materials).values({
projectId: m.projectId, groupId: m.groupId, kind: m.kind, name: base,
mime: m.mime || "text/plain", size: bytes.length, blobKey: key,
textContent: args.text,
prompt: m.prompt, promptBy: m.promptBy, promptUpdatedAt: m.promptUpdatedAt,
metaJson: JSON.stringify({ ...safeJson(m.metaJson), derivedFrom: m.id,
generated: undefined, cloudResult: undefined, generatedAt: undefined,
generatedDoc: undefined, sourceDocProjectId: undefined }),
}).returning();
if (!row) throw new Error("保存失败");
ctx.invalidateQueries();
return { ok: true, id: row.id, version: row.version, conflict: false };
}
await db.update(schema.materials).set({
size: bytes.length, blobKey: key, textContent: args.text,
version: m.version + 1, updatedAt: now(),
}).where(eq(schema.materials.id, m.id));
if (m.blobKey) await deleteBlobIfUnreferenced(ctx, m.blobKey, m.id);
ctx.invalidateQueries();
return { ok: true, id: m.id, version: m.version + 1, conflict: false };
},
}),

editTextMaterialWithClaude: defineAction({
description: "用户在文字/Markdown/CSV 文件界面里跟 Muse 说修改要求时用：Muse 读全文按要求改好并直接存回同一文件，界面实时刷新；用户自己改的内容也在同一份文件里，Muse 每次都基于最新版改。" + PROMPT_NOTE,
request: z.object({
materialId: z.number().int(),
instruction: z.string().trim().min(1).max(3000),
...promptParams,
}),
response: z.object({ ok: z.boolean(), reply: z.string(), text: z.string(), version: z.number() }),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const [m] = await db.select().from(schema.materials).where(eq(schema.materials.id, args.materialId));
if (!m) throw new Error("文件不存在");
const startVersion = m.version;
const ext = (m.name.match(/\.([A-Za-z0-9]+)$/)?.[1] ?? "").toLowerCase();
const formatHint = ext === "md" || m.mime.includes("markdown")
? "这是 Markdown 文件，保持 Markdown 语法（标题、列表、加粗等）。"
: ext === "csv" || m.mime.includes("csv")
? "这是 CSV 数据文件，保持 CSV 格式：第一行表头、逗号分隔、行列规整，数字写纯数字。"
: ext === "json" ? "这是 JSON 文件，输出必须是合法 JSON。"
: "这是纯文本文件，保持纯文本，不要加 Markdown 标记。";
const result = await ctx.inference.complete(
`你正在和用户一起编辑一个文件「${m.name}」。${formatHint}
以下是文件当前全文（用户自己刚改的内容也在这里面，基于这一版改）：
---
${m.textContent.slice(0, 60_000)}
---
用户的要求：${args.instruction}
按要求修改，输出修改后的完整全文（text），不要解释、不要代码围栏；reply 用一两句话说明你改了什么。没有要求改动的部分原样保留，不要编造原文没有的事实和数据。`,
{ schema: z.object({ text: z.string().max(200_000), reply: z.string().max(1000) }), timeout_secs: 240 },
);
const [fresh] = await db.select().from(schema.materials).where(eq(schema.materials.id, m.id));
if (!fresh) throw new Error("文件不存在");
if (fresh.version !== startVersion) {
return { ok: false, reply: "修改期间文件又被改动了，为避免覆盖，这次没有写入。请再发一次要求，我会在最新版上改。",
text: fresh.textContent, version: fresh.version };
}
const bytes = new TextEncoder().encode(result.text);
const key = `projects/${m.projectId}/${m.kind}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${m.name.replace(/[^\w.\-]+/g, "_")}`;
await ctx.blobs.put(key, bytes, { contentType: m.mime || "text/plain" });
await db.update(schema.materials).set({
size: bytes.length, blobKey: key, textContent: result.text,
version: m.version + 1, updatedAt: now(),
...promptFields(args.prompt, args.instruction, args.promptBy),
}).where(eq(schema.materials.id, m.id));
if (m.blobKey) await deleteBlobIfUnreferenced(ctx, m.blobKey, m.id);
ctx.invalidateQueries();
return { ok: true, reply: result.reply, text: result.text, version: m.version + 1 };
},
}),

setMaterialPrompt: defineAction({
description: "读写素材界面下方的「修改提示词」框：用户和 Muse 都看得见、都能改的同一条提示词。用户提出修改素材的要求时，先把要求整理成一条清楚完整的提示词，用这个动作写进该素材的提示词框（by 传 claude），再按提示词执行修改；用户提出新建素材的要求时，生成动作的 prompt 参数会把提示词带进新素材的框，生成后也可用这个动作补写/修正。用户提新要求时，先用 getMaterial 读框里现有提示词（用户可能亲手改过，以框里最新版为准），根据新要求编辑已有提示词，改完写回同一个框，再执行。用户可以只提要求、不操作提示词框，但他能看见你要做什么，也可以直接改框里的提示词，你执行前务必读框里最新版。文档的提示词存在它的素材镜像上（getProject 的 materials 里 meta.generatedDoc 且 meta.sourceDocProjectId 等于文档 id 的那条），文档工作台下方显示的就是它。",
request: z.object({
materialId: z.number().int(),
prompt: z.string().max(4000),
by: z.enum(["user", "claude"]).default("claude"),
}),
response: z.object({
ok: z.boolean(), prompt: z.string(), promptBy: z.string(), promptUpdatedAt: z.string(),
}),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const [m] = await db.select().from(schema.materials).where(eq(schema.materials.id, args.materialId));
if (!m) throw new Error("素材不存在");
// 跨文档引用行写回源素材，引用处和源头看到的是同一条提示词
const targetId = m.sourceMaterialId > 0 ? m.sourceMaterialId : m.id;
const fields = promptFields(args.prompt, "", args.by);
// 只改提示词框，不动素材 version/updatedAt：不触发「文件有新版」刷新，也不打乱列表顺序
await db.update(schema.materials).set(fields).where(eq(schema.materials.id, targetId));
ctx.invalidateQueries();
return {
ok: true, prompt: fields.prompt, promptBy: fields.promptBy,
promptUpdatedAt: fields.promptUpdatedAt ? fields.promptUpdatedAt.toISOString() : "",
};
},
}),

getStreamUrl: defineAction({
description: "界面内部用：用户在视频界面选择用自己装的播放器 App 播放时，生成一条外部播放器能直接边下边播的临时链接（拿到链接的人也能看，所以只在用户主动选择外部播放器时才调用）。Muse 一般不用直接调用。",
request: z.object({ materialId: z.number().int() }),
response: z.object({
url: z.string(), name: z.string(), mime: z.string(), expiresInSeconds: z.number(),
}),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const [row] = await db.select().from(schema.materials).where(eq(schema.materials.id, args.materialId));
if (!row) throw new Error("素材不存在");
const [m] = row.sourceMaterialId > 0
? await db.select().from(schema.materials).where(eq(schema.materials.id, row.sourceMaterialId))
: [row];
if (!m || !m.blobKey) throw new Error("这个文件没有可播放的内容");
const expiresInSeconds = 6 * 60 * 60;
const url = await ctx.blobs.getUrl(m.blobKey, { public: true, expiresInSeconds });
return { url, name: m.name, mime: m.mime, expiresInSeconds };
},
}),

getBubbleChat: defineAction({
description: "界面内部用：读取聊天小气泡的对话记录（所有界面共用同一条对话，跨界面连续）。Muse 一般不用直接调用。",
request: z.object({}),
response: z.object({
messages: z.array(z.object({
id: z.number(), role: z.string(), text: z.string(), context: z.string(), createdAt: z.string(),
})),
}),
async handler(ctx) {
const db = ctx.db<typeof schema>();
const rows = await db.select().from(schema.messages)
.where(eq(schema.messages.projectId, BUBBLE_PROJECT_ID))
.orderBy(desc(schema.messages.id)).limit(120);
return { messages: rows.reverse().map((m) => ({
id: m.id, role: m.role, text: m.text,
context: typeof safeJson(m.regionJson).bubbleContext === "string"
? String(safeJson(m.regionJson).bubbleContext) : "",
createdAt: m.createdAt.toISOString(),
})) };
},
}),

appendBubbleChat: defineAction({
description: "往聊天小气泡的对话里追加一条 Muse 的消息：云端任务（视频/音频/图片编辑生成）做好或失败后用这个动作在气泡里告诉用户结果和存放位置，用户收起气泡时能看到未读提醒。",
request: z.object({ text: z.string().trim().min(1).max(2000) }),
response: z.object({ ok: z.boolean() }),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
await db.insert(schema.messages).values({
projectId: BUBBLE_PROJECT_ID, role: "assistant", text: args.text,
});
ctx.invalidateQueries();
return { ok: true };
},
}),

sendBubbleChat: defineAction({
description: "界面内部用：用户在聊天小气泡里打字发送，带上当前界面上下文（screen/groupId/projectId/materialId）；Muse 先判断是聊天商量还是明确的生成/修改要求，聊天就直接回复，明确要求就直接执行（改当前文档/新建文档/生成图片/改当前文字文件/云端媒体任务），结果放回当前项目（首页则进临时素材库），并在气泡里回复说明。" + POPUP_NOTE + PROMPT_NOTE,
privileged: [contracts.readBlobBase64],
request: z.object({
text: z.string().trim().min(1).max(4000),
screen: z.enum(["home", "group", "doc", "file"]).default("home"),
groupId: z.number().int().default(0),
projectId: z.number().int().default(0),
materialId: z.number().int().default(0),
}),
response: z.object({ reply: z.string(), intent: z.string() }),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const bc = await bubbleContext(ctx, args);
const history = (await db.select().from(schema.messages)
.where(eq(schema.messages.projectId, BUBBLE_PROJECT_ID))
.orderBy(desc(schema.messages.id)).limit(16)).reverse();
await db.insert(schema.messages).values({
projectId: BUBBLE_PROJECT_ID, role: "user", text: args.text,
regionJson: JSON.stringify({ bubbleContext: bc.label }),
});
const historyText = history.length
? history.map((m) => `${m.role === "user" ? "用户" : "Muse"}：${m.text}`).join("\n")
: "（还没有聊过）";
const isTextMaterial = !!bc.material && !bc.material.mime.startsWith("image/") &&
!bc.material.mime.startsWith("video/") && !bc.material.mime.startsWith("audio/") &&
bc.material.textContent.trim().length > 0;
let routed: {
intent: "chat" | "edit_current_doc" | "new_document" | "generate_image" | "cloud_media" | "edit_current_text";
reply: string; instruction: string;
format: (typeof FORMATS)[number] | null;
taskKind: "image-edit" | "video-edit" | "audio-edit" | "audio-generate" | "video-generate" | "other" | null;
};
try {
routed = await ctx.inference.complete(
`你是「万象工坊」里的 Muse，正在空间所有界面上浮着的聊天小气泡里和用户打字聊天。用户可能没有语音聊天功能，就在这里打字（或用手机输入法的语音输入）跟你说话、提要求。你能看到用户当前所在的界面和内容（见下），回复要贴合当前上下文。

${bc.text}

最近的聊天记录：
${historyText}

用户刚说：「${args.text}」

先判断用户这句话的意图，只选一种：
- chat：只是聊天、咨询、商量想法、问问题，或要求还没说清楚需要追问。reply 直接完整回答/追问，instruction 给空字符串，format 和 taskKind 给 null。不要擅自生成或修改任何东西；可以顺带告诉用户想做的时候直接说一声就行。
- edit_current_doc：明确要求修改/生成当前这份文档的内容${bc.project ? "" : "（当前没有打开文档，不要选这个，改选 chat 说明先打开一份文档，或 new_document 新建）"}。instruction 把要求整理成一条完整清楚的执行提示词（结合聊天记录和提示词框现有内容，用户亲手改过的提示词以框里为准），reply 一句话确认。
- new_document：明确要求新建一份文档（PDF/PPT/Word/Excel/Markdown/纯文本/CSV/思维导图等），format 填对应格式（pdf/pptx/docx/xlsx/markdown/text/csv/mindmap；图片海报版面填 image）。instruction 同上整理完整，reply 一句话确认。
- generate_image：明确要求生成一张新图片/照片/插图。instruction 整理成完整的图片生成提示词（主体、动作、场景、风格写清），reply 一句话确认。
- cloud_media：明确要求生成或编辑视频、音频/音乐/语音，或编辑当前这张图片/这个视频/这个音频文件。taskKind 填 video-generate/audio-generate/video-edit/audio-edit/image-edit/other，instruction 整理完整（含要改的时间点、保留什么、去掉什么等细节），reply 一句话确认。
- edit_current_text：明确要求修改当前这个文字文件${isTextMaterial ? "" : "（当前不是可直接改的文字文件，不要选这个）"}。instruction 整理完整，reply 一句话确认。

判断原则：用户明确说了「生成/做一份/改一下/把…去掉/换成…」这类要动手的话才选执行类；还在商量、比较、问意见、没定下来，一律 chat。拿不准就 chat 追问一句，不要猜着动手。
生成结果的归属不用你操心：系统会放回当前项目，用户在首页则放进临时素材库，你回复时不要说会新建项目。
reply 用中文、口语化、简短，像聊天一样，不要用 markdown 标题和列表堆砌。`,
{
schema: z.object({
intent: z.enum(["chat", "edit_current_doc", "new_document", "generate_image", "cloud_media", "edit_current_text"]),
reply: z.string().max(2000),
instruction: z.string().max(4000),
format: z.enum(FORMATS).nullable(),
taskKind: z.enum(["image-edit", "video-edit", "audio-edit", "audio-generate", "video-generate", "other"]).nullable(),
}),
timeout_secs: 120,
},
);
} catch {
const reply = "我这边刚没接上，你再发一次试试。";
await db.insert(schema.messages).values({
projectId: BUBBLE_PROJECT_ID, role: "assistant", text: reply,
});
ctx.invalidateQueries();
return { reply, intent: "chat" };
}
const instruction = routed.instruction.trim() || args.text;
let reply = routed.reply.trim();
try {
switch (routed.intent) {
case "edit_current_doc":
reply = bc.project
? await bubbleEditCurrentDoc(ctx, bc.project.id, instruction)
: "你现在还没打开一份文档。先点进项目打开要改的文档，或者直接跟我说新建一份什么文档，我马上做。";
break;
case "new_document":
reply = await bubbleNewDocument(ctx, bc.groupId, routed.format ?? "markdown", instruction);
break;
case "generate_image":
reply = await bubbleGenerateImage(ctx, bc.project?.id ?? 0, bc.groupId, instruction);
break;
case "cloud_media":
reply = await bubbleCloudMedia(ctx, {
projectId: bc.project?.id ?? 0, groupId: bc.groupId, material: bc.material,
instruction, taskKind: routed.taskKind ?? "other",
});
break;
case "edit_current_text":
reply = bc.material && isTextMaterial
? await bubbleEditCurrentText(ctx, bc.material, instruction)
: "当前这个文件不能直接这样改文字。你把想怎么改说清楚，图片/视频/音频我可以交给云端处理，文字文件打开后我能直接改。";
break;
default:
break;
}
} catch (e) {
reply = `这件事我没做成：${e instanceof Error ? e.message : "出了点问题"}。你换个说法再发一次，或者先跟我聊聊想做成什么样。`;
}
if (!reply) reply = "好的。";
await db.insert(schema.messages).values({
projectId: BUBBLE_PROJECT_ID, role: "assistant", text: reply,
});
ctx.invalidateQueries();
return { reply, intent: routed.intent };
},
}),

// 界面「生成完马上展示」用：列出最近生成完成的内容（文档/图片/视频/音频/文字），
// 界面轮询这个动作，发现没看过的新生成内容就切换到该文件的展示+编辑界面
// （不用弹窗），并标明放在哪个项目或临时素材库。判定靠生成时盖的
// meta.generatedAt 标记（旧的生成图片/云端结果没有标记时用创建时间兜底；
// 旧文档没有标记不自动切换，避免一打开就被历史内容淹没）。
listRecentGenerated: defineAction({
description: "界面内部用：列出最近生成完成的内容，生成完自动切换到该文件的展示+编辑界面给用户看并说明存放位置。Muse 一般不用直接调用这个动作。",
request: z.object({}),
response: z.object({
items: z.array(z.object({
key: z.string(),
kind: z.enum(["document", "material"]),
title: z.string(),
format: z.string(),
mime: z.string(),
materialId: z.number().nullable(),
projectId: z.number().nullable(),
groupId: z.number(),
groupTitle: z.string(),
groupKind: z.string(),
location: z.string(),
generatedAt: z.string(),
url: z.string(),
textContent: z.string(),
note: z.string(),
doc: docSchema.nullable(),
docMaterials: z.array(materialOutSchema),
})),
}),
async handler(ctx) {
const db = ctx.db<typeof schema>();
const allGroups = await db.select().from(schema.groups);
const groupById = new Map(allGroups.map((g) => [g.id, g]));
const allProjects = await db.select().from(schema.projects);
const projectById = new Map(allProjects.map((pr) => [pr.id, pr]));
const allMats = await db.select().from(schema.materials);
type Item = {
key: string; kind: "document" | "material"; title: string; format: string; mime: string;
materialId: number | null; projectId: number | null; groupId: number; groupTitle: string;
groupKind: string; location: string; generatedAt: string; url: string;
textContent: string; note: string; doc: DocModel | null;
docMaterials: z.infer<typeof materialOutSchema>[];
};
const items: Item[] = [];
for (const m of allMats) {
if (m.sourceMaterialId > 0) continue; // 跨文档引用行不是新生成的内容
const meta = safeJson(m.metaJson);
if (meta.generatedDoc) {
// 生成的文档：靠素材镜像上的 generatedAt 标记，预览展示文档本身
const generatedAt = typeof meta.generatedAt === "string" ? meta.generatedAt : "";
const project = m.sourceProjectId > 0 ? projectById.get(m.sourceProjectId) : undefined;
if (!generatedAt || !project) continue;
const doc = project.docJson ? safeDoc(project.docJson) : null;
if (!doc || !docHasContent(doc)) continue;
const group = groupById.get(project.groupId);
if (!group) continue;
// 文档里引用的图片/视频/音频素材一并带上，预览里能直接显示/播放
const refIds = new Set<number>();
for (const page of doc.pages) for (const b of page.blocks) {
if (b.materialId != null) refIds.add(b.materialId);
}
const refRows = await resolveMaterials(ctx, allMats.filter((x) => refIds.has(x.id)));
const docMaterials = await Promise.all(refRows.map((r) => materialOut(ctx, r, 0)));
items.push({
key: `doc:${project.id}:${generatedAt}`, kind: "document",
title: project.title, format: project.format, mime: "",
materialId: m.id, projectId: project.id,
groupId: group.id, groupTitle: group.title, groupKind: defaultGroupKind(group.title),
location: `${locationText(group.title)}，并登记为该项目素材，之后新建文档可直接采用它`,
generatedAt, url: "", textContent: m.textContent.slice(0, 20000), note: "",
doc, docMaterials,
});
} else if (meta.generated || meta.cloudResult) {
const generatedAt = typeof meta.generatedAt === "string"
? meta.generatedAt : m.createdAt.toISOString();
const owner = m.projectId > 0 ? projectById.get(m.projectId) : undefined;
const groupId = m.groupId > 0 ? m.groupId : owner?.groupId ?? 0;
const group = groupById.get(groupId);
if (!group) continue;
items.push({
key: `mat:${m.id}:${generatedAt}`, kind: "material",
title: m.name, format: "", mime: m.mime,
materialId: m.id, projectId: m.projectId > 0 ? m.projectId : null,
groupId: group.id, groupTitle: group.title, groupKind: defaultGroupKind(group.title),
location: locationText(group.title),
generatedAt,
url: m.blobKey ? await ctx.blobs.getUrl(m.blobKey).catch(() => "") : "",
textContent: m.textContent.slice(0, 20000),
note: typeof meta.note === "string" ? meta.note : "",
doc: null, docMaterials: [],
});
}
}
items.sort((a, b) => b.generatedAt.localeCompare(a.generatedAt));
return { items: items.slice(0, 30) };
},
}),
} satisfies ActionsModule;
