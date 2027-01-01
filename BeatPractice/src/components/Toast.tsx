import { useEffect, useRef, useState } from "react";
import { ChevronDown, Music, X } from "lucide-react";
import { msg } from "../utils/messages";

/** error = critical (red frame), info = informational (yellow frame), success = finished well, e.g. decoding (green frame) */
export type NoticeKind = "info" | "error" | "success";
/** `title` = the track the message is about (bold); `text` = what happened. */
export interface Notice { id: number; title?: string; text: string; kind: NoticeKind; trackId?: string }

const HIDE_MS = 8000;   // the same for every kind

/** What a message shows about its track (read when drawn: the cover and the tempo may arrive a moment later). */
export interface NoticeTrack { cover?: string; data?: { duration: string; bpm: string; meter: string } }

type ToastProps = {
  lang: "uk" | "en"; actionLabel?: string; onAction?: (n: Notice) => void; openTrackId?: string | null;
  trackInfo?: (trackId: string) => NoticeTrack; onClose: (id: number) => void;
};

/** The colour of the word and of the frame of a message. Green is the one of the Play button (the word on dark takes the lighter shade to stay readable). */
const WORD: Record<NoticeKind, string> = { success: "text-emerald-700 dark:text-emerald-500", info: "text-amber-500", error: "text-rose-500" };
const FRAME: Record<NoticeKind, string> = {
  success: "border-2 border-emerald-600 shadow-2xl",
  info: "border-2 border-amber-500 shadow-2xl",
  error: "border-2 border-rose-500 shadow-2xl",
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
// macOS shows notifications in the top right corner, Windows at the bottom
const onMac = typeof navigator !== "undefined" && /Macintosh/i.test(navigator.userAgent);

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
    <div id="notices" className={`fixed ${onMac ? "top-4" : "bottom-4"} right-4 z-[90] flex w-96 max-w-[calc(100vw-2rem)] flex-col gap-2`}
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
            {n > 2 && <span aria-hidden="true" className="absolute inset-x-6 -top-3 h-6 rounded-xl border border-outline bg-surface" />}
            <span aria-hidden="true" className="absolute inset-x-3 -top-1.5 h-6 rounded-xl border border-outline bg-surface" />
            <div className="relative"><Card notice={newest} compact {...rest} /></div>
          </div>
          <button type="button" onClick={() => setOpen(true)}
            className="mx-2 flex w-[calc(100%-1rem)] items-center justify-between gap-2 rounded-b-xl border border-t-0 border-outline bg-surface px-4 py-2 text-left text-xs font-semibold text-ink-2 shadow-lg hover:bg-control cursor-pointer">
            <span>{more}</span><ChevronDown className="w-4 h-4 shrink-0" />
          </button>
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
  const word = done ? notice.text : err ? (en ? "Error" : "Помилка") : (en ? "Note" : "До відома");
  const canOpen = (done || notice.kind === "info") && !!actionLabel && !!onAction && !!notice.trackId && notice.trackId !== openTrackId;
  return (
    <div role={err ? "alert" : "status"} aria-live={err ? "assertive" : "polite"} className={`rounded-xl bg-surface px-3 pt-1.5 pb-3 text-sm ${FRAME[notice.kind]}`}>
      {/* as low as a click target may be: 24 px (WCAG 2.2, 2.5.8) */}
      <div className="mb-1.5 flex h-6 items-center justify-between gap-2">
        <p className={`text-xs font-bold ${WORD[notice.kind]}`}>{word}</p>
        <button type="button" onClick={() => onClose(notice.id)} className="-mr-1 inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-ink-2 hover:bg-control hover:text-ink" aria-label={en ? "Close" : "Закрити"} title={en ? "Close" : "Закрити"}>
          <X className="w-4 h-4" />
        </button>
      </div>
      {/* the cover, the track and its action in one row */}
      <div className="flex items-center gap-3">
        {notice.title && (
          <span className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-control text-ink-3">
            {track?.cover ? <img src={track.cover} alt="" className="h-full w-full object-cover" /> : <Music className="w-5 h-5" />}
          </span>
        )}
        <div className="min-w-0 flex-1">
          {notice.title && <p className="break-words font-bold text-ink">{notice.title}</p>}
          {!done && <p className="break-words text-xs text-ink-2">{notice.text}</p>}
          {done && track?.data && (
            <p className="flex flex-wrap items-center gap-1.5 text-xs text-ink-3">
              <span>{track.data.duration}</span><span>•</span><span className="font-semibold">{track.data.bpm}</span><span>•</span><span>{track.data.meter}</span>
            </p>
          )}
        </div>
        {canOpen && !compact && (
          <button type="button" className="h-7 shrink-0 cursor-pointer rounded-lg bg-emerald-600 px-2.5 text-xs font-semibold text-white hover:bg-emerald-500" onClick={() => { onAction!(notice); onClose(notice.id); }}>
            {actionLabel}
          </button>
        )}
      </div>
    </div>
  );
}
