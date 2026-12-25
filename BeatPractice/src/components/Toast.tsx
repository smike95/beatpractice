import { useEffect, useRef, useState } from "react";
import { ArrowRight, ChevronDown, Music, X } from "lucide-react";
import { msg } from "../utils/messages";
import { btn } from "./ui/styles";

/** error = critical (red frame), info = informational (yellow frame), success = finished well, e.g. decoding (green frame) */
export type NoticeKind = "info" | "error" | "success";
/** `title` = the track the message is about (bold); `text` = what happened. */
export interface Notice { id: number; title?: string; text: string; kind: NoticeKind; trackId?: string }

const HIDE_MS = 8000;   // the same for every kind

/** What a message shows about its track (read when drawn: the cover and the tempo may arrive a moment later). */
export interface NoticeTrack { cover?: string; detail?: string }

type ToastProps = {
  lang: "uk" | "en"; actionLabel?: string; onAction?: (n: Notice) => void; openTrackId?: string | null;
  trackInfo?: (trackId: string) => NoticeTrack; onClose: (id: number) => void;
};

const BADGE: Record<NoticeKind, string> = {
  success: "border-emerald-500/40 bg-emerald-500/10 text-emerald-500",
  info: "border-amber-500/40 bg-amber-500/10 text-amber-500",
  error: "border-rose-500/40 bg-rose-500/10 text-rose-500",
};

/** "3 треки", "5 треків": the Ukrainian forms after a number. */
const plural = (n: number, one: string, few: string, many: string) =>
  n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? few : many;

/** The life of one message: it goes away by itself; while the pointer is over the messages (or all are shown) the time waits. */
function Expire({ id, paused, onClose }: { id: number; paused: boolean; onClose: (id: number) => void }) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (paused) return;
    const t = setTimeout(() => closeRef.current(id), HIDE_MS);
    return () => clearTimeout(t);
  }, [id, paused]);
  return null;
}

/**
 * Short messages in the bottom right corner. One is a card; several are a stack with the newest on top, which unfolds into the list.
 * With `actionLabel` a message about a finished track offers one action ("Open").
 */
export function Toasts(props: ToastProps & { notices: Notice[] }) {
  const { notices, ...rest } = props;
  const [hover, setHover] = useState(false);
  const [open, setOpen] = useState(false);
  const n = notices.length;
  useEffect(() => { if (n < 2) setOpen(false); if (n === 0) setHover(false); }, [n]);
  const en = props.lang === "en";
  if (n === 0) return null;
  const newest = notices[n - 1];
  const others = n - 1;
  const allAnalysed = notices.every((x) => x.kind === "success" && x.text === msg("analysed"));
  const more = allAnalysed
    ? (en ? `+ ${others} more ${others === 1 ? "track" : "tracks"} recognised` : `+ ще ${others} ${plural(others, "трек", "треки", "треків")} розпізнано`)
    : (en ? `+ ${others} more` : `+ ще ${others} ${plural(others, "сповіщення", "сповіщення", "сповіщень")}`);
  const small = "rounded-lg border border-outline px-3 py-1.5 text-xs font-semibold text-ink hover:bg-control cursor-pointer";
  return (
    <div id="notices" className="fixed bottom-4 right-4 z-[90] flex w-96 max-w-[calc(100vw-2rem)] flex-col gap-2"
      onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      {notices.map((x) => <Expire key={x.id} id={x.id} paused={hover || open} onClose={props.onClose} />)}
      {n === 1 && <Card notice={newest} {...rest} />}
      {n > 1 && open && (
        <>
          <div className="flex max-h-[70vh] flex-col gap-2 overflow-y-auto">
            {[...notices].reverse().map((x) => <Card key={x.id} notice={x} {...rest} />)}
          </div>
          <button type="button" className={`${small} self-end bg-surface shadow-lg`} onClick={() => setOpen(false)}>{en ? "Show less" : "Згорнути"}</button>
        </>
      )}
      {n > 1 && !open && (
        <div className="pt-3">
          <div className="relative">
            {n > 2 && <span aria-hidden="true" className="absolute inset-x-6 -top-3 h-6 rounded-xl border border-line bg-surface" />}
            <span aria-hidden="true" className="absolute inset-x-3 -top-1.5 h-6 rounded-xl border border-line bg-surface" />
            <div className="relative"><Card notice={newest} compact {...rest} /></div>
          </div>
          <div className="mx-2 rounded-b-xl border border-t-0 border-line bg-surface shadow-lg">
            <button type="button" onClick={() => setOpen(true)} className="flex w-full items-center justify-between gap-2 border-b border-line px-4 py-2 text-left text-xs text-ink-3 hover:bg-control cursor-pointer">
              <span>{more}</span><ChevronDown className="w-4 h-4 shrink-0" />
            </button>
            <div className="flex items-center justify-between gap-2 px-3 py-2">
              <span className="rounded-full border border-line bg-control px-3 py-1 text-xs text-ink-3">{en ? `${n} notifications` : `${n} ${plural(n, "сповіщення", "сповіщення", "сповіщень")}`}</span>
              <button type="button" className={small} onClick={() => setOpen(true)}>{en ? `View all (${n})` : `Переглянути всі (${n})`}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** One message. `compact` = the top of the folded stack: the name and one line. */
function Card(props: ToastProps & { notice: Notice; compact?: boolean }) {
  const { notice, lang, actionLabel, onAction, openTrackId, trackInfo, onClose, compact } = props;
  const en = lang === "en";
  const err = notice.kind === "error";
  const done = notice.kind === "success";
  const track = notice.trackId ? trackInfo?.(notice.trackId) : undefined;
  const badge = done ? (notice.text === msg("analysed") ? (en ? "Track recognised" : "Розпізнано трек") : notice.text)
    : err ? (en ? "Error" : "Помилка") : (en ? "Note" : "До відома");
  const canOpen = done && !!actionLabel && !!onAction && !!notice.trackId && notice.trackId !== openTrackId;
  const line = !done ? notice.text : compact ? notice.text : [track?.detail, canOpen ? (en ? "Ready to open" : "Готово до відкриття") : ""].filter(Boolean).join(" • ");
  return (
    <div role={err ? "alert" : "status"} aria-live={err ? "assertive" : "polite"} className="rounded-xl border border-line bg-surface p-3 text-sm shadow-lg">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          {!compact && (
            <span className={`mb-2 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide ${BADGE[notice.kind]}`}>
              <span className="h-1.5 w-1.5 rounded-full bg-current" />{badge}
            </span>
          )}
          <div className="flex items-center gap-3">
            {notice.title && (
              <span className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-full bg-control text-ink-3">
                {track?.cover ? <img src={track.cover} alt="" className="h-full w-full object-cover" /> : <Music className="w-5 h-5" />}
              </span>
            )}
            <div className="min-w-0">
              {notice.title && <p className="break-words font-bold text-ink">{notice.title}</p>}
              {line && <p className="break-words text-xs text-ink-3">{line}</p>}
            </div>
          </div>
        </div>
        <button type="button" onClick={() => onClose(notice.id)} className={btn.icon} aria-label={en ? "Close" : "Закрити"} title={en ? "Close" : "Закрити"}>
          <X className="w-4 h-4" />
        </button>
      </div>
      {canOpen && !compact && (
        <button type="button" className={`${btn.success} mt-3 inline-flex items-center gap-1.5`} onClick={() => { onAction!(notice); onClose(notice.id); }}>
          {actionLabel}<ArrowRight className="w-4 h-4" />
        </button>
      )}
    </div>
  );
}
