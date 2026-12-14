import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { btn } from "./ui/styles";

export interface Notice { id: number; text: string; kind: "info" | "error"; trackId?: string }

/**
 * A short message in the bottom right corner: it does not move anything on the page and goes away by itself
 * (it stays while the pointer is over it). With `actionLabel` it also offers one action (e.g. "Open").
 */
export function Toast(props: { notice: Notice | null; lang: "uk" | "en"; actionLabel?: string; onAction?: (n: Notice) => void; onClose: () => void }) {
  const { notice, lang, actionLabel, onAction, onClose } = props;
  const [hover, setHover] = useState(false);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!notice || hover) return;
    const t = setTimeout(() => closeRef.current(), notice.kind === "error" ? 12000 : 8000);
    return () => clearTimeout(t);
  }, [notice, hover]);
  if (!notice) return null;
  const err = notice.kind === "error";
  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-[90] flex max-w-[calc(100vw-2rem)] justify-end">
      <div role={err ? "alert" : "status"} aria-live={err ? "assertive" : "polite"}
        onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}
        className={`pointer-events-auto flex w-80 max-w-full items-start gap-3 rounded-xl border bg-surface px-4 py-3 text-sm shadow-lg ${err ? "border-rose-500/60" : "border-line"}`}>
        <div className="min-w-0 flex-1">
          <p className={`break-words ${err ? "text-rose-400" : "text-ink"}`}>{notice.text}</p>
          {actionLabel && onAction && notice.trackId && (
            <button type="button" className={`${btn.primary} mt-2`} onClick={() => { onAction(notice); onClose(); }}>{actionLabel}</button>
          )}
        </div>
        <button type="button" onClick={onClose} className={btn.icon} aria-label={lang === "en" ? "Close" : "Закрити"} title={lang === "en" ? "Close" : "Закрити"}>
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
