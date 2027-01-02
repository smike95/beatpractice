import { useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import type { TempoSection } from "../utils/sections";

/**
 * The sections of the song, in a block in the row of the clock and of the bar buttons: as many as fit there. "More" lets the
 * block flow down into the full width of the card, with all of them. It gives two children to that (wrapping) row: the block
 * itself and, when open, its lower part on a line of its own; the two are drawn as one shape (.sec-* in index.css).
 */
export function SectionsStrip(props: {
  sections: TempoSection[]; position: number; lang: "uk" | "en"; onSeek: (sec: number) => void;
}) {
  const { sections, position, lang, onSeek } = props;
  const L = (uk: string, en: string) => (lang === "en" ? en : uk);
  const many = sections.length > 1;
  const box = useRef<HTMLDivElement>(null);
  const ruler = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(sections.length);
  const [open, setOpen] = useState(false);
  const [width, setWidth] = useState(0);

  const head = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  // whether the lower part stands right under the block (in a narrow window the bar buttons come between), and whether
  // there is room at each side for the rounded inner corner
  const [join, setJoin] = useState({ on: false, left: false, right: false });

  // a narrow window: the bar buttons do not fit beside the block, so the opened block stays whole, above them
  const [narrow, setNarrow] = useState(false);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(() => setWidth(el.clientWidth));
    watch.observe(el);
    setWidth(el.clientWidth);
    return () => watch.disconnect();
  }, []);
  useLayoutEffect(() => {
    const widths = Array.from(ruler.current?.children ?? []).map((c) => (c as HTMLElement).offsetWidth);
    const count = (room: number) => { let n = 0, used = 0; for (const w of widths) { used += w + (n ? 6 : 0); if (used > room) break; n++; } return n; };
    let n = count(width);
    if (n < widths.length) n = Math.max(1, count(width - 76));   // 76 = the "more" button
    setFit(n);
  }, [width, sections, lang]);

  const expanded = open && fit < sections.length;
  useLayoutEffect(() => {
    const row = head.current?.parentElement;
    const clock = row?.firstElementChild as HTMLElement | null | undefined, nav = row?.lastElementChild as HTMLElement | null | undefined;
    // 248 = the least width of the block (14rem = 224) and two gaps of the row
    if (row && clock && nav) setNarrow(row.clientWidth < clock.offsetWidth + nav.offsetWidth + 248);
  });
  useLayoutEffect(() => {
    const h = head.current, b = body.current;
    const under = !!h && !!b && Math.abs(b.offsetTop - (h.offsetTop + h.offsetHeight) - 12) < 3;   // 12 = the gap of the row
    const next = {
      on: under,
      left: under && h!.offsetLeft - b!.offsetLeft >= 12,
      right: under && b!.offsetLeft + b!.offsetWidth - (h!.offsetLeft + h!.offsetWidth) >= 12,
    };
    setJoin((old) => (old.on === next.on && old.left === next.left && old.right === next.right ? old : next));
  });

  // the section that is playing stays in sight
  const now = sections.findIndex((s) => position >= s.startTime && position < s.endTime);
  const from = !open && now >= fit ? Math.min(now, sections.length - fit) : 0;

  const chip = (s: TempoSection, i: number, inRuler = false) => (
    <button key={i} type="button" tabIndex={inRuler ? -1 : undefined} onClick={() => onSeek(s.loopStart)} aria-current={!inRuler && i === now ? "true" : undefined}
      title={L("Перейти на початок секції", "Go to the start of the section")}
      className={`inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-xs font-semibold text-ink-2 transition-colors ${
        many && i === now ? "bg-accent/20" : "bg-control hover:bg-control-hover"}`}>
      {many && <strong className="font-mono text-sm text-accent-text">{i + 1}</strong>}
      {s.bpm > 0 && <span><strong className="font-mono text-ink">{Math.round(s.bpm)}</strong> BPM</span>}
      <span className="font-mono">{s.label}</span>
      {many && <span className="text-ink-3">{L("т.", "bars")} {s.firstBar}–{s.lastBar}</span>}
    </button>
  );

  return (
    <>
      <div ref={head} id="sections-block" role="group" aria-label={L("Секції пісні", "Sections of the song")}
        className={`sec-box relative flex min-w-[14rem] items-center gap-x-2 pl-3 pr-1 ${expanded && narrow ? "basis-full flex-wrap" : "h-10 flex-1"} ${join.on ? "rounded-t-xl !border-b-0" : "rounded-xl"}`}>
        <span className="shrink-0 text-xs font-semibold text-ink-3">{L("Секція:", "Section:")}</span>
        <div ref={box} id="sections-strip" className="relative flex h-[38px] min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
        <div ref={ruler} aria-hidden="true" className="pointer-events-none invisible absolute left-0 top-0 flex gap-1.5">{sections.map((s, i) => chip(s, i, true))}</div>
        {!open && sections.slice(from, from + fit).map((s, k) => chip(s, from + k))}
        {fit < sections.length && (
          <button type="button" id="btn-more-sections" aria-expanded={open} onClick={() => setOpen((v) => !v)}
            className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-lg px-2 text-xs font-semibold text-ink-2 hover:bg-control">
            {open ? <>{L("Згорнути", "Less")}<ChevronUp className="icon-sm" /></> : <>{L("Ще", "More")} {sections.length - fit}<ChevronDown className="icon-sm" /></>}
          </button>
        )}
        </div>
        {expanded && narrow && (
          <div id="sections-all" className="-ml-2 flex basis-full flex-wrap gap-1.5 pb-1">{sections.map((s, i) => chip(s, i))}</div>
        )}
        {join.on && (
          <span aria-hidden="true" className="sec-neck">
            {join.left && <span className="sec-fillet sec-fillet-l" />}
            {join.right && <span className="sec-fillet sec-fillet-r" />}
          </span>
        )}
      </div>
      {expanded && !narrow && (
        <div ref={body} id="sections-all" className={`sec-box order-last flex basis-full flex-wrap gap-1.5 rounded-xl p-2 ${join.on && !join.left ? "rounded-tl-none" : ""} ${join.on && !join.right ? "rounded-tr-none" : ""}`}>
          {sections.map((s, i) => chip(s, i))}
        </div>
      )}
    </>
  );
}
