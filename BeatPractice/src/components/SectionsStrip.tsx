import { useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import type { TempoSection } from "../utils/sections";

/**
 * The sections of the song, in the row of the clock and of the bar buttons: as many as fit there; "more" opens all of them
 * in a block below. It gives two children to that (wrapping) row: the strip itself and, when open, the block on a line of its own.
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

  // the section that is playing stays in sight
  const now = sections.findIndex((s) => position >= s.startTime && position < s.endTime);
  const from = !open && now >= fit ? Math.min(now, sections.length - fit) : 0;

  const chip = (s: TempoSection, i: number, inRuler = false) => (
    <button key={i} type="button" tabIndex={inRuler ? -1 : undefined} onClick={() => onSeek(s.loopStart)} aria-current={!inRuler && i === now ? "true" : undefined}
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
      <div ref={box} id="sections-strip" role="group" aria-label={L("Секції пісні", "Sections of the song")} className="relative flex h-10 min-w-[11rem] flex-1 items-center gap-1.5 overflow-hidden">
        <div ref={ruler} aria-hidden="true" className="pointer-events-none invisible absolute left-0 top-0 flex gap-1.5">{sections.map((s, i) => chip(s, i, true))}</div>
        {!open && sections.slice(from, from + fit).map((s, k) => chip(s, from + k))}
        {fit < sections.length && (
          <button type="button" id="btn-more-sections" aria-expanded={open} onClick={() => setOpen((v) => !v)}
            className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-lg px-2 text-xs font-semibold text-ink-2 hover:bg-control">
            {open ? <>{L("Згорнути", "Less")}<ChevronUp className="icon-sm" /></> : <>{L("Ще", "More")} {sections.length - fit}<ChevronDown className="icon-sm" /></>}
          </button>
        )}
      </div>
      {open && fit < sections.length && (
        <div id="sections-all" className="order-last flex basis-full flex-wrap gap-1.5">{sections.map((s, i) => chip(s, i))}</div>
      )}
    </>
  );
}
