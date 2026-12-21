// 素材图片显示。
//
// 之前的做法是先把直链地址塞给 <img>，失败再调服务端动作取 base64。
// 两条路在手机上都断了：
// 1. 生成图是带 VP8X 扩展头 + XMP + C2PA 附加块的 WebP，部分手机
//    （iOS 内嵌网页的解码器）对这种文件直接解码失败，显示空白问号；
// 2. 服务端动作里 fetch(ctx.blobs.getUrl(...)) 拿到的是相对地址
//    （./blobs/...），服务端 fetch 相对地址直接抛 "fetch() URL is invalid"，
//    所以「重新加载图片」点多少次都还是失败。
//
// 现在：普通照片（JPEG/PNG 等）直接用直链显示，浏览器自己流式解码，
// 不把整张图字节拉进 JS 内存——手机上多张大图同时进内存会被系统回收页面。
// 只有 WebP（生成图）才 fetch 字节、剥掉附加块再显示；直链解码失败时
// 自动退到 fetch，再不行退到服务端动作取 base64。
// 「重新加载」会绕过缓存真正重新取一次。
import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import type { Material } from "./types";

const cache = new Map<string, string>();
const cacheKey = (m: Material) => `${m.id}:${m.version}:${m.size}`;

/**
 * 剥掉 WebP 的附加块（VP8X 扩展头、XMP、EXIF、C2PA、ICCP），
 * 只保留 VP8 / VP8L 图像数据，得到最普通的 WebP 文件。
 * 带透明（ALPH）或动画（ANIM/ANMF）的文件需要扩展头，原样返回。
 * 不是 WebP 或结构不认识时原样返回。
 */
export function stripWebpExtraChunks(bytes: Uint8Array): Uint8Array {
  const tag = (o: number) => String.fromCharCode(bytes[o]!, bytes[o + 1]!, bytes[o + 2]!, bytes[o + 3]!);
  if (bytes.length < 20 || tag(0) !== "RIFF" || tag(8) !== "WEBP") return bytes;
  const keep: Uint8Array[] = [];
  let dropped = false;
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const name = tag(offset);
    const size = (bytes[offset + 4]! | (bytes[offset + 5]! << 8) |
      (bytes[offset + 6]! << 16) | (bytes[offset + 7]! << 24)) >>> 0;
    const end = offset + 8 + size + (size % 2);
    if (end > bytes.length) return bytes; // 结构对不上，不动它
    if (name === "ALPH" || name === "ANIM" || name === "ANMF") return bytes;
    if (name === "VP8 " || name === "VP8L") keep.push(bytes.subarray(offset, end));
    else dropped = true;
    offset = end;
  }
  if (!dropped || keep.length === 0) return bytes;
  const body = keep.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(12 + body);
  out.set(bytes.subarray(0, 12), 0);
  const riffSize = 4 + body;
  out[4] = riffSize & 0xff; out[5] = (riffSize >> 8) & 0xff;
  out[6] = (riffSize >> 16) & 0xff; out[7] = (riffSize >> 24) & 0xff;
  let pos = 12;
  for (const chunk of keep) { out.set(chunk, pos); pos += chunk.length; }
  return out;
}

const isWebp = (m: Material) => /webp/i.test(m.mime) || /\.webp$/i.test(m.name);

function blobToDisplayUrl(blob: Blob, mimeHint: string): Promise<string> {
  // 不是 WebP 就不用读字节：直接给 blob 一个地址，省一份整图内存拷贝
  if (!/webp/i.test(blob.type) && !/webp/i.test(mimeHint)) {
    return Promise.resolve(URL.createObjectURL(blob));
  }
  return blob.arrayBuffer().then((buf) => {
    const bytes = new Uint8Array(buf);
    const stripped = stripWebpExtraChunks(bytes);
    const type = stripped !== bytes ? "image/webp"
      : blob.type && blob.type.startsWith("image/") ? blob.type
      : mimeHint || "image/jpeg";
    return URL.createObjectURL(new Blob([stripped as BlobPart], { type }));
  });
}

function base64ToBlob(dataBase64: string, mime: string): Blob {
  const bin = atob(dataBase64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime || "application/octet-stream" });
}

/** 取一张素材图片的可显示地址（object URL），按素材 id+版本缓存。 */
export async function materialImageDataUrl(m: Material, force = false): Promise<string> {
  const key = cacheKey(m);
  if (!force) {
    const hit = cache.get(key);
    if (hit) return hit;
  }
  // 普通照片直接用直链：浏览器按显示尺寸解码，不占 JS 内存。
  // force（直链解码失败/手动重载）时才走下面的 fetch 通道。
  if (!force && m.url && m.mime.startsWith("image/") &&
    (!isWebp(m) || m.meta?.webpSafe === true)) {
    cache.set(key, m.url);
    return m.url;
  }
  let url: string | null = null;
  let lastError: unknown = null;
  // 通道一：浏览器同源 fetch 直链（相对地址在这里能正确解析）
  if (m.url) {
    try {
      const res = await fetch(m.url, {
        credentials: "same-origin",
        cache: force ? "reload" : "default",
      });
      if (!res.ok) throw new Error(`取图失败（${res.status}）`);
      url = await blobToDisplayUrl(await res.blob(), m.mime);
    } catch (e) { lastError = e; }
  }
  // 通道二：服务端动作取 base64
  if (!url) {
    try {
      const r = await api.exportMaterialBase64({ materialId: m.id });
      url = await blobToDisplayUrl(base64ToBlob(r.dataBase64, r.mime), m.mime);
    } catch (e) { lastError = e; }
  }
  if (!url) throw lastError instanceof Error ? lastError : new Error("图片加载失败");
  const old = cache.get(key);
  if (old && old !== url && old.startsWith("blob:")) URL.revokeObjectURL(old);
  cache.set(key, url);
  // 缓存别无限涨：只留最近 24 张，旧的 object URL 释放掉
  while (cache.size > 24) {
    const oldest = cache.keys().next().value as string;
    const v = cache.get(oldest);
    cache.delete(oldest);
    if (v?.startsWith("blob:")) URL.revokeObjectURL(v);
  }
  return url;
}

export function MaterialImage({ m, alt, className, loading }: {
  m: Material; alt: string; className?: string; loading?: "lazy" | "eager";
}) {
  const [src, setSrc] = useState("");
  const [state, setState] = useState<"loading" | "ok" | "failed">("loading");
  const attemptRef = useRef(0);
  const materialRef = useRef(m);
  materialRef.current = m;

  const load = async (force: boolean) => {
    const attempt = ++attemptRef.current;
    setState("loading");
    try {
      const url = await materialImageDataUrl(materialRef.current, force);
      if (attempt !== attemptRef.current) return;
      setSrc(url);
      setState("ok");
    } catch {
      if (attempt === attemptRef.current) setState("failed");
    }
  };

  // 素材换了（编辑保存/切换项目）时重新取；轮询刷新不重复下载
  useEffect(() => { void load(false); },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [m.id, m.version, m.size]);

  if (state === "failed") {
    return (
      <div className={`flex min-h-32 flex-col items-center justify-center gap-2 bg-neutral-100 px-3 py-4 text-center text-sm text-neutral-500 ${className ?? ""}`}>
        <span>这张图片暂时没加载出来</span>
        <button type="button" className="min-h-9 rounded-lg bg-white px-3 text-[var(--accent)] shadow-sm"
          onClick={() => void load(true)}>
          重新加载图片
        </button>
      </div>
    );
  }
  if (state === "loading" || !src) {
    return (
      <div className={`flex min-h-32 items-center justify-center bg-neutral-100 px-3 py-4 text-sm text-neutral-500 ${className ?? ""}`}
        role="status" aria-label={`正在加载图片 ${alt}`}>
        图片加载中…
      </div>
    );
  }
  return (
    <img src={src} alt={alt} className={className} loading={loading} decoding="async"
      onError={() => {
        // 字节取回来了却解码失败：绕过缓存再取一次，还不行就如实提示
        if (attemptRef.current < 2) void load(true);
        else setState("failed");
      }} />
  );
}
