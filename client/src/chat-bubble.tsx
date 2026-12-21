import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, MessageCircle, Mic, Send } from "lucide-react";
import { api } from "./api";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";

const FIELDS = actionFields<typeof Actions>();

// 聊天小气泡：所有界面（首页/项目/文档编辑/文件编辑）上都浮着，
// 可以上下左右拖动，松手自动吸附到左/右边缘，位置记在本机。
// 点一下展开聊天小窗打字跟 Muse 聊（没有语音聊天的账号也能用，
// 可以用手机输入法的语音输入说话转文字）；再点气泡或「收起」回到小气泡。
// 发送时带上当前界面上下文，Muse 知道用户正在看哪个项目/文档/文件，
// 聊天商量就回复，明确要求生成/修改就直接执行，结果放回当前项目。
export type BubbleContext = {
  screen: "home" | "group" | "doc" | "file";
  label: string;
  groupId: number;
  projectId: number;
  materialId: number;
};

const POS_KEY = "wanxiang-chat-bubble-pos-v1";
const SEEN_KEY = "wanxiang-chat-bubble-seen-v1";
const BUBBLE = 56;
const EDGE = 12;

type Pos = { x: number; y: number };

function clampPos(p: Pos): Pos {
  const maxX = Math.max(EDGE, window.innerWidth - BUBBLE - EDGE);
  const maxY = Math.max(72, window.innerHeight - BUBBLE - 96);
  return {
    x: Math.min(Math.max(EDGE, p.x), maxX),
    y: Math.min(Math.max(72, p.y), maxY),
  };
}
function defaultPos(): Pos {
  return clampPos({ x: window.innerWidth - BUBBLE - EDGE, y: window.innerHeight * 0.6 });
}
function loadPos(): Pos {
  try {
    const raw = localStorage.getItem(POS_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Pos;
      if (typeof p.x === "number" && typeof p.y === "number") return clampPos(p);
    }
  } catch { /* 读不了就用默认位置 */ }
  return defaultPos();
}

export function ChatBubble({ context }: { context: BubbleContext }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<Pos>(() => loadPos());
  const [dragging, setDragging] = useState(false);
  const [input, setInput] = useState("");
  const [inputError, setInputError] = useState("");
  const [pendingText, setPendingText] = useState("");
  const [sendError, setSendError] = useState("");
  const [seenId, setSeenId] = useState<number>(() => {
    try { return Number(localStorage.getItem(SEEN_KEY) ?? 0) || 0; } catch { return 0; }
  });
  const dragRef = useRef<{ startX: number; startY: number; orig: Pos; moved: boolean } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const chat = useQuery({
    queryKey: ["bubbleChat"],
    queryFn: () => api.getBubbleChat({}),
    refetchInterval: open ? 4000 : 8000,
  });
  const messages = chat.data?.messages ?? [];
  const lastId = messages.length ? messages[messages.length - 1]!.id : 0;
  const unread = open ? 0 : messages.filter((m) => m.role === "assistant" && m.id > seenId).length;

  // 第一次打开这个版本：历史消息不算未读
  useEffect(() => {
    if (seenId === 0 && lastId > 0 && !open) {
      setSeenId(lastId);
      try { localStorage.setItem(SEEN_KEY, String(lastId)); } catch { /* 存不了就算了 */ }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastId]);
  // 窗口开着时新消息都算看过
  useEffect(() => {
    if (open && lastId > seenId) {
      setSeenId(lastId);
      try { localStorage.setItem(SEEN_KEY, String(lastId)); } catch { /* 存不了就算了 */ }
    }
  }, [open, lastId, seenId]);
  // 新消息/展开时滚到最下面
  useEffect(() => {
    if (open) scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [open, messages.length, pendingText]);
  // 屏幕旋转/缩放时把气泡拉回可见范围
  useEffect(() => {
    const onResize = () => setPos((p) => clampPos(p));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const send = useMutation({
    mutationFn: (text: string) => api.sendBubbleChat({
      text,
      screen: context.screen,
      groupId: context.groupId,
      projectId: context.projectId,
      materialId: context.materialId,
    }),
    onSuccess: () => {
      setPendingText(""); setSendError("");
      qc.invalidateQueries({ queryKey: ["bubbleChat"] });
      // Muse 可能刚生成/改了东西：各界面数据一起刷新，生成完的自动展示靠轮询接上
      qc.invalidateQueries({ queryKey: ["groups"] });
      qc.invalidateQueries({ queryKey: ["recentGenerated"] });
      if (context.groupId > 0) qc.invalidateQueries({ queryKey: ["group", context.groupId] });
      if (context.projectId > 0) qc.invalidateQueries({ queryKey: ["project", context.projectId] });
      if (context.materialId > 0) qc.invalidateQueries({ queryKey: ["material", context.materialId] });
    },
    onError: () => {
      setSendError("没发出去，请检查网络后点「重发」。");
    },
  });

  const submit = () => {
    const text = input.trim();
    if (!text) { setInputError("先说一句，比如「帮我生成一张海边日落的图片」。"); return; }
    if (send.isPending) return;
    setInputError(""); setSendError("");
    setPendingText(text); setInput("");
    send.mutate(text);
  };

  const onPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    dragRef.current = { startX: e.clientX, startY: e.clientY, orig: pos, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (!d.moved && Math.hypot(dx, dy) < 6) return;
    d.moved = true;
    setDragging(true);
    setPos(clampPos({ x: d.orig.x + dx, y: d.orig.y + dy }));
  };
  const onPointerUp = () => {
    const d = dragRef.current;
    dragRef.current = null;
    setDragging(false);
    if (!d) return;
    if (!d.moved) {
      // 没拖动 = 点按：展开/收起聊天小窗
      setOpen((v) => {
        if (!v) window.setTimeout(() => inputRef.current?.focus(), 60);
        return !v;
      });
      return;
    }
    // 松手吸附到左/右边缘，位置记在本机，下次打开还在原处
    setPos((p) => {
      const snapped = clampPos({
        x: p.x + BUBBLE / 2 < window.innerWidth / 2 ? EDGE : window.innerWidth - BUBBLE - EDGE,
        y: p.y,
      });
      try { localStorage.setItem(POS_KEY, JSON.stringify(snapped)); } catch { /* 存不了就算了 */ }
      return snapped;
    });
  };

  const onRight = pos.x + BUBBLE / 2 >= window.innerWidth / 2;
  const panelWidth = Math.min(400, window.innerWidth - 24);
  const panelLeft = Math.min(Math.max(12, onRight ? pos.x + BUBBLE - panelWidth : pos.x),
    window.innerWidth - panelWidth - 12);
  // 小窗放在气泡上方还是下方，选空间大的一侧，高度不超过那侧可用空间，
  // 免得气泡拖到屏幕中部时小窗顶部/底部伸出屏幕外
  const spaceAbove = pos.y - 20;
  const spaceBelow = window.innerHeight - (pos.y + BUBBLE) - 20;
  const panelAbove = spaceAbove >= spaceBelow;
  const panelStyle: React.CSSProperties = {
    left: panelLeft,
    width: panelWidth,
    height: Math.max(300, Math.min(560, panelAbove ? spaceAbove : spaceBelow)),
    ...(panelAbove
      ? { bottom: window.innerHeight - pos.y + 8 }
      : { top: pos.y + BUBBLE + 8 }),
  };

  return (
    <>
      {open && (
        <section aria-label="和 Muse 聊天" style={panelStyle}
          className="fixed z-50 flex flex-col overflow-hidden rounded-3xl border border-[var(--border)] bg-[var(--surface)] shadow-2xl">
          <header className="flex items-center gap-2 border-b border-[var(--border)] px-3.5 py-2.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-white">
              <MessageCircle size={17} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-sm font-semibold leading-tight">和 Muse 聊天</div>
              <div className="truncate text-[11px] leading-tight text-[var(--dim)]">
                当前：{context.label}，Muse 知道你在哪一页
              </div>
            </div>
            <button type="button" aria-label="收起聊天窗口" onClick={() => setOpen(false)}
              className="flex min-h-10 shrink-0 items-center gap-0.5 rounded-full bg-[var(--bg)] px-3 text-sm text-[var(--accent)]">
              <ChevronDown size={16} />收起
            </button>
          </header>

          <div ref={scrollRef} className="min-h-0 flex-1 space-y-2.5 overflow-y-auto px-3.5 py-3">
            {chat.isPending && <p className="text-sm text-[var(--dim)]">打开聊天中…</p>}
            {!chat.isPending && messages.length === 0 && !pendingText && (
              <div className="text-sm leading-relaxed text-[var(--dim)]">
                <p>在这里打字就能跟我聊天、商量想法，也可以直接让我生成或修改东西——
                  在哪个项目/文档/文件里说，结果就放回哪里。</p>
                <p className="mt-1.5">没有语音聊天也没关系：可以用手机输入法的语音输入说话转文字，
                  也可以直接打字。</p>
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {["帮我生成一张图片：", "帮我做一份文档：", "改一下当前这个文件："].map((s) => (
                    <button key={s} type="button" onClick={() => { setInput(s); inputRef.current?.focus(); }}
                      className="min-h-9 rounded-full bg-[var(--bg)] px-3 text-xs text-[var(--accent)]">
                      {s.replace("：", "…")}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {messages.map((m) => (
              <div key={m.id} className={m.role === "user" ? "text-right" : ""}>
                <div className={`inline-block max-w-[92%] whitespace-pre-wrap rounded-2xl px-3 py-2 text-left text-sm leading-relaxed ${
                  m.role === "user" ? "bg-[var(--accent)] text-white" : "bg-[var(--bg)]"}`}>
                  {m.role === "user" && m.context && (
                    <span className="mb-1 block text-[11px] opacity-75">{m.context}</span>
                  )}
                  {m.text}
                </div>
              </div>
            ))}
            {pendingText && (
              <>
                <div className="text-right">
                  <div className="inline-block max-w-[92%] whitespace-pre-wrap rounded-2xl bg-[var(--accent)] px-3 py-2 text-left text-sm leading-relaxed text-white">
                    <span className="mb-1 block text-[11px] opacity-75">{context.label}</span>
                    {pendingText}
                  </div>
                </div>
                {send.isPending && (
                  <div role="status" className="text-sm text-[var(--dim)]">
                    Muse 正在想，生成/修改类要求要等一会儿…
                  </div>
                )}
              </>
            )}
            {sendError && pendingText && (
              <div role="alert" className="flex items-center gap-2 text-sm text-[#c73e2e]">
                <span className="min-w-0 flex-1">{sendError}</span>
                <button type="button" disabled={send.isPending}
                  onClick={() => { setSendError(""); send.mutate(pendingText); }}
                  className="min-h-9 shrink-0 rounded-full bg-[#c73e2e] px-3 text-sm font-medium text-white disabled:opacity-50">
                  重发
                </button>
              </div>
            )}
          </div>

          <div className="border-t border-[var(--border)] px-3 pb-safe pt-2">
            {inputError && <p role="alert" className="pb-1 text-xs text-[#c73e2e]">{inputError}</p>}
            <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); submit(); }}>
              <textarea {...FIELDS.sendBubbleChat.text} ref={inputRef} aria-label="跟 Muse 说话"
                value={input} onChange={(e) => setInput(e.target.value)} rows={2}
                enterKeyHint="send"
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault(); submit();
                  }
                }}
                placeholder="打字跟 Muse 聊，或用输入法的语音输入说话…"
                className="max-h-28 min-h-11 min-w-0 flex-1 resize-none rounded-2xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-sm" />
              <button type="submit" disabled={send.isPending} aria-label="发送"
                className="flex min-h-11 shrink-0 items-center gap-1 rounded-2xl bg-[#c73e2e] px-4 text-sm font-medium text-white disabled:opacity-50">
                <Send size={16} />{send.isPending ? "发送中" : "发送"}
              </button>
            </form>
            <p className="flex items-center gap-1 pb-1 pt-1.5 text-[11px] text-[var(--dim)]">
              <Mic size={12} className="shrink-0" />
              没有语音聊天也可以：点输入框，用手机输入法上的语音输入说话，或直接打字。
            </p>
          </div>
        </section>
      )}

      <button type="button"
        aria-label={open ? "收起聊天窗口，回到小气泡" : "打开和 Muse 的聊天（可拖动）"}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove}
        onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
        style={{ left: pos.x, top: pos.y, width: BUBBLE, height: BUBBLE }}
        className={`fixed z-50 flex touch-none select-none flex-col items-center justify-center rounded-full text-white shadow-xl ${
          dragging ? "scale-110 bg-[#c73e2e]" : "bg-[var(--accent)]"}`}>
        {open ? <ChevronDown size={24} /> : <MessageCircle size={24} />}
        <span className="text-[10px] leading-none">{open ? "收起" : "聊天"}</span>
        {unread > 0 && (
          <span aria-label={`${unread} 条未读消息`}
            className="absolute -right-0.5 -top-0.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-[#c73e2e] px-1 text-[11px] font-bold text-white ring-2 ring-[var(--bg)]">
            {unread > 9 ? "9+" : unread}
          </span>
        )}
      </button>
    </>
  );
}
