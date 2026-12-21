export type Format =
  | "pdf" | "pptx" | "docx" | "xlsx" | "markdown" | "text" | "csv"
  | "image" | "mindmap" | "video" | "audio";

export interface Block {
  type: "heading" | "paragraph" | "bullets" | "table" | "image" | "video" | "audio" | "quote" | "callout" | "divider";
  text: string;
  items: string[];
  rows: string[][];
  materialId: number | null;
  caption: string;
  align: "left" | "center" | "right";
  widthPct: number;
}
export interface Page { heading: string; blocks: Block[] }
export interface Doc {
  title: string; subtitle: string; accent: string;
  font: "songti" | "heiti" | "kaiti"; pages: Page[];
}
export interface Material {
  id: number; kind: string; name: string; mime: string; size: number;
  textContent: string; meta: Record<string, unknown>; version: number;
  url: string; createdAt: string; updatedAt: string;
  // 修改提示词框：用户和 Muse 都可见、可编辑的同一条提示词
  prompt: string; promptBy: string; promptUpdatedAt: string;
}
export interface Msg {
  id: number; role: string; text: string;
  region: Record<string, unknown> | null; createdAt: string;
}
export interface Region { pageIndex: number; x: number; y: number; w: number; h: number }

export const FORMAT_INFO: { id: Format; label: string; ext: string; desc: string; media: string }[] = [
  { id: "pdf", label: "PDF", ext: "pdf", desc: "正式文稿、报告、宣传册", media: "图片可嵌入；视频/音频以封面+说明呈现" },
  { id: "pptx", label: "PPT", ext: "pptx", desc: "演示汇报、课件", media: "图片、视频、音频都能嵌入播放" },
  { id: "docx", label: "Word", ext: "docx", desc: "通知、方案、合同草稿", media: "图片可嵌入；视频/音频以封面+说明呈现" },
  { id: "xlsx", label: "Excel", ext: "xlsx", desc: "数据表、统计、清单", media: "图片可嵌入表格" },
  { id: "markdown", label: "Markdown", ext: "md", desc: "笔记、公众号草稿、说明文档", media: "可引用图片" },
  { id: "text", label: "纯文本", ext: "txt", desc: "通知文案、稿件", media: "纯文字" },
  { id: "csv", label: "CSV", ext: "csv", desc: "数据交换、导入系统", media: "纯数据表" },
  { id: "image", label: "图片", ext: "png", desc: "海报、配图、长图", media: "版面导出为 PNG 图片" },
  { id: "mindmap", label: "思维导图", ext: "opml", desc: "大纲、头脑风暴、结构梳理", media: "导出大纲/图片" },
  { id: "video", label: "视频", ext: "mp4", desc: "分镜脚本+剪辑，云端成片", media: "空间内播放；点选剪辑或让 Muse 云端剪" },
  { id: "audio", label: "音频", ext: "wav", desc: "语音、音效、音乐，编辑或新生成", media: "波形编辑；可从零生成新声音" },
];
export const formatLabel = (f: string) => FORMAT_INFO.find((x) => x.id === f)?.label ?? f;

export const emptyBlock = (type: Block["type"]): Block => ({
  type, text: type === "paragraph" ? "新段落，点这里修改文字。" : type === "heading" ? "新标题" : "",
  items: type === "bullets" ? ["第一条"] : [],
  rows: type === "table" ? [["列一", "列二"], ["", ""]] : [],
  materialId: null, caption: "", align: "left", widthPct: 100,
});
export const mediaKind = (m: { mime: string; name: string }): "image" | "video" | "audio" | "text" | "doc" | "other" => {
  if (m.mime.startsWith("image/")) return "image";
  if (m.mime.startsWith("video/")) return "video";
  if (m.mime.startsWith("audio/")) return "audio";
  if (m.mime.startsWith("text/") || /\.(md|txt|csv|json|log)$/i.test(m.name)) return "text";
  if (/\.(pdf|docx?|pptx?|xlsx?|odt|rtf)$/i.test(m.name)) return "doc";
  return "other";
};
export const fmtSize = (n: number) =>
  n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
export const fmtTime = (s: number) => {
  if (!isFinite(s) || s < 0) s = 0;
  const m = Math.floor(s / 60), sec = Math.floor(s % 60);
  return `${m}:${String(sec).padStart(2, "0")}`;
};

export async function fileToBase64(file: Blob): Promise<string> {
  const { bytesToBase64 } = await import("@hatch/space-sdk/client");
  return bytesToBase64(new Uint8Array(await file.arrayBuffer()));
}
export function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
export async function fetchBytes(url: string): Promise<Uint8Array> {
  const r = await fetch(url);
  if (!r.ok) throw new Error("读取文件失败");
  return new Uint8Array(await r.arrayBuffer());
}
export const escXml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
