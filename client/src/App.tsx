import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim, setFailureNoticeText } from "@hatch/space-sdk/client";
import {
ArrowDown, ArrowLeft, ArrowUp, Bold, BookOpenCheck, Clapperboard, Code, Download, Eye, File, FileAudio,
FileImage, FileSpreadsheet, FileText, FileVideo, FolderUp, Frame, GitBranch, Heading2,
ImagePlus, Italic, LayoutTemplate, Link2, List, MessageSquare, Mic, Music, Palette, Pencil, Plus,
Quote, RefreshCw, Save, Send, Sparkles, Table2, Trash2, Type, Upload, Wand2
} from "lucide-react";
import { api, type ApiResponse } from "./api";
import { MaterialImage } from "./material-image";
import { ChatBubble, type BubbleContext } from "./chat-bubble";
import { PlayerChooser, playInSystemPlayer } from "./player-chooser";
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
export const APP_VERSION = "1.7";

function VersionBadge() {
  return (
    <span aria-label={`应用版本 ${APP_VERSION}`}
      className="inline-flex shrink-0 items-center rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs font-medium text-[var(--dim)]">
      版本 {APP_VERSION}
    </span>
  );
}

// 返回按钮：箭头 +「返回」文字一起显示，点按区域够大；
// 项目页和文档页顶栏吸顶常驻，页面滚到多下面都能直接返回上一层。
function BackButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" aria-label={label} onClick={onClick}
      className="flex min-h-11 shrink-0 items-center gap-1 rounded-full bg-[var(--surface)] px-3.5 text-sm font-medium text-[var(--accent)] shadow-sm active:bg-[var(--bg)]">
      <ArrowLeft size={18} />返回
    </button>
  );
}

// 项目改名入口：首页列表和项目页标题旁共用，方便给「未命名…」项目起名管理
function RenameProject({ groupId, title, compact = false }: { groupId: number; title: string; compact?: boolean }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(title);
  const [error, setError] = useState("");
  const rename = useMutation({
    mutationFn: (t: string) => api.renameGroup({ id: groupId, title: t }),
    onSuccess: () => {
      setEditing(false); setError("");
      qc.invalidateQueries({ queryKey: ["groups"] });
      qc.invalidateQueries({ queryKey: ["group", groupId] });
    },
    onError: () => setError("改名没成功，请检查网络后重试。"),
  });
  if (!editing) {
    return (
      <button type="button" aria-label={`给项目「${title}」改名`}
        onClick={() => { setName(title); setError(""); setEditing(true); }}
        className={compact
          ? "flex h-10 shrink-0 items-center gap-1 rounded-full px-2.5 text-xs text-[var(--dim)]"
          : "mt-1 flex min-h-9 items-center gap-1 rounded-lg bg-[var(--surface)] px-2.5 text-xs font-medium text-[var(--accent)]"}>
        <Pencil size={13} />改名
      </button>
    );
  }
  return (
    <form className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5" onSubmit={(e) => {
      e.preventDefault();
      if (!name.trim()) { setError("项目名字不能为空，起个方便找的名字。"); return; }
      rename.mutate(name.trim());
    }}>
      <input {...FIELDS.renameGroup.title} aria-label="项目新名字" value={name} autoFocus
        onChange={(e) => setName(e.target.value)} placeholder="项目名字，如：季度总结"
        className="min-h-10 min-w-0 flex-1 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 text-sm" />
      <button type="submit" disabled={rename.isPending}
        className="min-h-10 shrink-0 rounded-xl bg-[var(--accent)] px-3 text-sm font-medium text-white disabled:opacity-50">保存名字</button>
      <button type="button" onClick={() => setEditing(false)}
        className="min-h-10 shrink-0 rounded-xl bg-[var(--bg)] px-3 text-sm">取消</button>
      {error && <span role="alert" className="w-full text-xs text-[#c73e2e]">{error}</span>}
    </form>
  );
}

// 删除确认：不用弹窗（手机弹窗太小），在页面里就地展开一块确认区，
// 出现时自动滚到眼前；空间沙盒里 window.confirm 弹不出来，所以用这个。
function ConfirmDeleteDialog({ title, message, busy = false, error = "", confirmLabel = "确认删除", onCancel, onConfirm }: {
  title: string; message: string; busy?: boolean; error?: string; confirmLabel?: string;
  onCancel: () => void; onConfirm: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.scrollIntoView({ behavior: "smooth", block: "center" }); }, []);
  return (
    <div ref={ref} role="alertdialog" aria-label={title}
      className="my-3 rounded-2xl border-2 border-[#c73e2e]/50 bg-[#fdf0ee] p-4 text-[var(--text)]">
      <h2 className="text-base font-semibold">{title}</h2>
      <p className="mt-1.5 text-sm leading-relaxed text-[var(--dim)]">{message}</p>
      {error && <p role="alert" className="mt-2 text-sm text-[#c73e2e]">{error}</p>}
      <div className="mt-4 flex gap-2">
        <button type="button" onClick={onCancel} disabled={busy}
          className="min-h-12 flex-1 rounded-2xl bg-[var(--surface)] text-sm font-medium disabled:opacity-50">取消</button>
        <button type="button" onClick={onConfirm} disabled={busy} autoFocus
          className="min-h-12 flex-1 rounded-2xl bg-[#c73e2e] text-sm font-semibold text-white disabled:opacity-50">
          {busy ? "处理中…" : confirmLabel}
        </button>
      </div>
    </div>
  );
}

// 使用说明整页：点标题后面的「？」切换到这一页看（不用弹窗），返回键回首页。
function HelpPage({ onClose }: { onClose: () => void }) {
  return (
    <main className="mx-auto w-full max-w-3xl px-4 pb-16">
      <header className="sticky top-0 z-30 -mx-4 border-b border-[var(--border)] bg-[var(--bg)]/95 px-4 pt-safe backdrop-blur">
        <div className="flex items-center gap-2 py-2">
          <BackButton label="返回首页" onClick={onClose} />
          <h1 className="min-w-0 flex-1 truncate text-base font-semibold">使用说明</h1>
          <VersionBadge />
        </div>
      </header>
      <div className="mt-3 space-y-3 text-sm leading-relaxed text-[var(--dim)]">
          <p>一个项目把一次任务要用的材料和做出来的文档放在一起：</p>
          <p><strong className="text-[var(--text)]">素材</strong>：文字、照片、图片、音频、视频等原始材料，
            放进素材库，生成文档时 Muse 会取用里面的内容。</p>
          <p><strong className="text-[var(--text)]">范例</strong>：想照着做的样子，如版式、风格、结构，
            放进范例库，生成时照着做；范例只作参照，不当作素材内容。</p>
          <p><strong className="text-[var(--text)]">文档</strong>：选格式（PDF、PPT、Word、Excel、图片、音频、视频等）
            新建，跟 Muse 说要求即可生成和编辑，也可自己动手改。一个项目里可以有多份不同格式的文档，
            共享同一批素材和范例；也可以直接选格式快速开始，之后再往项目里加材料。</p>
          <p><strong className="text-[var(--text)]">边聊天边生成</strong>：生成文档之前，
            可以先用聊天的方式跟 Muse 交代要求，把想法、需要的内容和注意事项都说清楚，
            再让 Muse 按这些要求生成；生成过程中也可以继续聊天补充或调整要求。</p>
          <p><strong className="text-[var(--text)]">生成结果归当前项目</strong>：点进一个项目后让 Muse 生成图片、文档、视频或音频，
            结果都放回当前项目里当素材，不会新建项目；生成的文档也会登记为本项目素材，
            之后新建其他文档时可以直接采用它。在主界面还没进入具体项目时让 Muse 生成的素材/文档，
            统一放在素材库下的「临时素材库」里，去那里找，不会每次新建一个未命名项目。</p>
          <p><strong className="text-[var(--text)]">首页两个大项</strong>：「我的项目」是你自己建的项目；「素材库」是另一个大项，里面有两个——「公共素材库」所有项目共同使用，
            把常用素材上传或让 Muse 生成放进去，其他项目生成文档时都能取用；它不能删除，也不能一键清空。
            「临时素材库」放主界面临时生成的东西，不能删除，但可以一键清空里面的内容。
            素材可以在公共素材库、临时素材库和自建项目之间多选后复制、移动或删除。</p>
          <p><strong className="text-[var(--text)]">边聊天边修改</strong>：看到生成好的文档后，
            觉得哪里不满意，直接跟 Muse 语音交谈，或者在聊天里把修改要求和建议告诉 Muse，
            Muse 就会按你的提示替换、增删或调整相应内容。生成和修改都可以这样边聊边做，
            不用自己动手操作编辑工具。</p>
          <p><strong className="text-[var(--text)]">不用弹窗，点文件切换界面</strong>：手机弹窗太小，
            所以这里不用弹窗。点开任何一个文件，就切换到那个文件的界面：上面展示内容，
            下面是编辑工具，左上角返回键回到上一层。每种格式有自己的界面——图片是裁剪/调色/标注界面，
            视频是播放/剪切界面，音频是波形编辑界面，文字/Markdown/CSV 是文字编辑界面，
            PDF 是翻页查看界面，Word/PPT/Excel 等文档是对应格式的文档界面。</p>
          <p><strong className="text-[var(--text)]">自己改，或跟 Muse 一起改</strong>：每个文件界面下方都有工具、选项和参数，
            你可以自己动手改；也可以在界面里跟 Muse 说要求，Muse 能看到文件当前内容，
            按你说的话修改。你改的内容 Muse 随时看得到最新版，Muse 改完你的界面几秒内自动刷新，
            两边改的是同一份文件。</p>
          <p><strong className="text-[var(--text)]">修改提示词框</strong>：每个素材和文档的编辑展示界面下方，
            都有一个「修改提示词」框，你和 Muse 都能看、都能改。你在聊天里提修改或新建素材的要求，
            Muse 会先把要求整理成提示词放在这个框里，再按提示词做，你能看见它要做什么；
            你提新要求，它会先读框里现有的提示词、改好再放回同一个框。你也可以直接改框里的提示词，
            保存后 Muse 就能看到，按新版做；只提要求、不碰这个框也可以。框里还能点
            「按这个提示词让 Muse 改」直接执行。</p>
          <p><strong className="text-[var(--text)]">视频播放器由你选</strong>：视频界面和文档里的视频块都有播放器选择，
            三种播法都是边下边播，长视频不用先全部下载：一是「在这里播放」；二是「系统播放器全屏」
            （苹果切到 iOS 自带播放器，安卓切到系统全屏）；三是「用我装的播放器 App 播放」——
            安卓会弹出系统「打开方式」选择，列出你装的播放器让你选（设过默认播放器可能直接用默认的打开），
            也可以按名字直达 MX Player、VLC；苹果的网页弹不出系统选择列表、也查不到你装了哪些，
            所以按常见播放器逐个给入口（VLC、Infuse、nPlayer、VidHub、SenPlayer），装了哪个点哪个，
            没装的点了没反应或报错，回来选别的。用外部播放器会生成一条临时播放链接交给那个 App，
            拿到链接的人也能看，介意就用前两种；播放器打开后若播不了（链接访问被拦），回来用系统播放器全屏。下载到手机只作最后兜底，长视频要下完才能本地打开。</p>
          <p><strong className="text-[var(--text)]">生成完马上展示</strong>：不管是在这个空间里点生成，
            还是在聊天里让 Muse 生成，生成好就自动切换到那个文件的展示+编辑界面给你看，
            并写清放在哪个项目；几个内容接连生成时会排队，界面上留一个按钮点开下一个。</p>
          <p><strong className="text-[var(--text)]">在哪生成就放哪</strong>：在主界面要求生成，
            文件放进素材库下的「临时素材库」；点进你创建的项目里生成，就放进那个项目；
            在「公共素材库」里生成，就放进公共素材库、所有项目都能用。
            文件界面里也会写清放在哪了。</p>
          <p><strong className="text-[var(--text)]">文件列表</strong>：点进自建项目、临时素材库或公共素材库，
            上面就是这个项目的文件列表，全部文件按格式分类（文档/图片/视频/音频/表格/文字/其他），
            素材与范例分开，一行一个文件、高度很小，一屏能看很多个。每行只显示图标、文件名
            （不带扩展名、太长截断）、格式（如 MP4）、时间和大小，下载、放进文档等按钮也在同一行；点文件名就进入展示+编辑界面，右边按钮是下载该文件；
            点行尾的「？」展开更详细的信息（完整文件名、类型、生成或上传时间、大小、版本、来源和删除）。
            点一行就切换到该文件的展示+编辑界面，返回键回到列表。生成、新建文档等入口在文件列表下面。</p>
          <p><strong className="text-[var(--text)]">聊天小气泡</strong>：所有界面上（首页、项目页、文档和文件编辑界面）
            都浮着一个写着「聊天」的小气泡，可以上下左右拖动，松手自动贴到左/右边缘，位置会记住。
            点一下展开聊天小窗，在里面打字就能跟 Muse 聊天、商量想法，也可以直接提生成/修改要求，
            Muse 知道你当前在哪个项目、哪份文档或哪个文件里，结果放回当前项目（在首页说就放进临时素材库）。
            没有语音聊天的账号也能用：点输入框，用手机输入法的语音输入说话转文字，或直接打字。
            聊完点「收起」或再点一下气泡，就回到小气泡状态；Muse 云端任务做好后会在聊天里告诉你，
            气泡上会显示未读条数。</p>
        </div>
        
      <button type="button" onClick={onClose}
        className="mt-6 min-h-12 w-full rounded-2xl bg-[var(--accent)] text-sm font-semibold text-white">知道了，返回</button>
    </main>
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

// 点开的文件：切换到该文件的展示+编辑界面（不用弹窗）。
// group/project 记录从哪一层进来的，返回键回到那一层。
export type FileView = {
  materialId: number;
  groupId: number; groupTitle: string; groupKind: string;
  projectId: number | null;
  location: string; note: string; generated: boolean;
};

export function App() {
  const [projectId, setProjectId] = useState<number | null>(null);
  const [groupId, setGroupId] = useState<number | null>(null);
  const [fileView, setFileView] = useState<FileView | null>(null);
  // 进项目 / 进文档 / 进文件 / 返回上一层时都回到页面顶部，
  // 不把上一页的滚动位置带过来，免得一进来就停在半截、找不到返回。
  useEffect(() => { window.scrollTo(0, 0); }, [projectId, groupId, fileView?.materialId]);
  // 生成完马上展示：轮询最近生成的内容，没看过的新内容排队，
  // 自动切换到它的展示+编辑界面（不用弹窗），并标明放在哪个项目或临时素材库。
  // 不管生成是在空间里点的、聊天里让 Muse 做的，还是云端任务刚做完的，都会切过去。
  const [previewQueue, setPreviewQueue] = useState<RecentItem[]>([]);
  // 用户返回上一层时，排队还没看的先收起来（不丢），
  // 界面上留一个按钮随时点开继续看；又有新内容生成时自动再切过去
  const [previewSnoozed, setPreviewSnoozed] = useState(false);
  const seenRef = useRef<Set<string> | null>(null);
  const initializedRef = useRef(false);
  const queuedKeysRef = useRef<Set<string>>(new Set());
  const recent = useQuery({
    queryKey: ["recentGenerated"],
    queryFn: () => api.listRecentGenerated({}),
    refetchInterval: 4000,
    // 用户可能切到聊天里让 Muse 生成、空间留在后台：后台也继续轮询，
    // 切回来时已经切换到生成好的文件界面了
    refetchIntervalInBackground: true,
  });
  const persistSeen = () => {
    try {
      localStorage.setItem(SEEN_STORAGE_KEY, JSON.stringify({
        initialized: true, keys: [...(seenRef.current ?? [])].slice(-300),
      }));
    } catch { /* 存不了就只记在内存里，下次打开按时间窗判断 */ }
  };
  useEffect(() => {
    const items = recent.data?.items;
    if (!items) return;
    if (seenRef.current === null) {
      seenRef.current = new Set();
      try {
        const raw = localStorage.getItem(SEEN_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as { initialized?: boolean; keys?: string[] };
          initializedRef.current = !!parsed.initialized;
          for (const k of parsed.keys ?? []) seenRef.current.add(k);
        }
      } catch { /* 读不了就当第一次打开 */ }
    }
    const seen = seenRef.current;
    const unseen = items.filter((it) => !seen.has(it.key) && !queuedKeysRef.current.has(it.key));
    if (!unseen.length) { initializedRef.current = true; return; }
    // 正在打开看的这份文档/文件刚被生成/改完，内容已经在眼前同步刷新，不再切换界面
    const toQueue: RecentItem[] = [];
    for (const it of unseen) {
      if (it.kind === "document" && it.projectId != null && it.projectId === projectId && !fileView) {
        seen.add(it.key);
      } else if (it.kind === "material" && it.materialId != null && it.materialId === fileView?.materialId) {
        seen.add(it.key);
      } else if (!initializedRef.current &&
        Date.now() - new Date(it.generatedAt).getTime() > 30 * 60 * 1000) {
        // 第一次打开这个版本：半小时以前生成的算历史，不一上来就切换界面淹没用户；
        // 刚生成不久的照样切过去给用户看
        seen.add(it.key);
      } else {
        toQueue.push(it);
      }
    }
    initializedRef.current = true;
    persistSeen();
    if (toQueue.length) {
      // 按生成先后排队，先生成的先看
      toQueue.sort((a, b) => a.generatedAt.localeCompare(b.generatedAt));
      for (const it of toQueue) queuedKeysRef.current.add(it.key);
      setPreviewQueue((q) => [...q, ...toQueue]);
      setPreviewSnoozed(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recent.data, projectId, fileView?.materialId]);
  // 用户自己点进了队列里那份文档/文件：那一项不用再切过去了
  useEffect(() => {
    setPreviewQueue((q) => {
      const rest = q.filter((it) =>
        !(it.kind === "document" && it.projectId != null && it.projectId === projectId && !fileView) &&
        !(it.kind === "material" && it.materialId != null && it.materialId === fileView?.materialId));
      if (rest.length === q.length) return q;
      for (const it of q) {
        if (!rest.includes(it)) { seenRef.current?.add(it.key); queuedKeysRef.current.delete(it.key); }
      }
      persistSeen();
      return rest;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, fileView?.materialId]);

  const openGenerated = (item: RecentItem) => {
    seenRef.current?.add(item.key); queuedKeysRef.current.delete(item.key); persistSeen();
    setPreviewQueue((q) => q.filter((it) => it.key !== item.key));
    if (item.kind === "document" && item.projectId != null) {
      setFileView(null); setGroupId(item.groupId); setProjectId(item.projectId);
    } else if (item.materialId != null) {
      setFileView({
        materialId: item.materialId,
        groupId: item.groupId, groupTitle: item.groupTitle, groupKind: item.groupKind,
        projectId: item.projectId, location: item.location, note: item.note, generated: true,
      });
    }
  };
  // 队列里有没看的生成内容、且用户没把它收起来：自动切换到它的文件界面
  const nextGenerated = previewQueue[0] ?? null;
  useEffect(() => {
    if (!nextGenerated || previewSnoozed) return;
    openGenerated(nextGenerated);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nextGenerated?.key, previewSnoozed]);

  // 用户在素材列表里点开一个文件：切换到该文件的展示+编辑界面；
  // 生成文档的素材镜像直接进对应格式的文档界面。
  const openMaterialFile = (m: Material, group: PreviewGroup) => {
    const sourceDocId = Number(m.meta.sourceDocProjectId ?? 0);
    if (m.meta.generatedDoc && sourceDocId > 0) {
      setFileView(null); setGroupId(group.id); setProjectId(sourceDocId);
      return;
    }
    const location = group.kind === "temp"
      ? "放在素材库下的「临时素材库」里（你在主界面临时让 Muse 生成的东西都在这里）"
      : group.kind === "public"
        ? "放在素材库下的「公共素材库」里（所有项目都能取用）"
        : `放在项目「${group.title}」里`;
    setFileView({
      materialId: m.id,
      groupId: group.id, groupTitle: group.title, groupKind: group.kind,
      projectId: group.projectId ?? null, location,
      note: typeof m.meta.note === "string" ? m.meta.note : "",
      generated: false,
    });
  };
  // 聊天小气泡的当前上下文：所有界面共用一个气泡，发送时告诉 Muse 在哪一页
  const bubbleContext: BubbleContext = fileView
    ? { screen: "file", label: `文件编辑页（项目「${fileView.groupTitle}」）`,
        groupId: fileView.groupId, projectId: fileView.projectId ?? 0, materialId: fileView.materialId }
    : projectId != null
      ? { screen: "doc", label: "文档编辑页", groupId: groupId ?? 0, projectId, materialId: 0 }
      : groupId != null
        ? { screen: "group", label: "项目页", groupId, projectId: 0, materialId: 0 }
        : { screen: "home", label: "首页", groupId: 0, projectId: 0, materialId: 0 };
  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      {fileView
        ? <FilePage key={fileView.materialId} view={fileView}
            onBack={() => { setFileView(null); if (previewQueue.length) setPreviewSnoozed(true); }}
            onOpenDoc={(id, gid) => { setFileView(null); setGroupId(gid); setProjectId(id); }} />
        : projectId != null
          ? <Workspace projectId={projectId} onBack={() => setProjectId(null)} onPreviewMaterial={openMaterialFile} />
          : groupId != null
            ? <GroupView groupId={groupId} onBack={() => setGroupId(null)} onOpenDoc={setProjectId} onPreviewMaterial={openMaterialFile} />
            : <Home onOpenDoc={(id, gid) => { setGroupId(gid); setProjectId(id); }} onOpenGroup={setGroupId} />}
      {previewSnoozed && previewQueue.length > 0 && (
        <button type="button" onClick={() => setPreviewSnoozed(false)}
          aria-label={`查看还有 ${previewQueue.length} 个刚生成的内容`}
          className="fixed bottom-safe-offset-4 right-4 z-40 flex min-h-12 items-center gap-1.5 rounded-full bg-[#c73e2e] px-4 text-sm font-semibold text-white shadow-lg">
          <Sparkles size={17} />还有 {previewQueue.length} 个刚生成的内容，点开看
        </button>
      )}
      <ChatBubble context={bubbleContext} />
    </div>
  );
}

export type PreviewGroup = { id: number; title: string; kind: string; projectId?: number | null };
export type PreviewMaterialFn = (m: Material, group: PreviewGroup) => void;

type RecentItem = ApiResponse<typeof api, "listRecentGenerated">["items"][number];
const SEEN_STORAGE_KEY = "wanxiang-generated-seen-v1";

function recentTypeLabel(item: RecentItem): string {
  if (item.kind === "document") return formatLabel(item.format);
  const kind = mediaKind({ mime: item.mime, name: item.title });
  return kind === "image" ? "图片" : kind === "video" ? "视频"
    : kind === "audio" ? "音频" : kind === "text" ? "文字" : "文件";
}

const PdfPreview = lazy(() => import("@hatch/space-sdk/pdf").then((m) => ({
  default: function PdfPreviewInner({ src, name }: { src: string; name: string }) {
    return (
      <m.PdfViewer src={src} ariaLabel={name} className="h-[62dvh] overflow-y-auto rounded-xl"
        labels={{
          loading: "PDF 加载中…", loadError: "这个 PDF 没加载出来，可以下载后看。",
          pageError: "这一页没显示出来。", previousPage: "上一页", nextPage: "下一页",
          pageIndicator: (n, total) => `第 ${n} / ${total} 页`,
          navigationAriaLabel: "PDF 翻页",
          pageAriaLabel: (n, total) => `PDF 第 ${n} 页，共 ${total} 页`,
        }} />
    );
  },
})));

// ---------------- 文件界面：点开文件切换到这里（不用弹窗） ----------------
// 每种格式一个展示+编辑界面：图片/视频/音频用开源编辑器整页（Cropper.js、
// Konva、WaveSurfer.js；视频用系统原生播放器），文字/Markdown/CSV 用带工具的文字编辑界面，
// PDF 用 PDF 查看器翻页，Word/PPT/Excel 等展示提取内容并可转成可编辑文档。
// 界面轮询 getMaterial：Muse 改完几秒内自动刷新；用户自己改的存回同一文件，
// Muse 随时能看到最新版。每个界面都能跟 Muse 说要求一起改。
function FilePage({ view, onBack, onOpenDoc }: {
  view: FileView; onBack: () => void; onOpenDoc: (id: number, groupId: number) => void;
}) {
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: ["material", view.materialId],
    queryFn: () => api.getMaterial({ id: view.materialId }),
    refetchInterval: 3000, // 实时同步：Muse 改完，这里自动刷新
  });
  const data = query.data?.data ?? null;
  const material = data?.material as Material | undefined;
  const [notice, setNotice] = useState(view.generated ? "刚生成好，已切换到这个文件的界面，可以直接看、直接改。" : "");
  const flash = (t: string) => { setNotice(t); window.setTimeout(() => setNotice(""), 5000); };
  const [editorKey, setEditorKey] = useState(0);
  const [openedVersion, setOpenedVersion] = useState<number | null>(null);
  useEffect(() => {
    if (material && openedVersion === null) setOpenedVersion(material.version);
  }, [material, openedVersion]);
  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ["material", view.materialId] });
    qc.invalidateQueries({ queryKey: ["group", view.groupId] });
    qc.invalidateQueries({ queryKey: ["groups"] });
    qc.invalidateQueries({ queryKey: ["recentGenerated"] });
    if (view.projectId) qc.invalidateQueries({ queryKey: ["project", view.projectId] });
  };
  const ownSave = (version: number) => { setOpenedVersion(version); invalidate(); };

  if (query.isPending) return (
    <main className="mx-auto w-full max-w-4xl px-4 pt-safe">
      <div className="py-2"><BackButton label="返回上一层" onClick={onBack} /></div>
      <p className="py-16 text-center text-sm text-[var(--dim)]">打开文件中…</p>
    </main>
  );
  if (!data || !material) return (
    <main className="mx-auto w-full max-w-4xl px-4 pt-safe">
      <div className="py-2"><BackButton label="返回上一层" onClick={onBack} /></div>
      <p className="py-16 text-center text-sm text-[var(--dim)]">这个文件不存在或已被删除。</p>
    </main>
  );
  const kind = mediaKind(material);
  const ext = fileExt(material.name).toLowerCase();
  const isPdf = material.mime === "application/pdf" || ext === "pdf";
  const isText = kind === "text" || ["md", "txt", "csv", "json", "log", "tsv"].includes(ext);
  const groupId = data.group.id || view.groupId;
  const hasNewVersion = openedVersion !== null && material.version > openedVersion;
  const askClaude = (text: string, taskKind: "image-edit" | "video-edit" | "audio-edit" | "other") => {
    void api.cloudTask({
      projectId: view.projectId ?? 0, groupId,
      instruction: `针对文件「${material.name}」(素材 id=${material.id})：${text}。这是用户正在文件界面里看的文件，改好后把结果存回当前项目，用户界面会自动切换过去看。`,
      materialId: material.id, taskKind,
      // 用户的要求/确认的提示词同步写进界面下方的提示词框，双方都看得见
      prompt: text, promptBy: "user",
    }).then((r) => { flash(r.message); invalidate(); })
      .catch(() => flash("云端任务发送失败，请重试。"));
  };
  const download = async () => {
    if (!material.url) { flash("这个文件没有可下载的内容。"); return; }
    try {
      const blob = await (await fetch(material.url)).blob();
      downloadBlob(blob, material.name);
    } catch { flash("下载失败，请检查网络后重试。"); }
  };

  // 图片/视频/音频：整页专业编辑界面（展示 + 工具 + 跟 Muse 说）
  if (kind === "image" || kind === "video" || kind === "audio") {
    const editor = kind === "image" ? (
      <Suspense fallback={<p className="py-16 text-center text-sm text-white/60">打开图片编辑界面…</p>}>
        <ImageEditor key={editorKey} material={material} onClose={onBack}
          onSave={async (blob, name, saveAsNew) => {
            const r = await api.replaceMaterial({
              materialId: material.id, baseVersion: material.version,
              name, mime: blob.type || "image/png", dataBase64: await fileToBase64(blob), meta: {}, saveAsNew,
            });
            if (r.conflict) flash("这张图刚被别处改过，已同步最新版，请点上方刷新后重新编辑。");
            else ownSave(r.version);
          }}
          onAskClaude={(t) => askClaude(t, "image-edit")} />
      </Suspense>
    ) : kind === "video" ? (
      <Suspense fallback={<p className="py-16 text-center text-sm text-white/60">打开视频编辑界面…</p>}>
        <VideoEditor key={editorKey} material={material} onClose={onBack}
          onSaveMeta={async (meta) => {
            const r = await api.updateMaterialMeta({ materialId: material.id, baseVersion: material.version, meta });
            if (r.conflict) flash("视频设置刚被别处改过，已同步最新版。");
            else ownSave(r.version);
          }}
          onSaveNew={async (blob, name, mime) => {
            await api.uploadMaterial({ projectId: view.projectId ?? 0, groupId, kind: "material", name, mime, dataBase64: await fileToBase64(blob), textContent: "", meta: { derivedFrom: material.id } });
            invalidate(); flash(`「${name}」已存进项目素材，回到列表点开就能看。`);
          }}
          onAskClaude={(t) => askClaude(t, "video-edit")} />
      </Suspense>
    ) : (
      <Suspense fallback={<p className="py-16 text-center text-sm text-white/60">打开音频编辑界面…</p>}>
        <AudioEditor key={editorKey} material={material} onClose={onBack}
          onSave={async (blob, name, saveAsNew) => {
            const r = await api.replaceMaterial({
              materialId: material.id, baseVersion: material.version,
              name, mime: "audio/wav", dataBase64: await fileToBase64(blob), meta: {}, saveAsNew,
            });
            if (r.conflict) flash("这段音频刚被别处改过，已同步最新版，请点上方刷新后重新编辑。");
            else ownSave(r.version);
          }}
          onSaveMeta={async (meta) => {
            const r = await api.updateMaterialMeta({ materialId: material.id, baseVersion: material.version, meta });
            if (!r.conflict) ownSave(r.version); else invalidate();
          }}
          onAskClaude={(t) => askClaude(t, "audio-edit")} />
      </Suspense>
    );
    return (
      <div className="bg-[#0b1220]">
        <div className="bg-[#0b1220] px-3 pt-2 text-white">
          <p className="text-xs leading-relaxed text-white/70">
            📍 {view.location || `放在项目「${data.group.title}」里`}
            {view.note ? ` · ${view.note}` : ""} · 第 {material.version} 版 · 自动同步
          </p>
          <button type="button"
            onClick={() => document.getElementById(`prompt-box-${material.id}`)?.scrollIntoView({ behavior: "smooth", block: "start" })}
            className="mt-1 flex min-h-9 items-center gap-1 rounded-lg bg-white/10 px-2.5 text-xs font-medium text-white/90">
            <Pencil size={13} />界面下方有「修改提示词」框：你和 Muse 都能看、能改，点这里去看
          </button>
          {notice && <p role="status" className="mt-1 rounded-lg bg-white/10 px-2.5 py-1.5 text-xs">{notice}</p>}
          {hasNewVersion && (
            <button type="button"
              onClick={() => { setOpenedVersion(material.version); setEditorKey((k) => k + 1); }}
              className="mt-1.5 flex min-h-10 items-center gap-1.5 rounded-lg bg-[#2e7d6b] px-3 text-sm font-medium">
              <RefreshCw size={15} />文件有新版（第 {material.version} 版，可能是 Muse 刚改的），点这里刷新查看
            </button>
          )}
        </div>
        {editor}
        <PromptBox key={material.id} material={material} dark onChanged={invalidate}
          onExecute={(p) => askClaude(p, kind === "image" ? "image-edit" : kind === "video" ? "video-edit" : "audio-edit")} />
      </div>
    );
  }

  // 文字 / PDF / Word·PPT·Excel 等文档文件界面
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-4xl flex-col px-4 pb-10">
      <header className="sticky top-0 z-30 -mx-4 border-b border-[var(--border)] bg-[var(--bg)]/95 px-4 pt-safe backdrop-blur">
        <div className="flex items-center gap-2 py-2">
          <BackButton label="返回上一层" onClick={onBack} />
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-base font-semibold leading-snug">{material.name}</h1>
            <p className="truncate text-[11px] text-[var(--dim)]">
              {materialTypeLabel(material)} · {fmtSize(material.size)} · 第 {material.version} 版 · 自动同步
            </p>
          </div>
          <button type="button" onClick={() => void download()}
            className="flex min-h-10 shrink-0 items-center gap-1 rounded-xl bg-[var(--accent)] px-3 text-sm font-medium text-white">
            <Download size={16} />下载
          </button>
        </div>
      </header>
      <p className="mt-3 rounded-xl bg-[var(--surface)] px-3 py-2 text-sm leading-relaxed">
        📍 {view.location || `放在项目「${data.group.title}」里`}
        {view.note ? <span className="block text-[var(--dim)]">{view.note}</span> : null}
      </p>
      {notice && <div role="status" className="mt-2 rounded-xl bg-[var(--surface)] px-3 py-2 text-sm shadow-sm">{notice}</div>}
      <RenameFile material={material} onRenamed={(v) => { ownSave(v); flash("文件名已改好。"); }} />
      {isText ? (
        <TextFileEditor key={editorKey} material={material} flash={flash}
          onSaved={ownSave} onReloadLatest={() => { setOpenedVersion(material.version); setEditorKey((k) => k + 1); }} />
      ) : isPdf ? (
        <section aria-label="PDF 查看与编辑" className="mt-3">
          {material.url ? (
            <Suspense fallback={<p className="py-10 text-center text-sm text-[var(--dim)]">PDF 加载中…</p>}>
              <PdfPreview src={material.url} name={material.name} />
            </Suspense>
          ) : <p className="py-10 text-center text-sm text-[var(--dim)]">这个 PDF 没有可显示的内容，可以下载后看。</p>}
          {material.textContent && (
            <details className="mt-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3">
              <summary className="min-h-10 cursor-pointer text-sm font-medium">PDF 里的文字（提取内容）</summary>
              <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-[var(--dim)]">{material.textContent}</p>
            </details>
          )}
          <ConvertToDoc material={material} groupId={groupId} flash={flash} onOpenDoc={onOpenDoc} />
          <AskClaudeBar placeholder="跟 Muse 说怎么改这个 PDF：删掉第 2 页 / 把标题改大 / 提取表格成 Excel…"
            onAsk={(t) => askClaude(t, "other")} />
        </section>
      ) : (
        <section aria-label="文档文件查看与编辑" className="mt-3">
          <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <h2 className="text-sm font-semibold">{materialTypeLabel(material)}内容</h2>
            {material.textContent
              ? <p className="mt-2 whitespace-pre-wrap text-[15px] leading-[1.85]">{material.textContent}</p>
              : <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
                  这个文件暂时提取不出文字内容。可以下载原文件打开，
                  或点下方「转成可编辑文档」，Muse 会读它并在本项目里生成一份能直接改的文档；
                  也可以直接跟 Muse 说要怎么改它。
                </p>}
          </div>
          <ConvertToDoc material={material} groupId={groupId} flash={flash} onOpenDoc={onOpenDoc} />
          <AskClaudeBar placeholder={`跟 Muse 说怎么改这个${materialTypeLabel(material)}：改标题 / 删一段 / 换个语气 / 做成 PPT…`}
            onAsk={(t) => askClaude(t, "other")} />
        </section>
      )}
      <PromptBox key={material.id} material={material} onChanged={invalidate}
        onExecute={(p) => {
          if (isText) {
            flash("Muse 正在按提示词修改…");
            void api.editTextMaterialWithClaude({ materialId: material.id, instruction: p, prompt: p, promptBy: "user" })
              .then((r) => {
                flash(r.ok ? `Muse 改好了：${r.reply}` : r.reply);
                if (r.ok) { setOpenedVersion(r.version); setEditorKey((k) => k + 1); }
                invalidate();
              })
              .catch(() => flash("Muse 修改失败，请重试。"));
          } else {
            askClaude(p, "other");
          }
        }} />
    </main>
  );
}

function RenameFile({ material, onRenamed }: { material: Material; onRenamed: (version: number) => void }) {
  const [name, setName] = useState(material.name);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { setName(material.name); }, [material.name]);
  if (name === material.name && !error) {
    return (
      <div className="mt-2 flex items-center gap-2">
        <input {...FIELDS.renameMaterial.name} aria-label="文件名" value={name} onChange={(e) => setName(e.target.value)}
          className="min-h-10 min-w-0 flex-1 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 text-sm" />
        <span className="shrink-0 text-xs text-[var(--dim)]">改名在这里改</span>
      </div>
    );
  }
  return (
    <form className="mt-2 flex flex-wrap items-center gap-2" onSubmit={async (e) => {
      e.preventDefault();
      if (!name.trim()) { setError("文件名不能为空。"); return; }
      setBusy(true); setError("");
      try {
        const r = await api.renameMaterial({ materialId: material.id, name: name.trim() });
        onRenamed(r.version);
      } catch { setError("改名没成功，请重试。"); }
      setBusy(false);
    }}>
      <input {...FIELDS.renameMaterial.name} aria-label="文件名" value={name} onChange={(e) => setName(e.target.value)}
        className="min-h-10 min-w-0 flex-1 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 text-sm" />
      <button type="submit" disabled={busy}
        className="min-h-10 shrink-0 rounded-xl bg-[var(--accent)] px-3 text-sm font-medium text-white disabled:opacity-50">保存文件名</button>
      <button type="button" onClick={() => { setName(material.name); setError(""); }}
        className="min-h-10 shrink-0 rounded-xl bg-[var(--surface)] px-3 text-sm">取消</button>
      {error && <span role="alert" className="w-full text-xs text-[#c73e2e]">{error}</span>}
    </form>
  );
}

function AskClaudeBar({ placeholder, onAsk }: { placeholder: string; onAsk: (t: string) => void }) {
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  return (
    <form className="sticky bottom-0 mt-4 border-t border-[var(--border)] bg-[var(--bg)]/97 py-2 pb-safe backdrop-blur"
      onSubmit={(e) => {
        e.preventDefault();
        if (!text.trim()) { setError("先说一句要 Muse 怎么改这个文件。"); return; }
        setError(""); onAsk(text.trim()); setText("");
      }}>
      {error && <p role="alert" className="pb-1 text-xs text-[#c73e2e]">{error}</p>}
      <div className="flex items-end gap-2">
        <textarea aria-label="跟 Muse 说修改要求" value={text} onChange={(e) => setText(e.target.value)} rows={2}
          placeholder={placeholder}
          className="max-h-28 min-h-11 flex-1 resize-none rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-sm" />
        <button type="submit"
          className="flex min-h-11 shrink-0 items-center gap-1 rounded-xl bg-[#c73e2e] px-4 text-sm font-medium text-white">
          <Sparkles size={16} />让 Muse 改
        </button>
      </div>
      <p className="mt-1 text-[11px] text-[var(--dim)]">Muse 能看到这个文件的内容；它改好后界面会自动切换到新版给你看，你自己改的内容它也随时看得到。</p>
    </form>
  );
}

// 修改提示词框：放在素材编辑/展示界面下方，用户和 Muse 都看得见、都能改。
// 用户在聊天里提修改/新建素材的要求，Muse 把要求整理成提示词写进这个框再执行；
// 用户提新要求，Muse 先读框里现有提示词、按新要求编辑后写回同一个框。
// 用户也可以亲手改框里的提示词，保存后 Muse 就能看到；只提要求不碰框也可以，
// 但 Muse 要做什么在这个框里都看得见。界面轮询同步：Muse 更新了提示词，
// 我没在改就直接刷新；在改就提示，不覆盖我的输入。
function PromptBox({ material, dark = false, onExecute, executeLabel = "按这个提示词让 Muse 改", onChanged }: {
  material: Material; dark?: boolean;
  onExecute?: (prompt: string) => void; executeLabel?: string;
  onChanged?: () => void;
}) {
  const [text, setText] = useState(material.prompt);
  const [synced, setSynced] = useState(material.prompt);
  const [syncedAt, setSyncedAt] = useState(material.promptUpdatedAt);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [savedNote, setSavedNote] = useState("");
  const dirty = text !== synced;
  const remoteChanged = material.prompt !== synced || material.promptUpdatedAt !== syncedAt;
  useEffect(() => {
    if (remoteChanged && !dirty) {
      setText(material.prompt); setSynced(material.prompt); setSyncedAt(material.promptUpdatedAt);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [material.prompt, material.promptUpdatedAt]);

  const save = async (): Promise<boolean> => {
    setBusy(true); setError("");
    try {
      const r = await api.setMaterialPrompt({ materialId: material.id, prompt: text, by: "user" });
      setSynced(r.prompt); setSyncedAt(r.promptUpdatedAt);
      setSavedNote("已保存，Muse 能看到你改的提示词，下次就按这一版做。");
      onChanged?.();
      return true;
    } catch {
      setError("提示词没保存上，请检查网络后再点一次「保存提示词」。");
      return false;
    } finally { setBusy(false); }
  };
  const execute = async () => {
    if (!text.trim()) {
      setError("提示词框还是空的：先在这里写一句，或在聊天里跟 Muse 说要求，它会把提示词放进这个框。");
      return;
    }
    setError("");
    if (dirty && !(await save())) return;
    onExecute?.(text.trim());
  };
  const lastBy = material.promptBy === "user" ? "你" : material.promptBy === "claude" ? "Muse" : "";
  const boxCls = dark
    ? "bg-[#0b1220] px-3 py-4 text-white"
    : "mt-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4";
  const areaCls = dark
    ? "border-white/15 bg-white/10 text-white placeholder:text-white/40"
    : "border-[var(--border)] bg-[var(--bg)]";
  const dimCls = dark ? "text-white/60" : "text-[var(--dim)]";
  return (
    <section id={`prompt-box-${material.id}`} aria-label="修改提示词（你和 Muse 都能看、能改）" className={boxCls}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="flex items-center gap-1.5 text-base font-semibold">
          <Pencil size={17} className={dark ? "text-white/80" : "text-[var(--accent)]"} />修改提示词
        </h2>
        <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${dark ? "bg-white/10 text-white/75" : "bg-[var(--bg)] text-[var(--dim)]"}`}>
          你和 Muse 都能看、能改
        </span>
        <span className={`text-[11px] ${dimCls}`}>
          {material.prompt
            ? `最后由${lastBy || "—"}修改${material.promptUpdatedAt ? ` · ${fmtDateTime(material.promptUpdatedAt)}` : ""}`
            : "还没有提示词"}
          {dirty ? " · 有未保存修改" : ""}
        </span>
      </div>
      <p className={`mt-1.5 text-xs leading-relaxed ${dimCls}`}>
        你在聊天里跟 Muse 说修改或新建素材的要求，它会把要求整理成提示词放在这个框里，
        你能看见它要做什么；你提新要求，它会先读这里现有的提示词、改好再放回同一个框。
        你也可以直接改框里的提示词，保存后 Muse 就能看到。你只提要求、不碰这个框也可以。
      </p>
      {remoteChanged && dirty && material.prompt !== text && (
        <div className={`mt-2 rounded-xl px-3 py-2 text-sm ${dark ? "bg-[#b7791f]/25 text-[#ffd9a0]" : "border border-[#b7791f]/50 bg-[#fff7e8] text-[#7c4a21]"}`}>
          Muse 刚更新了提示词，你有没保存的修改，先不覆盖你的。
          <span className="mt-1.5 flex flex-wrap gap-1.5">
            <button type="button" className="min-h-9 rounded-lg bg-[#b7791f] px-2.5 font-medium text-white"
              onClick={() => { setText(material.prompt); setSynced(material.prompt); setSyncedAt(material.promptUpdatedAt); }}>
              看 Muse 的新版（放弃我的未保存修改）
            </button>
            <button type="button" className={`min-h-9 rounded-lg px-2.5 font-medium ${dark ? "bg-white/15 text-white" : "bg-[var(--surface)]"}`}
              onClick={() => { setSynced(material.prompt); setSyncedAt(material.promptUpdatedAt); }}>
              保留我的，继续改
            </button>
          </span>
        </div>
      )}
      <textarea {...FIELDS.setMaterialPrompt.prompt} aria-label="修改提示词（你和 Muse 都能看、能改）"
        value={text} onChange={(e) => { setText(e.target.value); setSavedNote(""); }} rows={4}
        placeholder="提示词会显示在这里。比如：把背景换成海边日落，人物保持不变，画面更明亮…你也可以直接在这里写/改，保存后 Muse 就能看到。"
        className={`mt-2 w-full resize-y rounded-xl border px-3 py-2.5 text-sm leading-relaxed ${areaCls}`} />
      {error && <p role="alert" className="mt-1.5 text-xs text-[#e0655a]">{error}</p>}
      {savedNote && !dirty && <p role="status" className={`mt-1.5 text-xs ${dimCls}`}>{savedNote}</p>}
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" disabled={busy || !dirty} onClick={() => void save()}
          className="flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-xl bg-[var(--accent)] px-3 text-sm font-semibold text-white disabled:opacity-40">
          <Save size={16} />{busy ? "保存中…" : dirty ? "保存提示词" : "提示词已保存"}
        </button>
        {onExecute && (
          <button type="button" disabled={busy} onClick={() => void execute()}
            className="flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#c73e2e] px-3 text-sm font-semibold text-white disabled:opacity-50">
            <Sparkles size={16} />{executeLabel}
          </button>
        )}
      </div>
    </section>
  );
}

// Word/PPT/Excel/PDF 等文件转成项目里可直接编辑的文档（对应格式界面）
function ConvertToDoc({ material, groupId, flash, onOpenDoc }: {
  material: Material; groupId: number; flash: (s: string) => void;
  onOpenDoc: (id: number, groupId: number) => void;
}) {
  const [busy, setBusy] = useState(false);
  const ext = fileExt(material.name).toLowerCase();
  const format: Format = ext === "ppt" || ext === "pptx" ? "pptx"
    : ext === "xls" || ext === "xlsx" ? "xlsx"
    : ext === "pdf" ? "pdf" : "docx";
  return (
    <button type="button" disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          const r = await api.generateDocumentInGroup({
            groupId, format,
            instruction: `把素材文件「${material.name}」(id=${material.id}) 转成一份可编辑的${formatLabel(format)}文档，保留它的全部内容与结构，不要编造原文没有的内容。`,
          });
          flash(`已转成可编辑文档「${r.title}」，${r.location}。`);
          onOpenDoc(r.id, r.groupId);
        } catch { flash("转换失败，请重试，或直接跟 Muse 说怎么处理这个文件。"); }
        setBusy(false);
      }}
      className="mt-3 flex min-h-12 w-full items-center justify-center gap-1.5 rounded-2xl bg-[var(--accent)] text-sm font-semibold text-white disabled:opacity-50">
      <Wand2 size={17} />{busy ? "Muse 正在转换…" : `转成可编辑的 ${formatLabel(format)} 文档`}
    </button>
  );
}

// ---------------- 文字 / Markdown / CSV 编辑界面 ----------------
function TextFileEditor({ material, flash, onSaved, onReloadLatest }: {
  material: Material; flash: (s: string) => void;
  onSaved: (version: number) => void; onReloadLatest: () => void;
}) {
  const ext = fileExt(material.name).toLowerCase();
  const isMd = ext === "md" || material.mime.includes("markdown");
  const isCsv = ext === "csv" || ext === "tsv" || material.mime.includes("csv");
  const [text, setText] = useState(material.textContent);
  const [syncedText, setSyncedText] = useState(material.textContent);
  const [syncedVersion, setSyncedVersion] = useState(material.version);
  const [preview, setPreview] = useState(false);
  const [fontSize, setFontSize] = useState(15);
  const [wrap, setWrap] = useState(true);
  const [find, setFind] = useState("");
  const [replace, setReplace] = useState("");
  const [busy, setBusy] = useState("");
  const [ask, setAsk] = useState("");
  const [askError, setAskError] = useState("");
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const dirty = text !== syncedText;
  // Muse 改了文件（版本变了）：我没在改就直接刷新到新版；在改就提示，不覆盖我的输入
  const remoteChanged = material.version !== syncedVersion;
  useEffect(() => {
    if (remoteChanged && !dirty) {
      setText(material.textContent); setSyncedText(material.textContent);
      setSyncedVersion(material.version);
      flash("Muse 已更新这个文件，界面已刷新到最新版。");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [material.version]);

  const insert = (before: string, after = "", placeholder = "文字") => {
    const el = areaRef.current;
    const start = el?.selectionStart ?? text.length;
    const end = el?.selectionEnd ?? text.length;
    const selected = text.slice(start, end) || placeholder;
    const next = text.slice(0, start) + before + selected + after + text.slice(end);
    setText(next);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + before.length, start + before.length + selected.length);
    });
  };
  const insertLine = (prefix: string) => {
    const el = areaRef.current;
    const start = el?.selectionStart ?? text.length;
    const lineStart = text.lastIndexOf("\n", start - 1) + 1;
    setText(text.slice(0, lineStart) + prefix + text.slice(lineStart));
    requestAnimationFrame(() => el?.focus());
  };
  const save = async (saveAsNew: boolean) => {
    setBusy(saveAsNew ? "另存中…" : "保存中…");
    try {
      const r = await api.updateMaterialText({
        materialId: material.id, baseVersion: syncedVersion, text, saveAsNew,
      });
      if (r.conflict) flash("文件刚被 Muse 或别处改过，你的修改没有覆盖它。点上方「查看最新版」合并后再改。");
      else {
        setSyncedText(text); setSyncedVersion(r.version);
        onSaved(r.version);
        flash(saveAsNew ? "已另存为新文件，原文件保留。" : "已保存，Muse 能看到你的最新修改。");
      }
    } catch { flash("保存失败，请检查网络后重试。"); }
    setBusy("");
  };
  const askClaude = async () => {
    if (!ask.trim()) { setAskError("先说一句要 Muse 怎么改，比如「把第二段缩短一半」。"); return; }
    if (dirty) { setAskError("你有没保存的修改，先点「保存」，Muse 才能基于你的最新版改。"); return; }
    setAskError(""); setBusy("Muse 正在改…");
    try {
      const r = await api.editTextMaterialWithClaude({ materialId: material.id, instruction: ask.trim(), prompt: ask.trim(), promptBy: "user" });
      setAsk("");
      if (r.ok) {
        setText(r.text); setSyncedText(r.text); setSyncedVersion(r.version);
        onSaved(r.version);
        flash(`Muse 改好了：${r.reply}`);
      } else flash(r.reply);
    } catch { flash("Muse 修改失败，请重试。"); }
    setBusy("");
  };
  const doReplaceAll = () => {
    if (!find) { flash("先填要查找的文字。"); return; }
    const count = text.split(find).length - 1;
    if (!count) { flash(`没找到「${find}」。`); return; }
    setText(text.split(find).join(replace));
    flash(`已替换 ${count} 处，记得点保存。`);
  };
  const csvRows = isCsv ? text.split("\n").filter((r) => r.trim()).map((r) => r.split(ext === "tsv" ? "\t" : ",")) : [];
  const addCsvRow = () => {
    const cols = csvRows[0]?.length ?? 2;
    setText(`${text.replace(/\n*$/, "\n")}${Array(cols).fill("").join(ext === "tsv" ? "\t" : ",")}\n`);
  };
  const addCsvCol = () => {
    const sep = ext === "tsv" ? "\t" : ",";
    setText(text.split("\n").map((r) => (r.trim() ? `${r}${sep}` : r)).join("\n"));
  };
  const chars = text.length;
  const lines = text ? text.split("\n").length : 0;

  const toolBtnCls = "flex min-h-10 items-center gap-1 rounded-lg px-2.5 text-sm";
  return (
    <section aria-label={`${isMd ? "Markdown" : isCsv ? "CSV" : "文字"}编辑`} className="mt-3">
      {remoteChanged && dirty && (
        <div className="mb-2 rounded-xl border border-[#b7791f]/50 bg-[#fff7e8] px-3 py-2 text-sm text-[#7c4a21]">
          Muse 刚更新了这个文件（第 {material.version} 版），你有没保存的修改，先不覆盖你的。
          <button type="button" onClick={onReloadLatest}
            className="ml-2 min-h-9 rounded-lg bg-[#b7791f] px-2.5 font-medium text-white">查看最新版（放弃我的未保存修改）</button>
        </div>
      )}
      <div className="flex flex-wrap gap-1.5" role="toolbar" aria-label="文字编辑工具">
        {isMd && <>
          <button type="button" className={`${toolBtnCls} bg-[var(--surface)]`} onClick={() => insertLine("## ")}><Heading2 size={15} />标题</button>
          <button type="button" className={`${toolBtnCls} bg-[var(--surface)]`} onClick={() => insert("**", "**")}><Bold size={15} />加粗</button>
          <button type="button" className={`${toolBtnCls} bg-[var(--surface)]`} onClick={() => insert("*", "*")}><Italic size={15} />斜体</button>
          <button type="button" className={`${toolBtnCls} bg-[var(--surface)]`} onClick={() => insertLine("- ")}><List size={15} />列表</button>
          <button type="button" className={`${toolBtnCls} bg-[var(--surface)]`} onClick={() => insertLine("> ")}><Quote size={15} />引用</button>
          <button type="button" className={`${toolBtnCls} bg-[var(--surface)]`} onClick={() => insert("`", "`", "代码")}><Code size={15} />代码</button>
          <button type="button" className={`${toolBtnCls} bg-[var(--surface)]`} onClick={() => insert("[", "](链接地址)", "链接文字")}><Link2 size={15} />链接</button>
          <button type="button" className={`${toolBtnCls} bg-[var(--surface)]`} onClick={() => setText(`${text.replace(/\n*$/, "\n\n")}| 列一 | 列二 |\n| --- | --- |\n|  |  |\n`)}>
            <Table2 size={15} />表格</button>
        </>}
        {isCsv && <>
          <button type="button" className={`${toolBtnCls} bg-[var(--surface)]`} onClick={addCsvRow}><Plus size={15} />加一行</button>
          <button type="button" className={`${toolBtnCls} bg-[var(--surface)]`} onClick={addCsvCol}><Plus size={15} />加一列</button>
          <button type="button" className={`${toolBtnCls} bg-[var(--surface)]`} onClick={() => {
            const [head, ...rest] = text.split("\n").filter((r) => r.trim());
            if (head) setText([head, ...rest.sort((a, b) => a.localeCompare(b, "zh"))].join("\n") + "\n");
          }}><List size={15} />按首列排序</button>
        </>}
        {!isMd && !isCsv && <>
          <button type="button" className={`${toolBtnCls} bg-[var(--surface)]`} onClick={() => insertLine("　　")}><Type size={15} />首行缩进</button>
          <button type="button" className={`${toolBtnCls} bg-[var(--surface)]`} onClick={() => setText(text.replace(/\n{3,}/g, "\n\n"))}>清除多余空行</button>
        </>}
        <button type="button" aria-pressed={preview} onClick={() => setPreview(!preview)}
          className={`${toolBtnCls} ${preview ? "bg-[var(--accent)] font-medium text-white" : "bg-[var(--surface)]"}`}>
          <Eye size={15} />{preview ? "回到编辑" : isCsv ? "表格预览" : "预览"}
        </button>
        <label className="flex min-h-10 items-center gap-1.5 rounded-lg bg-[var(--surface)] px-2.5 text-sm">
          字号 {fontSize}
          <input aria-label="编辑字号" type="range" min={13} max={20} value={fontSize}
            onChange={(e) => setFontSize(Number(e.target.value))} className="w-20" />
        </label>
        <button type="button" aria-pressed={wrap} onClick={() => setWrap(!wrap)}
          className={`${toolBtnCls} ${wrap ? "bg-[var(--accent)] font-medium text-white" : "bg-[var(--surface)]"}`}>自动换行</button>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <input aria-label="查找文字" value={find} onChange={(e) => setFind(e.target.value)} placeholder="查找"
          className="min-h-10 min-w-24 flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 text-sm" />
        <input aria-label="替换为" value={replace} onChange={(e) => setReplace(e.target.value)} placeholder="替换为"
          className="min-h-10 min-w-24 flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 text-sm" />
        <button type="button" onClick={doReplaceAll} className="min-h-10 shrink-0 rounded-lg bg-[var(--surface)] px-3 text-sm font-medium">全部替换</button>
        <span className="text-xs text-[var(--dim)]">{chars} 字 · {lines} 行{dirty ? " · 有未保存修改" : " · 已保存"}</span>
      </div>
      {preview ? (
        <div className="mt-2 min-h-[50dvh] rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
          {isCsv ? (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-sm">
                <tbody>
                  {csvRows.map((r, ri) => (
                    <tr key={ri}>{r.map((c, ci) => ri === 0
                      ? <th key={ci} className="border border-[var(--border)] bg-[var(--accent)] px-2.5 py-1.5 text-left font-semibold text-white">{c}</th>
                      : <td key={ci} className="border border-[var(--border)] px-2.5 py-1.5">{c}</td>)}</tr>
                  ))}
                </tbody>
              </table>
              {csvRows.length === 0 && <p className="text-sm text-[var(--dim)]">还没有数据。</p>}
            </div>
          ) : isMd ? <MarkdownPreview text={text} />
            : <p className="whitespace-pre-wrap leading-[1.85]" style={{ fontSize }}>{text || "（空文件）"}</p>}
        </div>
      ) : (
        <textarea {...FIELDS.updateMaterialText.text} ref={areaRef} aria-label="文件内容编辑" value={text} onChange={(e) => setText(e.target.value)}
          wrap={wrap ? "soft" : "off"} spellCheck={false}
          placeholder={isCsv ? "第一行是表头，列之间用逗号分开…" : "在这里直接改文字，改完点保存；也可以在下方跟 Muse 说怎么改。"}
          className="mt-2 min-h-[50dvh] w-full rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 leading-[1.85]"
          style={{ fontSize, fontFamily: isMd || isCsv ? 'ui-monospace,"PingFang SC",monospace' : undefined }} />
      )}
      <div className="sticky bottom-0 border-t border-[var(--border)] bg-[var(--bg)]/97 py-2 pb-safe backdrop-blur">
        <div className="flex gap-2">
          <button type="button" disabled={!!busy || !dirty} onClick={() => void save(false)}
            className="flex min-h-12 flex-1 items-center justify-center gap-1.5 rounded-2xl bg-[var(--accent)] text-sm font-semibold text-white disabled:opacity-40">
            <Save size={17} />{busy || (dirty ? "保存我的修改" : "已保存")}
          </button>
          <button type="button" disabled={!!busy} onClick={() => void save(true)}
            className="min-h-12 shrink-0 rounded-2xl bg-[var(--surface)] px-4 text-sm font-medium disabled:opacity-50">另存为新文件</button>
        </div>
        {askError && <p role="alert" className="pt-1.5 text-xs text-[#c73e2e]">{askError}</p>}
        <form className="mt-2 flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); void askClaude(); }}>
          <textarea {...FIELDS.editTextMaterialWithClaude.instruction} aria-label="跟 Muse 说修改要求" value={ask} onChange={(e) => setAsk(e.target.value)} rows={2}
            placeholder="跟 Muse 一起改：把第二段缩短 / 换正式语气 / 补一个结尾…（它能看到全文）"
            className="max-h-28 min-h-11 flex-1 resize-none rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-sm" />
          <button type="submit" disabled={!!busy}
            className="flex min-h-11 shrink-0 items-center gap-1 rounded-xl bg-[#c73e2e] px-4 text-sm font-medium text-white disabled:opacity-50">
            <Sparkles size={16} />让 Muse 改
          </button>
        </form>
      </div>
    </section>
  );
}

// Markdown 简单预览：标题/加粗/斜体/列表/引用/代码/链接，纯文本节点渲染不注入 HTML
function MarkdownPreview({ text }: { text: string }) {
  const inline = (s: string, keyPrefix: string): React.ReactNode[] => {
    const parts = s.split(/(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g);
    return parts.map((part, i) => {
      const key = `${keyPrefix}-${i}`;
      if (part.startsWith("**") && part.endsWith("**")) return <strong key={key}>{part.slice(2, -2)}</strong>;
      if (part.startsWith("*") && part.endsWith("*") && part.length > 2) return <em key={key}>{part.slice(1, -1)}</em>;
      if (part.startsWith("`") && part.endsWith("`")) return <code key={key} className="rounded bg-[var(--bg)] px-1">{part.slice(1, -1)}</code>;
      const link = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      if (link) return <span key={key} className="text-[var(--accent)] underline">{link[1]}</span>;
      return <span key={key}>{part}</span>;
    });
  };
  return (
    <div className="space-y-2 text-[15px] leading-[1.85]">
      {text.split("\n").map((line, i) => {
        const t = line.trim();
        if (!t) return null;
        if (t.startsWith("### ")) return <h4 key={i} className="pt-2 text-base font-bold">{inline(t.slice(4), `h${i}`)}</h4>;
        if (t.startsWith("## ")) return <h3 key={i} className="pt-2 text-lg font-bold">{inline(t.slice(3), `h${i}`)}</h3>;
        if (t.startsWith("# ")) return <h2 key={i} className="pt-2 text-xl font-bold">{inline(t.slice(2), `h${i}`)}</h2>;
        if (t.startsWith("> ")) return <blockquote key={i} className="border-l-4 border-[var(--border)] pl-3 italic text-[var(--dim)]">{inline(t.slice(2), `q${i}`)}</blockquote>;
        if (/^[-*] /.test(t)) return <p key={i} className="flex gap-2"><span>•</span><span>{inline(t.slice(2), `l${i}`)}</span></p>;
        if (/^\d+\. /.test(t)) return <p key={i}>{inline(t, `n${i}`)}</p>;
        if (/^---+$/.test(t)) return <hr key={i} className="border-[var(--border)]" />;
        return <p key={i}>{inline(t, `p${i}`)}</p>;
      })}
      {!text.trim() && <p className="text-sm text-[var(--dim)]">（空文件）</p>}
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
  const [showHelp, setShowHelp] = useState(false);
  const [notice, setNotice] = useState("");
  const flash = (s: string) => { setNotice(s); window.setTimeout(() => setNotice(""), 4200); };
  const [pendingDeleteGroup, setPendingDeleteGroup] = useState<{ id: number; title: string } | null>(null);
  const [deleteGroupError, setDeleteGroupError] = useState("");
  const [pendingClearGroup, setPendingClearGroup] = useState<{ id: number; title: string } | null>(null);
  const [clearGroupError, setClearGroupError] = useState("");
  const clearGroup = useMutation({
    mutationFn: (id: number) => api.clearGroupContents({ id }),
    onSuccess: () => {
      setPendingClearGroup(null); setClearGroupError("");
      qc.invalidateQueries({ queryKey: ["groups"] });
    },
    onError: () => setClearGroupError("清空没成功，请检查网络后再点一次「确认清空」。"),
  });
  const removeGroup = useMutation({
    mutationFn: (id: number) => api.deleteGroup({ id }),
    onSuccess: () => {
      setPendingDeleteGroup(null); setDeleteGroupError("");
      qc.invalidateQueries({ queryKey: ["groups"] });
    },
    onError: () => setDeleteGroupError("删除没成功，请检查网络后再点一次「确认删除」。"),
  });
  if (showHelp) return <HelpPage onClose={() => setShowHelp(false)} />;
  return (
    <main className="mx-auto w-full max-w-3xl px-4 pb-16">
      <section className="pt-8">
        <div className="mb-3 flex justify-end"><VersionBadge /></div>
        <h1 className="flex items-center gap-1.5 text-base font-semibold leading-snug">
          建项目，素材范例文档放一起做。
          <button type="button" aria-label="查看使用说明" onClick={() => setShowHelp(true)}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] text-sm font-semibold text-[var(--dim)]">
            ？
          </button>
        </h1>
        <p className="mt-1.5 text-sm text-[var(--dim)]">素材和范例放进项目，选格式就能生成文档。</p>
        <form className="mt-4 flex gap-2" onSubmit={(e) => {
          e.preventDefault();
          if (!groupName.trim()) { setGroupNameError("先给项目起个名字，比如「季度总结 PPT」。"); return; }
          setGroupNameError(""); createGroup.mutate(groupName.trim());
        }}>
          <input {...FIELDS.createGroup.title} aria-label="新项目名字" value={groupName} onChange={(e) => setGroupName(e.target.value)}
            placeholder="新项目名字，如：季度总结 / 产品发布"
            className="min-h-12 flex-1 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 text-sm" />
          <button type="submit" disabled={createGroup.isPending}
            className="min-h-12 shrink-0 rounded-2xl bg-[#c73e2e] px-5 text-sm font-medium text-white">新建项目</button>
        </form>
        {groupNameError && <p role="alert" className="mt-1 text-xs text-[#c73e2e]">{groupNameError}</p>}
      </section>

      {/* 首页两个并列大项：「我的项目」只放用户自建项目；
          「素材库」是另一个大项，下面放公共素材库和临时素材库，不混进我的项目。 */}
      <section aria-label="我的项目" className="mt-8">
        <h2 className="text-base font-semibold">我的项目</h2>
        <p className="mt-1 text-xs text-[var(--dim)]">你自己建的项目：素材、范例和文档放一起做。</p>
        {groups.isPending && <p className="mt-3 text-sm text-[var(--dim)]">加载中…</p>}
        {groups.isError && (
          <div className="mt-3 flex items-center gap-2 text-sm text-[var(--dim)]">
            <span>项目列表没加载出来，检查网络后重试。</span>
            <button type="button" onClick={() => groups.refetch()}
              className="min-h-9 rounded-lg bg-[var(--surface)] px-3 font-medium text-[var(--accent)]">重新加载</button>
          </div>
        )}
        {groups.data && groups.data.groups.filter((g) => !g.kind).length === 0 && (
          <p className="mt-3 text-sm text-[var(--dim)]">还没有自建项目。在上面起名新建一个，或在下面选格式直接开始（会放进素材库里的「临时素材库」）。</p>
        )}
        <ul className="mt-3 space-y-2">
          {(groups.data?.groups ?? []).filter((g) => !g.kind).map((g) => (
            <li key={g.id} className="flex items-center gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3.5">
              <button type="button" onClick={() => onOpenGroup(g.id)} className="min-w-0 flex-1 text-left">
                <span className="block truncate text-base font-semibold">{g.title}</span>
                <span className="mt-0.5 block text-xs text-[var(--dim)]">
                  {g.docCount} 份文档{g.formats.length ? `（${g.formats.map(formatLabel).join("、")}）` : ""} · {g.materialCount} 个素材/范例
                </span>
              </button>
              <RenameProject groupId={g.id} title={g.title} compact />
              <button type="button" aria-label={`删除项目 ${g.title}`}
                onClick={() => { setDeleteGroupError(""); setPendingDeleteGroup({ id: g.id, title: g.title }); }}
                className="flex min-h-11 shrink-0 items-center gap-1 rounded-full bg-[#fdf0ee] px-3 text-sm font-medium text-[#c73e2e] active:bg-[#fbe3df]">
                <Trash2 size={17} />删除</button>
            </li>
          ))}
        </ul>
      </section>

      <section aria-label="素材库" className="mt-8">
        <h2 className="text-base font-semibold">素材库</h2>
        <p className="mt-1 text-xs text-[var(--dim)]">公共素材库所有项目共同使用；临时素材库放主界面临时生成的东西。</p>
        {groups.isPending && <p className="mt-3 text-sm text-[var(--dim)]">加载中…</p>}
        <ul className="mt-3 space-y-2">
          {(groups.data?.groups ?? []).filter((g) => g.kind).map((g) => (
            <li key={g.id} className="flex items-center gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3.5">
              <button type="button" onClick={() => onOpenGroup(g.id)} className="min-w-0 flex-1 text-left">
                <span className="block truncate text-base font-semibold">{g.title}</span>
                <span className="mt-0.5 block text-xs text-[var(--dim)]">
                  {g.kind === "public" ? "所有项目共同使用 · " : "主界面临时生成的东西放这里 · "}
                  {g.docCount} 份文档{g.formats.length ? `（${g.formats.map(formatLabel).join("、")}）` : ""} · {g.materialCount} 个素材/范例
                </span>
              </button>
              {g.kind === "temp" && (
                <button type="button" aria-label={`清空${g.title}里的内容`}
                  onClick={() => { setClearGroupError(""); setPendingClearGroup({ id: g.id, title: g.title }); }}
                  className="flex min-h-11 shrink-0 items-center gap-1 rounded-full bg-[#fdf0ee] px-3 text-sm font-medium text-[#c73e2e] active:bg-[#fbe3df]">
                  <Trash2 size={17} />一键清空</button>
              )}
            </li>
          ))}
        </ul>
      </section>

      {notice && <div role="status" className="mt-4 rounded-xl bg-[var(--surface)] px-3 py-2 text-sm shadow-sm">{notice}</div>}
      <GenerateInGroup groupId={0} flash={flash}
        onChanged={() => {
          qc.invalidateQueries({ queryKey: ["groups"] });
          qc.invalidateQueries({ queryKey: ["recentGenerated"] });
        }}
        onOpenDoc={onOpenDoc}
        heading="直接生成（放进临时素材库）"
        desc="你现在在主界面：选类型、说要求，生成的文件统一放进素材库下的「临时素材库」，生成完自动切换到文件界面给你看，并写清放在哪。想让文件归到某个自建项目，先点进那个项目再生成；在公共素材库界面生成则放进公共素材库。" />

      <section aria-label="快速新建文档" className="mt-10">
        <h2 className="text-base font-semibold">快速开始：先选格式</h2>
        <p className="mt-1 text-sm text-[var(--dim)]">在主界面选格式，文档会放进素材库下的「临时素材库」并打开，不会每次新建未命名项目；想归到某个具体项目，先点进那个项目再生成。所有文档都能导出为对应格式的真实文件拿去用。</p>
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
          点开文件切换到该格式的展示+编辑界面（不用弹窗）：图片裁剪 Cropper.js（MIT）、
          标注画布 Konva（MIT）、视频用手机系统原生播放器（苹果 iOS 自带播放器 / 安卓系统全屏，也可下载到手机用本地播放器打开）、
          音频波形 WaveSurfer.js（BSD-3）、Word 生成 docx（MIT）、PDF 生成 jsPDF + html-to-image（MIT）、
          PPT/Excel 按 OOXML 开放规范生成。详细清单见项目内 OPEN-SOURCE.md。
        </p>
      </section>
      
      {pendingDeleteGroup && (
        <ConfirmDeleteDialog
          title={`删除整个项目「${pendingDeleteGroup.title}」？`}
          message="这个项目里的文档、素材和范例都会一起删除，删了不能恢复。"
          busy={removeGroup.isPending} error={deleteGroupError}
          onCancel={() => setPendingDeleteGroup(null)}
          onConfirm={() => removeGroup.mutate(pendingDeleteGroup.id)} />
      )}
      {pendingClearGroup && (
        <ConfirmDeleteDialog
          title={`一键清空「${pendingClearGroup.title}」？`}
          message="里面的文档、素材和范例都会清空，项目本身保留。清空了不能恢复；想留下的先多选复制或移动到其他项目。"
          confirmLabel="确认清空"
          busy={clearGroup.isPending} error={clearGroupError}
          onCancel={() => setPendingClearGroup(null)}
          onConfirm={() => clearGroup.mutate(pendingClearGroup.id)} />
      )}
    </main>
  );
}

// ---------------- 工作台 ----------------
type Tab = "doc" | "materials" | "chat";
function Workspace({ projectId, onBack, onPreviewMaterial }: {
  projectId: number; onBack: () => void; onPreviewMaterial: PreviewMaterialFn;
}) {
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

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ["project", projectId] });
    qc.invalidateQueries({ queryKey: ["recentGenerated"] });
  };
  const flash = (s: string) => { setNotice(s); window.setTimeout(() => setNotice(""), 4200); };

  const generate = useMutation({
    mutationFn: () => api.generate({
      projectId, instruction: instruction.trim(), region, focusMaterialId, promptBy: "user",
    }),
    onSuccess: (r) => {
      setInstruction(""); setRegion(null); setFocusMaterialId(null); setDrawMode(false);
      flash(r.reply); invalidate();
    },
    onError: () => flash("生成失败，请重试。"),
  });
  // 按提示词框里的提示词让 Muse 改这份文档（提示词已在框里，双方都看得见）
  const generateByPrompt = useMutation({
    mutationFn: (prompt: string) => api.generate({
      projectId, instruction: prompt, region, focusMaterialId, prompt, promptBy: "user",
    }),
    onSuccess: (r) => {
      setRegion(null); setFocusMaterialId(null); setDrawMode(false);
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
  // 这份文档登记的素材镜像：文档的修改提示词框存在它上面，工作台下方显示
  const docMirror = materials.find((m) =>
    m.meta.generatedDoc && Number(m.meta.sourceDocProjectId ?? 0) === projectId) ?? null;
  const matMap = useMemo(() => new Map(materials.map((m) => [m.id, m])), [materials]);

  if (query.isPending) return (
    <main className="mx-auto w-full max-w-6xl px-3 pt-safe">
      <div className="py-2"><BackButton label="返回项目" onClick={onBack} /></div>
      <p className="py-16 text-center text-sm text-[var(--dim)]">打开文档中…</p>
    </main>
  );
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
    void api.cloudTask({ projectId, groupId: data.project.groupId, instruction: `针对素材「${m.name}」(id=${m.id})：${text}`, materialId: m.id, taskKind: kind, prompt: text, promptBy: "user" })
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

  // 编辑一块内容 / 编辑媒体素材：切换到整页编辑界面（不用弹窗），返回键回文档
  if (editingBlock && doc) {
    return (
      <BlockEditor doc={doc} page={editingBlock.page} index={editingBlock.index} format={format}
        onClose={() => setEditingBlock(null)}
        onSave={(fn) => { mutateDoc(fn); setEditingBlock(null); }}
        onDelete={() => { mutateDoc((d) => { d.pages[editingBlock.page]!.blocks.splice(editingBlock.index, 1); }); setEditingBlock(null); }}
        onDuplicate={() => {
          mutateDoc((d) => {
            const blocks = d.pages[editingBlock.page]!.blocks;
            const copy = JSON.parse(JSON.stringify(blocks[editingBlock.index])) as Block;
            blocks.splice(editingBlock.index + 1, 0, copy);
          });
          setEditingBlock(null); flash("已复制这一块，放在它下面。");
        }} />
    );
  }
  if (editorMaterial && (mediaKind(editorMaterial) === "image" || mediaKind(editorMaterial) === "video" || mediaKind(editorMaterial) === "audio")) {
    return (
      <FilePage view={{
        materialId: editorMaterial.id,
        groupId: data.project.groupId, groupTitle: data.project.groupTitle,
        groupKind: data.project.groupTitle === "临时素材库" ? "temp" : data.project.groupTitle === "公共素材库" ? "public" : "",
        projectId, location: `放在项目「${data.project.groupTitle}」里`, note: "", generated: false,
      }} onBack={() => { setEditorMaterial(null); invalidate(); }}
        onOpenDoc={() => { setEditorMaterial(null); }} />
    );
  }

  return (
    <div className="mx-auto flex min-h-screen w-full max-w-6xl flex-col">
      <header className="sticky top-0 z-30 border-b border-[var(--border)] bg-[var(--bg)]/95 px-3 pt-safe backdrop-blur">
        <div className="flex items-center gap-2 py-2">
          <BackButton label="返回项目" onClick={onBack} />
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
          <MaterialsPanel projectId={projectId} groupId={data.project.groupId}
            groupTitle={data.project.groupTitle}
            groupKind={data.project.groupTitle === "临时素材库" ? "temp" : data.project.groupTitle === "公共素材库" ? "public" : ""}
            materials={materials} format={format} onPreview={onPreviewMaterial}
            onChanged={invalidate} flash={flash}
            onInsert={insertMaterial}
            onEdit={(m) => setEditorMaterial(m)}
            onFocus={(m) => { setFocusMaterialId(m.id); setTab("doc"); inputRef.current?.focus(); }}
          />
        </aside>

        <section className={`${tab === "doc" ? "block" : "hidden"} min-w-0 lg:block`} aria-label="文档预览">
          {!doc ? (
            <EmptyDoc format={format} materials={materials}
              projectId={projectId} groupId={data.project.groupId} flash={flash}
              onPick={(s) => { setInstruction(s); inputRef.current?.focus(); }}
              onBlank={() => saveDoc(ensureDoc())}
              onInsertImage={(id) => addBlock("image", id)}
              onGoMaterials={() => setTab("materials")}
              onGenerateMedia={() => setPanel("generate")} />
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
          {docMirror ? (
            <PromptBox key={docMirror.id} material={docMirror} onChanged={invalidate}
              executeLabel={generateByPrompt.isPending ? "Muse 正在按提示词改…" : "按这个提示词让 Muse 改"}
              onExecute={(p) => generateByPrompt.mutate(p)} />
          ) : (
            <section aria-label="修改提示词" className="mt-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
              <h2 className="flex items-center gap-1.5 text-base font-semibold">
                <Pencil size={17} className="text-[var(--accent)]" />修改提示词
              </h2>
              <p className="mt-1.5 text-xs leading-relaxed text-[var(--dim)]">
                这份文档生成第一版后，这里会出现一个你和 Muse 都能看、能改的提示词框：
                你提要求，Muse 把要求整理成提示词放在框里再执行；你也可以亲手改提示词。
              </p>
            </section>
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

function EmptyDoc({ format, materials, projectId, groupId, flash, onPick, onBlank, onInsertImage, onGoMaterials, onGenerateMedia }: {
  format: Format; materials: Material[]; projectId: number; groupId: number;
  flash: (s: string) => void;
  onPick: (s: string) => void; onBlank: () => void;
  onInsertImage: (materialId: number) => void;
  onGoMaterials: () => void; onGenerateMedia: () => void;
}) {
  const [uploading, setUploading] = useState(false);
  const imageMaterials = materials.filter((m) => m.kind === "material" && mediaKind(m) === "image");
  const uploadImage = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file || uploading) return;
    setUploading(true);
    try {
      const prepared = await prepareFile(file);
      const r = await api.uploadMaterial({
        projectId, groupId, kind: "material", name: prepared.name, mime: prepared.mime,
        dataBase64: await fileToBase64(prepared.blob), textContent: "", meta: {},
      });
      onInsertImage(r.id);
      flash("图片已放进这份图片/海报，可以在下方跟 Muse 说怎么排版、加什么字。");
    } catch (e) {
      flash(e instanceof Error && e.message ? e.message : "图片上传失败，请重试。");
    } finally { setUploading(false); }
  };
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
        {format === "image"
          ? "这是一份图片/海报版面，还没放内容。可以直接上传一张图片放进来、从素材里选一张、让 Muse 生成一张，或在下方交代要求做海报。"
          : materials.length
            ? `已传 ${materials.length} 个文件。在下方跟 Muse 说要生成什么，它会用素材、照范例来做。`
            : "可以先去「素材/范例」上传手头的文字、照片、视频、声音和一份范例，再在下方交代要求；也可以直接说要求从零生成。"}
      </p>
      {format === "image" && (
        <div className="mt-5 flex flex-col items-center gap-3">
          <div className="flex flex-wrap justify-center gap-2">
            <label aria-disabled={uploading}
              className={`flex min-h-11 items-center gap-1.5 rounded-full bg-[#c73e2e] px-5 text-sm font-medium text-white ${uploading ? "opacity-50" : "cursor-pointer"}`}>
              <Upload size={16} />{uploading ? "上传中…" : "上传图片放进来"}
              <input type="file" disabled={uploading} className="hidden" aria-label="上传图片放进海报"
                accept="image/*"
                onChange={(e) => { void uploadImage(e.target.files); e.target.value = ""; }} />
            </label>
            <button type="button" onClick={onGenerateMedia}
              className="flex min-h-11 items-center gap-1.5 rounded-full bg-[var(--accent)] px-5 text-sm font-medium text-white">
              <ImagePlus size={16} />生成一张图片
            </button>
          </div>
          {imageMaterials.length > 0 && (
            <div className="w-full">
              <p className="text-xs text-[var(--dim)]">或点一张素材图片放进来：</p>
              <div className="mt-2 flex flex-wrap justify-center gap-2">
                {imageMaterials.slice(0, 12).map((m) => (
                  <button key={m.id} type="button" aria-label={`把素材图片 ${m.name} 放进海报`}
                    onClick={() => onInsertImage(m.id)}
                    className="w-20 overflow-hidden rounded-lg border border-[var(--border)]">
                    <MaterialImage m={m} alt={m.name} className="h-16 w-full object-cover" loading="lazy" />
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
      <div className="mt-5 flex flex-col items-center gap-2">
        {format !== "image" && (
          <button type="button" onClick={onGoMaterials}
            className="flex min-h-11 items-center gap-1.5 rounded-full bg-[#c73e2e] px-5 text-sm font-medium text-white">
            <FolderUp size={16} />先去上传素材/范例
          </button>
        )}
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

// 文档里的视频块：页面内边下边播，另有「选择播放器」——
// 系统播放器全屏，或用自己装的播放器 App（安卓弹系统选择、苹果按常见播放器给入口）。
function VideoBlock({ material: m }: { material: Material }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [chooserOpen, setChooserOpen] = useState(false);
  const [notice, setNotice] = useState("");
  const trimStart = Number(m.meta.trimStart ?? 0);
  const trimEnd = Number(m.meta.trimEnd ?? 0);
  return (
    <div>
      <video ref={videoRef}
        src={trimStart > 0 || trimEnd > 0 ? `${m.url}#t=${trimStart},${trimEnd || ""}` : m.url}
        controls playsInline preload="metadata" className="w-full rounded-lg bg-black" aria-label={m.name} />
      <button type="button" aria-expanded={chooserOpen} aria-label={`选择播放器播放 ${m.name}`}
        onClick={() => setChooserOpen(!chooserOpen)}
        className="mt-1.5 flex min-h-10 items-center gap-1 rounded-lg bg-neutral-100 px-2.5 text-xs font-medium">
        <Clapperboard size={14} />选择播放器（系统播放器 / 我装的播放器 App，边下边播）{chooserOpen ? "▴" : "▾"}
      </button>
      {notice && <p role="status" className="mt-1.5 text-xs leading-relaxed text-neutral-500">{notice}</p>}
      {chooserOpen && (
        <div className="mt-2 rounded-xl bg-neutral-50 p-2.5">
          <PlayerChooser material={m}
            onPlayInline={() => { void videoRef.current?.play().catch(() => setNotice("没能开始播放，点视频中间的播放键。")); }}
            onSystemPlayer={() => {
              void playInSystemPlayer(videoRef.current).then((ok) => {
                if (!ok) setNotice("这台手机的内嵌网页没放行全屏系统播放器，可以展开「用我装的播放器 App 播放」，或直接点视频播放键看。");
              });
            }} />
        </div>
      )}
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
          <MaterialImage m={m} alt={b.caption || m.name} className="w-full rounded-lg object-cover" />
        ) : b.type === "video" ? (
          <VideoBlock material={m} />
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

// 编辑一块内容：切换到整页界面（不用弹窗），上面改、下面保存/复制/删除。
// 表格是格子编辑（加行/加列/删行/删列/合计行），列表逐条编辑可排序缩进。
function BlockEditor({ doc, page, index, format, onClose, onSave, onDelete, onDuplicate }: {
  doc: Doc; page: number; index: number; format: Format;
  onClose: () => void; onSave: (fn: (d: Doc) => void) => void;
  onDelete: () => void; onDuplicate: () => void;
}) {
  const block = doc.pages[page]!.blocks[index]!;
  const [text, setText] = useState(block.text);
  const [items, setItems] = useState<string[]>(block.items.length ? [...block.items] : [""]);
  const [rows, setRows] = useState<string[][]>(
    block.rows.length ? block.rows.map((r) => [...r]) : [["列一", "列二"], ["", ""]]);
  const [caption, setCaption] = useState(block.caption);
  const [widthPct, setWidthPct] = useState(block.widthPct);
  const [align, setAlign] = useState(block.align);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const typeLabel = block.type === "heading" ? "标题" : block.type === "paragraph" ? "段落"
    : block.type === "bullets" ? (format === "mindmap" ? "思维导图分支" : "列表")
    : block.type === "table" ? "表格" : block.type === "quote" ? "引用"
    : block.type === "callout" ? "提示框" : block.type === "image" ? "图片"
    : block.type === "video" ? "视频" : block.type === "audio" ? "音频" : "内容";
  const cols = Math.max(1, ...rows.map((r) => r.length));
  const setCell = (ri: number, ci: number, v: string) =>
    setRows(rows.map((r, i) => i === ri
      ? Array.from({ length: cols }, (_, j) => (j === ci ? v : r[j] ?? ""))
      : r));
  const addSumRow = () => {
    const sumRow = Array.from({ length: cols }, (_, ci) => {
      if (ci === 0) return "合计";
      const nums = rows.slice(1).map((r) => Number(r[ci])).filter((n) => Number.isFinite(n));
      return nums.length ? String(Math.round(nums.reduce((a, b) => a + b, 0) * 100) / 100) : "";
    });
    setRows([...rows, sumRow]);
  };
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-3xl flex-col px-4 pb-10">
      <header className="sticky top-0 z-30 -mx-4 border-b border-[var(--border)] bg-[var(--bg)]/95 px-4 pt-safe backdrop-blur">
        <div className="flex items-center gap-2 py-2">
          <BackButton label="返回文档" onClick={onClose} />
          <h1 className="min-w-0 flex-1 truncate text-base font-semibold">
            编辑{typeLabel} · {formatLabel(format)}第 {page + 1} 页
          </h1>
        </div>
      </header>
      <p className="mt-3 text-sm leading-relaxed text-[var(--dim)]">
        在这里自己改，保存后回到文档；也可以返回文档在下方跟 Muse 说让它改，
        你改的内容 Muse 随时看得到，它改完文档界面自动刷新。
      </p>
      {(block.type === "paragraph" || block.type === "heading" || block.type === "quote" || block.type === "callout") && (
        <>
          <textarea aria-label="文字内容" value={text} onChange={(e) => setText(e.target.value)}
            rows={block.type === "heading" ? 2 : 10} autoFocus
            className="mt-3 w-full rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 text-[15px] leading-[1.85]" />
          <p className="mt-1 text-xs text-[var(--dim)]">{text.length} 字</p>
        </>
      )}
      {block.type === "bullets" && (
        <div className="mt-3 space-y-2">
          {items.map((item, i) => (
            <div key={i} className="flex items-center gap-1.5">
              <span className="shrink-0 text-[var(--dim)]">•</span>
              <input aria-label={`第 ${i + 1} 条`} value={item}
                onChange={(e) => setItems(items.map((x, j) => (j === i ? e.target.value : x)))}
                placeholder={format === "mindmap" ? "分支，如：市场 / 规模 / 增长" : "一条内容"}
                className="min-h-11 min-w-0 flex-1 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 text-sm"
                style={{ marginLeft: `${Math.min(4, Math.floor((item.match(/^\s*/)?.[0].length ?? 0) / 2)) * 14}px` }} />
              <button type="button" aria-label={`第 ${i + 1} 条上移`} disabled={i === 0}
                onClick={() => { const next = [...items]; [next[i - 1], next[i]] = [next[i]!, next[i - 1]!]; setItems(next); }}
                className="flex min-h-10 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--surface)] disabled:opacity-30"><ArrowUp size={15} /></button>
              <button type="button" aria-label={`第 ${i + 1} 条下移`} disabled={i === items.length - 1}
                onClick={() => { const next = [...items]; [next[i + 1], next[i]] = [next[i]!, next[i + 1]!]; setItems(next); }}
                className="flex min-h-10 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--surface)] disabled:opacity-30"><ArrowDown size={15} /></button>
              {format === "mindmap" && (
                <button type="button" aria-label={`第 ${i + 1} 条缩进一级`}
                  onClick={() => setItems(items.map((x, j) => (j === i ? `  ${x}` : x)))}
                  className="min-h-10 shrink-0 rounded-lg bg-[var(--surface)] px-2 text-xs">缩进</button>
              )}
              <button type="button" aria-label={`删除第 ${i + 1} 条`}
                onClick={() => setItems(items.length > 1 ? items.filter((_, j) => j !== i) : [""])}
                className="flex min-h-10 w-9 shrink-0 items-center justify-center rounded-lg bg-[#fdf0ee] text-[#c73e2e]"><Trash2 size={15} /></button>
            </div>
          ))}
          <button type="button" onClick={() => setItems([...items, ""])}
            className="flex min-h-11 items-center gap-1 rounded-xl bg-[var(--surface)] px-3 text-sm font-medium">
            <Plus size={16} />加一条
          </button>
        </div>
      )}
      {block.type === "table" && (
        <div className="mt-3">
          <div className="overflow-x-auto rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-2">
            <table className="w-full border-collapse text-sm">
              <tbody>
                {rows.map((r, ri) => (
                  <tr key={ri}>
                    {Array.from({ length: cols }, (_, ci) => (
                      <td key={ci} className="border border-[var(--border)] p-0">
                        <input aria-label={`第 ${ri + 1} 行第 ${ci + 1} 列${ri === 0 ? "（表头）" : ""}`}
                          value={r[ci] ?? ""} onChange={(e) => setCell(ri, ci, e.target.value)}
                          className={`min-h-11 w-full min-w-20 px-2.5 ${ri === 0 ? "bg-[var(--accent)] font-semibold text-white" : "bg-transparent"}`} />
                      </td>
                    ))}
                    <td className="w-10 border border-[var(--border)] p-0">
                      <button type="button" aria-label={`删除第 ${ri + 1} 行`} disabled={rows.length <= 1}
                        onClick={() => setRows(rows.filter((_, j) => j !== ri))}
                        className="flex min-h-11 w-10 items-center justify-center text-[#c73e2e] disabled:opacity-30"><Trash2 size={15} /></button>
                    </td>
                  </tr>
                ))}
                <tr>
                  {Array.from({ length: cols }, (_, ci) => (
                    <td key={ci} className="border border-[var(--border)] p-0">
                      <button type="button" aria-label={`删除第 ${ci + 1} 列`} disabled={cols <= 1}
                        onClick={() => setRows(rows.map((r) => r.filter((_, j) => j !== ci)))}
                        className="flex min-h-9 w-full items-center justify-center text-xs text-[#c73e2e] disabled:opacity-30">删列</button>
                    </td>
                  ))}
                  <td className="border border-[var(--border)]" />
                </tr>
              </tbody>
            </table>
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            <button type="button" onClick={() => setRows([...rows, Array(cols).fill("")])}
              className="flex min-h-11 items-center gap-1 rounded-xl bg-[var(--surface)] px-3 text-sm font-medium"><Plus size={16} />加一行</button>
            <button type="button" onClick={() => setRows(rows.map((r) => [...Array.from({ length: cols }, (_, j) => r[j] ?? ""), ""]))}
              className="flex min-h-11 items-center gap-1 rounded-xl bg-[var(--surface)] px-3 text-sm font-medium"><Plus size={16} />加一列</button>
            <button type="button" onClick={addSumRow}
              className="min-h-11 rounded-xl bg-[var(--surface)] px-3 text-sm font-medium">加合计行（数字列求和）</button>
          </div>
          <p className="mt-1.5 text-xs text-[var(--dim)]">第一行是表头。数字写纯数字，合计行会自动求和。</p>
        </div>
      )}
      {(block.type === "image" || block.type === "video" || block.type === "audio") && (
        <div className="mt-3 space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <label className="block text-sm">说明文字
            <input aria-label="说明文字" value={caption} onChange={(e) => setCaption(e.target.value)}
              className="mt-1 min-h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3" /></label>
          <label className="flex items-center gap-2 text-sm">宽度 {widthPct}%
            <input aria-label="宽度百分比" type="range" min={25} max={100} value={widthPct}
              onChange={(e) => setWidthPct(Number(e.target.value))} className="flex-1" /></label>
          <p className="text-xs leading-relaxed text-[var(--dim)]">
            {block.type === "image" ? "图片本身的裁剪/调色/标注：返回文档点图片下方的「编辑图片」，会切换到图片编辑界面。"
              : block.type === "video" ? "视频的剪切/截帧/字幕：返回文档点视频下方的「编辑视频」，会切换到视频编辑界面。"
              : "音频的裁剪/音量/淡入淡出：返回文档点音频下方的「编辑音频」，会切换到音频编辑界面。"}
          </p>
        </div>
      )}
      {block.type === "divider" && (
        <p className="mt-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 text-sm text-[var(--dim)]">这是一条分隔线，没有文字可改。可以复制或删除它。</p>
      )}
      <div className="mt-4 flex items-center gap-2 text-sm">
        <span className="text-[var(--dim)]">对齐</span>
        {([["left", "左对齐"], ["center", "居中"], ["right", "右对齐"]] as const).map(([a, label]) => (
          <button key={a} type="button" aria-pressed={align === a} onClick={() => setAlign(a)}
            className={`min-h-10 rounded-lg px-3 ${align === a ? "bg-[var(--accent)] font-medium text-white" : "bg-[var(--surface)]"}`}>{label}</button>
        ))}
      </div>
      {confirmDelete ? (
        <ConfirmDeleteDialog title={`删除这一块${typeLabel}？`} message="删了不能恢复，文档其他内容不受影响。"
          onCancel={() => setConfirmDelete(false)} onConfirm={onDelete} />
      ) : (
        <div className="sticky bottom-0 mt-5 border-t border-[var(--border)] bg-[var(--bg)]/97 py-2 pb-safe backdrop-blur">
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="min-h-12 shrink-0 rounded-2xl bg-[var(--surface)] px-4 text-sm">取消</button>
            <button type="button" onClick={onDuplicate} className="min-h-12 shrink-0 rounded-2xl bg-[var(--surface)] px-4 text-sm">复制一块</button>
            <button type="button" onClick={() => setConfirmDelete(true)}
              className="min-h-12 shrink-0 rounded-2xl bg-[#fdf0ee] px-4 text-sm font-medium text-[#c73e2e]">删除</button>
            <button type="button" className="min-h-12 flex-1 rounded-2xl bg-[var(--accent)] text-sm font-semibold text-white"
              onClick={() => onSave((d) => {
                const b = d.pages[page]!.blocks[index]!;
                b.text = text; b.caption = caption; b.widthPct = widthPct; b.align = align;
                b.items = items.map((x) => x.replace(/\s+$/, "")).filter((x) => x.trim());
                b.rows = rows.map((r) => Array.from({ length: cols }, (_, j) => r[j] ?? ""))
                  .filter((r) => r.some((c) => c.trim()));
              })}>保存并返回文档</button>
          </div>
        </div>
      )}
    </main>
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
  // 手机照片动辄 1200 万–4800 万像素。整张解码再转 base64 会在手机网页里
  // 占几百 MB 内存，系统会直接把页面回收（表现为上传时突然退回聊天室）。
  // 所以：照片先在解码时就缩到长边 2048 内再上传，画质足够文档用；
  // HEIC/HEIF 一律转 JPEG（否则文档导出和 Muse 看图都不认）。
  const isImage = file.type.startsWith("image/") || /\.(heic|heif|jpe?g|png|webp)$/i.test(file.name);
  const isHeic = /hei[cf]/i.test(file.type) || /\.(heic|heif)$/i.test(file.name);
  const keepAsIs = /gif|svg/i.test(file.type) || /\.(gif|svg)$/i.test(file.name); // 动图/矢量图不转码
  if (isImage && !keepAsIs && (isHeic || file.size > 700_000)) {
    let bmp: ImageBitmap | null = null;
    try {
      // resizeWidth 让解码器边解码边缩小，不必先把整张原图放进内存；
      // 不支持该参数的浏览器会抛错，退回普通解码。
      try {
        bmp = await createImageBitmap(file, { resizeWidth: 2048, resizeQuality: "high" });
      } catch {
        bmp = await createImageBitmap(file);
      }
      const scale = Math.min(1, 2048 / Math.max(bmp.width, bmp.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bmp.width * scale));
      canvas.height = Math.max(1, Math.round(bmp.height * scale));
      canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
      bmp.close(); bmp = null; // 立刻释放解码位图，别等垃圾回收
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.85));
      canvas.width = 0; canvas.height = 0;
      if (blob) return { blob, mime: "image/jpeg", name: file.name.replace(/\.[^.]+$/, ".jpg") };
    } catch { /* 转码失败走下面 */ } finally { bmp?.close(); }
    if (file.size > 12 * 1024 * 1024) {
      throw new Error(`「${file.name}」太大且没法在手机上缩小，先在相册里裁剪或截图后再传。`);
    }
  }
  return { blob: file, mime: file.type || "application/octet-stream", name: file.name };
}

function MaterialsPanel({ projectId, groupId = 0, groupTitle = "", groupKind = "", materials, format, onChanged, flash, onInsert, onEdit, onFocus, onPreview }: {
  projectId: number; groupId?: number; groupTitle?: string; groupKind?: string;
  materials: Material[]; format: Format;
  onChanged: () => void; flash: (s: string) => void;
  onInsert: (m: Material) => void; onEdit: (m: Material) => void; onFocus: (m: Material) => void;
  onPreview: PreviewMaterialFn;
}) {
  const [busy, setBusy] = useState("");
  const [linkOpen, setLinkOpen] = useState(false);
  // 多选：选中多个素材后复制/移动到另一项目（公共/临时/自建之间），或批量删除
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [targetGroupId, setTargetGroupId] = useState(0);
  const [transferBusy, setTransferBusy] = useState(false);
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
  const [bulkError, setBulkError] = useState("");
  const groupsQuery = useQuery({ queryKey: ["groups"], queryFn: () => api.listGroups({}) });
  const targetGroups = (groupsQuery.data?.groups ?? []).filter((g) => g.id !== groupId);
  const toggleSelect = (id: number) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const exitSelect = () => { setSelectMode(false); setSelected(new Set()); setBulkError(""); };
  const doTransfer = async (mode: "copy" | "move") => {
    if (!selected.size) { setBulkError("先勾选要处理的素材。"); return; }
    if (!targetGroupId) { setBulkError("先选要复制/移动到哪个项目。"); return; }
    setTransferBusy(true); setBulkError("");
    try {
      const r = await api.transferMaterials({ materialIds: [...selected], targetGroupId, mode });
      const targetTitle = targetGroups.find((g) => g.id === targetGroupId)?.title ?? "目标项目";
      flash(mode === "copy"
        ? `已复制 ${r.count} 个素材到「${targetTitle}」，原素材保留。`
        : `已移动 ${r.count} 个素材到「${targetTitle}」。`);
      exitSelect(); onChanged();
    } catch { setBulkError("操作没成功，请检查网络后重试。"); }
    finally { setTransferBusy(false); }
  };
  const upload = async (kind: "material" | "example", files: FileList | null) => {
    if (!files?.length || busy) return;
    // 先把 FileList 抄成数组再处理：选图器返回后原列表可能被清空
    const picked = Array.from(files);
    let ok = 0;
    for (const file of picked) {
      if (file.size > 45 * 1024 * 1024) { flash(`「${file.name}」超过 45MB，太大了，先压缩或剪短再传。`); continue; }
      try {
        setBusy(`处理「${file.name}」中…`);
        const prepared = await prepareFile(file);
        const text = /^(image|video|audio)\//.test(file.type) ? "" : await extractText(file);
        setBusy(`上传「${file.name}」中…`);
        await api.uploadMaterial({
          projectId, groupId, kind, name: prepared.name, mime: prepared.mime,
          dataBase64: await fileToBase64(prepared.blob), textContent: text, meta: {},
        });
        ok++;
      } catch (e) {
        flash(e instanceof Error && e.message ? e.message : `「${file.name}」上传失败，请重试。`);
      }
      // 一张一张来，中间歇一下让手机回收上一张的内存，别连着占满
      await new Promise((r) => setTimeout(r, 60));
    }
    setBusy(""); onChanged();
    if (ok > 0) flash(kind === "example" ? "范例已上传，Muse 会照它的版式和风格做。" : "素材已上传，跟 Muse 说怎么用。");
  };
  const section = (kind: "material" | "example", title: string, desc: string, color: string) => {
    const list = materials.filter((m) => m.kind === kind);
    // 按文件格式分类（文档/图片/视频/音频/表格/文字/其他），类内保持原顺序
    const groups = FILE_CATEGORIES
      .map((c) => ({ ...c, items: list.filter((m) => materialCategory(m) === c.id) }))
      .filter((c) => c.items.length > 0);
    return (
      <section className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)]" aria-label={title}>
        <div className="flex items-center gap-1.5 px-2.5 pt-2">
          <h3 className="min-w-0 flex-1 truncate text-sm font-semibold" style={{ color }}>
            {title}{list.length > 0 && <span className="ml-1 text-xs font-normal text-[var(--dim)]">{list.length} 个</span>}
          </h3>
          {kind === "material" && list.length > 0 && (
            <button type="button" aria-pressed={selectMode}
              onClick={() => { if (selectMode) exitSelect(); else setSelectMode(true); }}
              className={`min-h-9 shrink-0 rounded-lg px-2.5 text-xs font-medium ${selectMode ? "bg-[var(--accent)] text-white" : "bg-[var(--bg)]"}`}>
              {selectMode ? "退出多选" : "多选"}
            </button>
          )}
          <label aria-disabled={!!busy}
            className={`flex min-h-9 shrink-0 items-center gap-1 rounded-lg px-2.5 text-xs font-medium text-white ${busy ? "cursor-default opacity-50" : "cursor-pointer"}`}
            style={{ background: color }}>
            <Upload size={14} />{busy ? "上传中…" : "上传"}
            <input type="file" multiple disabled={!!busy} className="hidden" aria-label={`上传${title}`}
              accept="image/*,video/*,audio/*,.txt,.md,.csv,.json,.pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.html"
              onChange={(e) => { void upload(kind, e.target.files); e.target.value = ""; }} />
          </label>
        </div>
        <p className="px-2.5 pb-1.5 pt-0.5 text-[11px] leading-snug text-[var(--dim)]">{desc}</p>
        {list.length === 0 && <p className="px-2.5 pb-2.5 text-xs text-[var(--dim)]">还没有{title}。</p>}
        {/* 文件列表：一行一个文件、按格式分类，不用缩略图；点一行切换到该文件的展示+编辑界面 */}
        {groups.map((g) => (
          <div key={g.id}>
            <h4 className="flex items-center gap-1.5 bg-[var(--bg)] px-2.5 py-1 text-[11px] font-semibold text-[var(--dim)]">
              {g.label}<span className="font-normal">{g.items.length}</span>
            </h4>
            <ul className="divide-y divide-[var(--border)]">
              {g.items.map((m) => (
                <MaterialCard key={m.id} m={m} isExample={kind === "example"}
                  selectMode={selectMode} selected={selected.has(m.id)}
                  onToggleSelect={() => toggleSelect(m.id)}
                  onPreview={() => {
                    const pub = (groupsQuery.data?.groups ?? []).find((x) => x.kind === "public");
                    onPreview(m, m.meta.publicShared && pub
                      ? { id: pub.id, title: pub.title, kind: "public", projectId: projectId || null }
                      : { id: groupId, title: groupTitle, kind: groupKind, projectId: projectId || null });
                  }}
                  onInsert={() => onInsert(m)} onEdit={() => onEdit(m)} onFocus={() => onFocus(m)}
                  onDelete={async () => { await api.deleteMaterial({ materialId: m.id }); onChanged(); }} />
              ))}
            </ul>
          </div>
        ))}
      </section>
    );
  };
  return (
    <div className="space-y-3">
      {busy && <p role="status" className="rounded-xl bg-[var(--surface)] px-3 py-2 text-sm">{busy}</p>}
      {section("material", "素材", "要放进文档的内容，各种格式都可以；本项目生成的图片、文档、视频、音频也自动放这里。点一行打开编辑，行尾「？」看详情。", "#1e3a5f")}
      {section("example", "范例", "想照着做的样子，Muse 照版式、结构和语气做，不当素材抄进文档。PDF 范例建议同时传一页截图。", "#2e7d6b")}
      {selectMode && (
        <section aria-label="多选操作" className="rounded-2xl border border-[var(--accent)] bg-[var(--surface)] p-3">
          <p className="text-sm font-semibold">已选 {selected.size} 个素材</p>
          <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
            可复制或移动到公共素材库、临时素材库或自建项目，也可批量删除。
            公共素材库共用的素材要到公共素材库里管理，这里不能选。
          </p>
          <label className="mt-2 block text-sm">目标项目
            <select aria-label="复制或移动到的目标项目" value={targetGroupId}
              onChange={(e) => setTargetGroupId(Number(e.target.value))}
              className="mt-1 min-h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 text-sm">
              <option value={0}>请选择项目…</option>
              {targetGroups.map((g) => <option key={g.id} value={g.id}>{g.title}</option>)}
            </select>
          </label>
          <div className="mt-2 flex flex-wrap gap-1.5">
            <button type="button" disabled={transferBusy} onClick={() => void doTransfer("copy")}
              className="min-h-11 rounded-xl bg-[var(--accent)] px-4 text-sm font-medium text-white disabled:opacity-50">复制到所选项目</button>
            <button type="button" disabled={transferBusy} onClick={() => void doTransfer("move")}
              className="min-h-11 rounded-xl bg-[var(--bg)] px-4 text-sm font-medium disabled:opacity-50">移动到所选项目</button>
            <button type="button" disabled={transferBusy}
              onClick={() => { if (!selected.size) { setBulkError("先勾选要删除的素材。"); return; } setBulkError(""); setConfirmBulkDelete(true); }}
              className="flex min-h-11 items-center gap-1 rounded-xl bg-[#fdf0ee] px-4 text-sm font-medium text-[#c73e2e] disabled:opacity-50">
              <Trash2 size={16} />删除所选</button>
            <button type="button" onClick={exitSelect}
              className="min-h-11 rounded-xl bg-[var(--bg)] px-4 text-sm">取消</button>
          </div>
          {bulkError && <p role="alert" className="mt-2 text-xs text-[#c73e2e]">{bulkError}</p>}
        </section>
      )}
      {confirmBulkDelete && (
        <ConfirmDeleteDialog
          title={`删除选中的 ${selected.size} 个素材？`}
          message="删了不能恢复。已经放进文档里的内容不受影响。"
          busy={transferBusy} error={bulkError}
          onCancel={() => setConfirmBulkDelete(false)}
          onConfirm={async () => {
            setTransferBusy(true); setBulkError("");
            try {
              const r = await api.deleteMaterials({ materialIds: [...selected] });
              flash(`已删除 ${r.count} 个素材。`);
              setConfirmBulkDelete(false); exitSelect(); onChanged();
            } catch { setBulkError("删除没成功，请检查网络后再点一次「确认删除」。"); }
            finally { setTransferBusy(false); }
          }} />
      )}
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

// 文件类型/扩展名/时间等详细列表信息
function fileExt(name: string): string {
  const m = name.match(/\.([A-Za-z0-9]{1,10})$/);
  return m ? m[1]!.toUpperCase() : "";
}
function materialTypeLabel(m: Material): string {
  if (m.meta.generatedDoc) return `${formatLabel(String(m.meta.docFormat ?? ""))}文档`;
  const ext = fileExt(m.name);
  const kind = mediaKind(m);
  const base = kind === "image" ? "图片" : kind === "video" ? "视频"
    : kind === "audio" ? "音频" : kind === "text" ? "文字"
    : ext === "PDF" ? "PDF 文档" : ext === "DOC" || ext === "DOCX" ? "Word 文档"
    : ext === "PPT" || ext === "PPTX" ? "PPT 演示文稿"
    : ext === "XLS" || ext === "XLSX" ? "Excel 表格" : "文件";
  return ext && !base.includes(ext) ? `${base} · ${ext}` : base;
}
function fmtDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
// 一行列表里的时间：只显示时间本身，不写「生成于/上传于」；
// 今天只显示时分，今年显示月-日，往年带年份；完整时间在「？」详情里。
function fmtShortTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  const now = new Date();
  if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()) {
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  if (d.getFullYear() === now.getFullYear()) return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
// 文件名不带扩展名（扩展名单独以 MP4/PDF 这样的徽标显示）
function nameWithoutExt(name: string): string {
  const stripped = name.replace(/\.[A-Za-z0-9]{1,10}$/, "");
  return stripped || name;
}
// 文件列表按格式分类，顺序固定，避免列表太乱
const FILE_CATEGORIES = [
  { id: "doc", label: "文档" },
  { id: "image", label: "图片" },
  { id: "video", label: "视频" },
  { id: "audio", label: "音频" },
  { id: "sheet", label: "表格" },
  { id: "text", label: "文字" },
  { id: "other", label: "其他" },
] as const;
function materialCategory(m: Material): (typeof FILE_CATEGORIES)[number]["id"] {
  const ext = fileExt(m.name);
  if (ext === "XLS" || ext === "XLSX" || ext === "CSV" || ext === "TSV") return "sheet";
  if (m.meta.generatedDoc) {
    const f = String(m.meta.docFormat ?? "");
    if (f === "image") return "image";
    if (f === "video") return "video";
    if (f === "audio") return "audio";
    if (f === "xlsx" || f === "csv") return "sheet";
    if (f === "markdown" || f === "text") return "text";
    return "doc";
  }
  const kind = mediaKind(m);
  if (kind === "image" || kind === "video" || kind === "audio") return kind;
  if (kind === "doc") return "doc";
  if (kind === "text") return "text";
  return "other";
}

// 文件列表行：一行一个文件、高度压到最小，一屏能显示很多个。
// 一行只放常用信息：图标 + 文件名（不带扩展名、限宽截断只露前面几个字）
// + 格式徽标（如 MP4，不再写「视频」）+ 时间（只显示时间，不写「生成于」）
// + 大小 + 常用按钮（编辑/放进文档或让 Muse 用）+ 行尾「？」。
// 装不下的详细信息（完整文件名、类型、完整时间、版本、来源、删除）
// 点「？」在行下方展开。点行本身切换到该文件的展示+编辑界面。
function MaterialCard({ m, isExample, selectMode = false, selected = false, onToggleSelect, onPreview, onInsert, onEdit, onFocus, onDelete }: {
  m: Material; isExample: boolean;
  selectMode?: boolean; selected?: boolean; onToggleSelect?: () => void;
  onPreview: () => void;
  onInsert: () => void; onEdit: () => void; onFocus: () => void; onDelete: () => void;
}) {
  const kind = mediaKind(m);
  const linked = m.meta.linkedFrom ? String(m.meta.linkedFrom) : "";
  const publicShared = !!m.meta.publicShared;
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [detailOpen, setDetailOpen] = useState(false);
  const generatedAt = typeof m.meta.generatedAt === "string" ? m.meta.generatedAt : "";
  const isGenerated = !!(m.meta.generated || m.meta.cloudResult || m.meta.generatedDoc);
  const stamp = generatedAt || m.createdAt;
  const timeLabel = isGenerated
    ? `生成于 ${fmtDateTime(stamp)}`
    : `上传于 ${fmtDateTime(m.createdAt)}`;
  const updatedLabel = m.updatedAt !== m.createdAt && m.updatedAt !== stamp
    ? `更新于 ${fmtDateTime(m.updatedAt)}` : "";
  const sourceLabel = m.meta.generatedDoc ? "本项目生成的文档"
    : m.meta.cloudResult ? "Muse 云端生成"
    : m.meta.generated ? "Muse 生成"
    : linked ? `引用自${linked}`
    : publicShared ? "公共素材库共用"
    : isExample ? "范例" : "";
  const Icon = kind === "image" ? FileImage : kind === "video" ? FileVideo
    : kind === "audio" ? FileAudio
    : fileExt(m.name) === "XLS" || fileExt(m.name) === "XLSX" || fileExt(m.name) === "CSV" ? FileSpreadsheet
    : kind === "text" || m.meta.generatedDoc ? FileText : File;
  const ext = fileExt(m.name)
    || (m.meta.generatedDoc ? formatLabel(String(m.meta.docFormat ?? "")).toUpperCase() : "");
  const isMedia = kind === "image" || kind === "video" || kind === "audio";
  const iconBtn = "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--bg)] text-[var(--accent)] active:bg-[var(--border)]";
  return (
    <li className={selected ? "bg-[#e8f0f8]" : ""}>
      <div className="flex h-11 items-center gap-1 px-2">
        {selectMode && (
          <label className="flex w-8 shrink-0 cursor-pointer items-center justify-center"
            aria-label={`选择素材 ${m.name}`}>
            <input type="checkbox" aria-label={`选择素材 ${m.name}`} className="h-5 w-5"
              checked={selected} disabled={publicShared}
              onChange={() => onToggleSelect?.()} />
          </label>
        )}
        <button type="button" title={m.name}
          aria-label={selectMode ? `${selected ? "取消选择" : "选择"} ${m.name}` : `打开文件 ${m.name}`}
          onClick={() => { if (selectMode) { if (!publicShared) onToggleSelect?.(); } else onPreview(); }}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left">
          <Icon size={17} className="shrink-0 text-[var(--accent)]" />
          <span className="max-w-[9rem] truncate text-sm font-medium leading-tight min-[480px]:max-w-[13rem] lg:max-w-[18rem]">
            {nameWithoutExt(m.name)}
          </span>
          {ext && (
            <span className="shrink-0 rounded bg-[var(--bg)] px-1 py-0.5 text-[10px] font-semibold leading-none text-[var(--dim)]">
              {ext}
            </span>
          )}
        </button>
        <span className="shrink-0 text-[11px] tabular-nums text-[var(--dim)]" title={timeLabel}>
          {fmtShortTime(stamp)}
        </span>
        <span className="shrink-0 text-[11px] tabular-nums text-[var(--dim)]">
          {fmtSize(m.size).replace(" ", "")}
        </span>
        {/* 点文件名就进入展示+编辑界面；右边按钮是下载该文件，不再放编辑按钮 */}
        {!selectMode && (m.url || m.textContent) && (
          <button type="button" aria-label={`下载 ${m.name}`} title="下载该文件"
            onClick={async () => {
              try {
                if (m.url) downloadBlob(await (await fetch(m.url)).blob(), m.name);
                else downloadBlob(new Blob([m.textContent], { type: m.mime || "text/plain" }), m.name);
              } catch { setDeleteError("下载没成功，请检查网络后重试。"); setDetailOpen(true); }
            }} className={iconBtn}><Download size={15} /></button>
        )}
        {!selectMode && !isExample && isMedia && (
          <button type="button" aria-label={`把 ${m.name} 放进文档`} title="放进文档"
            onClick={onInsert} className={iconBtn}><Plus size={16} /></button>
        )}
        {!selectMode && !isExample && !isMedia && (
          <button type="button" aria-label={`让 Muse 用 ${m.name}`} title="让 Muse 用它"
            onClick={onFocus} className={iconBtn}><Wand2 size={15} /></button>
        )}
        <button type="button" aria-expanded={detailOpen}
          aria-label={`${detailOpen ? "收起" : "查看"} ${m.name} 的详细信息`}
          title="详细信息"
          onClick={() => setDetailOpen(!detailOpen)}
          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full border text-sm font-semibold leading-none ${detailOpen ? "border-[var(--accent)] bg-[var(--accent)] text-white" : "border-[var(--border)] text-[var(--dim)]"}`}>
          ?
        </button>
      </div>
      {detailOpen && (
        <div className="border-t border-[var(--border)] bg-[var(--bg)]/60 px-3 py-2 text-xs leading-relaxed text-[var(--dim)]">
          <p className="break-all text-[13px] font-medium text-[var(--text)]">{m.name}</p>
          <p className="mt-0.5">
            {materialTypeLabel(m)} · {timeLabel}
            {updatedLabel ? ` · ${updatedLabel}` : ""}
            {` · ${fmtSize(m.size)}`}
            {m.version > 1 ? ` · 第 ${m.version} 版` : ""}
            {sourceLabel ? ` · ${sourceLabel}` : ""}
            {publicShared && sourceLabel !== "公共素材库共用" ? " · 公共素材库共用" : ""}
            {m.mime ? ` · ${m.mime}` : ""}
          </p>
          {deleteError && <p role="alert" className="text-[#c73e2e]">{deleteError}</p>}
          {!!m.meta.generatedDoc && (
            <p className="text-[#2e7d6b]">已登记为素材，新建文档时可直接采用它</p>
          )}
          {isExample && (
            <p className="flex items-center gap-1"><BookOpenCheck size={14} />Muse 会照这个范例做</p>
          )}
          {m.textContent && kind === "text" && !m.meta.generatedDoc && (
            <p className="mt-0.5 line-clamp-2">{m.textContent.slice(0, 200)}</p>
          )}
          {!selectMode && (
            <div className="mt-1.5 flex flex-wrap gap-1.5" role="toolbar" aria-label={`${m.name} 操作`}>
              {!isExample && isMedia && (
                <button type="button" onClick={onInsert} className="min-h-9 rounded-lg bg-[var(--surface)] px-3">放进文档</button>
              )}
              {!isExample && !isMedia && (
                <button type="button" onClick={onFocus} className="min-h-9 rounded-lg bg-[var(--surface)] px-3">让 Muse 用它</button>
              )}
              {!publicShared && (
                <button type="button" aria-label={`删除 ${m.name}`}
                  onClick={() => { setDeleteError(""); setConfirmingDelete(true); }}
                  className="ml-auto flex min-h-9 items-center gap-1 rounded-lg bg-[#fdf0ee] px-3 font-medium text-[#c73e2e] active:bg-[#fbe3df]">
                  <Trash2 size={15} />删除</button>
              )}
            </div>
          )}
        </div>
      )}
      {confirmingDelete && (
        <ConfirmDeleteDialog
          title={`删除「${m.name}」？`}
          message="删了不能恢复。已经放进文档里的内容不受影响。"
          busy={deleting} error={deleteError}
          onCancel={() => setConfirmingDelete(false)}
          onConfirm={async () => {
            setDeleting(true); setDeleteError("");
            try { await onDelete(); setConfirmingDelete(false); }
            catch { setDeleteError("删除没成功，请检查网络后再点一次「确认删除」。"); }
            finally { setDeleting(false); }
          }} />
      )}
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
  const [scriptTitle, setScriptTitle] = useState("");
  const project = useQuery({ queryKey: ["project", projectId], queryFn: () => api.getProject({ id: projectId }) });
  const images = (project.data?.data?.materials ?? []).filter((m) => m.kind === "material" && mediaKind(m) === "image");
  const [picked, setPicked] = useState<number[]>([]);

  const run = async () => {
    if (!text.trim()) { setTextError("先描述要生成什么。"); return; }
    setTextError("");
    setBusy(true); setPreview(null); setScript("");
    try {
      if (mode === "image") {
        const r = await api.generateImageMaterial({ projectId, groupId, instruction: text.trim(), orientation: "landscape", prompt: text.trim(), promptBy: "user" });
        flash(`图片「${r.name}」生成好了，${r.location}，自动切换到文件界面给你看。`); onChanged(); close();
      } else if (mode === "music" || mode === "effect" || mode === "voice") {
        const r = await api.composeAudio({ projectId, instruction: text.trim(), mode });
        if (mode === "voice") {
          setScript(r.script); setScriptTitle(r.title); flash("朗读稿已写好，点试听；要真人感语音可用云端生成。");
        } else {
          const { synthNotes } = await import("./editors");
          const blob = await synthNotes(r.notes.map((n) => ({ ...n, wave: n.wave as OscillatorType })), r.tempo);
          setPreview({ url: URL.createObjectURL(blob), name: `${r.title}.wav`, blob });
          flash(r.reply);
        }
        onChanged();
      } else if (mode === "video") {
        const r = await api.cloudTask({ projectId, groupId, instruction: `从零生成一段新视频：${text.trim()}`, materialId: null, taskKind: "video-generate", prompt: text.trim(), promptBy: "user" });
        flash(r.message); onChanged(); close();
      } else {
        if (!picked.length) { flash("先勾选要用到的图片。"); setBusy(false); return; }
        const names = images.filter((m) => picked.includes(m.id)).map((m) => `「${m.name}」(id=${m.id})`).join("、");
        const r = await api.cloudTask({
          projectId, groupId, materialId: picked[0] ?? null, taskKind: "video-generate",
          instruction: `用这些图片生成视频（图生视频）：${names}。要求：${text.trim()}。逐张用 exportMaterialBase64 取图。`,
          prompt: text.trim(), promptBy: "user",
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
                    <MaterialImage m={m} alt={m.name} className="h-16 w-full object-cover" />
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
                dataBase64: await fileToBase64(preview.blob), textContent: "", meta: { generated: true }, prompt: text.trim(), promptBy: "user" });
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
                await api.uploadMaterial({ projectId, groupId, kind: "material", name: `${(scriptTitle || "朗读稿").replace(/[\\/:*?"<>|\s]+/g, "")}朗读稿.txt`, mime: "text/plain",
                  dataBase64: await fileToBase64(new Blob([script], { type: "text/plain" })), textContent: script, meta: { generated: true }, prompt: text.trim(), promptBy: "user" });
                flash("朗读稿已存为素材。"); onChanged();
              }}>保存朗读稿</button>
            <button type="button" className="min-h-11 rounded-xl bg-[var(--accent)] px-4 text-sm font-medium text-white"
              onClick={async () => {
                const r = await api.cloudTask({ projectId, groupId, materialId: null, taskKind: "audio-generate",
                  instruction: `把这段文字生成自然的中文语音音频：${script}`, prompt: text.trim(), promptBy: "user" });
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


// 按所在界面生成：主界面（groupId=0）→临时素材库；自建项目→该项目；
// 公共素材库→公共素材库。结果放进相应目录当素材，不新建项目；
// 文档生成在相应目录里并登记为素材，可被新文档采用。
type GenKind = "image" | "video" | "audio" | Format;
function GenerateInGroup({ groupId, heading, desc, flash, onChanged, onOpenDoc }: {
  groupId: number; heading: string; desc: string;
  flash: (s: string) => void; onChanged: () => void;
  onOpenDoc: (id: number, groupId: number) => void;
}) {
  const [kind, setKind] = useState<GenKind>("image");
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [lastDoc, setLastDoc] = useState<{ id: number; title: string; groupId: number } | null>(null);
  const kinds: [GenKind, string][] = [
    ["image", "图片素材"], ["pdf", "PDF 文档"], ["pptx", "PPT"], ["docx", "Word"],
    ["xlsx", "Excel"], ["markdown", "Markdown"], ["text", "纯文本"], ["csv", "CSV"],
    ["mindmap", "思维导图"], ["video", "视频素材"], ["audio", "音频素材"],
  ];
  const run = async () => {
    if (!text.trim()) { setError("先说一句要生成什么，比如「生成一张海边日落的图片」。"); return; }
    setError(""); setBusy(true); setLastDoc(null);
    try {
      const instruction = text.trim();
      if (kind === "image") {
        const r = await api.generateImageMaterial({ projectId: 0, groupId, instruction, orientation: "landscape", prompt: instruction, promptBy: "user" });
        flash(`图片「${r.name}」生成好了，${r.location}，自动切换到文件界面给你看。`);
      } else if (kind === "video" || kind === "audio") {
        const r = await api.cloudTask({
          projectId: 0, groupId, materialId: null,
          taskKind: kind === "video" ? "video-generate" : "audio-generate",
          instruction: kind === "video" ? `从零生成一段新视频：${instruction}` : `从零生成一段新音频：${instruction}`,
          prompt: instruction, promptBy: "user",
        });
        flash(r.message);
      } else {
        const r = await api.generateDocumentInGroup({ groupId, format: kind, instruction, prompt: instruction, promptBy: "user" });
        setLastDoc({ id: r.id, title: r.title, groupId: r.groupId });
        flash(`「${r.title}」生成好了，${r.location}，自动切换到文件界面给你看。`);
      }
      setText(""); onChanged();
    } catch {
      setError("生成失败，请检查网络后重试。");
    } finally { setBusy(false); }
  };
  return (
    <section aria-label={heading} className="mt-6 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
      <h2 className="flex items-center gap-1.5 text-base font-semibold"><Sparkles size={17} className="text-[var(--accent)]" />{heading}</h2>
      <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">{desc}</p>
      <div className="mt-3 flex flex-wrap gap-1.5" role="tablist" aria-label="生成类型">
        {kinds.map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={kind === k} onClick={() => setKind(k)}
            className={`min-h-10 rounded-xl px-3 text-sm ${kind === k ? "bg-[var(--accent)] font-medium text-white" : "bg-[var(--bg)]"}`}>
            {label}
          </button>
        ))}
      </div>
      <form className="mt-3 flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); void run(); }}>
        <textarea {...FIELDS.generateImageMaterial.instruction} aria-label="生成要求" value={text}
          onChange={(e) => setText(e.target.value)} rows={2}
          placeholder={kind === "image" ? "描述图片：马云两只手托着腮帮子，正在思考…"
            : kind === "video" ? "描述视频：无人机航拍城市夜景，10 秒…"
            : kind === "audio" ? "描述音频：一段轻快的钢琴音乐 / 亲切的中文旁白…"
            : "说要求：根据素材生成一份…，照范例的版式…"}
          className="max-h-28 min-h-11 flex-1 resize-none rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-sm" />
        <button type="submit" disabled={busy}
          className="flex min-h-11 shrink-0 items-center gap-1 rounded-xl bg-[#c73e2e] px-4 text-sm font-medium text-white disabled:opacity-50">
          <Send size={16} />{busy ? "生成中…" : "生成"}
        </button>
      </form>
      {error && <p role="alert" className="mt-2 text-xs text-[#c73e2e]">{error}</p>}
      {busy && <p role="status" className="mt-2 text-xs text-[var(--dim)]">Muse 正在生成，稍等一下…</p>}
      {lastDoc && (
        <button type="button" onClick={() => onOpenDoc(lastDoc.id, lastDoc.groupId)}
          className="mt-3 min-h-11 rounded-xl bg-[var(--accent)] px-4 text-sm font-medium text-white">
          打开刚生成的「{lastDoc.title}」
        </button>
      )}
    </section>
  );
}

// 项目文件列表里的文档行：和素材行一样一行一个、高度压到最小，
// 图标 + 标题（限宽截断）+ 格式徽标 + 时间 +「？」详情（状态/版本/删除）。
function DocFileRow({ d, onOpen, onDelete }: {
  d: { id: number; title: string; format: string; version: number; hasDoc: boolean; updatedAt: string };
  onOpen: () => void; onDelete: () => void;
}) {
  const [detailOpen, setDetailOpen] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState("");
  const Icon = FORMAT_ICON[d.format] ?? FileText;
  const ext = (FORMAT_INFO.find((f) => f.id === d.format)?.ext ?? d.format).toUpperCase();
  return (
    <li>
      <div className="flex h-11 items-center gap-1 px-2">
        <button type="button" title={d.title} aria-label={`打开文档 ${d.title}`} onClick={onOpen}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left">
          <Icon size={17} className="shrink-0 text-[var(--accent)]" />
          <span className="max-w-[10.5rem] truncate text-sm font-medium leading-tight min-[480px]:max-w-[13rem] lg:max-w-[18rem]">
            {nameWithoutExt(d.title)}
          </span>
          <span className="shrink-0 rounded bg-[var(--bg)] px-1 py-0.5 text-[10px] font-semibold leading-none text-[var(--dim)]">
            {ext}
          </span>
        </button>
        <span className="shrink-0 text-[11px] tabular-nums text-[var(--dim)]" title={fmtDateTime(d.updatedAt)}>
          {fmtShortTime(d.updatedAt)}
        </span>
        {/* 点文件名进入编辑/展示；右边按钮是下载该文档 */}
        <button type="button" aria-label={`下载文档 ${d.title}`} title="下载该文档"
          disabled={downloading}
          onClick={async () => {
            setDownloading(true); setDownloadError("");
            try {
              const r = await api.getProject({ id: d.id });
              const data = r.data;
              if (!data?.project.doc) { setDownloadError("这份文档还没内容，点文件名进去生成后再下载。"); setDetailOpen(true); return; }
              const doc = data.project.doc as Doc;
              const matMap = new Map(data.materials.map((m) => [m.id, m as Material]));
              const { toCsv, toDocx, toMarkdown, toOpml, toPptx, toText, toXlsx } = await import("./exporters");
              const name = (doc.title || d.title).replace(/[\\/:*?"<>|]/g, " ");
              if (d.format === "docx") downloadBlob(await toDocx(doc, matMap), `${name}.docx`);
              else if (d.format === "pptx") downloadBlob(await toPptx(doc, matMap), `${name}.pptx`);
              else if (d.format === "xlsx") downloadBlob(await toXlsx(doc, matMap), `${name}.xlsx`);
              else if (d.format === "markdown") downloadBlob(new Blob([toMarkdown(doc, matMap)], { type: "text/markdown" }), `${name}.md`);
              else if (d.format === "text") downloadBlob(new Blob([toText(doc)], { type: "text/plain" }), `${name}.txt`);
              else if (d.format === "csv") downloadBlob(new Blob([toCsv(doc)], { type: "text/csv" }), `${name}.csv`);
              else if (d.format === "mindmap") downloadBlob(new Blob([toOpml(doc)], { type: "text/x-opml" }), `${name}.opml`);
              else if (d.format === "video" || d.format === "audio") {
                const media = data.materials.filter((m) => mediaKind(m as Material) === d.format);
                const m = media[media.length - 1];
                if (!m?.url) { setDownloadError(`还没有${d.format === "video" ? "视频" : "音频"}成片，点文件名进去生成后再下载。`); setDetailOpen(true); return; }
                downloadBlob(await (await fetch(m.url)).blob(), m.name);
              } else {
                // PDF/图片版面要在文档界面里按页面渲染导出；列表里先下载 Markdown 内容
                downloadBlob(new Blob([toMarkdown(doc, matMap)], { type: "text/markdown" }), `${name}.md`);
              }
            } catch { setDownloadError("下载没成功，请检查网络后重试。"); setDetailOpen(true); }
            finally { setDownloading(false); }
          }}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--bg)] text-[var(--accent)] active:bg-[var(--border)] disabled:opacity-50">
          <Download size={15} />
        </button>
        <button type="button" aria-expanded={detailOpen}
          aria-label={`${detailOpen ? "收起" : "查看"}文档 ${d.title} 的详细信息`}
          title="详细信息" onClick={() => setDetailOpen(!detailOpen)}
          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full border text-sm font-semibold leading-none ${detailOpen ? "border-[var(--accent)] bg-[var(--accent)] text-white" : "border-[var(--border)] text-[var(--dim)]"}`}>
          ?
        </button>
      </div>
      {detailOpen && (
        <div className="border-t border-[var(--border)] bg-[var(--bg)]/60 px-3 py-2 text-xs leading-relaxed text-[var(--dim)]">
          <p className="break-all text-[13px] font-medium text-[var(--text)]">{d.title}</p>
          <p className="mt-0.5">
            {formatLabel(d.format)}文档 · {d.hasDoc ? "已生成，可导出" : "还没内容，点开添加"}
            {` · 第 ${d.version} 版 · 更新于 ${fmtDateTime(d.updatedAt)}`}
          </p>
          {(d.format === "pdf" || d.format === "image") && (
            <p>列表里的下载按钮下载 Markdown 内容；要 PDF/图片版面，点文件名进文档后用「导出」。</p>
          )}
          {downloadError && <p role="alert" className="text-[#c73e2e]">{downloadError}</p>}
          <div className="mt-1.5 flex flex-wrap gap-1.5" role="toolbar" aria-label={`${d.title} 操作`}>
            <button type="button" aria-label={`删除文档 ${d.title}`} onClick={onDelete}
              className="ml-auto flex min-h-9 items-center gap-1 rounded-lg bg-[#fdf0ee] px-3 font-medium text-[#c73e2e] active:bg-[#fbe3df]">
              <Trash2 size={15} />删除</button>
          </div>
        </div>
      )}
    </li>
  );
}

// ---------------- 项目视图（文件列表在上 + 生成/新建在下） ----------------
function GroupView({ groupId, onBack, onOpenDoc, onPreviewMaterial }: {
  groupId: number; onBack: () => void; onOpenDoc: (id: number) => void;
  onPreviewMaterial: PreviewMaterialFn;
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
    qc.invalidateQueries({ queryKey: ["recentGenerated"] });
  };
  const createDoc = useMutation({
    mutationFn: (format: Format) => api.createProject({ format, title: "", groupId }),
    onSuccess: (r) => { invalidate(); onOpenDoc(r.id); },
  });
  const [pendingDeleteDoc, setPendingDeleteDoc] = useState<{ id: number; title: string } | null>(null);
  const [deleteDocError, setDeleteDocError] = useState("");
  const [pendingClear, setPendingClear] = useState(false);
  const [clearError, setClearError] = useState("");
  const clearContents = useMutation({
    mutationFn: () => api.clearGroupContents({ id: groupId }),
    onSuccess: (r) => {
      setPendingClear(false); setClearError(""); invalidate();
      flash(`已一键清空：${r.clearedDocs} 份文档、${r.clearedMaterials} 个素材/范例。项目本身保留。`);
    },
    onError: () => setClearError("清空没成功，请检查网络后再点一次「确认清空」。"),
  });
  const removeDoc = useMutation({
    mutationFn: (id: number) => api.deleteProject({ id }),
    onSuccess: () => { setPendingDeleteDoc(null); setDeleteDocError(""); invalidate(); },
    onError: () => setDeleteDocError("删除没成功，请检查网络后再点一次「确认删除」。"),
  });
  const data = query.data?.data ?? null;
  if (query.isPending) return (
    <main className="mx-auto w-full max-w-4xl px-4 pt-safe">
      <div className="py-2"><BackButton label="返回项目列表" onClick={onBack} /></div>
      <p className="py-16 text-center text-sm text-[var(--dim)]">打开项目中…</p>
    </main>
  );
  if (!data) return (
    <main className="px-4 py-16 text-center">
      <p className="text-sm text-[var(--dim)]">项目不存在。</p>
      <button type="button" onClick={onBack} className="mt-4 min-h-11 rounded-xl bg-[var(--accent)] px-5 text-white">返回</button>
    </main>
  );
  return (
    <main className="mx-auto w-full max-w-4xl px-4 pb-16">
      {/* 顶栏吸顶：项目名不大于外层「万象工坊」标题，返回按钮滚到哪都看得见、点得到 */}
      <header className="sticky top-0 z-30 -mx-4 border-b border-[var(--border)] bg-[var(--bg)]/95 px-4 pt-safe backdrop-blur">
        <div className="flex items-center gap-2 py-2">
          <BackButton label="返回项目列表" onClick={onBack} />
          <h1 className="min-w-0 flex-1 truncate text-base font-semibold leading-snug">{data.group.title}</h1>
          <VersionBadge />
        </div>
      </header>
      <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1">
        <p className="min-w-0 flex-1 text-xs leading-snug text-[var(--dim)]">
          {data.group.kind === "public"
            ? "公共素材库：所有项目共同使用，不能删除、不能一键清空。"
            : data.group.kind === "temp"
              ? "临时素材库：主界面临时生成的东西放这里，不能删除，可一键清空。"
              : "素材、范例和文档都在这个项目里；公共素材库的素材这里也能用。"}
        </p>
        {data.group.kind === "temp" && (
          <button type="button" aria-label="一键清空临时素材库里的内容"
            onClick={() => { setClearError(""); setPendingClear(true); }}
            className="flex min-h-9 shrink-0 items-center gap-1 rounded-full bg-[#fdf0ee] px-3 text-xs font-medium text-[#c73e2e] active:bg-[#fbe3df]">
            <Trash2 size={15} />一键清空</button>
        )}
        {data.group.kind !== "public" && data.group.kind !== "temp" && (
          <RenameProject groupId={groupId} title={data.group.title} compact />
        )}
      </div>
      {notice && <div role="status" className="mt-2 rounded-xl bg-[var(--surface)] px-3 py-2 text-sm shadow-sm">{notice}</div>}
      {/* 文件列表放在最上面：这个项目里的全部文件都在这里，
          文档一行一个，素材/范例按格式分类一行一个；生成、新建入口在列表下面。 */}
      <section aria-label="文件列表" className="mt-3">
        <h2 className="text-base font-semibold">
          文件列表
          <span className="ml-1.5 text-xs font-normal text-[var(--dim)]">
            共 {data.documents.length + data.materials.length} 个
          </span>
        </h2>
        {data.documents.length > 0 && (
          <div className="mt-2 overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)]">
            <h3 className="flex items-center gap-1.5 bg-[var(--bg)] px-2.5 py-1 text-[11px] font-semibold text-[var(--dim)]">
              文档<span className="font-normal">{data.documents.length}</span>
            </h3>
            <ul className="divide-y divide-[var(--border)]">
              {data.documents.map((d) => (
                <DocFileRow key={d.id} d={d} onOpen={() => onOpenDoc(d.id)}
                  onDelete={() => { setDeleteDocError(""); setPendingDeleteDoc({ id: d.id, title: d.title }); }} />
              ))}
            </ul>
          </div>
        )}
        <div className="mt-3">
          <MaterialsPanel projectId={0} groupId={groupId} groupTitle={data.group.title} groupKind={data.group.kind}
            materials={data.materials as Material[]}
            format="pptx" onPreview={onPreviewMaterial} onChanged={invalidate} flash={flash}
            onInsert={() => flash("打开一份文档后，在素材下方点「放进文档」，或跟 Muse 说把哪张照片放进哪份文档。")}
            onEdit={(m) => onPreviewMaterial(m, { id: groupId, title: data.group.title, kind: data.group.kind })}
            onFocus={(m) => onPreviewMaterial(m, { id: groupId, title: data.group.title, kind: data.group.kind })} />
        </div>
        {data.documents.length === 0 && data.materials.length === 0 && (
          <p className="mt-2 text-sm text-[var(--dim)]">这个项目里还没有文件。在下面让 Muse 生成、选格式新建文档，或点素材旁的「上传」传文件进来。</p>
        )}
      </section>
      <GenerateInGroup groupId={groupId} flash={flash} onChanged={invalidate}
        onOpenDoc={(id) => onOpenDoc(id)}
        heading={data.group.kind === "public" ? "在公共素材库里生成"
          : data.group.kind === "temp" ? "在临时素材库里生成" : "在当前项目里生成"}
        desc={data.group.kind === "public"
          ? "你现在在公共素材库界面：选类型、说要求，生成的文件就放进公共素材库，所有项目都能取用；生成完自动切换到文件界面给你看。"
          : data.group.kind === "temp"
            ? "你现在在临时素材库界面：选类型、说要求，生成的文件就放进临时素材库；生成完自动切换到文件界面给你看。想长期留下的，之后可多选移动到自建项目。"
            : `你现在在项目「${data.group.title}」里：选类型、说要求，生成的文件就放进这个项目当素材，不会新建项目；生成的文档也会登记为素材，之后新建其他文档时可以直接采用它。生成完自动切换到文件界面给你看。`} />
      <section aria-label="新建文档" className="mt-6">
        <h3 className="text-sm font-semibold">新建文档（选格式）</h3>
        <p className="mt-1 text-xs text-[var(--dim)]">点格式会新建一份对应文档并打开它（「图片」是海报/配图版面，打开后可上传或生成图片放进去）。想传照片、文件作素材，用上面文件列表里素材旁的「上传」。</p>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {FORMAT_INFO.map((f) => (
            <button key={f.id} type="button" disabled={createDoc.isPending} onClick={() => createDoc.mutate(f.id)}
              className="min-h-11 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3.5 text-sm font-medium">
              + {f.label}
            </button>
          ))}
        </div>
      </section>
      {pendingClear && (
        <ConfirmDeleteDialog
          title="一键清空「临时素材库」？"
          message="里面的文档、素材和范例都会清空，项目本身保留。清空了不能恢复；想留下的先多选复制或移动到其他项目。"
          confirmLabel="确认清空"
          busy={clearContents.isPending} error={clearError}
          onCancel={() => setPendingClear(false)}
          onConfirm={() => clearContents.mutate()} />
      )}
      {pendingDeleteDoc && (
        <ConfirmDeleteDialog
          title={`删除文档「${pendingDeleteDoc.title}」？`}
          message="只删这一份文档，项目素材库和范例库不受影响。删了不能恢复。"
          busy={removeDoc.isPending} error={deleteDocError}
          onCancel={() => setPendingDeleteDoc(null)}
          onConfirm={() => removeDoc.mutate(pendingDeleteDoc.id)} />
      )}
    </main>
  );
}
