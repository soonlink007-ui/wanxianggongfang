import { Suspense, lazy, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim, setFailureNoticeText } from "@hatch/space-sdk/client";
import {
ArrowDown, ArrowLeft, ArrowUp, BookOpenCheck, Clapperboard, Download, File, FileAudio,
FileImage, FileSpreadsheet, FileText, FileVideo, FolderUp, Frame, GitBranch, Heading2,
ImagePlus, LayoutTemplate, List, MessageSquare, Mic, Music, Palette, Pencil, Plus,
Send, Sparkles, Table2, Trash2, Type, Upload, Wand2,
} from "lucide-react";
import { api } from "./api";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import {
FORMAT_INFO, downloadBlob, emptyBlock, fileToBase64, fmtSize, formatLabel, mediaKind,
type Block, type Doc, type Format, type Material, type Region,
} from "./types";
const FIELDS = actionFields<typeof Actions>();
const ImageEditor = lazy(() => import("./editors").then((m) => ({ default: m.ImageEditor })));
const VideoEditor = lazy(() => import("./editors").then((m) => ({ default: m.VideoEditor })));
const AudioEditor = lazy(() => import("./editors").then((m) => ({ default: m.AudioEditor })));

setFailureNoticeText(() => "操作失败，请检查网络后重试。");

/** 应用版本号：升级时改这里，界面各处显示的版本会一起更新。 */
export const APP_VERSION = "1.0";

function VersionBadge() {
  return (
    <span aria-label={`应用版本 ${APP_VERSION}`}
      className="inline-flex shrink-0 items-center rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs font-medium text-[var(--dim)]">
      版本 {APP_VERSION}
    </span>
  );
}

const FORMAT_ICON: Record<string, typeof FileText> = {
  pdf: FileText, pptx: LayoutTemplate, docx: FileText, xlsx: FileSpreadsheet,
  markdown: FileText, text: Type, csv: Table2, image: FileImage, mindmap: GitBranch,
  video: Clapperboard, audio: Music,
};
const ACCENTS = ["#1e3a5f", "#c73e2e", "#2e7d6b", "#7c4a21", "#4a3a7c", "#111827", "#b7791f"];
const FONT_STACK: Record<Doc["font"], string> = {
  songti: '"Songti SC","STSong","SimSun",serif',
  heiti: '"PingFang SC","Microsoft YaHei",sans-serif',
  kaiti: '"Kaiti SC","KaiTi","STKaiti",serif',
};

export function App() {
  const [projectId, setProjectId] = useState<number | null>(null);
  const [groupId, setGroupId] = useState<number | null>(null);
  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      {projectId != null
        ? <Workspace projectId={projectId} onBack={() => setProjectId(null)} />
        : groupId != null
          ? <GroupView groupId={groupId} onBack={() => setGroupId(null)} onOpenDoc={setProjectId} />
          : <Home onOpenDoc={(id, gid) => { setGroupId(gid); setProjectId(id); }} onOpenGroup={setGroupId} />}
    </div>
  );
}

function Home({ onOpenDoc, onOpenGroup }: {
  onOpenDoc: (id: number, groupId: number) => void; onOpenGroup: (id: number) => void;
}) {
  const qc = useQueryClient();
  const groups = useQuery({
    queryKey: ["groups"],
    queryFn: () => api.listGroups({}),
    refetchInterval: 4000, // 首页也自动刷新：Muse 云端新建/改动项目，这里几秒内自动出现
  });
  const [groupName, setGroupName] = useState("");
  const [groupNameError, setGroupNameError] = useState("");
  const createDoc = useMutation({
    mutationFn: (format: Format) => api.createProject({ format, title: "", groupId: 0 }),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ["groups"] }); onOpenDoc(r.id, r.groupId); },
  });
  const createGroup = useMutation({
    mutationFn: (title: string) => api.createGroup({ title }),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ["groups"] }); onOpenGroup(r.id); },
  });
  const removeGroup = useMutation({
    mutationFn: (id: number) => api.deleteGroup({ id }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["groups"] }),
  });
  return (
    <main className="mx-auto w-full max-w-3xl px-4 pb-16">
      <section className="pt-8">
        <div className="mb-3 flex justify-end"><VersionBadge /></div>
        <h1 className="text-2xl font-semibold leading-snug">建一个项目，<br />把素材、范例和文档放一起做。</h1>
        <p className="mt-3 text-sm leading-relaxed text-[var(--dim)]">
          比如昨天开会领导交代了要求：把你总结的文字、前天拍的照片放进项目的素材库，
          想照着做的样子放进范例库，再选格式新建 PPT，跟 Muse 说按领导要求把照片放进去。
          一个项目里可以有多份不同格式的文档，素材共享；也可以直接选格式快速开始。
        </p>
        <form className="mt-4 flex gap-2" onSubmit={(e) => {
          e.preventDefault();
          if (!groupName.trim()) { setGroupNameError("先给项目起个名字，比如「领导汇报 PPT」。"); return; }
          setGroupNameError(""); createGroup.mutate(groupName.trim());
        }}>
          <input {...FIELDS.createGroup.title} aria-label="新项目名字" value={groupName} onChange={(e) => setGroupName(e.target.value)}
            placeholder="新项目名字，如：领导汇报 / 产品发布"
            className="min-h-12 flex-1 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 text-sm" />
          <button type="submit" disabled={createGroup.isPending}
            className="min-h-12 shrink-0 rounded-2xl bg-[#c73e2e] px-5 text-sm font-medium text-white">新建项目</button>
        </form>
        {groupNameError && <p role="alert" className="mt-1 text-xs text-[#c73e2e]">{groupNameError}</p>}
      </section>

      <section aria-label="我的项目" className="mt-8">
        <h2 className="text-base font-semibold">我的项目</h2>
        {groups.isPending && <p className="mt-3 text-sm text-[var(--dim)]">加载中…</p>}
        {groups.data?.groups.length === 0 && <p className="mt-3 text-sm text-[var(--dim)]">还没有项目。新建一个，或在下面选格式直接开始。</p>}
        <ul className="mt-3 space-y-2">
          {groups.data?.groups.map((g) => (
            <li key={g.id} className="flex items-center gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3.5">
              <button type="button" onClick={() => onOpenGroup(g.id)} className="min-w-0 flex-1 text-left">
                <span className="block truncate text-[15px] font-semibold">{g.title}</span>
                <span className="mt-0.5 block text-xs text-[var(--dim)]">
                  {g.docCount} 份文档{g.formats.length ? `（${g.formats.map(formatLabel).join("、")}）` : ""} · {g.materialCount} 个素材/范例
                </span>
              </button>
              <button type="button" aria-label={`删除项目 ${g.title}`}
                onClick={() => { if (window.confirm(`删除整个项目「${g.title}」？文档和素材都会删。`)) removeGroup.mutate(g.id); }}
                className="flex h-10 w-10 items-center justify-center rounded-full text-[var(--dim)]"><Trash2 size={18} /></button>
            </li>
          ))}
        </ul>
      </section>

      <section aria-label="快速新建文档" className="mt-10">
        <h2 className="text-base font-semibold">快速开始：先选格式</h2>
        <p className="mt-1 text-sm text-[var(--dim)]">选格式会新建一个项目并打开这份文档，之后还能往项目里加素材和别的文档。所有文档都能导出为对应格式的真实文件拿去用。</p>
        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
          {FORMAT_INFO.map((f) => {
            const Icon = FORMAT_ICON[f.id] ?? File;
            return (
              <button key={f.id} type="button" disabled={createDoc.isPending}
                onClick={() => createDoc.mutate(f.id)}
                className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 text-left active:scale-[0.98]">
                <Icon size={26} className="text-[var(--accent)]" />
                <div className="mt-2 text-base font-semibold">{f.label}</div>
                <div className="mt-0.5 text-xs text-[var(--dim)]">{f.desc}</div>
                <div className="mt-1.5 text-[11px] leading-snug text-[var(--dim)]">{f.media} · 导出 .{f.ext}</div>
              </button>
            );
          })}
        </div>
      </section>
      <section className="mt-10 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 text-xs leading-relaxed text-[var(--dim)]">
        <h2 className="text-sm font-semibold text-[var(--text)]">开源组件说明</h2>
        <p className="mt-1">
          图片裁剪 Cropper.js（MIT）、标注画布 Konva（MIT）、视频播放 Video.js（Apache-2.0）、
          音频波形 WaveSurfer.js（BSD-3）、Word 生成 docx（MIT）、PDF 渲染 jsPDF + html2canvas（MIT）、
          PPT/Excel 按 OOXML 开放规范生成。详细清单见项目内 OPEN-SOURCE.md。
        </p>
      </section>
    </main>
  );
}

// ---------------- 工作台 ----------------
type Tab = "doc" | "materials" | "chat";
function Workspace({ projectId, onBack }: { projectId: number; onBack: () => void }) {
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: ["project", projectId],
    queryFn: () => api.getProject({ id: projectId }),
    refetchInterval: 4000, // 双通道同步：Muse 云端改完，这里自动刷新
  });
  const data = query.data?.data ?? null;
  const [tab, setTab] = useState<Tab>("doc");
  const [instruction, setInstruction] = useState("");
  const [instructionError, setInstructionError] = useState("");
  const [region, setRegion] = useState<Region | null>(null);
  const [drawMode, setDrawMode] = useState(false);
  const [editMode, setEditMode] = useState(false);
  const [currentPage, setCurrentPage] = useState(0);
  const [notice, setNotice] = useState("");
  const [panel, setPanel] = useState<"" | "theme" | "export" | "generate">("");
  const [editingBlock, setEditingBlock] = useState<{ page: number; index: number } | null>(null);
  const [editorMaterial, setEditorMaterial] = useState<Material | null>(null);
  const [focusMaterialId, setFocusMaterialId] = useState<number | null>(null);
  const pageRefs = useRef<(HTMLElement | null)[]>([]);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const invalidate = () => qc.invalidateQueries({ queryKey: ["project", projectId] });
  const flash = (s: string) => { setNotice(s); window.setTimeout(() => setNotice(""), 4200); };

  const generate = useMutation({
    mutationFn: () => api.generate({
      projectId, instruction: instruction.trim(), region, focusMaterialId,
    }),
    onSuccess: (r) => {
      setInstruction(""); setRegion(null); setFocusMaterialId(null); setDrawMode(false);
      flash(r.reply); invalidate();
    },
    onError: () => flash("生成失败，请重试。"),
  });
  const updateDoc = useMutation({
    mutationFn: (doc: Doc) => api.updateDoc({ projectId, baseVersion: data!.project.version, doc }),
    onSuccess: (r) => {
      if (r.conflict) flash("文档刚被 Muse 或另一处修改，已同步最新版，你刚才的改动没有覆盖它。");
      invalidate();
    },
    onError: () => flash("保存失败，请重试。"),
  });
  const saveDoc = (doc: Doc) => { if (data) updateDoc.mutate(doc); };
  const doc = data?.project.doc ?? null;
  const materials = data?.materials ?? [];
  const matMap = useMemo(() => new Map(materials.map((m) => [m.id, m])), [materials]);

  if (query.isPending) return <main className="px-4 py-16 text-center text-sm text-[var(--dim)]">打开项目中…</main>;
  if (!data) return (
    <main className="px-4 py-16 text-center">
      <p className="text-sm text-[var(--dim)]">项目不存在或已被删除。</p>
      <button type="button" onClick={onBack} className="mt-4 min-h-11 rounded-xl bg-[var(--accent)] px-5 text-white">返回</button>
    </main>
  );
  const format = data.project.format as Format;

  const mutateDoc = (fn: (d: Doc) => void) => {
    if (!doc) { flash("先让 Muse 生成第一版，或点下方工具新建内容。"); return; }
    const copy: Doc = JSON.parse(JSON.stringify(doc));
    fn(copy); saveDoc(copy);
  };
  const ensureDoc = (): Doc => doc ?? {
    title: data.project.title, subtitle: "", accent: "#1e3a5f", font: "songti",
    pages: [{ heading: "", blocks: [] }],
  };
  const addBlock = (type: Block["type"], materialId: number | null = null) => {
    const d = ensureDoc();
    const copy: Doc = JSON.parse(JSON.stringify(d));
    const page = copy.pages[Math.min(currentPage, copy.pages.length - 1)]!;
    const b = emptyBlock(type); b.materialId = materialId;
    page.blocks.push(b); saveDoc(copy); setTab("doc");
  };
  const insertMaterial = (m: Material) => {
    const kind = mediaKind(m);
    if (kind === "image" || kind === "video" || kind === "audio") addBlock(kind, m.id);
    else { setFocusMaterialId(m.id); setTab("doc"); inputRef.current?.focus(); flash(`已选中「${m.name}」，跟 Muse 说怎么用它。`); }
  };
  const askClaudeAbout = (m: Material, text: string, kind: "image-edit" | "video-edit" | "audio-edit") => {
    setEditorMaterial(null);
    void api.cloudTask({ projectId, instruction: `针对素材「${m.name}」(id=${m.id})：${text}`, materialId: m.id, taskKind: kind })
      .then((r) => { flash(r.message); invalidate(); })
      .catch(() => flash("云端任务发送失败。"));
  };

  const doExport = async (target: Format) => {
    const d = doc;
    if (!d) { flash("还没有内容，先生成一版再导出。"); return; }
    setPanel(""); flash("正在生成文件…");
    try {
      const { pagesToPdf, pagesToPng, toCsv, toDocx, toMarkdown, toOpml, toPptx, toText, toXlsx } = await import("./exporters");
      const name = (d.title || "文档").replace(/[\\/:*?"<>|]/g, " ");
      const pageEls = pageRefs.current.filter((e): e is HTMLElement => !!e);
      if (target === "docx") downloadBlob(await toDocx(d, matMap), `${name}.docx`);
      else if (target === "pptx") downloadBlob(await toPptx(d, matMap), `${name}.pptx`);
      else if (target === "xlsx") downloadBlob(await toXlsx(d, matMap), `${name}.xlsx`);
      else if (target === "pdf") downloadBlob(await pagesToPdf(pageEls, format === "pptx" || format === "video"), `${name}.pdf`);
      else if (target === "image") downloadBlob(await pagesToPng(pageEls), `${name}.png`);
      else if (target === "markdown") downloadBlob(new Blob([toMarkdown(d, matMap)], { type: "text/markdown" }), `${name}.md`);
      else if (target === "text") downloadBlob(new Blob([toText(d)], { type: "text/plain" }), `${name}.txt`);
      else if (target === "csv") downloadBlob(new Blob([toCsv(d)], { type: "text/csv" }), `${name}.csv`);
      else if (target === "mindmap") downloadBlob(new Blob([toOpml(d)], { type: "text/x-opml" }), `${name}.opml`);
      else if (target === "video" || target === "audio") {
        const media = materials.filter((m) => mediaKind(m) === target);
        const m = media[media.length - 1];
        if (!m) { flash(`还没有${target === "video" ? "视频" : "音频"}文件：先上传、生成，或让 Muse 云端制作。`); return; }
        const blob = await (await fetch(m.url)).blob();
        downloadBlob(blob, m.name);
      }
      flash("文件已生成，开始下载。");
    } catch { flash("导出失败，请重试。"); }
  };

  return (
    <div className="mx-auto flex min-h-screen w-full max-w-6xl flex-col">
      <header className="sticky top-0 z-30 border-b border-[var(--border)] bg-[var(--bg)]/95 px-3 pt-safe backdrop-blur">
        <div className="flex items-center gap-2 py-2">
          <button type="button" aria-label="返回项目列表" onClick={onBack}
            className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--surface)]"><ArrowLeft size={19} /></button>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-semibold">{data.project.title}</div>
            <div className="text-[11px] text-[var(--dim)]">{data.project.groupTitle ? `项目「${data.project.groupTitle}」· ` : ""}{formatLabel(format)} · 文档第 {data.project.version} 版 · 自动同步 · 应用版本 {APP_VERSION}</div>
          </div>
          <button type="button" onClick={() => setPanel(panel === "export" ? "" : "export")}
            className="flex min-h-10 items-center gap-1 rounded-xl bg-[var(--accent)] px-3 text-sm font-medium text-white">
            <Download size={16} />导出
          </button>
        </div>
        <nav aria-label="工作台视图" className="grid grid-cols-3 gap-1 pb-2 lg:hidden">
          {([["doc", "文档"], ["materials", `素材/范例 ${materials.length || ""}`], ["chat", "对话"]] as [Tab, string][]).map(([t, label]) => (
            <button key={t} type="button" onClick={() => setTab(t)}
              className={`min-h-10 rounded-lg text-sm ${tab === t ? "bg-[var(--accent)] font-medium text-white" : "bg-[var(--surface)] text-[var(--dim)]"}`}>{label}</button>
          ))}
        </nav>
      </header>

      {notice && <div role="status" className="mx-3 mt-2 rounded-xl bg-[var(--surface)] px-3 py-2 text-sm shadow-sm">{notice}</div>}
      {generate.isPending && <div role="status" className="mx-3 mt-2 rounded-xl bg-[#fff7e8] px-3 py-2 text-sm text-[#7c4a21]">Muse 正在生成/修改，稍等一下…</div>}

      <div className="grid flex-1 gap-4 px-3 pb-56 pt-3 lg:grid-cols-[320px_1fr_320px] lg:pb-48">
        <aside className={`${tab === "materials" ? "block" : "hidden"} lg:block`} aria-label="素材与范例">
          <MaterialsPanel projectId={projectId} groupId={data.project.groupId} materials={materials} format={format}
            onChanged={invalidate} flash={flash}
            onInsert={insertMaterial}
            onEdit={(m) => setEditorMaterial(m)}
            onFocus={(m) => { setFocusMaterialId(m.id); setTab("doc"); inputRef.current?.focus(); }}
          />
        </aside>

        <section className={`${tab === "doc" ? "block" : "hidden"} min-w-0 lg:block`} aria-label="文档预览">
          {!doc ? (
            <EmptyDoc format={format} materials={materials}
              onPick={(s) => { setInstruction(s); inputRef.current?.focus(); }}
              onBlank={() => saveDoc(ensureDoc())} />
          ) : (
            <div className="space-y-5">
              {doc.pages.map((page, pi) => (
                <PageView key={pi} doc={doc} page={page} pageIndex={pi} format={format}
                  matMap={matMap} editMode={editMode} drawMode={drawMode}
                  region={region?.pageIndex === pi ? region : null}
                  pageRef={(el) => { pageRefs.current[pi] = el; }}
                  onSelectPage={() => setCurrentPage(pi)}
                  onRegion={(r) => { setRegion(r); setDrawMode(false); inputRef.current?.focus(); flash(`已框选第 ${pi + 1} 页的区域，跟 Muse 说这块要放什么/改什么。`); }}
                  onEditBlock={(bi) => setEditingBlock({ page: pi, index: bi })}
                  onMutate={mutateDoc}
                  onEditMaterial={(m) => setEditorMaterial(m)}
                />
              ))}
            </div>
          )}
        </section>

        <aside className={`${tab === "chat" ? "block" : "hidden"} lg:block`} aria-label="与 Muse 的对话">
          <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3">
            <h2 className="flex items-center gap-1.5 text-sm font-semibold"><MessageSquare size={16} />和 Muse 的对话</h2>
            <div className="mt-3 space-y-3">
              {data.messages.length === 0 && <p className="text-sm text-[var(--dim)]">在下方输入要求，Muse 会边聊边生成。也可以先传素材和范例。</p>}
              {data.messages.map((m) => (
                <div key={m.id} className={m.role === "user" ? "text-right" : ""}>
                  <div className={`inline-block max-w-[92%] whitespace-pre-wrap rounded-2xl px-3 py-2 text-left text-sm leading-relaxed ${
                    m.role === "user" ? "bg-[var(--accent)] text-white"
                    : m.role === "system" ? "bg-[var(--bg)] text-xs text-[var(--dim)]"
                    : "bg-[var(--bg)]"}`}>
                    {m.region && <span className="mb-1 block text-[11px] opacity-80">📍 第 {Number(m.region.pageIndex) + 1} 页框选区域</span>}
                    {m.text}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </aside>
      </div>

      {/* ===== 底部统一工具栏：所有编辑工具都在这里 ===== */}
      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-[var(--border)] bg-[var(--surface)]/97 pb-safe backdrop-blur">
        <div className="mx-auto w-full max-w-6xl px-3 py-2">
          {panel === "theme" && doc && (
            <div className="mb-2 flex flex-wrap items-center gap-2 rounded-xl bg-[var(--bg)] p-2">
              <span className="text-xs text-[var(--dim)]">主题色</span>
              {ACCENTS.map((c) => (
                <button key={c} type="button" aria-label={`主题色 ${c}`}
                  onClick={() => mutateDoc((d) => { d.accent = c; })}
                  className={`h-9 w-9 rounded-full border-2 ${doc.accent === c ? "border-[var(--text)]" : "border-transparent"}`}
                  style={{ background: c }} />
              ))}
              <span className="ml-2 text-xs text-[var(--dim)]">字体</span>
              {([["songti", "宋体"], ["heiti", "黑体"], ["kaiti", "楷体"]] as const).map(([f, label]) => (
                <button key={f} type="button" onClick={() => mutateDoc((d) => { d.font = f; })}
                  className={`min-h-9 rounded-lg px-3 text-sm ${doc.font === f ? "bg-[var(--accent)] text-white" : "bg-[var(--surface)]"}`}
                  style={{ fontFamily: FONT_STACK[f] }}>{label}</button>
              ))}
              <input aria-label="文档标题" defaultValue={doc.title} key={doc.title}
                onBlur={(e) => { if (e.target.value.trim() && e.target.value !== doc.title) mutateDoc((d) => { d.title = e.target.value.trim(); }); }}
                className="min-h-9 min-w-36 flex-1 rounded-lg bg-[var(--surface)] px-2 text-sm" />
            </div>
          )}
          {panel === "export" && (
            <div className="mb-2 rounded-xl bg-[var(--bg)] p-2">
              <p className="px-1 pb-1 text-xs text-[var(--dim)]">导出为（当前格式 {formatLabel(format)} 在最前）</p>
              <div className="flex flex-wrap gap-1.5">
                {[format, ...FORMAT_INFO.map((f) => f.id).filter((f) => f !== format)].map((f) => (
                  <button key={f} type="button" onClick={() => doExport(f)}
                    className={`min-h-10 rounded-lg px-3 text-sm ${f === format ? "bg-[var(--accent)] font-medium text-white" : "bg-[var(--surface)]"}`}>
                    {formatLabel(f)} .{FORMAT_INFO.find((x) => x.id === f)?.ext}
                  </button>
                ))}
              </div>
            </div>
          )}
          {panel === "generate" && (
            <GeneratePanel projectId={projectId} groupId={data.project.groupId} flash={flash} onChanged={invalidate} close={() => setPanel("")} />
          )}
          {(region || focusMaterialId) && (
            <div className="mb-1.5 flex flex-wrap gap-1.5 text-xs">
              {region && <button type="button" onClick={() => setRegion(null)}
                className="rounded-full bg-[#fdecea] px-2.5 py-1.5 text-[#c73e2e]">📍 第 {region.pageIndex + 1} 页框选区域 ×</button>}
              {focusMaterialId && <button type="button" onClick={() => setFocusMaterialId(null)}
                className="rounded-full bg-[#e8f0f8] px-2.5 py-1.5 text-[var(--accent)]">
                针对素材「{matMap.get(focusMaterialId)?.name}」 ×</button>}
            </div>
          )}
          <div className="grid grid-cols-5 gap-1 pb-1.5" role="toolbar" aria-label="编辑工具栏">
            <ToolBtn icon={Frame} label={drawMode ? "画框中…" : "画框标注"} active={drawMode}
              onClick={() => { setDrawMode(!drawMode); setTab("doc"); if (!drawMode) flash("在页面上用手指拖出一个框，告诉 Muse 这块放什么。"); }} />
            <ToolBtn icon={Pencil} label={editMode ? "编辑中" : "手动编辑"} active={editMode}
              onClick={() => { setEditMode(!editMode); setTab("doc"); }} />
            <ToolBtn icon={Type} label="加段落" onClick={() => addBlock("paragraph")} />
            <ToolBtn icon={Heading2} label="加标题" onClick={() => addBlock("heading")} />
            <ToolBtn icon={List} label="加列表" onClick={() => addBlock("bullets")} />
            <ToolBtn icon={Table2} label="加表格" onClick={() => addBlock("table")} />
            <ToolBtn icon={Plus} label="加一页" onClick={() => {
              const d = ensureDoc(); const copy: Doc = JSON.parse(JSON.stringify(d));
              copy.pages.push({ heading: `第 ${copy.pages.length + 1} 页`, blocks: [] });
              saveDoc(copy); setCurrentPage(copy.pages.length - 1); setTab("doc");
            }} />
            <ToolBtn icon={Palette} label="主题字体" active={panel === "theme"}
              onClick={() => setPanel(panel === "theme" ? "" : "theme")} />
            <ToolBtn icon={Wand2} label="生成媒体" active={panel === "generate"}
              onClick={() => setPanel(panel === "generate" ? "" : "generate")} />
            <ToolBtn icon={FolderUp} label="素材/范例" onClick={() => setTab("materials")} />
            <ToolBtn icon={Download} label="导出" active={panel === "export"}
              onClick={() => setPanel(panel === "export" ? "" : "export")} />
          </div>
          {instructionError && <p role="alert" className="pb-1 text-xs text-[#c73e2e]">{instructionError}</p>}
          <form className="flex items-end gap-2" onSubmit={(e) => {
            e.preventDefault();
            if (!instruction.trim()) { setInstructionError("先说一句要求，比如「生成一份三页的产品介绍」。"); return; }
            setInstructionError("");
            generate.mutate();
          }}>
            <textarea {...FIELDS.generate.instruction} ref={inputRef} aria-label="跟 Muse 说要求" value={instruction}
              onChange={(e) => setInstruction(e.target.value)} rows={2}
              placeholder={doc ? "跟 Muse 说怎么改：把第二段缩短 / 这张照片放框里 / 换个正式语气…"
                : "跟 Muse 说要生成什么：根据素材做一份…，照范例的版式…"}
              className="max-h-28 min-h-11 flex-1 resize-none rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-sm" />
            <button type="submit" disabled={generate.isPending}
              className="flex min-h-11 items-center gap-1 rounded-xl bg-[#c73e2e] px-4 text-sm font-medium text-white disabled:opacity-50">
              <Send size={16} />{generate.isPending ? "生成中" : doc ? "修改" : "生成"}
            </button>
          </form>
        </div>
      </div>

      {editingBlock && doc && (
        <BlockEditor doc={doc} page={editingBlock.page} index={editingBlock.index}
          onClose={() => setEditingBlock(null)}
          onSave={(fn) => { mutateDoc(fn); setEditingBlock(null); }} />
      )}
      {editorMaterial && mediaKind(editorMaterial) === "image" && (<Suspense fallback={null}>
        <ImageEditor material={editorMaterial} onClose={() => setEditorMaterial(null)}
          onSave={async (blob, name, saveAsNew) => {
            const r = await api.replaceMaterial({
              materialId: editorMaterial.id, baseVersion: editorMaterial.version,
              name, mime: blob.type || "image/png", dataBase64: await fileToBase64(blob), meta: {}, saveAsNew,
            });
            if (r.conflict) flash("这张图刚被别处改过，已同步最新版，请重新打开编辑。");
            invalidate();
          }}
          onAskClaude={(t) => askClaudeAbout(editorMaterial, t, "image-edit")} /></Suspense>
      )}
      {editorMaterial && mediaKind(editorMaterial) === "video" && (<Suspense fallback={null}>
        <VideoEditor material={editorMaterial} onClose={() => setEditorMaterial(null)}
          onSaveMeta={async (meta) => {
            const r = await api.updateMaterialMeta({ materialId: editorMaterial.id, baseVersion: editorMaterial.version, meta });
            if (r.conflict) flash("视频设置刚被别处改过，已同步最新版。");
            invalidate();
          }}
          onSaveNew={async (blob, name, mime) => {
            await api.uploadMaterial({ projectId, groupId: data.project.groupId, kind: "material", name, mime, dataBase64: await fileToBase64(blob), textContent: "", meta: { derivedFrom: editorMaterial.id } });
            invalidate();
          }}
          onAskClaude={(t) => askClaudeAbout(editorMaterial, t, "video-edit")} /></Suspense>
      )}
      {editorMaterial && mediaKind(editorMaterial) === "audio" && (<Suspense fallback={null}>
        <AudioEditor material={editorMaterial} onClose={() => setEditorMaterial(null)}
          onSave={async (blob, name, saveAsNew) => {
            const r = await api.replaceMaterial({
              materialId: editorMaterial.id, baseVersion: editorMaterial.version,
              name, mime: "audio/wav", dataBase64: await fileToBase64(blob), meta: {}, saveAsNew,
            });
            if (r.conflict) flash("这段音频刚被别处改过，已同步最新版。");
            invalidate();
          }}
          onSaveMeta={async (meta) => {
            await api.updateMaterialMeta({ materialId: editorMaterial.id, baseVersion: editorMaterial.version, meta });
            invalidate();
          }}
          onAskClaude={(t) => askClaudeAbout(editorMaterial, t, "audio-edit")} /></Suspense>
      )}
    </div>
  );
}

function ToolBtn({ icon: Icon, label, onClick, active }: {
  icon: typeof Pencil; label: string; onClick: () => void; active?: boolean;
}) {
  return (
    <button type="button" onClick={onClick} aria-pressed={!!active}
      className={`flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-xl px-1 text-[11px] ${
        active ? "bg-[var(--accent)] font-medium text-white" : "bg-[var(--bg)] text-[var(--text)]"}`}>
      <Icon size={19} />{label}
    </button>
  );
}

function EmptyDoc({ format, materials, onPick, onBlank }: {
  format: Format; materials: Material[]; onPick: (s: string) => void; onBlank: () => void;
}) {
  const examples: Partial<Record<Format, string[]>> = {
    pdf: ["生成一份公司介绍 PDF，正式一点，三页左右", "根据素材写一份活动方案，配上我上传的照片"],
    pptx: ["做一份 6 页的产品介绍 PPT，照范例的风格", "把素材整理成汇报 PPT，每页一个观点"],
    docx: ["写一份会议通知 Word，语气正式", "根据素材起草一份合作方案"],
    xlsx: ["把素材里的数据整理成 Excel 表格，带表头", "做一张月度开支统计表"],
    markdown: ["把素材整理成一篇 Markdown 笔记", "写一篇公众号草稿"],
    text: ["写一段活动通知文案", "根据素材写一份发言稿"],
    csv: ["把素材整理成 CSV 数据表", "生成一份客户名单 CSV 模板"],
    image: ["做一张活动海报版面，大标题醒目", "根据素材做一张配图长图"],
    mindmap: ["把这个主题拆成思维导图大纲", "根据素材整理知识结构导图"],
    video: ["写一份 1 分钟短视频分镜脚本，用我上传的视频素材", "规划视频剪辑顺序和字幕"],
    audio: ["写一段 30 秒产品介绍旁白稿", "规划一段音频节目的结构和配乐"],
  };
  return (
    <div className="rounded-2xl border border-dashed border-[var(--border)] bg-[var(--surface)] px-5 py-10 text-center">
      <Sparkles size={30} className="mx-auto text-[var(--accent)]" />
      <h2 className="mt-3 text-base font-semibold">还没有{formatLabel(format)}内容</h2>
      <p className="mx-auto mt-2 max-w-sm text-sm leading-relaxed text-[var(--dim)]">
        {materials.length
          ? `已传 ${materials.length} 个文件。在下方跟 Muse 说要生成什么，它会用素材、照范例来做。`
          : "可以先去「素材/范例」上传手头的文字、照片、视频、声音和一份范例，再在下方交代要求；也可以直接说要求从零生成。"}
      </p>
      <div className="mt-5 flex flex-col items-center gap-2">
        {(examples[format] ?? []).map((s) => (
          <button key={s} type="button" onClick={() => onPick(s)}
            className="min-h-11 rounded-full bg-[var(--bg)] px-4 text-sm">{s}</button>
        ))}
        <button type="button" onClick={onBlank} className="min-h-11 px-4 text-sm text-[var(--accent)]">或先建一页空白，自己动手写</button>
      </div>
    </div>
  );
}

// ---------------- 页面预览 ----------------
function PageView({ doc, page, pageIndex, format, matMap, editMode, drawMode, region, pageRef, onSelectPage, onRegion, onEditBlock, onMutate, onEditMaterial }: {
  doc: Doc; page: Doc["pages"][number]; pageIndex: number; format: Format;
  matMap: Map<number, Material>; editMode: boolean; drawMode: boolean; region: Region | null;
  pageRef: (el: HTMLElement | null) => void; onSelectPage: () => void;
  onRegion: (r: Region) => void; onEditBlock: (bi: number) => void;
  onMutate: (fn: (d: Doc) => void) => void; onEditMaterial: (m: Material) => void;
}) {
  const ref = useRef<HTMLElement | null>(null);
  const [drag, setDrag] = useState<Region | null>(null);
  const startRef = useRef<{ x: number; y: number } | null>(null);
  const isSlide = format === "pptx" || format === "video";
  const isSheet = format === "xlsx" || format === "csv";
  const pos = (e: React.PointerEvent) => {
    const rect = ref.current!.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
             y: Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)) };
  };
  const shown = drag ?? region;
  return (
    <div>
      <div className="mb-1 flex items-center justify-between px-1 text-xs text-[var(--dim)]">
        <span>{format === "pptx" ? `第 ${pageIndex + 1} 张幻灯片` : isSheet ? `工作表 ${pageIndex + 1}` : `第 ${pageIndex + 1} 页`}</span>
        {editMode && doc.pages.length > 1 && (
          <button type="button" className="min-h-8 px-2 text-[#c73e2e]"
            onClick={() => onMutate((d) => { d.pages.splice(pageIndex, 1); })}>删除本页</button>
        )}
      </div>
      <article
        ref={(el) => { ref.current = el; pageRef(el); }}
        onClick={onSelectPage}
        onPointerDown={(e) => { if (!drawMode) return; e.preventDefault(); startRef.current = pos(e); setDrag({ pageIndex, x: startRef.current.x, y: startRef.current.y, w: 0, h: 0 }); }}
        onPointerMove={(e) => {
          if (!drawMode || !startRef.current) return;
          const p = pos(e), s = startRef.current;
          setDrag({ pageIndex, x: Math.min(s.x, p.x), y: Math.min(s.y, p.y), w: Math.abs(p.x - s.x), h: Math.abs(p.y - s.y) });
        }}
        onPointerUp={() => {
          if (!drawMode || !drag) return;
          startRef.current = null;
          if (drag.w > 0.03 && drag.h > 0.02) onRegion(drag);
          setDrag(null);
        }}
        className={`relative overflow-hidden rounded-lg bg-white text-[#1c2430] shadow-md ${drawMode ? "touch-none ring-2 ring-[#c73e2e]" : ""}`}
        style={{
          fontFamily: format === "markdown" || format === "text" || format === "csv"
            ? 'ui-monospace,"PingFang SC",monospace' : FONT_STACK[doc.font],
          aspectRatio: isSlide ? "16/9" : undefined,
          minHeight: isSlide ? undefined : format === "image" ? 420 : 480,
        }}
        aria-label={`第 ${pageIndex + 1} 页预览`}
      >
        <div className="h-1.5" style={{ background: doc.accent }} />
        <div className={`${isSlide ? "px-6 py-4 sm:px-10" : "px-5 py-6 sm:px-9"} ${isSlide ? "h-[calc(100%-6px)] overflow-hidden" : ""}`}>
          {pageIndex === 0 && format !== "xlsx" && format !== "csv" && (
            <header className={isSlide ? "pt-6 text-center" : "mb-5 text-center"}>
              <h2 className={`${isSlide ? "text-3xl" : "text-2xl"} font-bold leading-snug`} style={{ color: doc.accent }}>{doc.title}</h2>
              {doc.subtitle && <p className="mt-2 text-sm text-neutral-500">{doc.subtitle}</p>}
            </header>
          )}
          {page.heading && !(pageIndex === 0 && isSlide) && (
            <h3 className={`${isSlide ? "text-2xl" : "text-lg"} mb-3 font-bold`} style={{ color: doc.accent }}>{page.heading}</h3>
          )}
          {format === "mindmap"
            ? <MindmapView doc={doc} page={page} pageIndex={pageIndex} />
            : page.blocks.map((b, bi) => (
              <BlockView key={bi} block={b} matMap={matMap} accent={doc.accent} isSlide={isSlide}
                editMode={editMode}
                onEdit={() => onEditBlock(bi)}
                onDelete={() => onMutate((d) => { d.pages[pageIndex]!.blocks.splice(bi, 1); })}
                onMove={(dir) => onMutate((d) => {
                  const blocks = d.pages[pageIndex]!.blocks;
                  const j = bi + dir; if (j < 0 || j >= blocks.length) return;
                  [blocks[bi], blocks[j]] = [blocks[j]!, blocks[bi]!];
                })}
                onEditMaterial={onEditMaterial}
              />
            ))}
          {page.blocks.length === 0 && format !== "mindmap" && (
            <p className="py-10 text-center text-sm text-neutral-400">空白页。用下方工具加内容，或跟 Muse 说要写什么。</p>
          )}
        </div>
        {shown && (
          <div className="pointer-events-none absolute z-10 rounded border-2 border-dashed border-[#c73e2e] bg-[#c73e2e]/10"
            style={{ left: `${shown.x * 100}%`, top: `${shown.y * 100}%`, width: `${shown.w * 100}%`, height: `${shown.h * 100}%` }}>
            <span className="absolute -top-6 left-0 whitespace-nowrap rounded bg-[#c73e2e] px-1.5 py-0.5 text-[11px] text-white">框选区域</span>
          </div>
        )}
        {drawMode && <div className="pointer-events-none absolute inset-x-0 bottom-2 z-10 text-center text-xs text-[#c73e2e]">用手指拖出一个框</div>}
      </article>
    </div>
  );
}

function MindmapView({ doc, page, pageIndex }: { doc: Doc; page: Doc["pages"][number]; pageIndex: number }) {
  const items = page.blocks.flatMap((b) => b.type === "bullets" ? b.items : b.text ? [b.text] : []);
  const level = (s: string) => {
    const indent = s.match(/^\s*/)?.[0].length ?? 0;
    return Math.min(4, Math.floor(indent / 2) + (s.includes(" / ") ? 0 : 0));
  };
  return (
    <div className="py-2">
      <div className="mx-auto w-fit rounded-full px-5 py-2 text-center font-bold text-white" style={{ background: doc.accent }}>
        {pageIndex === 0 ? doc.title : page.heading || "主题"}
      </div>
      <ul className="mt-4 space-y-1.5">
        {items.map((item, i) => {
          const parts = item.trim().split(/\s*\/\s*/);
          const lv = level(item);
          return (
            <li key={i} className="flex items-center gap-2" style={{ marginLeft: `${lv * 22 + (parts.length - 1) * 14}px` }}>
              <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: doc.accent }} />
              <span className={`rounded-lg px-3 py-1.5 text-sm ${lv === 0 && parts.length === 1 ? "bg-neutral-100 font-semibold" : "bg-neutral-50"}`}>
                {parts[parts.length - 1]}
              </span>
              {parts.length > 1 && <span className="text-[11px] text-neutral-400">{parts.slice(0, -1).join(" / ")}</span>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function BlockView({ block: b, matMap, accent, isSlide, editMode, onEdit, onDelete, onMove, onEditMaterial }: {
  block: Block; matMap: Map<number, Material>; accent: string; isSlide: boolean; editMode: boolean;
  onEdit: () => void; onDelete: () => void; onMove: (dir: number) => void;
  onEditMaterial: (m: Material) => void;
}) {
  const m = b.materialId != null ? matMap.get(b.materialId) : undefined;
  const align = b.align === "center" ? "text-center" : b.align === "right" ? "text-right" : "";
  const controls = editMode && (
    <div className="mb-2 flex gap-1 text-xs">
      <button type="button" onClick={onEdit} className="min-h-8 rounded bg-neutral-100 px-2.5">编辑</button>
      <button type="button" aria-label="上移" onClick={() => onMove(-1)} className="flex min-h-8 w-8 items-center justify-center rounded bg-neutral-100"><ArrowUp size={14} /></button>
      <button type="button" aria-label="下移" onClick={() => onMove(1)} className="flex min-h-8 w-8 items-center justify-center rounded bg-neutral-100"><ArrowDown size={14} /></button>
      <button type="button" onClick={onDelete} className="min-h-8 rounded bg-red-50 px-2.5 text-[#c73e2e]">删除</button>
    </div>
  );
  let content: React.ReactNode = null;
  if (b.type === "heading") content = <h4 className={`${isSlide ? "text-xl" : "text-base"} mb-2 mt-4 font-bold ${align}`} style={{ color: accent }}>{b.text}</h4>;
  else if (b.type === "paragraph") content = <p className={`mb-3 whitespace-pre-wrap leading-[1.85] ${isSlide ? "text-base" : "text-[15px]"} ${align}`}>{b.text}</p>;
  else if (b.type === "quote") content = <blockquote className="mb-3 border-l-4 pl-3 italic leading-relaxed text-neutral-600" style={{ borderColor: accent }}>{b.text}</blockquote>;
  else if (b.type === "callout") content = <div className="mb-3 rounded-lg bg-neutral-50 px-4 py-3 leading-relaxed" style={{ boxShadow: `inset 3px 0 0 ${accent}` }}>{b.text}</div>;
  else if (b.type === "divider") content = <hr className="my-4 border-neutral-200" />;
  else if (b.type === "bullets") content = (
    <ul className={`mb-3 space-y-1.5 ${isSlide ? "text-lg" : "text-[15px]"}`}>
      {b.items.map((i, k) => <li key={k} className="flex gap-2 leading-relaxed"><span style={{ color: accent }}>•</span><span>{i}</span></li>)}
    </ul>
  );
  else if (b.type === "table") content = (
    <div className="mb-3 overflow-x-auto">
      <table className="w-full border-collapse text-sm">
        <tbody>
          {b.rows.map((r, ri) => (
            <tr key={ri}>
              {r.map((c, ci) => ri === 0
                ? <th key={ci} className="border border-neutral-200 px-2.5 py-1.5 text-left font-semibold text-white" style={{ background: accent }}>{c}</th>
                : <td key={ci} className={`border border-neutral-200 px-2.5 py-1.5 ${ri % 2 ? "bg-neutral-50" : ""}`}>{c}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
  else if (b.type === "image" || b.type === "video" || b.type === "audio") {
    content = (
      <figure className="mb-3" style={{ width: `${b.widthPct}%`, marginInline: b.align === "left" ? undefined : "auto" }}>
        {!m ? (
          <div className="flex h-36 items-center justify-center rounded-lg bg-neutral-100 text-sm text-neutral-400">
            {b.type === "image" ? "图片待放入（上传素材后跟 Muse 说放这里）" : b.type === "video" ? "视频待放入" : "音频待放入"}
          </div>
        ) : b.type === "image" ? (
          <img src={m.url} alt={b.caption || m.name} className="w-full rounded-lg object-cover" />
        ) : b.type === "video" ? (
          <video src={`${m.url}#t=${Number(m.meta.trimStart ?? 0)},${Number(m.meta.trimEnd ?? 0) || ""}`}
            controls playsInline preload="metadata" className="w-full rounded-lg bg-black" aria-label={m.name} />
        ) : (
          <div className="rounded-lg bg-neutral-50 px-3 py-2">
            <div className="mb-1 flex items-center gap-1.5 text-xs text-neutral-500"><FileAudio size={14} />{m.name}</div>
            <audio src={m.url} controls className="w-full" aria-label={m.name} />
          </div>
        )}
        {b.caption && <figcaption className="mt-1.5 text-center text-xs text-neutral-500">{b.caption}</figcaption>}
        {m && (
          <div className="mt-1.5 flex flex-wrap gap-1 text-xs" role="toolbar" aria-label={`${m.name} 编辑按钮`}>
            <button type="button" onClick={() => onEditMaterial(m)}
              className="flex min-h-9 items-center gap-1 rounded-lg bg-neutral-100 px-2.5">
              <Pencil size={13} />编辑{b.type === "image" ? "图片" : b.type === "video" ? "视频" : "音频"}
            </button>
            <span className="flex min-h-9 items-center px-1 text-neutral-400">也可以在下方跟 Muse 说怎么改</span>
          </div>
        )}
      </figure>
    );
  }
  return <div className={editMode ? "rounded-lg outline-dashed outline-1 outline-neutral-300 outline-offset-2" : ""}>{controls}{content}</div>;
}

function BlockEditor({ doc, page, index, onClose, onSave }: {
  doc: Doc; page: number; index: number; onClose: () => void;
  onSave: (fn: (d: Doc) => void) => void;
}) {
  const block = doc.pages[page]!.blocks[index]!;
  const [text, setText] = useState(block.text);
  const [items, setItems] = useState(block.items.join("\n"));
  const [rows, setRows] = useState(block.rows.map((r) => r.join(" | ")).join("\n"));
  const [caption, setCaption] = useState(block.caption);
  const [widthPct, setWidthPct] = useState(block.widthPct);
  const [align, setAlign] = useState(block.align);
  return (
    <div className="fixed inset-0 z-40 flex items-end bg-black/40" role="dialog" aria-label="编辑内容块">
      <div className="max-h-[86vh] w-full overflow-auto rounded-t-3xl bg-[var(--surface)] p-4 pb-safe">
        <h3 className="text-base font-semibold">编辑这块内容</h3>
        {(block.type === "paragraph" || block.type === "heading" || block.type === "quote" || block.type === "callout") && (
          <textarea aria-label="文字内容" value={text} onChange={(e) => setText(e.target.value)} rows={6}
            className="mt-3 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3 text-sm leading-relaxed" />
        )}
        {block.type === "bullets" && (
          <textarea aria-label="列表内容，每行一条" value={items} onChange={(e) => setItems(e.target.value)} rows={7}
            className="mt-3 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3 text-sm leading-relaxed" />
        )}
        {block.type === "table" && (
          <>
            <p className="mt-2 text-xs text-[var(--dim)]">每行一排，列之间用「|」分开，第一行是表头。</p>
            <textarea aria-label="表格内容" value={rows} onChange={(e) => setRows(e.target.value)} rows={8}
              className="mt-2 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3 font-mono text-sm leading-relaxed" />
          </>
        )}
        {(block.type === "image" || block.type === "video" || block.type === "audio") && (
          <div className="mt-3 space-y-3">
            <label className="block text-sm">说明文字
              <input aria-label="说明文字" value={caption} onChange={(e) => setCaption(e.target.value)}
                className="mt-1 min-h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3" /></label>
            <label className="flex items-center gap-2 text-sm">宽度 {widthPct}%
              <input aria-label="宽度百分比" type="range" min={25} max={100} value={widthPct}
                onChange={(e) => setWidthPct(Number(e.target.value))} className="flex-1" /></label>
          </div>
        )}
        <div className="mt-3 flex items-center gap-2 text-sm">
          <span className="text-[var(--dim)]">对齐</span>
          {([["left", "左"], ["center", "中"], ["right", "右"]] as const).map(([a, label]) => (
            <button key={a} type="button" onClick={() => setAlign(a)}
              className={`min-h-9 rounded-lg px-3 ${align === a ? "bg-[var(--accent)] text-white" : "bg-[var(--bg)]"}`}>{label}</button>
          ))}
        </div>
        <div className="mt-4 grid grid-cols-2 gap-2">
          <button type="button" onClick={onClose} className="min-h-11 rounded-xl bg-[var(--bg)]">取消</button>
          <button type="button" className="min-h-11 rounded-xl bg-[var(--accent)] font-medium text-white"
            onClick={() => onSave((d) => {
              const b = d.pages[page]!.blocks[index]!;
              b.text = text; b.caption = caption; b.widthPct = widthPct; b.align = align;
              b.items = items.split("\n").map((s) => s.trim()).filter(Boolean);
              b.rows = rows.split("\n").filter((r) => r.trim()).map((r) => r.split("|").map((c) => c.trim()));
            })}>保存</button>
        </div>
      </div>
    </div>
  );
}

// ---------------- 素材 / 范例 ----------------
async function extractText(file: File): Promise<string> {
  const name = file.name.toLowerCase();
  try {
    if (/\.(txt|md|csv|json|log|tsv)$/.test(name) || file.type.startsWith("text/")) {
      return (await file.text()).slice(0, 100_000);
    }
    if (/\.html?$/.test(name)) {
      const html = await file.text();
      return html.replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<style[\s\S]*?<\/style>/gi, "")
        .replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 100_000);
    }
    if (/\.(docx|pptx|xlsx)$/.test(name)) {
      const { readZipTextEntries } = await import("./zip");
      const entries = await readZipTextEntries(file, (p) =>
        /word\/document\.xml|ppt\/slides\/slide\d+\.xml|xl\/sharedStrings\.xml|xl\/worksheets\/sheet\d+\.xml/.test(p));
      const texts: string[] = [];
      for (const p of [...entries.keys()].sort()) {
        const xml = entries.get(p)!;
        const t = xml.replace(/<a:br[^>]*\/>/g, "\n").replace(/<\/a:p>/g, "\n").replace(/<\/w:p>/g, "\n")
          .replace(/<[^>]+>/g, " ").replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n");
        texts.push(t);
      }
      return texts.join("\n---\n").slice(0, 100_000);
    }
  } catch { /* 提取失败就只存文件 */ }
  return "";
}
async function prepareFile(file: File): Promise<{ blob: Blob; mime: string; name: string }> {
  // 大图先缩到 2400px 内，上传和生成都更快，画质足够文档用
  if (file.type.startsWith("image/") && file.size > 2_500_000) {
    try {
      const bmp = await createImageBitmap(file);
      const scale = Math.min(1, 2400 / Math.max(bmp.width, bmp.height));
      if (scale < 1) {
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(bmp.width * scale); canvas.height = Math.round(bmp.height * scale);
        canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise<Blob>((r) => canvas.toBlob((b) => r(b!), "image/jpeg", 0.88));
        return { blob, mime: "image/jpeg", name: file.name.replace(/\.[^.]+$/, ".jpg") };
      }
    } catch { /* 用原文件 */ }
  }
  return { blob: file, mime: file.type || "application/octet-stream", name: file.name };
}

function MaterialsPanel({ projectId, groupId = 0, materials, format, onChanged, flash, onInsert, onEdit, onFocus }: {
  projectId: number; groupId?: number; materials: Material[]; format: Format;
  onChanged: () => void; flash: (s: string) => void;
  onInsert: (m: Material) => void; onEdit: (m: Material) => void; onFocus: (m: Material) => void;
}) {
  const [busy, setBusy] = useState("");
  const [linkOpen, setLinkOpen] = useState(false);
  const upload = async (kind: "material" | "example", files: FileList | null) => {
    if (!files?.length) return;
    for (const file of Array.from(files)) {
      if (file.size > 45 * 1024 * 1024) { flash(`「${file.name}」超过 45MB，太大了，先压缩或剪短再传。`); continue; }
      setBusy(`上传「${file.name}」中…`);
      try {
        const [prepared, text] = await Promise.all([prepareFile(file), extractText(file)]);
        await api.uploadMaterial({
          projectId, groupId, kind, name: prepared.name, mime: prepared.mime,
          dataBase64: await fileToBase64(prepared.blob), textContent: text, meta: {},
        });
      } catch { flash(`「${file.name}」上传失败。`); }
    }
    setBusy(""); onChanged();
    flash(kind === "example" ? "范例已上传，Muse 会照它的版式和风格做。" : "素材已上传，跟 Muse 说怎么用。");
  };
  const section = (kind: "material" | "example", title: string, desc: string, color: string) => {
    const list = materials.filter((m) => m.kind === kind);
    return (
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3" aria-label={title}>
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold" style={{ color }}>{title}</h3>
          <label className="flex min-h-10 cursor-pointer items-center gap-1 rounded-xl px-3 text-sm font-medium text-white" style={{ background: color }}>
            <Upload size={15} />上传
            <input type="file" multiple className="hidden" aria-label={`上传${title}`}
              accept="image/*,video/*,audio/*,.txt,.md,.csv,.json,.pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.html"
              onChange={(e) => { void upload(kind, e.target.files); e.target.value = ""; }} />
          </label>
        </div>
        <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">{desc}</p>
        {list.length === 0 && <p className="mt-2 text-xs text-[var(--dim)]">还没有{title}。</p>}
        <ul className="mt-2 space-y-3">
          {list.map((m) => (
            <MaterialCard key={m.id} m={m} isExample={kind === "example"}
              onInsert={() => onInsert(m)} onEdit={() => onEdit(m)} onFocus={() => onFocus(m)}
              onDelete={async () => { await api.deleteMaterial({ materialId: m.id }); onChanged(); }} />
          ))}
        </ul>
      </section>
    );
  };
  return (
    <div className="space-y-4">
      {busy && <p role="status" className="rounded-xl bg-[var(--surface)] px-3 py-2 text-sm">{busy}</p>}
      {section("material", "素材入口", "要放进文档的内容：文字、照片、视频、声音、表格，各种格式都可以。图片/视频/音频下方有编辑按钮，你可以自己改，也可以跟 Muse 说让它改。", "#1e3a5f")}
      {section("example", "范例入口", "想照着做的样子：以前的文档、截图、表格。Muse 会看范例的版式、结构和语气照着做，范例不会被当素材抄进文档。PDF 范例建议同时传一页截图，Muse 能直接看图。", "#2e7d6b")}
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3" aria-label="跨文档引用">
        <h3 className="text-sm font-semibold">跨文档引用</h3>
        <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
          把其他项目里的素材、表格数据引用到这里（比如 Excel 的表用在 Word/PPT 里）。
          引用是活的：源文档改了，这里自动同步最新版。
        </p>
        <button type="button" onClick={() => setLinkOpen(!linkOpen)}
          className="mt-2 min-h-10 rounded-xl bg-[var(--bg)] px-3 text-sm font-medium">
          {linkOpen ? "收起" : "从其他项目引用…"}
        </button>
        {linkOpen && <LinkPicker projectId={projectId} onChanged={() => { onChanged(); flash("已建立引用，源头修改会自动同步过来。"); }} />}
      </section>
      <p className="px-1 text-xs leading-relaxed text-[var(--dim)]">
        当前格式 {formatLabel(format)}：{FORMAT_INFO.find((f) => f.id === format)?.media}。
        素材可在类型间流转：图片可生成视频、文字可生成音频、表格数据可进 Word/PPT，在下方「生成」里操作或直接跟 Muse 说。
      </p>
    </div>
  );
}

function LinkPicker({ projectId, onChanged }: { projectId: number; onChanged: () => void }) {
  const q = useQuery({ queryKey: ["linkable", projectId], queryFn: () => api.listLinkable({ excludeProjectId: projectId }) });
  const [busy, setBusy] = useState(0);
  if (q.isPending) return <p className="mt-2 text-xs text-[var(--dim)]">加载其他项目…</p>;
  const items = q.data?.items ?? [];
  if (!items.length) return <p className="mt-2 text-xs text-[var(--dim)]">其他项目里还没有可引用的素材或表格。先在别的项目里上传或生成。</p>;
  return (
    <ul className="mt-2 space-y-1.5">
      {items.map((it) => (
        <li key={`${it.type}-${it.id}`} className="flex items-center gap-2 rounded-lg bg-[var(--bg)] px-2.5 py-2 text-xs">
          <span className="shrink-0 rounded bg-[var(--surface)] px-1.5 py-0.5">{it.type === "table" ? "表格" : "素材"}</span>
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium">{it.name}</span>
            <span className="block truncate text-[var(--dim)]">来自「{it.projectTitle}」· {formatLabel(it.projectFormat)}</span>
          </span>
          <button type="button" disabled={busy === it.id}
            className="min-h-9 shrink-0 rounded-lg bg-[var(--accent)] px-2.5 font-medium text-white disabled:opacity-50"
            onClick={async () => {
              setBusy(it.id);
              try {
                if (it.type === "table") await api.linkTable({ projectId, sourceProjectId: it.projectId, pageIndex: it.pageIndex, blockIndex: it.blockIndex });
                else await api.linkMaterial({ projectId, sourceMaterialId: it.id });
                onChanged();
              } finally { setBusy(0); }
            }}>引用</button>
        </li>
      ))}
    </ul>
  );
}

function MaterialCard({ m, isExample, onInsert, onEdit, onFocus, onDelete }: {
  m: Material; isExample: boolean;
  onInsert: () => void; onEdit: () => void; onFocus: () => void; onDelete: () => void;
}) {
  const kind = mediaKind(m);
  const linked = m.meta.linkedFrom ? String(m.meta.linkedFrom) : "";
  return (
    <li className="overflow-hidden rounded-xl border border-[var(--border)]">
      {kind === "image" && m.url && <img src={m.url} alt={m.name} className="max-h-44 w-full object-cover" loading="lazy" />}
      {kind === "video" && m.url && (
        <video src={`${m.url}#t=${Number(m.meta.trimStart ?? 0)},${Number(m.meta.trimEnd ?? 0) || ""}`}
          controls playsInline preload="metadata" className="max-h-52 w-full bg-black" aria-label={m.name} />
      )}
      {kind === "audio" && m.url && <audio src={m.url} controls className="w-full px-2 pt-2" aria-label={m.name} />}
      <div className="p-2.5">
        <div className="flex items-start gap-1.5 text-sm">
          {kind === "image" ? <FileImage size={16} className="mt-0.5 shrink-0 text-[var(--dim)]" />
            : kind === "video" ? <FileVideo size={16} className="mt-0.5 shrink-0 text-[var(--dim)]" />
            : kind === "audio" ? <FileAudio size={16} className="mt-0.5 shrink-0 text-[var(--dim)]" />
            : <FileText size={16} className="mt-0.5 shrink-0 text-[var(--dim)]" />}
          <span className="min-w-0 flex-1 break-all font-medium leading-snug">{m.name}</span>
          <span className="shrink-0 text-[11px] text-[var(--dim)]">{fmtSize(m.size)}</span>
        </div>
        {linked && <p className="mt-1 text-[11px] text-[#2e7d6b]">🔗 引用自{linked}，源头修改自动同步</p>}
        {m.textContent && kind !== "image" && (
          <p className="mt-1 line-clamp-3 whitespace-pre-wrap text-xs leading-relaxed text-[var(--dim)]">{m.textContent.slice(0, 300)}</p>
        )}
        <div className="mt-2 flex flex-wrap gap-1 text-xs" role="toolbar" aria-label={`${m.name} 操作`}>
          {!isExample && (kind === "image" || kind === "video" || kind === "audio") && (
            <>
              <button type="button" onClick={onEdit} className="flex min-h-9 items-center gap-1 rounded-lg bg-[var(--bg)] px-2.5">
                <Pencil size={13} />编辑{kind === "image" ? "图片" : kind === "video" ? "视频" : "音频"}</button>
              <button type="button" onClick={onInsert} className="min-h-9 rounded-lg bg-[var(--bg)] px-2.5">放进文档</button>
            </>
          )}
          {!isExample && kind !== "image" && kind !== "video" && kind !== "audio" && (
            <button type="button" onClick={onFocus} className="min-h-9 rounded-lg bg-[var(--bg)] px-2.5">让 Muse 用它</button>
          )}
          {isExample && <span className="flex min-h-9 items-center text-[var(--dim)]"><BookOpenCheck size={14} className="mr-1" />Muse 会照这个做</span>}
          <button type="button" aria-label={`删除 ${m.name}`} onClick={() => { if (window.confirm(`删除「${m.name}」？`)) onDelete(); }}
            className="ml-auto flex min-h-9 w-9 items-center justify-center rounded-lg bg-[var(--bg)] text-[#c73e2e]"><Trash2 size={15} /></button>
        </div>
      </div>
    </li>
  );
}

// ---------------- 生成面板（图片 / 声音 / 视频，含图生视频、文字转音频） ----------------
function GeneratePanel({ projectId, groupId = 0, flash, onChanged, close }: {
  projectId: number; groupId?: number; flash: (s: string) => void; onChanged: () => void; close: () => void;
}) {
  const [mode, setMode] = useState<"image" | "music" | "effect" | "voice" | "video" | "image2video">("image");
  const [text, setText] = useState("");
  const [textError, setTextError] = useState("");
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<{ url: string; name: string; blob: Blob } | null>(null);
  const [script, setScript] = useState("");
  const project = useQuery({ queryKey: ["project", projectId], queryFn: () => api.getProject({ id: projectId }) });
  const images = (project.data?.data?.materials ?? []).filter((m) => m.kind === "material" && mediaKind(m) === "image");
  const [picked, setPicked] = useState<number[]>([]);

  const run = async () => {
    if (!text.trim()) { setTextError("先描述要生成什么。"); return; }
    setTextError("");
    setBusy(true); setPreview(null); setScript("");
    try {
      if (mode === "image") {
        await api.generateImageMaterial({ projectId, instruction: text.trim(), orientation: "landscape" });
        flash("图片已生成并放进素材区。"); onChanged(); close();
      } else if (mode === "music" || mode === "effect" || mode === "voice") {
        const r = await api.composeAudio({ projectId, instruction: text.trim(), mode });
        if (mode === "voice") {
          setScript(r.script); flash("朗读稿已写好，点试听；要真人感语音可用云端生成。");
        } else {
          const { synthNotes } = await import("./editors");
          const blob = await synthNotes(r.notes.map((n) => ({ ...n, wave: n.wave as OscillatorType })), r.tempo);
          setPreview({ url: URL.createObjectURL(blob), name: `${r.title}.wav`, blob });
          flash(r.reply);
        }
        onChanged();
      } else if (mode === "video") {
        const r = await api.cloudTask({ projectId, instruction: `从零生成一段新视频：${text.trim()}`, materialId: null, taskKind: "video-generate" });
        flash(r.message); onChanged(); close();
      } else {
        if (!picked.length) { flash("先勾选要用到的图片。"); setBusy(false); return; }
        const names = images.filter((m) => picked.includes(m.id)).map((m) => `「${m.name}」(id=${m.id})`).join("、");
        const r = await api.cloudTask({
          projectId, materialId: picked[0] ?? null, taskKind: "video-generate",
          instruction: `用这些图片生成视频（图生视频）：${names}。要求：${text.trim()}。逐张用 exportMaterialBase64 取图。`,
        });
        flash(r.message); onChanged(); close();
      }
    } catch { flash("生成失败，请重试。"); }
    setBusy(false);
  };

  const modes: [typeof mode, string, typeof ImagePlus][] = [
    ["image", "生成图片", ImagePlus], ["music", "生成音乐", Music], ["effect", "生成音效", Sparkles],
    ["voice", "文字转语音", Mic], ["video", "生成视频", Clapperboard], ["image2video", "图片生成视频", FileVideo],
  ];
  return (
    <div className="mb-2 rounded-xl bg-[var(--bg)] p-3">
      <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="生成类型">
        {modes.map(([m, label, Icon]) => (
          <button key={m} type="button" role="tab" aria-selected={mode === m} onClick={() => setMode(m)}
            className={`flex min-h-10 items-center gap-1 rounded-lg px-3 text-sm ${mode === m ? "bg-[var(--accent)] font-medium text-white" : "bg-[var(--surface)]"}`}>
            <Icon size={15} />{label}
          </button>
        ))}
      </div>
      {mode === "image2video" && (
        <div className="mt-2">
          {images.length === 0
            ? <p className="text-xs text-[var(--dim)]">素材区还没有图片，先上传或生成图片。</p>
            : <div className="flex flex-wrap gap-2">
                {images.map((m) => (
                  <label key={m.id} className={`relative block w-20 cursor-pointer overflow-hidden rounded-lg ${picked.includes(m.id) ? "ring-2 ring-[#c73e2e]" : ""}`}>
                    <img src={m.url} alt={m.name} className="h-16 w-full object-cover" />
                    <input type="checkbox" aria-label={`选用图片 ${m.name}`} className="absolute left-1 top-1 h-5 w-5"
                      checked={picked.includes(m.id)}
                      onChange={(e) => setPicked(e.target.checked ? [...picked, m.id] : picked.filter((x) => x !== m.id))} />
                  </label>
                ))}
              </div>}
        </div>
      )}
      <div className="mt-2 flex gap-2">
        <input {...FIELDS.composeAudio.instruction} aria-label="生成要求" value={text} onChange={(e) => setText(e.target.value)}
          placeholder={
            mode === "image" ? "描述图片：海边日落，产品放在礁石上…"
            : mode === "music" ? "描述音乐：轻快的钢琴小品，15 秒…"
            : mode === "effect" ? "描述音效：清脆的成功提示音…"
            : mode === "voice" ? "要朗读的内容或要求：用亲切语气介绍新产品…"
            : mode === "video" ? "描述视频：无人机航拍城市夜景，10 秒…"
            : "描述视频：让照片里的人物动起来，镜头缓推…"}
          className="min-h-11 flex-1 rounded-xl bg-[var(--surface)] px-3 text-sm" />
        <button type="button" disabled={busy} onClick={run}
          className="min-h-11 shrink-0 rounded-xl bg-[#c73e2e] px-4 text-sm font-medium text-white disabled:opacity-50">
          {busy ? "生成中…" : "生成"}
        </button>
      </div>
      {preview && (
        <div className="mt-2 flex items-center gap-2">
          <audio src={preview.url} controls className="min-w-0 flex-1" aria-label="生成音频试听" />
          <button type="button" className="min-h-11 shrink-0 rounded-xl bg-[var(--accent)] px-3 text-sm font-medium text-white"
            onClick={async () => {
              await api.uploadMaterial({ projectId, groupId, kind: "material", name: preview.name, mime: "audio/wav",
                dataBase64: await fileToBase64(preview.blob), textContent: "", meta: { generated: true } });
              flash("已保存到素材区，可以编辑或放进文档。"); onChanged(); close();
            }}>保存到素材</button>
        </div>
      )}
      {script && (
        <div className="mt-2 space-y-2">
          <p className="whitespace-pre-wrap rounded-lg bg-[var(--surface)] p-3 text-sm leading-relaxed">{script}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => { void import("./editors").then((m) => m.speakScript(script)); }} className="min-h-11 rounded-xl bg-[var(--surface)] px-4 text-sm">▶ 试听朗读</button>
            <button type="button" className="min-h-11 rounded-xl bg-[var(--surface)] px-4 text-sm"
              onClick={async () => {
                await api.uploadMaterial({ projectId, groupId, kind: "material", name: "朗读稿.txt", mime: "text/plain",
                  dataBase64: await fileToBase64(new Blob([script], { type: "text/plain" })), textContent: script, meta: { generated: true } });
                flash("朗读稿已存为素材。"); onChanged();
              }}>保存朗读稿</button>
            <button type="button" className="min-h-11 rounded-xl bg-[var(--accent)] px-4 text-sm font-medium text-white"
              onClick={async () => {
                const r = await api.cloudTask({ projectId, materialId: null, taskKind: "audio-generate",
                  instruction: `把这段文字生成自然的中文语音音频：${script}` });
                flash(r.message); onChanged(); close();
              }}>云端生成真人语音</button>
          </div>
        </div>
      )}
      {textError && <p role="alert" className="mt-1 text-xs text-[#c73e2e]">{textError}</p>}
      <p className="mt-2 text-[11px] leading-relaxed text-[var(--dim)]">
        图片/音乐/音效即时生成；视频与真人语音由 Muse 在云端生成，做好自动放回素材区播放确认。
      </p>
    </div>
  );
}

// ---------------- 项目视图（素材库 + 范例库 + 多份文档） ----------------
function GroupView({ groupId, onBack, onOpenDoc }: {
  groupId: number; onBack: () => void; onOpenDoc: (id: number) => void;
}) {
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: ["group", groupId], queryFn: () => api.getGroup({ id: groupId }),
    refetchInterval: 5000,
  });
  const [notice, setNotice] = useState("");
  const flash = (s: string) => { setNotice(s); window.setTimeout(() => setNotice(""), 4200); };
  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ["group", groupId] });
    qc.invalidateQueries({ queryKey: ["groups"] });
  };
  const createDoc = useMutation({
    mutationFn: (format: Format) => api.createProject({ format, title: "", groupId }),
    onSuccess: (r) => { invalidate(); onOpenDoc(r.id); },
  });
  const removeDoc = useMutation({
    mutationFn: (id: number) => api.deleteProject({ id }), onSuccess: invalidate,
  });
  const data = query.data?.data ?? null;
  if (query.isPending) return <main className="px-4 py-16 text-center text-sm text-[var(--dim)]">打开项目中…</main>;
  if (!data) return (
    <main className="px-4 py-16 text-center">
      <p className="text-sm text-[var(--dim)]">项目不存在。</p>
      <button type="button" onClick={onBack} className="mt-4 min-h-11 rounded-xl bg-[var(--accent)] px-5 text-white">返回</button>
    </main>
  );
  return (
    <main className="mx-auto w-full max-w-4xl px-4 pb-16">
      <header className="flex items-center gap-2 pt-safe">
        <button type="button" aria-label="返回项目列表" onClick={onBack}
          className="mt-3 flex h-10 w-10 items-center justify-center rounded-full bg-[var(--surface)]"><ArrowLeft size={19} /></button>
        <div className="mt-3 min-w-0 flex-1">
          <h1 className="truncate text-xl font-semibold">{data.group.title}</h1>
          <p className="text-xs text-[var(--dim)]">素材、范例和文档都组织在这个项目里，素材库在各文档间共享。</p>
        </div>
        <div className="mt-3"><VersionBadge /></div>
      </header>
      {notice && <div role="status" className="mt-3 rounded-xl bg-[var(--surface)] px-3 py-2 text-sm shadow-sm">{notice}</div>}
      <section aria-label="项目文档" className="mt-6">
        <h2 className="text-base font-semibold">文档</h2>
        {data.documents.length === 0 && <p className="mt-2 text-sm text-[var(--dim)]">还没有文档。先把素材和范例传进下面的库，再选格式新建文档。</p>}
        <ul className="mt-3 space-y-2">
          {data.documents.map((d) => (
            <li key={d.id} className="flex items-center gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3">
              <span className="rounded-md bg-[var(--bg)] px-2 py-1 text-xs font-medium text-[var(--accent)]">{formatLabel(d.format)}</span>
              <button type="button" onClick={() => onOpenDoc(d.id)} className="min-w-0 flex-1 text-left">
                <span className="block truncate text-sm font-medium">{d.title}</span>
                <span className="block text-xs text-[var(--dim)]">{d.hasDoc ? "已生成，可导出" : "未生成"} · 第 {d.version} 版</span>
              </button>
              <button type="button" aria-label={`删除文档 ${d.title}`}
                onClick={() => { if (window.confirm(`删除文档「${d.title}」？素材库不受影响。`)) removeDoc.mutate(d.id); }}
                className="flex h-10 w-10 items-center justify-center rounded-full text-[var(--dim)]"><Trash2 size={18} /></button>
            </li>
          ))}
        </ul>
        <h3 className="mt-5 text-sm font-semibold">新建文档（选格式）</h3>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {FORMAT_INFO.map((f) => (
            <button key={f.id} type="button" disabled={createDoc.isPending} onClick={() => createDoc.mutate(f.id)}
              className="min-h-11 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3.5 text-sm font-medium">
              + {f.label}
            </button>
          ))}
        </div>
      </section>
      <section aria-label="项目素材库与范例库" className="mt-8">
        <MaterialsPanel projectId={0} groupId={groupId} materials={data.materials as Material[]}
          format="pptx" onChanged={invalidate} flash={flash}
          onInsert={() => flash("打开一份文档后，在素材下方点「放进文档」，或跟 Muse 说把哪张照片放进哪份文档。")}
          onEdit={() => flash("打开一份文档后可编辑素材；也可以直接跟 Muse 说怎么改。")}
          onFocus={() => flash("打开一份文档，跟 Muse 说怎么用这个素材。")} />
      </section>
    </main>
  );
}
