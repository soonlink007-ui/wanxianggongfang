// 导出器：Word 用开源 docx 库；PPT/Excel 按 OOXML 规范用 JSZip 打包
// （参照 OOXML 开放规范实现）；
// PDF/图片用 html-to-image（MIT，支持现代 CSS 颜色）+ jsPDF 渲染预览页，保留中文排版。
// 旧的 html2canvas 解析不了 Tailwind v4 的 oklch 颜色会导出失败，已替换。
import { ZipWriter } from "./zip";
import { AlignmentType, Document, HeadingLevel, ImageRun, Packer, Paragraph, Table, TableCell, TableRow, TextRun, WidthType } from "docx";
import { escXml, fetchBytes, type Block, type Doc, type Material } from "./types";

type MatMap = Map<number, Material>;
const matOf = (b: Block, mats: MatMap) => (b.materialId!= null? mats.get(b.materialId): undefined);
const extOf = (m: Material) => {
// 以真实类型为准：生成图实际是 webp 时文件名可能写成 .jpg，按名字导出会打不开
const byMime: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp", "video/mp4": "mp4", "video/quicktime": "mov", "audio/mpeg": "mp3", "audio/wav": "wav", "audio/x-m4a": "m4a", "audio/mp4": "m4a" };
const hit = byMime[m.mime]; if (hit) return hit;
const e = m.name.split(".").pop()?.toLowerCase()?? "";
if (["jpg", "jpeg", "png", "gif", "webp", "mp4", "mov", "mp3", "wav", "m4a"].includes(e)) return e === "jpeg"? "jpg": e;
if (m.mime.startsWith("image/")) return "jpg";
if (m.mime.startsWith("video/")) return "mp4";
if (m.mime.startsWith("audio/")) return "mp3";
return "bin";
};

// ---------- 文本类 ----------
export function toMarkdown(doc: Doc, mats: MatMap): string {
const out: string[] = [`# ${doc.title}`];
if (doc.subtitle) out.push(`> ${doc.subtitle}`);
for (const page of doc.pages) {
if (page.heading) out.push(`## ${page.heading}`);
for (const b of page.blocks) {
if (b.type === "heading") out.push(`### ${b.text}`);
else if (b.type === "paragraph" || b.type === "callout") out.push(b.text);
else if (b.type === "quote") out.push(`> ${b.text}`);
else if (b.type === "bullets") out.push(b.items.map((i) => `- ${i}`).join("\n"));
else if (b.type === "table" && b.rows.length) {
const [head,...rest] = b.rows;
out.push([`| ${(head?? []).join(" | ")} |`, `| ${(head?? []).map(() => "---").join(" | ")} |`,
...rest.map((r) => `| ${r.join(" | ")} |`)].join("\n"));
} else if (b.type === "image" || b.type === "video" || b.type === "audio") {
const m = matOf(b, mats);
out.push(`![${b.caption || m?.name || b.type}](${m?.name?? ""})${b.caption? `\n*${b.caption}*`: ""}`);
} else if (b.type === "divider") out.push("---");
}
}
return out.join("\n\n") + "\n";
}
export function toText(doc: Doc): string {
const out: string[] = [doc.title];
if (doc.subtitle) out.push(doc.subtitle);
for (const page of doc.pages) {
if (page.heading) out.push(`\n`);
for (const b of page.blocks) {
if (b.text) out.push(b.text);
if (b.type === "bullets") out.push(b.items.map((i) => `· ${i}`).join("\n"));
if (b.type === "table") out.push(b.rows.map((r) => r.join("\t")).join("\n"));
if (b.caption) out.push(`（${b.caption}）`);
}
}
return out.join("\n\n") + "\n";
}
export function toCsv(doc: Doc): string {
const table = doc.pages.flatMap((p) => p.blocks).find((b) => b.type === "table");
const rows = table?.rows?? doc.pages.map((p) => [p.heading,...p.blocks.map((b) => b.text || b.items.join("；"))]);
const cell = (s: string) => /[",\n]/.test(s)? `"${s.replace(/"/g, '""')}"`: s;
return "﻿" + rows.map((r) => r.map(cell).join(",")).join("\r\n");
}
export function toOpml(doc: Doc): string {
const outline = (text: string, children: string) =>
`<outline text="${escXml(text)}">${children}</outline>`;
const pages = doc.pages.map((p) => {
const items = p.blocks.flatMap((b) => b.type === "bullets"? b.items: b.text? [b.text]: []);
return outline(p.heading || "分支", items.map((i) => outline(i, "")).join(""));
}).join("");
return `<?xml version="1.0" encoding="UTF-8"?>\n<opml version="2.0"><head><title>${escXml(doc.title)}</title></head><body>${outline(doc.title, pages)}</body></opml>`;
}

// ---------- Word ----------
export async function toDocx(doc: Doc, mats: MatMap): Promise<Blob> {
const children: (Paragraph | Table)[] = [];
const fontName = doc.font === "songti"? "SimSun": doc.font === "kaiti"? "KaiTi": "Microsoft YaHei";
children.push(new Paragraph({ heading: HeadingLevel.TITLE, alignment: AlignmentType.CENTER,
children: [new TextRun({ text: doc.title, font: fontName})]}));
if (doc.subtitle) children.push(new Paragraph({ alignment: AlignmentType.CENTER,
children: [new TextRun({ text: doc.subtitle, font: fontName, color: "666666"})]}));
for (const page of doc.pages) {
if (page.heading) children.push(new Paragraph({ heading: HeadingLevel.HEADING_1,
children: [new TextRun({ text: page.heading, font: fontName, color: doc.accent.replace("#", "")})]}));
for (const b of page.blocks) {
if (b.type === "heading") children.push(new Paragraph({ heading: HeadingLevel.HEADING_2,
children: [new TextRun({ text: b.text, font: fontName})]}));
else if (b.type === "paragraph" || b.type === "quote" || b.type === "callout")
children.push(new Paragraph({ children: [new TextRun({ text: b.text, font: fontName, italics: b.type === "quote"})],
alignment: b.align === "center"? AlignmentType.CENTER: b.align === "right"? AlignmentType.RIGHT: AlignmentType.LEFT}));
else if (b.type === "bullets") for (const i of b.items)
children.push(new Paragraph({ bullet: { level: 0}, children: [new TextRun({ text: i, font: fontName})]}));
else if (b.type === "table" && b.rows.length) {
children.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE},
rows: b.rows.map((r, ri) => new TableRow({ children: r.map((c) => new TableCell({
children: [new Paragraph({ children: [new TextRun({ text: c, font: fontName, bold: ri === 0})]})],
}))}))}));
} else if (b.type === "image") {
const m = matOf(b, mats);
if (m?.url) {
try {
const bytes = await fetchBytes(m.url);
const w = Math.round(520 * (b.widthPct / 100));
children.push(new Paragraph({ alignment: AlignmentType.CENTER, children: [
new ImageRun({ data: bytes, transformation: { width: w, height: Math.round(w * 0.62)},
type: extOf(m) === "png"? "png": extOf(m) === "gif"? "gif": "jpg"}),
]}));
} catch { children.push(new Paragraph({ children: [new TextRun({ text: "【图片：" + m.name + "】"})]}));}
}
if (b.caption) children.push(new Paragraph({ alignment: AlignmentType.CENTER,
children: [new TextRun({ text: b.caption, font: fontName, size: 18, color: "666666"})]}));
} else if (b.type === "video" || b.type === "audio") {
const m = matOf(b, mats);
children.push(new Paragraph({ children: [new TextRun({
text: "【" + (b.type === "video" ? "视频" : "音频") + "：" + (m?.name ?? "") + (b.caption ? "，" + b.caption : "") + "】（Word 内以说明呈现，原文件在素材区）",
font: fontName, color: "666666"})]}));
}
}
}
const d = new Document({ sections: [{ children}]});
return Packer.toBlob(d);
}

// ---------- PPT (OOXML) ----------
const EMU = 914400;
function txBox(id: number, name: string, x: number, y: number, w: number, h: number,
paras: { text: string; size: number; bold?: boolean; color?: string; bullet?: boolean; align?: string}[]) {
const p = paras.map((t) => `<a:p><a:pPr algn="${t.align?? "l"}">${t.bullet? `<a:buFont typeface="Arial"/><a:buChar char="•"/>`: "<a:buNone/>"}</a:pPr><a:r><a:rPr lang="zh-CN" sz="${Math.round(t.size * 100)}"${t.bold? ' b="1"': ""}><a:solidFill><a:srgbClr val="${(t.color?? "#222222").replace("#", "")}"/></a:solidFill><a:latin typeface="Microsoft YaHei"/><a:ea typeface="Microsoft YaHei"/></a:rPr><a:t>${escXml(t.text)}</a:t></a:r></a:p>`).join("");
return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${Math.round(x * EMU)}" y="${Math.round(y * EMU)}"/><a:ext cx="${Math.round(w * EMU)}" cy="${Math.round(h * EMU)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr wrap="square"><a:normAutofit/></a:bodyPr><a:lstStyle/>${p}</p:txBody></p:sp>`;
}
function rectShape(id: number, x: number, y: number, w: number, h: number, fill: string) {
return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="bar"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${Math.round(x * EMU)}" y="${Math.round(y * EMU)}"/><a:ext cx="${Math.round(w * EMU)}" cy="${Math.round(h * EMU)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="${fill.replace("#", "")}"/></a:solidFill><a:ln><a:noFill/></a:ln></p:spPr></p:sp>`;
}
async function posterPng(label: string): Promise<Uint8Array> {
const c = document.createElement("canvas"); c.width = 640; c.height = 360;
const g = c.getContext("2d")!;
g.fillStyle = "#1e3a5f"; g.fillRect(0, 0, 640, 360);
g.fillStyle = "#ffffff"; g.beginPath();
g.moveTo(290, 140); g.lineTo(290, 220); g.lineTo(365, 180); g.closePath(); g.fill();
g.font = "24px sans-serif"; g.textAlign = "center"; g.fillText(label.slice(0, 24), 320, 300);
const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), "image/png"));
return new Uint8Array(await blob.arrayBuffer());
}

export async function toPptx(doc: Doc, mats: MatMap): Promise<Blob> {
const zip = new ZipWriter();
const media: { path: string; bytes: Uint8Array; ext: string}[] = [];
let mediaSeq = 0;
const addMedia = async (m: Material) => {
const ext = extOf(m);
const path = `ppt/media/media${++mediaSeq}.${ext}`;
media.push({ path, bytes: await fetchBytes(m.url), ext});
return path;
};
const slidesXml: string[] = [];
const slidesRels: string[] = [];

for (let si = 0; si < doc.pages.length; si++) {
const page = doc.pages[si]!;
const shapes: string[] = [rectShape(2, 0, 0, 13.33, 0.14, doc.accent)];
const rels: string[] = [
`<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>`,
];
let relSeq = 1, shapeId = 3;
const isCover = si === 0;
let y = isCover? 2.2: 0.55;
const title = isCover? doc.title: page.heading || doc.title;
shapes.push(txBox(shapeId++, "title", 0.7, y, 11.9, isCover? 1.6: 0.9,
[{ text: title, size: isCover? 40: 30, bold: true, color: doc.accent, align: isCover? "ctr": "l"}]));
y += isCover? 1.7: 1.05;
if (isCover && doc.subtitle) {
shapes.push(txBox(shapeId++, "subtitle", 0.7, y, 11.9, 0.7,
[{ text: doc.subtitle, size: 20, color: "#666666", align: "ctr"}]));
y += 0.9;
}
for (const b of page.blocks) {
if (y > 6.9) break;
if (b.type === "heading") {
shapes.push(txBox(shapeId++, "h", 0.7, y, 11.9, 0.55, [{ text: b.text, size: 22, bold: true, color: doc.accent}]));
y += 0.65;
} else if (b.type === "paragraph" || b.type === "quote" || b.type === "callout") {
const h = Math.min(2.2, 0.45 + Math.ceil(b.text.length / 42) * 0.34);
shapes.push(txBox(shapeId++, "p", 0.7, y, 11.9, h, [{ text: b.text, size: 18}]));
y += h + 0.15;
} else if (b.type === "bullets") {
const h = Math.min(4.6, b.items.length * 0.52 + 0.2);
shapes.push(txBox(shapeId++, "bullets", 0.9, y, 11.5, h,
b.items.map((i) => ({ text: i, size: 19, bullet: true}))));
y += h + 0.15;
} else if (b.type === "table" && b.rows.length) {
const cols = Math.max(...b.rows.map((r) => r.length));
const colW = Math.round((11.9 * EMU) / cols);
const rowH = 0.42;
const rows = b.rows.map((r, ri) => `<a:tr h="${Math.round(rowH * EMU)}">${r.map((c) =>
`<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN" sz="1400"${ri === 0? ' b="1"': ""}><a:solidFill><a:srgbClr val="${ri === 0? "FFFFFF": "222222"}"/></a:solidFill><a:ea typeface="Microsoft YaHei"/></a:rPr><a:t>${escXml(c)}</a:t></a:r></a:p></a:txBody><a:tcPr>${ri === 0? `<a:solidFill><a:srgbClr val="${doc.accent.replace("#", "")}"/></a:solidFill>`: ""}</a:tcPr></a:tc>`).join("")}</a:tr>`).join("");
shapes.push(`<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${shapeId++}" name="table"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="${Math.round(0.7 * EMU)}" y="${Math.round(y * EMU)}"/><a:ext cx="${Math.round(11.9 * EMU)}" cy="${Math.round(rowH * b.rows.length * EMU)}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1"><a:tableStyleId>{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}</a:tableStyleId></a:tblPr><a:tblGrid>${Array.from({ length: cols}, () => `<a:gridCol w="${colW}"/>`).join("")}</a:tblGrid>${rows}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`);
y += rowH * b.rows.length + 0.25;
} else if (b.type === "image" || b.type === "video" || b.type === "audio") {
const m = matOf(b, mats);
if (!m?.url) continue;
try {
const w = Math.min(7.5, 11.9 * (b.widthPct / 100));
const h = Math.min(4.4, w * 0.56);
const x = (13.33 - w) / 2;
if (b.type === "image") {
const path = await addMedia(m);
const rid = `rId${++relSeq}`;
rels.push(`<Relationship Id="${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${path.split("/").pop()}"/>`);
shapes.push(`<p:pic><p:nvPicPr><p:cNvPr id="${shapeId++}" name="${escXml(m.name)}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="${Math.round(x * EMU)}" y="${Math.round(y * EMU)}"/><a:ext cx="${Math.round(w * EMU)}" cy="${Math.round(h * EMU)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`);
} else {
const mediaPath = await addMedia(m);
const posterPath = `ppt/media/poster${++mediaSeq}.png`;
media.push({ path: posterPath, bytes: await posterPng(m.name), ext: "png"});
const posterRid = `rId${++relSeq}`, mediaRid = `rId${++relSeq}`, linkRid = `rId${++relSeq}`;
rels.push(`<Relationship Id="${posterRid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${posterPath.split("/").pop()}"/>`);
rels.push(`<Relationship Id="${mediaRid}" Type="http://schemas.microsoft.com/office/2007/relationships/media" Target="../media/${mediaPath.split("/").pop()}"/>`);
rels.push(`<Relationship Id="${linkRid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${b.type}" Target="../media/${mediaPath.split("/").pop()}"/>`);
const fileTag = b.type === "video"? `<a:videoFile r:link="${linkRid}"/>`: `<a:audioFile r:link="${linkRid}"/>`;
shapes.push(`<p:pic><p:nvPicPr><p:cNvPr id="${shapeId++}" name="${escXml(m.name)}"><a:hlinkClick r:id="" action="ppaction://media"/></p:cNvPr><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr>${fileTag}<p:extLst><p:ext uri="{DAA4B4D4-6D71-4841-9C94-3DE7FCFB9230}"><p14:media xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main" r:embed="${mediaRid}"/></p:ext></p:extLst></p:nvPr></p:nvPicPr><p:blipFill><a:blip r:embed="${posterRid}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="${Math.round(x * EMU)}" y="${Math.round(y * EMU)}"/><a:ext cx="${Math.round(w * EMU)}" cy="${Math.round(h * EMU)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`);
}
y += h + 0.1;
if (b.caption) {
shapes.push(txBox(shapeId++, "caption", 0.7, y, 11.9, 0.4, [{ text: b.caption, size: 13, color: "#666666", align: "ctr"}]));
y += 0.5;
}
} catch { /* 素材读取失败则跳过该块 */}
}
}
slidesXml.push(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:effectLst/></p:bgPr></p:bg><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>${shapes.join("")}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`);
slidesRels.push(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join("")}</Relationships>`);
}

const exts = new Set(media.map((m) => m.ext));
const ct = (ext: string, type: string) => `<Default Extension="${ext}" ContentType="${type}"/>`;
zip.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${[...exts].map((e) => ct(e, e === "png"? "image/png": e === "gif"? "image/gif": e === "webp"? "image/webp": e === "mp4"? "video/mp4": e === "mov"? "video/quicktime": e === "mp3"? "audio/mpeg": e === "wav"? "audio/wav": e === "m4a"? "audio/mp4": "image/jpeg")).join("")}<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/><Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/><Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>${slidesXml.map((_, i) => `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join("")}</Types>`);
zip.file("_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>`);
zip.file("ppt/presentation.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${slidesXml.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 2}"/>`).join("")}</p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`);
zip.file("ppt/_rels/presentation.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>${slidesXml.map((_, i) => `<Relationship Id="rId${i + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i + 1}.xml"/>`).join("")}<Relationship Id="rId${slidesXml.length + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/></Relationships>`);
zip.file("ppt/slideMasters/slideMaster1.xml", MASTER_XML);
zip.file("ppt/slideMasters/_rels/slideMaster1.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/></Relationships>`);
zip.file("ppt/slideLayouts/slideLayout1.xml", LAYOUT_XML);
zip.file("ppt/slideLayouts/_rels/slideLayout1.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>`);
zip.file("ppt/theme/theme1.xml", THEME_XML);
slidesXml.forEach((x, i) => { zip.file(`ppt/slides/slide${i + 1}.xml`, x); zip.file(`ppt/slides/_rels/slide${i + 1}.xml.rels`, slidesRels[i]!);});
for (const m of media) zip.file(m.path, m.bytes);
return zip.generateAsync({ type: "blob", mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation"});
}
const MASTER_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:effectLst/></p:bgPr></p:bg><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle><a:lvl1pPr><a:defRPr sz="3200"><a:latin typeface="Microsoft YaHei"/><a:ea typeface="Microsoft YaHei"/></a:defRPr></a:lvl1pPr></p:titleStyle><p:bodyStyle><a:lvl1pPr><a:defRPr sz="1800"><a:latin typeface="Microsoft YaHei"/><a:ea typeface="Microsoft YaHei"/></a:defRPr></a:lvl1pPr></p:bodyStyle><p:otherStyle><a:lvl1pPr><a:defRPr sz="1800"><a:latin typeface="Microsoft YaHei"/><a:ea typeface="Microsoft YaHei"/></a:defRPr></a:lvl1pPr></p:otherStyle></p:txStyles></p:sldMaster>`;
const LAYOUT_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank" preserve="1"><p:cSld name="Blank"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;
const THEME_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Office Theme"><a:themeElements><a:clrScheme name="Office"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="1F497D"/></a:dk2><a:lt2><a:srgbClr val="EEECE1"/></a:lt2><a:accent1><a:srgbClr val="1E3A5F"/></a:accent1><a:accent2><a:srgbClr val="C73E2E"/></a:accent2><a:accent3><a:srgbClr val="2E7D6B"/></a:accent3><a:accent4><a:srgbClr val="8064A2"/></a:accent4><a:accent5><a:srgbClr val="4BACC6"/></a:accent5><a:accent6><a:srgbClr val="F79646"/></a:accent6><a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink></a:clrScheme><a:fontScheme name="Office"><a:majorFont><a:latin typeface="Microsoft YaHei"/><a:ea typeface="Microsoft YaHei"/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Microsoft YaHei"/><a:ea typeface="Microsoft YaHei"/><a:cs typeface=""/></a:minorFont></a:fontScheme><a:fmtScheme name="Office"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;

// ---------- Excel (OOXML) ----------
export async function toXlsx(doc: Doc, mats: MatMap): Promise<Blob> {
const zip = new ZipWriter();
const sheets: { name: string; xml: string; rels: string; drawing?: string}[] = [];
const media: { path: string; bytes: Uint8Array; ext: string}[] = [];
let mediaSeq = 0;
const colName = (i: number) => { let s = ""; i++; while (i > 0) { const r = (i - 1) % 26; s = String.fromCharCode(65 + r) + s; i = Math.floor((i - 1) / 26);} return s;};
const isNum = (s: string) => /^-?\d+(\.\d+)?$/.test(s.trim());

for (let si = 0; si < doc.pages.length; si++) {
const page = doc.pages[si]!;
const rows: string[][] = [];
if (page.heading &&!page.blocks.some((b) => b.type === "table")) rows.push([page.heading]);
const images: Material[] = [];
for (const b of page.blocks) {
if (b.type === "table") rows.push(...b.rows);
else if (b.type === "bullets") b.items.forEach((i) => rows.push([i]));
else if (b.type === "image") { const m = matOf(b, mats); if (m?.url) images.push(m); if (b.caption) rows.push([b.caption]);}
else if (b.text) rows.push([b.text]);
else if (b.type === "video" || b.type === "audio") { const m = matOf(b, mats); rows.push(["【" + (b.type === "video" ? "视频" : "音频") + "：" + (m?.name ?? "") + "】"]);}
}
if (!rows.length) rows.push([doc.title]);
const maxCols = Math.max(...rows.map((r) => r.length), 1);
const widths = Array.from({ length: maxCols}, (_, ci) =>
Math.min(42, Math.max(12,...rows.map((r) => (r[ci]?? "").length * 1.9))));
const sheetRows = rows.map((r, ri) => `<row r="${ri + 1}">${r.map((c, ci) => {
const ref = `${colName(ci)}${ri + 1}`;
const style = ri === 0 && rows.length > 1? ' s="1"': "";
return isNum(c) && ri > 0
? `<c r="${ref}"${style}><v>${c.trim()}</v></c>`
: `<c r="${ref}" t="inlineStr"${style}><is><t xml:space="preserve">${escXml(c)}</t></is></c>`;
}).join("")}</row>`).join("");
let drawing = "", rels = "";
if (images.length) {
const anchors: string[] = [];
const dRels: string[] = [];
for (let ii = 0; ii < images.length; ii++) {
const m = images[ii]!;
try {
const ext = extOf(m);
const path = `xl/media/image${++mediaSeq}.${ext}`;
media.push({ path, bytes: await fetchBytes(m.url), ext});
dRels.push(`<Relationship Id="rId${ii + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${path.split("/").pop()}"/>`);
const row = rows.length + 1 + ii * 16;
anchors.push(`<xdr:oneCellAnchor><xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${row}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:ext cx="${Math.round(5.2 * EMU)}" cy="${Math.round(3.2 * EMU)}"/><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${ii + 2}" name="${escXml(m.name)}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId${ii + 1}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${Math.round(5.2 * EMU)}" cy="${Math.round(3.2 * EMU)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor>`);
} catch { /* skip */}
}
if (anchors.length) {
drawing = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${anchors.join("")}</xdr:wsDr>`;
zip.file(`xl/drawings/_rels/drawing${si + 1}.xml.rels`,
`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${dRels.join("")}</Relationships>`);
rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing${si + 1}.xml"/></Relationships>`;
}
}
const name = (page.heading || `表${si + 1}`).replace(/[\\/?*[\]:]/g, " ").slice(0, 28) || `表${si + 1}`;
sheets.push({
name, rels, drawing,
xml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w.toFixed(1)}" customWidth="1"/>`).join("")}</cols><sheetData>${sheetRows}</sheetData>${drawing? '<drawing r:id="rId1"/>': ""}</worksheet>`,
});
}
const exts = new Set(media.map((m) => m.ext));
zip.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${[...exts].map((e) => `<Default Extension="${e}" ContentType="${e === "png"? "image/png": e === "gif"? "image/gif": "image/jpeg"}"/>`).join("")}<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((s, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>${s.drawing? `<Override PartName="/xl/drawings/drawing${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`: ""}`).join("")}</Types>`);
zip.file("_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
zip.file("xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${escXml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`);
zip.file("xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`);
zip.file("xl/styles.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Microsoft YaHei"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Microsoft YaHei"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF${doc.accent.replace("#", "")}"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs></styleSheet>`);
sheets.forEach((s, i) => {
zip.file(`xl/worksheets/sheet${i + 1}.xml`, s.xml);
if (s.rels) zip.file(`xl/worksheets/_rels/sheet${i + 1}.xml.rels`, s.rels);
if (s.drawing) zip.file(`xl/drawings/drawing${i + 1}.xml`, s.drawing);
});
for (const m of media) zip.file(m.path, m.bytes);
return zip.generateAsync({ type: "blob", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"});
}

// ---------- PDF / 图片（渲染预览页） ----------
export async function pagesToPdf(pageEls: HTMLElement[], landscape: boolean): Promise<Blob> {
const { toCanvas } = await import("html-to-image");
const { jsPDF} = await import("jspdf");
const pdf = new jsPDF({ orientation: landscape? "landscape": "portrait", unit: "mm", format: "a4"});
const pw = landscape? 297: 210, ph = landscape? 210: 297;
for (let i = 0; i < pageEls.length; i++) {
const canvas = await toCanvas(pageEls[i]!, { pixelRatio: 2, backgroundColor: "#ffffff", cacheBust: true });
const img = canvas.toDataURL("image/jpeg", 0.92);
const ratio = canvas.height / canvas.width;
let w = pw, h = pw * ratio;
if (h > ph) { h = ph; w = ph / ratio;}
if (i > 0) pdf.addPage();
pdf.addImage(img, "JPEG", (pw - w) / 2, 0, w, h);
}
return pdf.output("blob");
}
export async function pagesToPng(pageEls: HTMLElement[]): Promise<Blob> {
const { toCanvas } = await import("html-to-image");
const canvases: HTMLCanvasElement[] = [];
for (const el of pageEls) {
canvases.push(await toCanvas(el, { pixelRatio: 2, backgroundColor: "#ffffff", cacheBust: true }));
}
const w = Math.max(...canvases.map((c) => c.width));
const h = canvases.reduce((s, c) => s + c.height, 0);
const out = document.createElement("canvas"); out.width = w; out.height = h;
const g = out.getContext("2d")!; g.fillStyle = "#ffffff"; g.fillRect(0, 0, w, h);
let y = 0;
for (const c of canvases) { g.drawImage(c, 0, y); y += c.height;}
return new Promise((r) => out.toBlob((b) => r(b!), "image/png"));
}
