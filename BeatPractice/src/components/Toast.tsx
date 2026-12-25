import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { btn } from "./ui/styles";

/** error = critical (red frame), info = informational (yellow frame), success = finished well, e.g. decoding (green frame) */
export type NoticeKind = "info" | "error" | "success";
/** `title` = the track the message is about (bold); `text` = what happened. */
export interface Notice { id: number; title?: string; text: string; kind: NoticeKind; trackId?: string }

const FRAME: Record<NoticeKind, string> = {
  error: "border-rose-500/70",
  info: "border-amber-500/70",
  success: "border-emerald-500/70",
};
const HIDE_MS = 8000;   // the same for every kind

type ToastProps = { lang: "uk" | "en"; actionLabel?: string; onAction?: (n: Notice) => void; openTrackId?: string | null; onClose: (id: number) => void };

/**
 * Short messages in the bottom right corner, one under another (the newest at the bottom): they do not move anything on the page
 * and each goes away by itself (it stays while the pointer is over it). With `actionLabel` a message about a track offers one action ("Open").
 */
export function Toasts(props: ToastProps & { notices: Notice[] }) {
  const { notices, ...rest } = props;
  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-[90] flex max-w-[calc(100vw-2rem)] flex-col items-end gap-2">
      {notices.map((n) => <Toast key={n.id} notice={n} {...rest} />)}
    </div>
  );
}

function Toast(props: ToastProps & { notice: Notice }) {
  const { notice, lang, actionLabel, onAction, openTrackId, onClose } = props;
  const [hover, setHover] = useState(false);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (hover) return;
    const t = setTimeout(() => closeRef.current(notice.id), HIDE_MS);
    return () => clearTimeout(t);
  }, [notice.id, hover]);
  const err = notice.kind === "error";
  return (
    <div role={err ? "alert" : "status"} aria-live={err ? "assertive" : "polite"}
      onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}
      className={`pointer-events-auto flex w-80 max-w-full items-start gap-3 rounded-xl border-2 bg-surface px-4 py-3 text-sm shadow-lg ${FRAME[notice.kind]}`}>
      <div className="min-w-0 flex-1">
        {notice.title && <p className="break-words font-bold text-ink">{notice.title}</p>}
        <p className={`break-words ${err ? "text-rose-400" : "text-ink"}`}>{notice.text}</p>
        {actionLabel && onAction && notice.trackId && notice.trackId !== openTrackId && (
          <button type="button" className={`${btn.primary} mt-2`} onClick={() => { onAction(notice); onClose(notice.id); }}>{actionLabel}</button>
        )}
      </div>
      <button type="button" onClick={() => onClose(notice.id)} className={btn.icon} aria-label={lang === "en" ? "Close" : "Закрити"} title={lang === "en" ? "Close" : "Закрити"}>
        <X className="w-4 h-4" />
      </button>
    </div>
  );
}
