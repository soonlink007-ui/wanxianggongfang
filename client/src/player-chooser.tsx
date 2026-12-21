// 视频播放器选择：用户可选播放器，全部边下边播（流式），不用先下载完。
//
// 网页/内嵌网页里能做到什么程度（已查证）：
// - 空间内播放：原生 <video> 直链流式播放。
// - 系统播放器全屏：苹果 iOS 用 webkitEnterFullscreen 切到系统自带播放器（AVPlayer）；
//   安卓用 requestFullscreen 系统全屏。都是同一条流，边下边播。
// - 自己装的播放器 App：
//   · 安卓：intent:// 链接（ACTION_VIEW + video 类型）能弹出系统「打开方式」选择，
//     列出手机里装的播放器让用户选；也可带 package 直达某个播放器
//     （MX Player com.mxtech.videoplayer.ad/.pro、VLC org.videolan.vlc）。
//     若用户设过默认播放器，系统可能直接用默认的打开、不再弹选择。
//   · 苹果：网页没法弹出系统「打开方式」列表，也查不到装了哪些 App，
//     只能按常见播放器的 URL scheme 逐个给入口（VLC vlc-x-callback://、
//     Infuse infuse://x-callback-url/play、nPlayer nplayer- 前缀、
//     VidHub open-vidhub://、SenPlayer senplayer://）；没装的点了没反应或报错。
// - 外部播放器拿到的是服务端生成的临时播放链接（相对地址由客户端解析成绝对地址），
//   直接流式播放，长视频不用先全部下载；拿到链接的人也能看，界面里如实说明。
//   链接若被网关拦下外部 App 播不了，界面提示退回系统播放器全屏。
// - 下载到手机只作最后兜底，并标明长视频要下完才能本地打开。
import { useEffect, useState } from "react";
import { Download, Maximize, MonitorPlay, Play, Smartphone } from "lucide-react";
import { api } from "./api";
import type { Material } from "./types";

const CHOICE_KEY = "wanxiang-player-choice";

/** 切到手机系统播放器全屏播放（苹果 iOS 自带播放器 / 安卓系统全屏），边下边播。 */
export async function playInSystemPlayer(v: HTMLVideoElement | null): Promise<boolean> {
  if (!v) return false;
  try {
    // iOS 的 webkitEnterFullscreen 要求元数据已加载，先等它就绪
    if (v.readyState < 1) {
      v.load();
      await new Promise<void>((resolve) => {
        const done = () => resolve();
        v.addEventListener("loadedmetadata", done, { once: true });
        window.setTimeout(done, 3000);
      });
    }
    const anyV = v as HTMLVideoElement & {
      webkitEnterFullscreen?: () => void;
      webkitRequestFullscreen?: () => void;
    };
    if (typeof anyV.webkitEnterFullscreen === "function") {
      anyV.webkitEnterFullscreen(); // iPhone/iPad：iOS 自带播放器接管
    } else if (typeof v.requestFullscreen === "function") {
      await v.requestFullscreen(); // 安卓/桌面：系统全屏播放
      const orientation = screen.orientation as ScreenOrientation & {
        lock?: (o: string) => Promise<void>;
      };
      await orientation.lock?.("landscape").catch(() => undefined);
    } else if (typeof anyV.webkitRequestFullscreen === "function") {
      anyV.webkitRequestFullscreen();
    } else {
      return false;
    }
    await v.play().catch(() => undefined);
    return true;
  } catch {
    return false;
  }
}

function platform(): "android" | "ios" | "other" {
  const ua = navigator.userAgent;
  if (/Android/i.test(ua)) return "android";
  if (/iPhone|iPad|iPod/i.test(ua)) return "ios";
  // iPadOS 桌面模式 UA 伪装成 Mac，靠触摸点数区分
  if (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1) return "ios";
  return "other";
}

function androidIntentUrl(streamUrl: string, mime: string, name: string, pkg?: string): string {
  const u = new URL(streamUrl);
  const type = mime.startsWith("video/") ? mime : "video/*";
  return `intent://${u.host}${u.pathname}${u.search}#Intent;scheme=${u.protocol.replace(":", "")}` +
    `;action=android.intent.action.VIEW;type=${type}` +
    (pkg ? `;package=${pkg}` : "") +
    `;S.title=${encodeURIComponent(name)}` +
    `;S.browser_fallback_url=${encodeURIComponent(streamUrl)};end`;
}

const IOS_PLAYERS: { id: string; label: string; make: (url: string, name: string) => string }[] = [
  { id: "vlc", label: "VLC", make: (url) => `vlc-x-callback://x-callback-url/stream?url=${encodeURIComponent(url)}` },
  { id: "infuse", label: "Infuse", make: (url, name) => `infuse://x-callback-url/play?url=${encodeURIComponent(url)}&filename=${encodeURIComponent(name)}` },
  { id: "nplayer", label: "nPlayer", make: (url) => `nplayer-${url}` },
  { id: "vidhub", label: "VidHub", make: (url) => `open-vidhub://x-callback-url/open?url=${encodeURIComponent(url)}` },
  { id: "senplayer", label: "SenPlayer", make: (url) => `senplayer://x-callback-url/play?url=${encodeURIComponent(url)}` },
];
const ANDROID_PLAYERS: { id: string; label: string; pkg: string }[] = [
  { id: "mx", label: "MX Player", pkg: "com.mxtech.videoplayer.ad" },
  { id: "mxpro", label: "MX Player Pro", pkg: "com.mxtech.videoplayer.pro" },
  { id: "vlc", label: "VLC", pkg: "org.videolan.vlc" },
];

export function PlayerChooser({ material, dark = false, onPlayInline, onSystemPlayer }: {
  material: Material; dark?: boolean;
  onPlayInline: () => void; onSystemPlayer: () => void;
}) {
  const [externalOpen, setExternalOpen] = useState(false);
  const [streamUrl, setStreamUrl] = useState("");
  const [streamError, setStreamError] = useState("");
  const [loading, setLoading] = useState(false);
  const [lastChoice, setLastChoice] = useState(() => {
    try { return localStorage.getItem(CHOICE_KEY) ?? ""; } catch { return ""; }
  });
  const plat = platform();
  const remember = (id: string) => {
    setLastChoice(id);
    try { localStorage.setItem(CHOICE_KEY, id); } catch { /* 存不了就只记本次 */ }
  };
  // 展开外部播放器选项时才生成临时播放链接（用户主动选择才生成，不默认公开）
  useEffect(() => {
    if (!externalOpen || streamUrl || loading) return;
    setLoading(true); setStreamError("");
    api.getStreamUrl({ materialId: material.id })
      .then((r) => {
        // 服务端给的可能是相对地址，解析成绝对地址外部播放器才能用
        try { setStreamUrl(new URL(r.url, document.baseURI).href); }
        catch { setStreamError("没能生成外部播放器能访问的播放链接，请用上面的系统播放器全屏播放，或下载到手机再打开。"); }
      })
      .catch(() => setStreamError("播放链接生成失败，请检查网络后重新展开这一项，或用系统播放器全屏播放。"))
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalOpen, material.id]);

  const btnCls = dark
    ? "bg-white/10 text-white active:bg-white/20"
    : "bg-[var(--bg)] text-[var(--text)] active:bg-[var(--border)]";
  const dimCls = dark ? "text-white/55" : "text-[var(--dim)]";
  const badge = (id: string) => lastChoice === id
    ? <span className="rounded-full bg-[#2e7d6b] px-1.5 py-0.5 text-[10px] font-medium text-white">上次用的</span>
    : null;
  const systemLabel = plat === "ios" ? "苹果系统播放器全屏"
    : plat === "android" ? "安卓系统播放器全屏" : "系统播放器全屏";

  const externalLinkCls = `flex min-h-11 items-center justify-center gap-1.5 rounded-xl px-2 text-center text-sm font-medium ${btnCls} ${streamUrl ? "" : "pointer-events-none opacity-50"}`;
  const androidSection = (
    <div className="space-y-1.5">
      <a href={streamUrl ? androidIntentUrl(streamUrl, material.mime, material.name) : undefined}
        target="_top" rel="noreferrer" aria-label="弹出安卓系统选择，用我装的播放器播放"
        onClick={() => remember("android-chooser")}
        className={`flex min-h-12 items-center justify-center gap-1.5 rounded-xl bg-[#2e7d6b] px-2 text-center text-sm font-semibold text-white ${streamUrl ? "" : "pointer-events-none opacity-50"}`}>
        <Smartphone size={18} />弹出系统选择，用哪个播放器你定{badge("android-chooser")}
      </a>
      <div className="grid grid-cols-3 gap-1.5">
        {ANDROID_PLAYERS.map((p) => (
          <a key={p.id} href={streamUrl ? androidIntentUrl(streamUrl, material.mime, material.name, p.pkg) : undefined}
            target="_top" rel="noreferrer" aria-label={`用 ${p.label} 播放`}
            onClick={() => remember(`android-${p.id}`)} className={externalLinkCls}>
            {p.label}{badge(`android-${p.id}`)}
          </a>
        ))}
      </div>
      <p className={`px-1 text-[11px] leading-relaxed ${dimCls}`}>
        安卓点第一项会弹出系统「打开方式」选择，列出你手机里装的播放器，选哪个用哪个，
        边下边播、不用先下载。如果设过默认播放器，系统可能直接用默认的打开；
        想重新选，去手机设置里清除那个播放器的默认打开方式。上面三个是按名字直达，装了才行。
        如果点了没弹出选择（内嵌网页拦下了），就用系统播放器全屏，或下载到手机再打开。
      </p>
    </div>
  );
  const iosSection = (
    <div className="space-y-1.5">
      <div className="grid grid-cols-3 gap-1.5">
        {IOS_PLAYERS.map((p) => (
          <a key={p.id} href={streamUrl ? p.make(streamUrl, material.name) : undefined}
            target="_top" rel="noreferrer" aria-label={`用 ${p.label} 播放`}
            onClick={() => remember(`ios-${p.id}`)} className={externalLinkCls}>
            {p.label}{badge(`ios-${p.id}`)}
          </a>
        ))}
      </div>
      <p className={`px-1 text-[11px] leading-relaxed ${dimCls}`}>
        苹果的网页没法像安卓那样弹出系统「打开方式」列表，也查不到你装了哪些播放器，
        只能按常见播放器逐个给入口：装了哪个点哪个，边下边播、不用先下载；
        没装的点了会没反应或报错，回来选别的就行。你常用的播放器不在上面，
        就用苹果系统播放器全屏，或下载到手机再用它打开。
      </p>
    </div>
  );

  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-2">
        <button type="button" aria-label="在这里播放（边下边播）"
          onClick={() => { remember("inline"); onPlayInline(); }}
          className={`flex min-h-12 items-center justify-center gap-1.5 rounded-xl px-2 text-sm font-semibold ${btnCls}`}>
          <Play size={18} />在这里播放{badge("inline")}
        </button>
        <button type="button" aria-label={`${systemLabel}播放（边下边播）`}
          onClick={() => { remember("system"); onSystemPlayer(); }}
          className="flex min-h-12 items-center justify-center gap-1.5 rounded-xl bg-[#c73e2e] px-2 text-sm font-semibold text-white">
          <Maximize size={18} />{systemLabel}{badge("system")}
        </button>
      </div>
      <button type="button" aria-expanded={externalOpen}
        aria-label="用我装的播放器 App 播放（边下边播）"
        onClick={() => setExternalOpen(!externalOpen)}
        className={`flex min-h-12 w-full items-center justify-center gap-1.5 rounded-xl px-2 text-sm font-semibold ${btnCls}`}>
        <MonitorPlay size={18} />用我装的播放器 App 播放（边下边播）{externalOpen ? "▴" : "▾"}
      </button>
      {externalOpen && (
        <div className="space-y-2">
          {loading && <p role="status" className={`px-1 text-xs ${dimCls}`}>正在生成播放链接…</p>}
          {streamError && <p role="alert" className="px-1 text-xs leading-relaxed text-[#e0655a]">{streamError}</p>}
          {plat === "android" ? androidSection : plat === "ios" ? iosSection : (
            <>
              <p className={`px-1 text-xs font-medium ${dimCls}`}>安卓手机：</p>
              {androidSection}
              <p className={`px-1 text-xs font-medium ${dimCls}`}>苹果手机：</p>
              {iosSection}
            </>
          )}
          <p className={`px-1 text-[11px] leading-relaxed ${dimCls}`}>
            用外部播放器会生成一条临时播放链接交给那个 App，它直接边下边播，
            长视频不用先全部下载；拿到这条链接的人也能看，介意就用上面两种播法。
            如果播放器打开后播不了（链接访问被拦），回来用系统播放器全屏播放。
          </p>
          {material.url && (
            <a href={material.url} download={material.name} aria-label="下载到手机"
              onClick={() => remember("download")}
              className={`flex min-h-11 items-center justify-center gap-1.5 rounded-xl px-2 text-center text-sm font-medium ${btnCls}`}>
              <Download size={17} />下载到手机（长视频要下完才能本地打开，不如边下边播）{badge("download")}
            </a>
          )}
        </div>
      )}
      <p className={`px-1 text-center text-[11px] leading-relaxed ${dimCls}`}>
        三种播法都是边下边播，长视频不用先全部下载。播放器由你选，选过的会标「上次用的」。
      </p>
    </div>
  );
}
