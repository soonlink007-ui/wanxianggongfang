// 媒体编辑器（双通道之一：用户自己点选操作；另一通道是跟 Muse 说话改）。
// 开源组件：Cropper.js（MIT，裁剪）、Konva（MIT，标注画布）、
// WaveSurfer.js（BSD-3，音频波形）。视频播放不用 JS 播放器库，见 VideoEditor 说明。
import { useEffect, useRef, useState } from "react";
import Cropper from "cropperjs";
import "cropperjs/dist/cropper.css";
import Konva from "konva";
import WaveSurfer from "wavesurfer.js";
import {
ArrowLeft, Camera, Check, Crop, FlipHorizontal2, FlipVertical2, Mic, Pause, PenLine, Play,
RotateCcw, RotateCw, Scissors, SlidersHorizontal, Sparkles, Type, Volume2, VolumeX, ZoomIn, ZoomOut,
} from "lucide-react";
import { fmtTime, type Material } from "./types";
import { PlayerChooser, playInSystemPlayer } from "./player-chooser";
import { materialImageDataUrl } from "./material-image";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
const FIELDS = actionFields<typeof Actions>();

export type SaveFn = (blob: Blob, name: string, saveAsNew: boolean) => Promise<void>;

// 文件编辑界面：点开文件就切换到这个整页界面（不用弹窗，手机弹窗太小），
// 上面展示内容、下面是编辑工具；左上角返回键回到上一层。
function EditorShell({ title, onClose, children, toolbar }: {
  title: string; onClose: () => void; children: React.ReactNode; toolbar: React.ReactNode;
}) {
  return (
    <div className="flex min-h-screen flex-col bg-[#111827] text-white" aria-label={title}>
      <header className="sticky top-0 z-30 flex items-center gap-2 bg-[#111827]/95 px-3 pt-safe backdrop-blur">
        <button type="button" aria-label="返回上一层" onClick={onClose}
          className="flex min-h-11 shrink-0 items-center gap-1 rounded-full bg-white/10 px-3.5 text-sm font-medium">
          <ArrowLeft size={18} />返回
        </button>
        <div className="min-w-0 flex-1 truncate py-3 text-sm font-medium">{title}</div>
      </header>
      <div className="min-h-0 flex-1 px-3">{children}</div>
      <div className="sticky bottom-0 z-30 border-t border-white/10 bg-[#0b1220] px-3 pb-safe pt-2">{toolbar}</div>
    </div>
  );
}
const toolBtn = "flex min-h-11 flex-col items-center justify-center gap-0.5 rounded-lg px-2 text-[11px] text-white/85 active:bg-white/15";
const toolBtnOn = "bg-[var(--accent)] text-white";

function AskClaude({ placeholder, onAsk }: { placeholder: string; onAsk: (t: string) => void }) {
  const [text, setText] = useState("");
  return (
    <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (text.trim()) { onAsk(text.trim()); setText(""); } }}>
      <input aria-label="让 Muse 修改的要求" value={text} onChange={(e) => setText(e.target.value)}
        placeholder={placeholder}
        className="min-h-11 flex-1 rounded-xl bg-white/10 px-3 text-sm text-white placeholder:text-white/40" />
      <button type="submit" className="flex min-h-11 items-center gap-1 rounded-xl bg-[#c73e2e] px-3 text-sm font-medium">
        <Sparkles size={16} />让 Muse 改
      </button>
    </form>
  );
}

// ---------------- 图片编辑 ----------------
export function ImageEditor({ material, onSave, onClose, onAskClaude }: {
  material: Material; onSave: SaveFn; onClose: () => void; onAskClaude: (t: string) => void;
}) {
  const [src, setSrc] = useState("");
  const [mode, setMode] = useState<"crop" | "filter" | "draw" | "text">("crop");
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [filter, setFilter] = useState({ b: 100, c: 100, s: 100, g: 0, sepia: 0 });
  const [penColor, setPenColor] = useState("#c73e2e");
  const [penWidth, setPenWidth] = useState(5);
  const [textInput, setTextInput] = useState("");
  const [saveFormat, setSaveFormat] = useState<"jpeg" | "png" | "webp">("jpeg");
  const [quality, setQuality] = useState(90);
  const imgRef = useRef<HTMLImageElement>(null);
  const cropperRef = useRef<Cropper | null>(null);
  const konvaRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<Konva.Stage | null>(null);
  const layerRef = useRef<Konva.Layer | null>(null);
  const scaleRef = useRef(1);

  // 打开编辑器时走和素材预览相同的取图通道（直链在手机上可能解码失败）
  useEffect(() => {
    let alive = true;
    materialImageDataUrl(material)
      .then((url) => { if (alive) setSrc(url); })
      .catch(() => { if (alive) setNotice("图片没加载出来，点图片重试。"); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [material.id, material.version]);

  // 裁剪模式
  useEffect(() => {
    if (mode !== "crop" || !imgRef.current || !src) return;
    const cropper = new Cropper(imgRef.current, { viewMode: 1, autoCropArea: 0.92, background: false });
    cropperRef.current = cropper;
    return () => { cropper.destroy(); cropperRef.current = null; };
  }, [mode, src]);

  // 标注模式（Konva）
  useEffect(() => {
    if (mode !== "draw" && mode !== "text") return;
    const container = konvaRef.current;
    if (!container) return;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      const w = container.clientWidth || 360;
      const scale = w / img.naturalWidth;
      scaleRef.current = scale;
      const stage = new Konva.Stage({ container, width: w, height: img.naturalHeight * scale });
      const layer = new Konva.Layer();
      layer.add(new Konva.Image({ image: img, width: w, height: img.naturalHeight * scale }));
      stage.add(layer);
      stageRef.current = stage; layerRef.current = layer;
      let line: Konva.Line | null = null;
      stage.on("mousedown touchstart", () => {
        if (modeRef.current !== "draw") return;
        const pos = stage.getPointerPosition(); if (!pos) return;
        line = new Konva.Line({ stroke: penColorRef.current, strokeWidth: penWidthRef.current,
          lineCap: "round", lineJoin: "round", points: [pos.x, pos.y] });
        layer.add(line);
      });
      stage.on("mousemove touchmove", () => {
        if (!line) return;
        const pos = stage.getPointerPosition(); if (!pos) return;
        line.points(line.points().concat([pos.x, pos.y]));
      });
      stage.on("mouseup touchend", () => { line = null; });
    };
    img.src = src;
    return () => { stageRef.current?.destroy(); stageRef.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, src]);
  const modeRef = useRef(mode); modeRef.current = mode;
  const penColorRef = useRef(penColor); penColorRef.current = penColor;
  const penWidthRef = useRef(penWidth); penWidthRef.current = penWidth;

  // 用 blob 地址代替整图 dataURL 字符串：大图 PNG 字符串有几十 MB，
  // 在手机上容易把页面内存撑爆被系统回收（表现为突然退出）。
  const applyCanvas = (canvas: HTMLCanvasElement) => {
    canvas.toBlob((blob) => {
      if (!blob) return;
      setSrc((old) => {
        if (old.startsWith("blob:")) URL.revokeObjectURL(old);
        return URL.createObjectURL(blob);
      });
      canvas.width = 0; canvas.height = 0;
    }, "image/jpeg", 0.9);
  };
  const applyCrop = () => {
    const c = cropperRef.current?.getCroppedCanvas({ maxWidth: 2048, maxHeight: 2048 });
    if (c) { applyCanvas(c); setNotice("已裁剪，继续编辑或保存。"); }
  };
  const rotateFlip = (fn: (c: Cropper) => void) => { if (cropperRef.current) fn(cropperRef.current); };
  const applyFilter = async () => {
    const img = await loadImage(src);
    const scale = Math.min(1, 2048 / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const g = canvas.getContext("2d")!;
    g.filter = `brightness(${filter.b}%) contrast(${filter.c}%) saturate(${filter.s}%) grayscale(${filter.g}%) sepia(${filter.sepia}%)`;
    g.drawImage(img, 0, 0, canvas.width, canvas.height);
    applyCanvas(canvas);
    setFilter({ b: 100, c: 100, s: 100, g: 0, sepia: 0 });
    setNotice("调色已应用。");
  };
  const flattenKonva = () => {
    const stage = stageRef.current; if (!stage) return;
    // 输出长边封顶 2048，别按原图尺寸生成整图字符串
    const stageLong = Math.max(stage.width(), stage.height());
    const pixelRatio = Math.min(1 / Math.max(scaleRef.current, 0.01), 2048 / Math.max(stageLong, 1));
    stage.toBlob({
      pixelRatio, mimeType: "image/jpeg", quality: 0.9,
      callback: (blob) => {
        if (blob) setSrc((old) => {
          if (old.startsWith("blob:")) URL.revokeObjectURL(old);
          return URL.createObjectURL(blob);
        });
        setMode("crop"); setNotice("标注已合并到图片。");
      },
    });
  };
  const addText = () => {
    const layer = layerRef.current, stage = stageRef.current;
    if (!layer || !stage || !textInput.trim()) return;
    const t = new Konva.Text({ text: textInput.trim(), x: stage.width() / 2 - 60, y: stage.height() / 2,
      fontSize: 28, fill: penColor, draggable: true, fontStyle: "bold" });
    layer.add(t); setTextInput(""); setNotice("文字已添加，可拖动位置，点「合并」生效。");
  };
  const save = async (saveAsNew: boolean) => {
    setBusy("保存中…");
    try {
      // 按所选格式/质量重新编码导出（PNG 无损忽略质量；JPEG/WebP 用质量滑杆压缩）
      const img = await loadImage(src);
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
      const g = canvas.getContext("2d")!;
      if (saveFormat === "jpeg") { g.fillStyle = "#ffffff"; g.fillRect(0, 0, canvas.width, canvas.height); }
      g.drawImage(img, 0, 0);
      const blob = await new Promise<Blob | null>((r) =>
        canvas.toBlob(r, `image/${saveFormat}`, quality / 100));
      if (!blob) throw new Error("编码失败");
      const base = material.name.replace(/\.[^.]+$/, "");
      const ext = saveFormat === "jpeg" ? "jpg" : saveFormat;
      await onSave(blob, `${base}-编辑.${ext}`, saveAsNew);
      setNotice(saveAsNew ? "已存为新素材。" : "已替换原图。");
    } catch { setNotice("保存失败，请重试。"); }
    setBusy("");
  };

  return (
    <EditorShell title={`编辑图片 · ${material.name}`} onClose={onClose} toolbar={
      <div className="space-y-2 pb-2">
        {notice && <p role="status" className="text-center text-xs text-white/70">{busy || notice}</p>}
        {mode === "crop" && (
          <div className="flex flex-wrap justify-center gap-1">
            {[["自由", NaN], ["1:1", 1], ["4:3", 4 / 3], ["16:9", 16 / 9], ["3:4", 3 / 4]].map(([label, r]) => (
              <button key={String(label)} type="button" className={toolBtn}
                onClick={() => cropperRef.current?.setAspectRatio(r as number)}>{label}</button>
            ))}
            <button type="button" className={toolBtn} onClick={() => rotateFlip((c) => c.rotate(-90))}><RotateCcw size={18} />左转</button>
            <button type="button" className={toolBtn} onClick={() => rotateFlip((c) => c.rotate(90))}><RotateCw size={18} />右转</button>
            <button type="button" className={toolBtn} onClick={() => rotateFlip((c) => c.scaleX(-(c.getData().scaleX ?? 1)))}><FlipHorizontal2 size={18} />水平翻转</button>
            <button type="button" className={toolBtn} onClick={() => rotateFlip((c) => c.scaleY(-(c.getData().scaleY ?? 1)))}><FlipVertical2 size={18} />垂直翻转</button>
            <button type="button" className={toolBtn} onClick={() => rotateFlip((c) => c.zoom(0.1))}><ZoomIn size={18} />放大</button>
            <button type="button" className={toolBtn} onClick={() => rotateFlip((c) => c.zoom(-0.1))}><ZoomOut size={18} />缩小</button>
            <button type="button" className={toolBtn} onClick={() => rotateFlip((c) => c.reset())}><RotateCcw size={18} />重置</button>
            <button type="button" className={`${toolBtn} bg-[#2e7d6b] text-white`} onClick={applyCrop}><Check size={18} />应用裁剪</button>
          </div>
        )}
        {mode === "filter" && (
          <div className="space-y-1 px-1">
            {([["亮度", "b", 40, 180], ["对比度", "c", 40, 180], ["饱和度", "s", 0, 220], ["黑白", "g", 0, 100], ["复古", "sepia", 0, 100]] as const).map(([label, key, min, max]) => (
              <label key={key} className="flex items-center gap-2 text-xs">
                <span className="w-12">{label}</span>
                <input aria-label={label} type="range" min={min} max={max} value={filter[key]}
                  onChange={(e) => setFilter({ ...filter, [key]: Number(e.target.value) })} className="flex-1" />
                <span className="w-8 text-right">{filter[key]}</span>
              </label>
            ))}
            <button type="button" onClick={applyFilter} className="min-h-11 w-full rounded-xl bg-[#2e7d6b] text-sm font-medium">应用调色</button>
          </div>
        )}
        {(mode === "draw" || mode === "text") && (
          <div className="space-y-2">
            <div className="flex items-center justify-center gap-2">
              {["#c73e2e", "#1e3a5f", "#f5b301", "#2e7d6b", "#ffffff", "#111111"].map((c) => (
                <button key={c} type="button" aria-label={`颜色 ${c}`} onClick={() => setPenColor(c)}
                  className={`h-9 w-9 rounded-full border-2 ${penColor === c ? "border-white" : "border-white/30"}`}
                  style={{ background: c }} />
              ))}
              <input aria-label="画笔粗细" type="range" min={2} max={18} value={penWidth}
                onChange={(e) => setPenWidth(Number(e.target.value))} className="w-24" />
            </div>
            {mode === "text" && (
              <div className="flex gap-2">
                <input aria-label="要添加的文字" value={textInput} onChange={(e) => setTextInput(e.target.value)}
                  placeholder="输入文字，添加后可拖动" className="min-h-11 flex-1 rounded-xl bg-white/10 px-3 text-sm" />
                <button type="button" onClick={addText} className="min-h-11 rounded-xl bg-white/15 px-4 text-sm">添加</button>
              </div>
            )}
            <button type="button" onClick={flattenKonva} className="min-h-11 w-full rounded-xl bg-[#2e7d6b] text-sm font-medium">合并标注到图片</button>
          </div>
        )}
        <div className="grid grid-cols-4 gap-1">
          {([["crop", Crop, "裁剪旋转"], ["filter", SlidersHorizontal, "调色滤镜"], ["draw", PenLine, "画笔标注"], ["text", Type, "加文字"]] as const).map(([m, Icon, label]) => (
            <button key={m} type="button" onClick={() => setMode(m)} className={`${toolBtn} ${mode === m ? toolBtnOn : ""}`}>
              <Icon size={20} />{label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2 px-1 text-xs">
          <span className="text-white/60">保存格式</span>
          {([["jpeg", "JPEG"], ["png", "PNG 无损"], ["webp", "WebP"]] as const).map(([f, label]) => (
            <button key={f} type="button" aria-pressed={saveFormat === f} onClick={() => setSaveFormat(f)}
              className={`min-h-9 rounded-lg px-2.5 ${saveFormat === f ? "bg-[var(--accent)] text-white" : "bg-white/10"}`}>{label}</button>
          ))}
          {saveFormat !== "png" && (
            <label className="flex flex-1 items-center gap-2">质量 {quality}
              <input aria-label="保存质量" type="range" min={40} max={100} value={quality}
                onChange={(e) => setQuality(Number(e.target.value))} className="min-w-20 flex-1" />
            </label>
          )}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <button type="button" disabled={!!busy} onClick={() => save(false)} className="min-h-11 rounded-xl bg-[var(--accent)] text-sm font-medium">保存（替换原图）</button>
          <button type="button" disabled={!!busy} onClick={() => save(true)} className="min-h-11 rounded-xl bg-white/15 text-sm font-medium">存为新素材</button>
        </div>
        <AskClaude placeholder="或跟 Muse 说：把背景换成海边 / 去掉水印…" onAsk={onAskClaude} />
      </div>
    }>
      {mode === "crop" || mode === "filter" ? (
        <div className="flex min-h-full items-center justify-center py-2">
          {!src ? <p role="status" className="text-sm text-white/60">图片加载中…</p> : (
          <img ref={imgRef} src={src} alt={material.name} className="max-h-[62vh] max-w-full"
            onError={() => { materialImageDataUrl(material, true).then(setSrc).catch(() => setNotice("图片没加载出来，请关掉编辑器重试。")); }}
            style={mode === "filter" ? { filter: `brightness(${filter.b}%) contrast(${filter.c}%) saturate(${filter.s}%) grayscale(${filter.g}%) sepia(${filter.sepia}%)` } : undefined} />
          )}
        </div>
      ) : (
        <div ref={konvaRef} className="mx-auto w-full max-w-[720px] touch-none py-2" aria-label="标注画布" />
      )}
    </EditorShell>
  );
}
function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image(); img.crossOrigin = "anonymous";
    img.onload = () => resolve(img); img.onerror = reject; img.src = src;
  });
}

// ---------------- 视频编辑 ----------------
// 播放不用 Video.js 这类 JS 播放器库：它在原生 <video> 外面再包一层自绘
// 控制条和状态机，手机内嵌网页（iOS WKWebView / 安卓 WebView）里容易卡顿、
// 只显示一帧，而且 playsInline 会把 iOS 自带播放器挡在外面。
// 现在直接用系统原生 <video controls> 流式播放直链（不把整文件拉进内存），
// 播放器由用户选（PlayerChooser，全部边下边播，长视频不用先下载完）：
// - 在这里播放：页面内原生播放器；
// - 系统播放器全屏：苹果 webkitEnterFullscreen 切 iOS 自带播放器（AVPlayer），
//   安卓 requestFullscreen 系统全屏并尝试横屏锁定；
// - 自己装的播放器 App：安卓 intent:// 弹出系统「打开方式」选择（或直达
//   MX Player/VLC），苹果按常见播放器 URL scheme 给入口（VLC/Infuse/nPlayer 等，
//   网页弹不出系统选择、也查不到装了哪些，如实说明）；外部播放器拿临时播放链接流式播放。
// 下载到手机只作最后兜底。全屏/跳转若被内嵌网页拦下，会如实提示。
export function VideoEditor({ material, onSaveMeta, onSaveNew, onClose, onAskClaude }: {
  material: Material;
  onSaveMeta: (meta: Record<string, unknown>) => Promise<void>;
  onSaveNew: (blob: Blob, name: string, mime: string) => Promise<void>;
  onClose: () => void; onAskClaude: (t: string) => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [duration, setDuration] = useState(0);
  const [start, setStart] = useState(Number(material.meta.trimStart ?? 0));
  const [end, setEnd] = useState(Number(material.meta.trimEnd ?? 0));
  const [caption, setCaption] = useState(String(material.meta.caption ?? ""));
  const [notice, setNotice] = useState("");
  const [loadError, setLoadError] = useState(false);
  const [recording, setRecording] = useState(false);
  const [volume, setVolume] = useState(100);
  const [muted, setMuted] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [loop, setLoop] = useState(true);
  const stopRecRef = useRef<(() => void) | null>(null);
  const startRef = useRef(start); startRef.current = start;
  const endRef = useRef(end); endRef.current = end;
  const loopRef = useRef(loop); loopRef.current = loop;

  const seek = (t: number) => { const v = videoRef.current; if (v) v.currentTime = t; };
  const now = () => videoRef.current?.currentTime ?? 0;
  const play = async () => {
    try { await videoRef.current?.play(); }
    catch { setNotice("没能开始播放，点视频中间的播放键，或用下面的「系统播放器全屏播放」。"); }
  };

  // 切到手机系统播放器全屏播放（苹果 iOS 自带播放器 / 安卓系统全屏），边下边播。
  const playSystem = async () => {
    setNotice("");
    const ok = await playInSystemPlayer(videoRef.current);
    if (!ok) {
      setNotice("这台手机的内嵌网页没放行全屏系统播放器。可以展开下面「用我装的播放器 App 播放」，或直接在上面点播放键看。");
    }
  };

  const saveSettings = async () => {
    await onSaveMeta({ trimStart: start, trimEnd: end, caption });
    setNotice("剪辑设置已保存，放进 PPT/文档时按这个片段呈现；要真正剪成新文件可用下方「云端剪辑」。");
  };
  const captureFrame = async () => {
    const v = videoRef.current; if (!v) return;
    try {
      const canvas = document.createElement("canvas");
      canvas.width = v.videoWidth; canvas.height = v.videoHeight;
      canvas.getContext("2d")!.drawImage(v, 0, 0);
      const blob = await new Promise<Blob>((r) => canvas.toBlob((b) => r(b!), "image/png"));
      await onSaveNew(blob, `${material.name.replace(/\.[^.]+$/, "")}-截帧${fmtTime(now()).replace(":", "分")}秒.png`, "image/png");
      setNotice("当前帧已存为图片素材。");
    } catch { setNotice("截帧失败（浏览器限制），可以让 Muse 云端截帧。"); }
  };
  const exportClip = async () => {
    const v = videoRef.current as (HTMLVideoElement & { captureStream?: () => MediaStream }) | null;
    if (!v?.captureStream || typeof MediaRecorder === "undefined") {
      setNotice("这台设备浏览器不支持本地导出片段，请用「让 Muse 云端剪辑」，剪好会放回素材区。");
      return;
    }
    try {
      const stream = v.captureStream();
      const rec = new MediaRecorder(stream, { mimeType: "video/webm" });
      const chunks: Blob[] = [];
      rec.ondataavailable = (e) => chunks.push(e.data);
      const done = new Promise<void>((r) => { rec.onstop = () => r(); });
      setRecording(true); setNotice("正在录制片段，请勿切换页面…");
      seek(start); await play();
      rec.start();
      const timer = window.setInterval(() => {
        if (now() >= end) { window.clearInterval(timer); rec.stop(); }
      }, 200);
      stopRecRef.current = () => { window.clearInterval(timer); if (rec.state !== "inactive") rec.stop(); };
      await done;
      videoRef.current?.pause();
      setRecording(false);
      await onSaveNew(new Blob(chunks, { type: "video/webm" }),
        `${material.name.replace(/\.[^.]+$/, "")}-片段.webm`, "video/webm");
      setNotice("片段已导出为新素材。");
    } catch { setRecording(false); setNotice("本地导出失败，请用云端剪辑。"); }
  };

  return (
    <EditorShell title={`编辑视频 · ${material.name}`} onClose={onClose} toolbar={
      <div className="space-y-2 pb-2">
        {notice && <p role="status" className="text-center text-xs leading-relaxed text-white/80">{notice}</p>}
        <PlayerChooser material={material} dark
          onPlayInline={() => { videoRef.current?.scrollIntoView({ behavior: "smooth", block: "center" }); void play(); }}
          onSystemPlayer={() => void playSystem()} />
        <div className="space-y-1 px-1">
          <label className="flex items-center gap-2 text-xs"><span className="w-16">开始 {fmtTime(start)}</span>
            <input aria-label="裁剪开始时间" type="range" min={0} max={duration || 1} step={0.1} value={start}
              onChange={(e) => { const v = Math.min(Number(e.target.value), end - 0.2); setStart(v); seek(v); }} className="flex-1" />
            <button type="button" className="rounded bg-white/10 px-2 py-1" onClick={() => setStart(now())}>设为当前</button>
          </label>
          <label className="flex items-center gap-2 text-xs"><span className="w-16">结束 {fmtTime(end)}</span>
            <input aria-label="裁剪结束时间" type="range" min={0} max={duration || 1} step={0.1} value={end}
              onChange={(e) => { const v = Math.max(Number(e.target.value), start + 0.2); setEnd(v); seek(v); }} className="flex-1" />
            <button type="button" className="rounded bg-white/10 px-2 py-1" onClick={() => setEnd(now())}>设为当前</button>
          </label>
          <div className="relative h-2 rounded bg-white/15" aria-hidden>
            <div className="absolute h-full rounded bg-[#c73e2e]"
              style={{ left: `${duration ? (start / duration) * 100 : 0}%`, width: `${duration ? ((end - start) / duration) * 100 : 100}%` }} />
          </div>
        </div>
        <input {...FIELDS.updateDoc.doc.pages.blocks.caption} aria-label="视频字幕或说明" value={caption} onChange={(e) => setCaption(e.target.value)}
          placeholder="给这个片段加字幕/说明（可选）"
          className="min-h-11 w-full rounded-xl bg-white/10 px-3 text-sm placeholder:text-white/40" />
        <div className="grid grid-cols-4 gap-1">
          <button type="button" className={toolBtn} onClick={() => { seek(start); void play(); }}><Play size={20} />播放片段</button>
          <button type="button" className={`${toolBtn} ${loop ? toolBtnOn : ""}`} onClick={() => setLoop(!loop)}><RotateCcw size={20} />循环片段</button>
          <button type="button" className={toolBtn} onClick={captureFrame}><Camera size={20} />截帧存图</button>
          <button type="button" className={`${toolBtn} ${muted ? toolBtnOn : ""}`} onClick={() => {
            const v = videoRef.current; if (v) { v.muted = !v.muted; setMuted(v.muted); }
          }}><VolumeX size={20} />静音开关</button>
          <button type="button" className={toolBtn} onClick={() => seek(Math.max(0, now() - 5))}><RotateCcw size={20} />后退5秒</button>
          <button type="button" className={toolBtn} onClick={() => seek(Math.min(duration || now() + 5, now() + 5))}><RotateCw size={20} />前进5秒</button>
          {[0.5, 1, 1.5, 2].map((r) => (
            <button key={r} type="button" aria-pressed={speed === r}
              className={`${toolBtn} ${speed === r ? toolBtnOn : ""}`}
              onClick={() => { setSpeed(r); const v = videoRef.current; if (v) v.playbackRate = r; }}>{r}×{r < 1 ? "慢放" : r > 1 ? "快放" : "正常"}</button>
          ))}
          <button type="button" className={toolBtn} disabled={recording}
            onClick={() => (recording ? stopRecRef.current?.() : void exportClip())}>
            <Scissors size={20} />{recording ? "停止导出" : "导出片段"}
          </button>
        </div>
        <label className="flex items-center gap-2 px-1 text-xs"><span className="w-16">音量 {volume}%</span>
          <input aria-label="视频音量" type="range" min={0} max={100} value={volume}
            onChange={(e) => {
              const n = Number(e.target.value); setVolume(n);
              const v = videoRef.current;
              if (v) { v.volume = n / 100; if (n > 0) { v.muted = false; setMuted(false); } }
            }}
            className="flex-1" /></label>
        <button type="button" onClick={saveSettings} className="min-h-11 w-full rounded-xl bg-[var(--accent)] text-sm font-medium">保存剪辑设置</button>
        <AskClaude placeholder="或跟 Muse 说：剪掉前 3 秒、加字幕、拼上另一段…（云端剪辑）" onAsk={onAskClaude} />
      </div>
    }>
      <div className="mx-auto w-full max-w-[820px] py-2">
        <video ref={videoRef} src={material.url || undefined} controls playsInline
          preload="metadata" aria-label={`视频 ${material.name}`}
          className="mx-auto max-h-[62vh] w-full rounded-lg bg-black object-contain"
          onLoadedMetadata={(e) => {
            const d = e.currentTarget.duration || 0;
            setDuration(d);
            setEnd((prev) => (prev > 0 && prev <= d ? prev : d));
            setLoadError(false);
          }}
          onTimeUpdate={(e) => {
            const t = e.currentTarget.currentTime;
            if (endRef.current > 0 && t >= endRef.current && loopRef.current && !e.currentTarget.paused) {
              e.currentTarget.currentTime = startRef.current;
            }
          }}
          onError={() => setLoadError(true)} />
        {loadError && (
          <div className="mt-2 flex flex-col items-center gap-2 text-center text-sm text-white/80">
            <span>这个视频在页面里没加载出来，试试下面选择播放器：系统播放器全屏，或用你装的播放器 App 边下边播。</span>
            <button type="button" className="min-h-10 rounded-lg bg-white/10 px-3"
              onClick={() => { setLoadError(false); videoRef.current?.load(); }}>
              重新加载视频
            </button>
          </div>
        )}
        {caption && <p className="mt-2 text-center text-sm text-white/85">{caption}</p>}
      </div>
    </EditorShell>
  );
}

// ---------------- 音频编辑 ----------------
export function AudioEditor({ material, onSave, onSaveMeta, onClose, onAskClaude }: {
  material: Material; onSave: SaveFn;
  onSaveMeta: (meta: Record<string, unknown>) => Promise<void>;
  onClose: () => void; onAskClaude: (t: string) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const wsRef = useRef<WaveSurfer | null>(null);
  const [playing, setPlaying] = useState(false);
  const [duration, setDuration] = useState(0);
  const [start, setStart] = useState(Number(material.meta.trimStart ?? 0));
  const [end, setEnd] = useState(Number(material.meta.trimEnd ?? 0));
  const [gain, setGain] = useState(100);
  const [fadeIn, setFadeIn] = useState(0);
  const [fadeOut, setFadeOut] = useState(0);
  const [notice, setNotice] = useState("");
  const [speed, setSpeed] = useState(1);

  useEffect(() => {
    if (!containerRef.current) return;
    const ws = WaveSurfer.create({
      container: containerRef.current, url: material.url, height: 110,
      waveColor: "#7aa2c9", progressColor: "#c73e2e", cursorColor: "#ffffff",
    });
    wsRef.current = ws;
    ws.on("ready", () => { const d = ws.getDuration(); setDuration(d); setEnd((e) => (e > 0 && e <= d ? e : d)); });
    ws.on("play", () => setPlaying(true));
    ws.on("pause", () => setPlaying(false));
    ws.on("finish", () => setPlaying(false));
    ws.on("timeupdate", (t) => { if (endRef.current > 0 && t >= endRef.current) ws.pause(); });
    return () => { ws.destroy(); wsRef.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [material.url]);
  const endRef = useRef(end); endRef.current = end;

  const render = async (saveAsNew: boolean) => {
    setNotice("正在渲染音频…");
    try {
      const buf = await (await fetch(material.url)).arrayBuffer();
      const ctx = new AudioContext();
      const audio = await ctx.decodeAudioData(buf);
      const s = Math.max(0, start), e = Math.min(audio.duration, end || audio.duration);
      const len = Math.max(1, Math.floor((e - s) * audio.sampleRate));
      const off = new OfflineAudioContext(audio.numberOfChannels, len, audio.sampleRate);
      const srcNode = off.createBufferSource(); srcNode.buffer = audio;
      const g = off.createGain();
      const peak = gain / 100;
      g.gain.setValueAtTime(fadeIn > 0 ? 0.0001 : peak, 0);
      if (fadeIn > 0) g.gain.exponentialRampToValueAtTime(Math.max(peak, 0.0001), fadeIn);
      if (fadeOut > 0) {
        g.gain.setValueAtTime(peak, Math.max(0, e - s - fadeOut));
        g.gain.exponentialRampToValueAtTime(0.0001, e - s);
      }
      srcNode.connect(g).connect(off.destination);
      srcNode.start(0, s, e - s);
      const rendered = await off.startRendering();
      const blob = audioBufferToWav(rendered);
      await onSave(blob, `${material.name.replace(/\.[^.]+$/, "")}-编辑.wav`, saveAsNew);
      setNotice(saveAsNew ? "已存为新音频素材。" : "已替换原音频。");
      await ctx.close();
    } catch { setNotice("渲染失败：这种音频格式浏览器可能解不了，可以让 Muse 云端处理。"); }
  };

  return (
    <EditorShell title={`编辑音频 · ${material.name}`} onClose={onClose} toolbar={
      <div className="space-y-2 pb-2">
        {notice && <p role="status" className="text-center text-xs text-white/70">{notice}</p>}
        <div className="space-y-1 px-1">
          <label className="flex items-center gap-2 text-xs"><span className="w-16">开始 {fmtTime(start)}</span>
            <input aria-label="音频裁剪开始" type="range" min={0} max={duration || 1} step={0.1} value={start}
              onChange={(e) => setStart(Math.min(Number(e.target.value), end - 0.2))} className="flex-1" /></label>
          <label className="flex items-center gap-2 text-xs"><span className="w-16">结束 {fmtTime(end)}</span>
            <input aria-label="音频裁剪结束" type="range" min={0} max={duration || 1} step={0.1} value={end}
              onChange={(e) => setEnd(Math.max(Number(e.target.value), start + 0.2))} className="flex-1" /></label>
          <label className="flex items-center gap-2 text-xs"><span className="w-16">音量 {gain}%</span>
            <input aria-label="音量" type="range" min={10} max={200} value={gain}
              onChange={(e) => setGain(Number(e.target.value))} className="flex-1" /></label>
          <div className="flex gap-2 text-xs">
            <label className="flex flex-1 items-center gap-2">淡入
              <input aria-label="淡入秒数" type="number" min={0} max={10} step={0.5} value={fadeIn}
                onChange={(e) => setFadeIn(Number(e.target.value))} className="min-h-10 w-16 rounded bg-white/10 px-2" />秒</label>
            <label className="flex flex-1 items-center gap-2">淡出
              <input aria-label="淡出秒数" type="number" min={0} max={10} step={0.5} value={fadeOut}
                onChange={(e) => setFadeOut(Number(e.target.value))} className="min-h-10 w-16 rounded bg-white/10 px-2" />秒</label>
          </div>
        </div>
        <div className="grid grid-cols-4 gap-1">
          <button type="button" className={toolBtn} onClick={() => { wsRef.current?.setTime(start); void wsRef.current?.play(); }}>
            {playing ? <Pause size={20} /> : <Play size={20} />}播放选区</button>
          <button type="button" className={toolBtn} onClick={() => wsRef.current?.pause()}><Pause size={20} />暂停</button>
          {[0.5, 0.75, 1, 1.25, 1.5].map((r) => (
            <button key={r} type="button" aria-pressed={speed === r}
              className={`${toolBtn} ${speed === r ? toolBtnOn : ""}`}
              onClick={() => { setSpeed(r); wsRef.current?.setPlaybackRate(r); }}>
              <Volume2 size={20} />{r}×</button>
          ))}
          <button type="button" className={toolBtn} onClick={() => { setGain(140); setNotice("已把音量提到 140%（响度增强），渲染后生效；太大声会破音，可再调滑杆。"); }}>
            <Volume2 size={20} />响度增强</button>
        </div>
        <div className="grid grid-cols-3 gap-2">
          <button type="button" onClick={() => render(false)} className="min-h-11 rounded-xl bg-[var(--accent)] text-sm font-medium">渲染替换</button>
          <button type="button" onClick={() => render(true)} className="min-h-11 rounded-xl bg-white/15 text-sm font-medium">渲染存新素材</button>
          <button type="button" onClick={async () => { await onSaveMeta({ trimStart: start, trimEnd: end }); setNotice("选区设置已保存。"); }}
            className="min-h-11 rounded-xl bg-white/15 text-sm font-medium">只存设置</button>
        </div>
        <AskClaude placeholder="或跟 Muse 说：去掉噪声、换个女声重读、配上背景音乐…（云端处理）" onAsk={onAskClaude} />
      </div>
    }>
      <div className="mx-auto w-full max-w-[820px] py-6">
        <div ref={containerRef} aria-label="音频波形" />
        <p className="mt-3 text-center text-xs text-white/60">点波形可跳转；下方滑杆选片段，渲染后得到新音频文件。</p>
      </div>
    </EditorShell>
  );
}

// ---------------- 音频合成（Muse 作曲 -> 本地合成 WAV） ----------------
export interface Note { midi: number; start: number; dur: number; wave: OscillatorType; gain: number }
export async function synthNotes(notes: Note[], tempo: number): Promise<Blob> {
  const beat = 60 / tempo;
  const total = Math.max(1, ...notes.map((n) => (n.start + n.dur) * beat)) + 0.4;
  const sampleRate = 44100;
  const off = new OfflineAudioContext(2, Math.ceil(total * sampleRate), sampleRate);
  const master = off.createGain(); master.gain.value = 0.8;
  const comp = off.createDynamicsCompressor();
  master.connect(comp).connect(off.destination);
  for (const n of notes) {
    const osc = off.createOscillator();
    osc.type = n.wave;
    osc.frequency.value = 440 * Math.pow(2, (n.midi - 69) / 12);
    const g = off.createGain();
    const t0 = n.start * beat, t1 = t0 + n.dur * beat;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(n.gain * 0.5, 0.0001), t0 + 0.03);
    g.gain.exponentialRampToValueAtTime(0.0001, Math.max(t1, t0 + 0.05));
    osc.connect(g).connect(master);
    osc.start(t0); osc.stop(t1 + 0.05);
  }
  return audioBufferToWav(await off.startRendering());
}
export function speakScript(text: string) {
  window.speechSynthesis?.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = "zh-CN"; u.rate = 0.98;
  window.speechSynthesis?.speak(u);
}
export function audioBufferToWav(buffer: AudioBuffer): Blob {
  const channels = Math.min(2, buffer.numberOfChannels);
  const length = buffer.length * channels * 2 + 44;
  const out = new ArrayBuffer(length);
  const view = new DataView(out);
  const writeStr = (off: number, s: string) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
  writeStr(0, "RIFF"); view.setUint32(4, length - 8, true); writeStr(8, "WAVEfmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, channels, true);
  view.setUint32(24, buffer.sampleRate, true);
  view.setUint32(28, buffer.sampleRate * channels * 2, true);
  view.setUint16(32, channels * 2, true); view.setUint16(34, 16, true);
  writeStr(36, "data"); view.setUint32(40, length - 44, true);
  const channelData = Array.from({ length: channels }, (_, c) => buffer.getChannelData(c));
  let offset = 44;
  for (let i = 0; i < buffer.length; i++) {
    for (let c = 0; c < channels; c++) {
      const sample = Math.max(-1, Math.min(1, channelData[c]![i] ?? 0));
      view.setInt16(offset, sample * 0x7fff, true);
      offset += 2;
    }
  }
  return new Blob([out], { type: "audio/wav" });
}
export { Mic };
