import { drawWave, makeWaveShape, waveShades } from "../utils/waveShape";
import { InfoTip } from "./ui/InfoTip";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { WaveFill } from "./WaveFill";
import { SmoothHeight } from "./ui/SmoothHeight";
import { ChevronLeft, ChevronRight, ZoomIn, ZoomOut, LocateFixed, Pencil, Power, Trash2 } from "lucide-react";
import { SongData } from "../core";
import { LoopRange, LoopSlot, barsText, loopColor, loopLabel } from "../types";
import { useAccentRgb } from "../utils/accent";
import { TempoSection } from "../utils/sections";
import { FONT_EVENT, canvasFont } from "../utils/appFont";
import { PositionSmoother } from "../utils/positionSmoother";

type Lang = "uk" | "en";

interface Props {
  bands?: number[] | null;          // low / middle / high loudness for every peak: the detailed picture
  song: SongData | null;
  loading?: boolean;                 // the track is being loaded: the place of the waveform shows the bars appearing
  analysisProgress?: number | null;  // 0..1 while this track is being analysed: a see-through fill over the waveform
  loadWave?: { values: number[]; fake: boolean } | null;   // the picture that is drawn while loading
  loadingStatus?: React.ReactNode;   // the message and the percent, in the place of the sections
  previewSeek?: React.ReactNode;     // while the original can already be played: its position bar, in the place of the minimap
  duration: number;
  position: number;
  playing: boolean;
  barTimes: number[];
  sections: TempoSection[];
  loop: LoopRange;
  loops: LoopSlot[];
  activeLoop: number | null;
  selectedLoop: number;                   // the loop that a drag replaces when there is no room for a new one
  speed: number; // playback ratio: clock times are shown as they are heard at this speed
  isDark: boolean;
  currentBeat: number; // 0-based
  beatsPerBar: number;
  lang: Lang;
  /** overview of every separated part and the level each is heard at (0 = off); empty = parts are not used */
  stemPeaks?: number[][];
  stemGains?: number[];
  onSeek: (t: number) => void;
  onDragLoop: (start: number, end: number) => void;
  onUpdateLoop?: (idx: number, slot: LoopSlot) => void;   // a loop edge was moved with its handle
  maxLoops: number;                       // dragging makes a new loop while there is room for one
  onRemoveLoop: (index: number) => void;
  /** turns a loop on (its index) or off (null) right on the waveform */
  onActivateLoop?: (index: number | null) => void;
  onJumpBar: (dir: -1 | 1) => void;
}

const PRESET_ZOOMS = [1, 2, 4, 8];
const ZOOM_MAX = 32;
const ZOOM_FACTOR = 1.25;   // one step of the − / + buttons and of Ctrl + wheel
const nextZoom = (z: number, dir: 1 | -1): number => {
  let n = dir > 0 ? z * ZOOM_FACTOR : z / ZOOM_FACTOR;
  n = Math.min(ZOOM_MAX, Math.max(1, Math.round(n * 1000) / 1000));
  return n < 1.02 ? 1 : n;
};

function fmt(t: number): string {
  if (!isFinite(t) || t < 0) t = 0;
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, "0")}`;
}

/** index of the last element <= t, or -1 */
export function lastLE(arr: number[], t: number): number {
  let lo = 0;
  let hi = arr.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] <= t) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

export function useWidth(ref: React.RefObject<HTMLElement | null>): number {
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    setW(el.clientWidth);
    return () => ro.disconnect();
  }, [ref]);
  return w;
}

export function prepCanvas(cv: HTMLCanvasElement, w: number, h: number): CanvasRenderingContext2D | null {
  const dpr = window.devicePixelRatio || 1;
  const pw = Math.round(w * dpr);
  const ph = Math.round(h * dpr);
  if (cv.width !== pw || cv.height !== ph) {
    cv.width = pw;
    cv.height = ph;
  }
  const ctx = cv.getContext("2d");
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return ctx;
}

/** (a song of an older core has no detail: the peaks are drawn then) */
export function drawPeaks(
  ctx: CanvasRenderingContext2D,
  peaks: number[],
  w: number,
  y0: number,
  h: number,
  tStart: number,
  tEnd: number,
  color: string,
) {
  if (peaks.length === 0 || tEnd <= tStart) return;
  const mid = y0 + h / 2;
  ctx.fillStyle = color;
  for (let x = 0; x < w; x++) {
    const ta = tStart + ((tEnd - tStart) * x) / w;
    const tb = tStart + ((tEnd - tStart) * (x + 1)) / w;
    const i0 = Math.max(0, Math.floor(ta * 100));
    const i1 = Math.max(i0 + 1, Math.floor(tb * 100));
    let m = 0;
    for (let i = i0; i < i1 && i < peaks.length; i++) if (peaks[i] > m) m = peaks[i];
    const a = Math.max(0.5, m * (h / 2 - 1));
    ctx.fillRect(x, mid - a, 1, a * 2);
  }
}

export function Waveform(props: Props) {
  const { bands = null } = props;
  const shape = useMemo(() => (bands ? makeWaveShape(bands) : null), [bands]);
  const { song, duration, position, playing, barTimes, sections, loop, loops, activeLoop, selectedLoop, speed, isDark, currentBeat, beatsPerBar, lang } = props;
  const { stemPeaks, stemGains, loading = false, analysisProgress = null, loadWave = null, loadingStatus = null, previewSeek = null } = props;
  const { onSeek, onDragLoop, onUpdateLoop, onJumpBar, maxLoops, onRemoveLoop, onActivateLoop } = props;
  const sp = speed > 0 ? speed : 1;
  // A track that is not analysed yet (or whose analysis has just ended) has no beats, but its sound is read: it is drawn, zoomed
  // and followed like any other, only without bars.
  const view = useMemo<SongData | null>(() => song ?? (shape ? { peaks: [], times: [], posInBar: [], barLength: [] } as unknown as SongData : null), [song, shape]);
  const L = (uk: string, en: string) => (lang === "en" ? en : uk);

  const [zoom, setZoom] = useState(1);
  const [viewStartS, setViewStart] = useState(0);   // the window start as stored; `viewStart` below is the one actually drawn
  const [follow, setFollow] = useState(true);
  const [dragSel, setDragSel] = useState<{ a: number; b: number } | null>(null);

  const mainRef = useRef<HTMLCanvasElement>(null);
  const miniRef = useRef<HTMLCanvasElement>(null);
  const mainBox = useRef<HTMLDivElement>(null);
  const miniBox = useRef<HTMLDivElement>(null);
  const mainW = useWidth(mainBox);
  const miniW = useWidth(miniBox);

  const [fontTick, setFontTick] = useState(0);
  useEffect(() => { const h = () => setFontTick((t) => t + 1); window.addEventListener(FONT_EVENT, h); return () => window.removeEventListener(FONT_EVENT, h); }, []);
  const MAIN_H = 150;
  const MINI_H = 34;
  const RULER_H = 22;

  const viewDur = duration > 0 ? duration / zoom : 1;
  const clampStart = useCallback(
    (s: number) => Math.min(Math.max(0, s), Math.max(0, duration - duration / zoom)),
    [duration, zoom],
  );

  // While following, the window start is computed from the playhead in the same render (not one frame later through an effect):
  // otherwise the playhead and the waveform move in separate frames and the playhead visibly twitches at high zoom.
  // The start is also rounded to whole device pixels, so the waveform does not shimmer between sub-pixel positions.
  const followsPlayhead = zoom > 1 && duration > 0 && follow && !(loop.active && loop.end > loop.start && loop.end - loop.start <= viewDur);
  let viewStart = viewStartS;
  if (followsPlayhead) {
    const raw = clampStart(position - viewDur / 2);
    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    const pxPerSec = (Math.max(1, mainW) * dpr) / viewDur;
    viewStart = clampStart(Math.round(raw * pxPerSec) / pxPerSec);
  }

  // Follow mode (zoomed in): the playhead moves to the middle of the window, then stays
  // in the middle while the waveform scrolls; once the end of the waveform reaches the
  // right edge the waveform stops and the playhead moves on to the end.
  useEffect(() => {
    if (duration <= 0) return;
    if (zoom === 1) {
      if (viewStartS !== 0) setViewStart(0);
      if (!follow) setFollow(true);
      return;
    }
    if (!follow) return;
    // A loop that fits into the window: the waveform stands still, only the playhead moves.
    // (If the loop is not in view yet, the window is placed once so that it is centred on the loop.)
    if (loop.active && loop.end > loop.start && loop.end - loop.start <= viewDur) {
      if (loop.start < viewStartS - 1e-6 || loop.end > viewStartS + viewDur + 1e-6) {
        setViewStart(clampStart((loop.start + loop.end) / 2 - viewDur / 2));
      }
      return;
    }
    const target = clampStart(position - viewDur / 2);
    if (Math.abs(target - viewStartS) > 1e-6) setViewStart(target);
  }, [position, zoom, duration, follow, loop.active, loop.start, loop.end]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- horizontal scrollbar under the waveform (manual scrolling) ----
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || duration <= 0 || zoom <= 1) return;
    const want = (viewStart / duration) * el.scrollWidth;
    if (Math.abs(el.scrollLeft - want) > 1) el.scrollLeft = want;
  }, [viewStart, zoom, duration, mainW]);
  // Only a scroll made by the person counts. The app's own scrolling while it follows reports itself late, and so does a change of the
  // width: such events must not switch the following off.
  const hand = useRef({ held: false, until: 0 });
  const touched = () => { hand.current.until = performance.now() + 400; };
  const grab = () => {
    hand.current.held = true;
    const release = () => { hand.current.held = false; touched(); window.removeEventListener("pointerup", release); window.removeEventListener("mouseup", release); window.removeEventListener("pointercancel", release); };
    window.addEventListener("pointerup", release); window.addEventListener("mouseup", release); window.addEventListener("pointercancel", release);
  };
  const onScrollbar = () => {
    if (!hand.current.held && performance.now() > hand.current.until) return;
    const el = scrollRef.current;
    if (!el || duration <= 0 || zoom <= 1) return;
    const want = (viewStart / duration) * el.scrollWidth;
    if (Math.abs(el.scrollLeft - want) <= 2) return; // echo of our own programmatic scroll
    setFollow(false);
    setViewStart(clampStart((el.scrollLeft / el.scrollWidth) * duration));
  };
  const onWheelMain = (e: React.WheelEvent) => {
    // a clear sideways gesture: a finger on a touchpad that trembles while scrolling the page is not one
    if (zoom <= 1 || duration <= 0 || Math.abs(e.deltaX) < 6 || Math.abs(e.deltaX) <= 2 * Math.abs(e.deltaY)) return;
    setFollow(false);
    setViewStart(clampStart(viewStart + (e.deltaX / Math.max(1, mainW)) * viewDur));
  };

  const changeZoom = (z: number) => {
    setZoom(z);
    if (duration > 0) setViewStart(Math.min(Math.max(0, position - duration / z / 2), Math.max(0, duration - duration / z)));
  };
  const zoomStep = (dir: 1 | -1) => {
    const n = nextZoom(zoom, dir);
    if (n !== zoom) changeZoom(n);
  };

  // Ctrl + mouse wheel over the waveform zooms (in steps of the zoom buttons) around the mouse pointer.
  const wheelRef = useRef<(e: WheelEvent) => void>(() => {});
  wheelRef.current = (e: WheelEvent) => {
    if (!e.ctrlKey || !view || duration <= 0) return;
    e.preventDefault();
    const now = performance.now();
    if (now - lastWheelZoom.current < 120) return;
    lastWheelZoom.current = now;
    const dir: 1 | -1 = e.deltaY < 0 ? 1 : -1;
    const n = nextZoom(zoom, dir);
    if (n === zoom) return;
    if (playing && follow) { changeZoom(n); return; }   // while following the playhead it stays in the middle
    const rect = mainBox.current?.getBoundingClientRect();
    const frac = rect && rect.width > 0 ? Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)) : 0.5;
    const tCursor = viewStart + frac * viewDur;
    const newDur = duration / n;
    setZoom(n);
    setViewStart(Math.min(Math.max(0, tCursor - frac * newDur), Math.max(0, duration - newDur)));
  };
  const lastWheelZoom = useRef(0);
  useEffect(() => {
    const el = mainBox.current;
    if (!el) return;
    const h = (e: WheelEvent) => wheelRef.current(e);
    el.addEventListener("wheel", h, { passive: false });
    return () => el.removeEventListener("wheel", h);
  }, []);

  const accent = useAccentRgb(isDark);   // "r g b" of the chosen accent
  const colors = useMemo(
    () => ({
      wave: isDark ? "#48484a" : "#c7c7cc",
      waveDone: isDark ? "#6e6e73" : "#8e8e93",
      // when some parts are off: the whole song is drawn dim, the parts that are heard are drawn brighter over it
      waveDim: isDark ? "#48484a" : "#e5e5ea",
      waveLive: isDark ? "#aeaeb2" : "#6e6e73",
      bar: `rgb(${accent} / ${isDark ? 0.6 : 0.55})`,
      beat: isDark ? "rgba(148,163,184,0.25)" : "rgba(100,116,139,0.22)",
      label: isDark ? "#8e8e93" : "#48484a",
      loop: `rgb(${accent} / ${isDark ? 0.32 : 0.24})`,
      dim: isDark ? "rgba(2,6,23,0.50)" : "rgba(15,23,42,0.16)",
      loopText: isDark ? "#1d1d1f" : "#ffffff",
      loopEdge: `rgb(${accent})`,
      play: "#e11d48",
      ruler: isDark ? "rgba(15,23,42,0.55)" : "rgba(241,245,249,0.9)",
    }),
    [isDark, accent],
  );
  // The part of the song that is really heard. Peaks of a mix cannot be added exactly, so the loudness of the parts that are on is compared
  // with the loudness of all parts (as the square root of the sum of squares, a good estimate for unrelated sounds) and the real overview of the song is
  // scaled by that ratio: with every part on it is exactly the real overview.
  const livePeaks = useMemo(() => {
    if (!song || !stemPeaks || !stemGains || stemPeaks.length === 0 || stemGains.length === 0) return null;
    const n = Math.min(stemPeaks.length, stemGains.length);
    const anyOff = stemGains.slice(0, n).some((g) => g <= 0);
    if (!anyOff) return null;
    const len = song.peaks.length;
    const out = new Array<number>(len).fill(0);
    for (let i = 0; i < len; i++) {
      let all = 0, act = 0;
      for (let k = 0; k < n; k++) {
        const p = stemPeaks[k][i] ?? 0;
        all += p * p;
        const a = p * Math.max(0, stemGains[k]);
        act += a * a;
      }
      out[i] = all > 1e-10 ? Math.min(1, song.peaks[i] * Math.min(1.5, Math.sqrt(act / all))) : 0;
    }
    return out;
  }, [stemPeaks, stemGains, song]);

  // the waveform itself; with some parts switched off the whole song stays faintly behind what is heard
  const paintWave = (ctx: CanvasRenderingContext2D, w: number, y0: number, h: number, a: number, b: number, plain: string) => {
    if (!view) return;
    if (!shape) {
      drawPeaks(ctx, view.peaks, w, y0, h, a, b, livePeaks ? colors.waveDim : plain);
      if (livePeaks) drawPeaks(ctx, livePeaks, w, y0, h, a, b, colors.waveLive);
      return;
    }
    const shades = waveShades(isDark);
    ctx.save();
    if (livePeaks) ctx.globalAlpha = 0.25;
    drawWave(ctx, shape, shades, w, y0, h, a, b);
    ctx.restore();
    if (livePeaks) drawWave(ctx, shape, shades, w, y0, h, a, b, (i) => (view.peaks[i] > 1e-6 ? (livePeaks[i] ?? 0) / view.peaks[i] : 0));
  };


  // ---- the playhead between the reports of the core -------------------------------------------------
  // While playing, the canvases are drawn from a frame loop (no React state per frame): the position is carried on between the ~30 reports a second.
  const smoother = useRef(new PositionSmoother());
  const smoothRef = useRef(position);
  const drawMainFn = useRef<((p: number) => void) | null>(null);
  const drawMiniFn = useRef<((p: number) => void) | null>(null);
  useEffect(() => {
    smoother.current.update(position, playing, sp, performance.now());
    if (!playing) smoothRef.current = position;
  }, [position, playing, sp]);
  const loopEndForLimit = loop.active && loop.end > loop.start ? loop.end : null;
  useEffect(() => {
    if (!playing) return;
    let id = 0;
    const frame = () => {
      const p = smoother.current.at(performance.now(), { loopEnd: loopEndForLimit, duration });
      smoothRef.current = p;
      drawMainFn.current?.(p);
      drawMiniFn.current?.(p);
      id = requestAnimationFrame(frame);
    };
    id = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(id);
  }, [playing, loopEndForLimit, duration]);
  // the start of the window for a given playhead position (follow mode keeps the playhead in the middle)
  const startFor = (p: number): number => {
    if (!followsPlayhead) return viewStart;
    const raw = clampStart(p - viewDur / 2);
    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    const pxPerSec = (Math.max(1, mainW) * dpr) / viewDur;
    return clampStart(Math.round(raw * pxPerSec) / pxPerSec);
  };

  // ---- main waveform ------------------------------------------------------------------------
  useLayoutEffect(() => {
    // read once per change of the look, not once per frame (it makes the browser work out the styles)
    const rulerBase = getComputedStyle(document.documentElement).getPropertyValue("--c-canvas").trim() || "28 28 30";
    const draw = (p: number) => {
    const cv = mainRef.current;
    if (!cv || mainW <= 0) return;
    const ctx = prepCanvas(cv, mainW, MAIN_H);
    if (!ctx || !view || duration <= 0) return;
    const w = mainW;
    const t0 = startFor(p);
    const t1 = t0 + viewDur;
    const xOf = (t: number) => ((t - t0) / viewDur) * w;
    // t0 is snapped to whole device pixels (the columns of the waveform stay the same while it scrolls, no shimmer), which alone would move
    // the picture in whole-pixel steps (1, 2, 3 pixels from frame to frame). While playing, the picture is drawn shifted by the rest of the
    // fraction of a pixel, so that it moves evenly; the playhead is drawn after the shift and stays where it is.
    const shiftPx = followsPlayhead && playing ? ((t0 - clampStart(p - viewDur / 2)) / viewDur) * w : 0;
    ctx.save();
    ctx.translate(shiftPx, 0);

    // loop region (and live selection while dragging)
    // the active loop: everything outside it is dimmed, the inside is tinted, the edges are thick
    const act = activeLoop !== null ? loops[activeLoop] : undefined;
    if (act) {
      const x0 = Math.max(0, xOf(act.start)), x1 = Math.min(w, xOf(act.end));
      ctx.fillStyle = colors.dim;
      if (x0 > 0) ctx.fillRect(0, RULER_H, x0, MAIN_H - RULER_H);
      if (x1 < w) ctx.fillRect(x1, RULER_H, w - x1, MAIN_H - RULER_H);
    }
    // the sound first: the tints and the outlines of the loops lie over it
    paintWave(ctx, w, RULER_H, MAIN_H - RULER_H, t0, t1, colors.wave);
    if (act) {
      ctx.fillStyle = loopColor(activeLoop ?? 0, isDark).fillStrong;
      ctx.fillRect(xOf(act.start), RULER_H, Math.max(1, xOf(act.end) - xOf(act.start)), MAIN_H - RULER_H);
    }
    // the other (switched off) loops: a dashed outline
    loops.forEach((l, i) => {
      if (i === activeLoop) return;
      ctx.save();
      ctx.setLineDash([6, 4]);
      const lc = loopColor(i, isDark);
      ctx.fillStyle = lc.fill;
      ctx.fillRect(xOf(l.start), RULER_H, Math.max(2, xOf(l.end) - xOf(l.start)), MAIN_H - RULER_H);
      ctx.strokeStyle = lc.solid;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(xOf(l.start) + 0.5, RULER_H + 1.5, Math.max(2, xOf(l.end) - xOf(l.start)) - 1, MAIN_H - RULER_H - 3);
      ctx.restore();
    });
    if (dragSel) {
      const a = Math.min(dragSel.a, dragSel.b), b = Math.max(dragSel.a, dragSel.b);
      const target = loops.length < maxLoops ? loops.length : Math.max(0, Math.min(loops.length - 1, selectedLoop));   // the loop that this drag makes / replaces
      const dc = loopColor(target, isDark);
      ctx.fillStyle = dc.fillStrong;
      ctx.fillRect(xOf(a), RULER_H, Math.max(1, xOf(b) - xOf(a)), MAIN_H - RULER_H);
      ctx.fillStyle = dc.solid;
      ctx.fillRect(xOf(a), RULER_H, 2, MAIN_H - RULER_H);
      ctx.fillRect(xOf(b) - 2, RULER_H, 2, MAIN_H - RULER_H);
    }

    // beats (thin) – only when there is enough room
    const times = view.times;
    const pxPerBeat = times.length > 1 ? (w / viewDur) * (duration / times.length) : 0;
    const first = Math.max(0, lastLE(times, t0));
    for (let i = first; i < times.length && times[i] <= t1; i++) {
      if (view.posInBar[i] === 1) continue;
      if (pxPerBeat < 7) break;
      const x = Math.round(xOf(times[i]));
      ctx.fillStyle = colors.beat;
      ctx.fillRect(x, RULER_H, 1, MAIN_H - RULER_H);
    }

    // bar lines + ruler
    ctx.fillStyle = colors.ruler;
    ctx.fillRect(0, 0, w, RULER_H);
    // from the usual length of a bar in the whole song, not from the bars in sight: their number changes by one while the view moves,
    // and every other number would come and go
    const lengths = barTimes.slice(1).map((t, i) => t - barTimes[i]).sort((a, b) => a - b);
    const pxPerBar = ((lengths[lengths.length >> 1] || t1 - t0) / (t1 - t0)) * w;
    const steps = [1, 2, 4, 5, 8, 10, 16, 20, 25, 50, 100, 200];
    const step = steps.find((s) => pxPerBar * s >= 52) ?? 200;
    ctx.font = canvasFont(16);
    ctx.textBaseline = "middle";
    const b0 = Math.max(0, lastLE(barTimes, t0));
    for (let b = b0; b < barTimes.length && barTimes[b] <= t1; b++) {
      const x = Math.round(xOf(barTimes[b]));
      ctx.fillStyle = colors.bar;
      ctx.fillRect(x, 0, 1, MAIN_H);
      const num = b + 1;
      if (num === 1 || num % step === 0) {
        ctx.fillStyle = colors.label;
        ctx.fillText(String(num), x + 3, RULER_H / 2 + 1);
      }
    }

    // the name of EVERY loop in the ruler (the active one in the solid colour, the others tinted). The name sits inside its loop when it fits;
    // otherwise the band continues past the loop's end, and when that would run into the next loop the whole label moves to the left,
    // so it never covers another loop. The active loop also gets thick edges and a bottom bar.
    ctx.font = canvasFont(16, true);
    ctx.textBaseline = "middle";
    const PAD = 8, GAP = 4;
    const order = loops.map((_, i) => i).filter((i) => i !== activeLoop);
    if (activeLoop !== null && loops[activeLoop]) order.push(activeLoop);   // the active loop is drawn last, on top of the others
    const rects: { i: number; left: number; right: number }[] = [];
    for (const i of order) {
      const l = loops[i];
      const x0 = xOf(l.start), x1 = xOf(l.end);
      if (x1 < 0 || x0 > w) continue;                                       // the loop is out of the view
      const isAct = i === activeLoop;
      const c = loopColor(i, isDark);
      const vx0 = Math.max(0, x0), vx1 = Math.min(w, x1);
      const name = loopLabel(l, i, lang);
      const need = ctx.measureText(name).width + PAD * 2;
      let left = vx0, right = vx1, shown = name;
      if (need > vx1 - vx0) {
        let nextX = Infinity, prevX = 0;
        loops.forEach((o, j) => {
          if (j === i) return;
          if (o.start > l.start + 1e-6) nextX = Math.min(nextX, xOf(o.start));
          else prevX = Math.max(prevX, Math.min(xOf(o.end), x0));
        });
        // the free stretch of the ruler around this loop: between the end of the previous loop and the start of the next one
        const lo = Math.max(0, prevX + GAP), hi = Math.min(w, nextX - GAP);
        if (hi - lo >= need) { left = Math.min(Math.max(vx0, lo), hi - need); right = left + need; }   // fits: as near to its own start as possible, moved left if the next loop is in the way
        else if (hi - lo > 24) { left = lo; right = hi; }                                              // no room for the whole name: use all the room and shorten it
        else { left = vx0; right = Math.max(vx1, vx0 + 24); }
        if (right - left < need) {
          let t = name;
          while (t.length > 1 && ctx.measureText(t + "…").width + PAD * 2 > right - left) t = t.slice(0, -1);
          shown = t + "…";
        }
      }
      if (!isAct) {                                                             // an opaque base under the tint: the bar numbers must not show through a name
        ctx.fillStyle = `rgb(${rulerBase})`;
        ctx.fillRect(left, 0, Math.max(0, right - left), RULER_H);
        ctx.fillRect(vx0, 0, Math.max(2, vx1 - vx0), RULER_H);
      }
      ctx.fillStyle = isAct ? c.solid : c.fillStrong;
      ctx.beginPath();                                                          // band and label as one shape: no double tint where they overlap
      ctx.rect(vx0, 0, Math.max(2, vx1 - vx0), RULER_H);
      ctx.rect(left, 0, Math.max(0, right - left), RULER_H);
      ctx.fill();
      ctx.fillStyle = isAct ? c.text : c.solid;
      ctx.fillText(shown, left + PAD, RULER_H / 2 + 1);
      const hl = Math.min(vx0, left), hr = Math.max(vx1, vx0 + 2, right);
      rects.push({ i, left: hl + shiftPx, right: hr + shiftPx });

      if (isAct) {
        ctx.fillStyle = c.solid;
        ctx.fillRect(x0 - 1, RULER_H, 4, MAIN_H - RULER_H);
        ctx.fillRect(x1 - 3, RULER_H, 4, MAIN_H - RULER_H);
        ctx.fillRect(x0, MAIN_H - 4, Math.max(2, x1 - x0), 4);
      }
    }

    ctx.restore();
    headerRects.current = rects;

    // playhead (not shifted)
    // While following, the place of the playhead is counted from the exact start of the window (the one the shifted picture has), not from
    // the start rounded to device pixels: from that one it moved by a pixel there and back. The rounding is to device pixels, and the small
    // addition keeps a middle that falls between two pixels on one side of the border.
    const px = followsPlayhead && playing ? ((p - clampStart(p - viewDur / 2)) / viewDur) * w : xOf(p);
    if (px >= -2 && px <= w + 2) {
      const dpr = window.devicePixelRatio || 1;
      const hx = Math.floor(px * dpr + 0.5 + 1e-4) / dpr;
      ctx.fillStyle = colors.play;
      ctx.fillRect(hx - 1, 0, 2, MAIN_H);
      ctx.beginPath();
      ctx.arc(hx, 5, 4, 0, Math.PI * 2);
      ctx.fill();
    }

    // the live "N bars" label of a loop being dragged: drawn LAST, above the waveform, the ruler and the playhead
    if (dragSel) {
      const a = Math.min(dragSel.a, dragSel.b), b = Math.max(dragSel.a, dragSel.b);
      const target = loops.length < maxLoops ? loops.length : Math.max(0, Math.min(loops.length - 1, selectedLoop));
      const dc = loopColor(target, isDark);
      // how many bars are selected now
      const nBars = Math.max(1, lastLE(barTimes, b - 0.001) - lastLE(barTimes, a + 0.001) + 1);
      const txt = barsText(nBars, lang);
      ctx.font = canvasFont(16, true);
      const tw = ctx.measureText(txt).width + 16;
      const cx = Math.min(w - tw / 2 - 2, Math.max(tw / 2 + 2, (xOf(a) + xOf(b)) / 2));
      ctx.fillStyle = dc.solid;
      ctx.beginPath(); ctx.roundRect(cx - tw / 2, RULER_H + 8, tw, 24, 8); ctx.fill();
      ctx.fillStyle = dc.text; ctx.textBaseline = "middle"; ctx.textAlign = "center";
      ctx.fillText(txt, cx, RULER_H + 20); ctx.textAlign = "start";
    }
    };
    drawMainFn.current = draw;
    draw(playing ? smoothRef.current : position);
    return () => { if (drawMainFn.current === draw) drawMainFn.current = null; };
    // while playing the frame loop draws; the reports of the position do not redraw (only a change of anything else does)
  }, [view, duration, playing ? 0 : position, followsPlayhead && playing ? 0 : viewStart, viewDur, mainW, loops, activeLoop, dragSel, barTimes, colors, lang, livePeaks, isDark, maxLoops, selectedLoop, fontTick, playing, shape]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- minimap --------------------------------------------------------------------------------
  useLayoutEffect(() => {
    const draw = (p: number) => {
    const cv = miniRef.current;
    if (!cv || miniW <= 0) return;
    const ctx = prepCanvas(cv, miniW, MINI_H);
    if (!ctx || !view || duration <= 0) return;
    const w = miniW;
    const xOf = (t: number) => (t / duration) * w;
    paintWave(ctx, w, 0, MINI_H, 0, duration, colors.waveDone);
    if (loop.active) {
      ctx.fillStyle = colors.loop;
      ctx.fillRect(xOf(loop.start), 0, Math.max(3, xOf(loop.end) - xOf(loop.start)), MINI_H);
      ctx.fillStyle = colors.loopEdge;
      ctx.fillRect(xOf(loop.start), 0, 2, MINI_H);
      ctx.fillRect(xOf(loop.end) - 2, 0, 2, MINI_H);
    }
    if (zoom > 1) {
      ctx.strokeStyle = colors.loopEdge;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(xOf(startFor(p)) + 0.5, 0.5, Math.max(2, xOf(viewDur)) - 1, MINI_H - 1);
    }
    ctx.fillStyle = colors.play;
    ctx.fillRect(Math.round(xOf(p)) - 1, 0, 2, MINI_H);
    };
    drawMiniFn.current = draw;
    draw(playing ? smoothRef.current : position);
    return () => { if (drawMiniFn.current === draw) drawMiniFn.current = null; };
  }, [view, duration, playing ? 0 : position, followsPlayhead && playing ? 0 : viewStart, viewDur, zoom, miniW, loop, colors, livePeaks, playing, shape]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- mouse on the main waveform --------------------------------------------------------------
  const dragRef = useRef<{ x0: number; t0: number; moved: boolean } | null>(null);

  // ---- the header strip of a loop (in the ruler row): double click = turn it on / off, right click = menu (rename, delete) ----
  const headerRects = useRef<{ i: number; left: number; right: number }[]>([]);   // set by the drawing, in drawing order: the last is on top
  const headerDown = useRef<{ i: number; x: number } | null>(null);
  const lastHeaderClick = useRef<{ i: number; t: number } | null>(null);
  const [menu, setMenu] = useState<{ i: number; x: number; y: number } | null>(null);
  const [renaming, setRenaming] = useState<{ i: number; left: number; width: number; text: string } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const headerAt = (clientX: number, clientY: number): number | null => {
    const cv = mainRef.current; if (!cv) return null;
    const r = cv.getBoundingClientRect();
    const x = clientX - r.left, y = clientY - r.top;
    if (y < 0 || y > RULER_H) return null;
    for (let k = headerRects.current.length - 1; k >= 0; k--) {                 // the top layer first
      const h = headerRects.current[k];
      if (x >= h.left && x <= h.right && loops[h.i]) return h.i;
    }
    return null;
  };
  const timeAt = (clientX: number): number => {
    const r = mainRef.current!.getBoundingClientRect();
    const f = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
    return viewStart + f * viewDur;
  };
  const barSpan = (ta: number, tb: number): [number, number] | null => {
    if (barTimes.length === 0) return null;
    const a = Math.min(ta, tb);
    const b = Math.max(ta, tb);
    const ia = Math.max(0, lastLE(barTimes, a));
    const ib = Math.max(ia, lastLE(barTimes, b));
    const start = barTimes[ia];
    const end = ib + 1 < barTimes.length ? barTimes[ib + 1] : duration;
    return [start, end];
  };

  // ---- handles on the loop edges: drag to move an edge to another bar line --------------------------
  const [edgeDrag, setEdgeDrag] = useState<{ idx: number; edge: "start" | "end"; t: number } | null>(null);
  const edgeRef = useRef<{ idx: number; edge: "start" | "end"; t: number; pid: number } | null>(null);
  const barLines = useMemo(() => {
    const out = barTimes.filter((t) => t < duration - 1e-6);
    out.push(duration);
    return out;
  }, [barTimes, duration]);
  const nearestLine = (t: number): number => {          // index into barLines of the bar line closest to t
    let best = 0;
    for (let i = 1; i < barLines.length; i++) if (Math.abs(barLines[i] - t) < Math.abs(barLines[best] - t)) best = i;
    return best;
  };
  const edgeTarget = (idx: number, edge: "start" | "end", t: number): number => {   // snapped edge time that keeps the loop at least one bar long
    const l = loops[idx];
    let k = nearestLine(t);
    if (edge === "start") k = Math.min(k, nearestLine(l.end) - 1);
    else k = Math.max(k, nearestLine(l.start) + 1);
    k = Math.min(barLines.length - 1, Math.max(0, k));
    return barLines[k];
  };
  const onContextMenuMain = (e: React.MouseEvent) => {
    e.preventDefault();
    const hit = headerAt(e.clientX, e.clientY);
    if (hit === null || !mainBox.current) { setMenu(null); return; }
    const r = mainBox.current.getBoundingClientRect();
    setMenu({ i: hit, x: Math.max(0, Math.min(e.clientX - r.left, r.width - 170)), y: Math.max(0, e.clientY - r.top) });
  };
  useEffect(() => {                                                              // the menu closes on a click elsewhere or Esc
    if (!menu) return;
    const down = (ev: PointerEvent) => { if (!menuRef.current?.contains(ev.target as Node)) setMenu(null); };
    const key = (ev: KeyboardEvent) => { if (ev.key === "Escape") setMenu(null); };
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("pointerdown", down, true); document.removeEventListener("keydown", key); };
  }, [menu]);
  const startRename = (i: number) => {
    const l = loops[i]; if (!l) return;
    const h = headerRects.current.find((r) => r.i === i);
    const left = Math.max(0, h ? h.left : 0);
    setRenaming({ i, left, width: Math.max(150, Math.min(260, mainW - left)), text: l.name ?? loopLabel(l, i, lang) });
    setMenu(null);
  };
  const commitRename = () => {
    const r = renaming; setRenaming(null);
    if (!r) return;
    const l = loops[r.i]; if (!l || !onUpdateLoop) return;
    const v = r.text.trim();
    const { name: _old, ...rest } = l;
    onUpdateLoop(r.i, v && v !== loopLabel(rest, r.i, lang) ? { ...rest, name: v } : rest);   // an empty name (or the default one) = the default name again
  };
  const onEdgeDown = (e: React.PointerEvent, idx: number, edge: "start" | "end") => {
    if (barLines.length < 2) return;
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    const t = loops[idx][edge];
    edgeRef.current = { idx, edge, t, pid: e.pointerId };
    setEdgeDrag({ idx, edge, t });
  };
  const onEdgeMove = (e: React.PointerEvent) => {
    const d = edgeRef.current;
    if (!d || d.pid !== e.pointerId) return;
    const t = edgeTarget(d.idx, d.edge, timeAt(e.clientX));
    if (t !== d.t) { d.t = t; setEdgeDrag({ idx: d.idx, edge: d.edge, t }); }
  };
  const onEdgeUp = (e: React.PointerEvent) => {
    const d = edgeRef.current;
    if (!d || d.pid !== e.pointerId) return;
    edgeRef.current = null;
    setEdgeDrag(null);
    const l = loops[d.idx];
    if (l && d.t !== l[d.edge] && onUpdateLoop) onUpdateLoop(d.idx, { ...l, [d.edge]: d.t });
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (!song) return;
    const hit = headerAt(e.clientX, e.clientY);
    if (hit !== null) { headerDown.current = e.button === 0 ? { i: hit, x: e.clientX } : null; setMenu(null); return; }   // the header: not a seek, not a drag
    if (e.button !== 0) return;
    (e.target as Element).setPointerCapture(e.pointerId);
    dragRef.current = { x0: e.clientX, t0: timeAt(e.clientX), moved: false };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d) {
      (e.currentTarget as HTMLElement).style.cursor = headerAt(e.clientX, e.clientY) !== null ? "pointer" : "crosshair";
      return;
    }
    if (!d.moved && Math.abs(e.clientX - d.x0) > 6) d.moved = true;
    if (d.moved) {
      const span = barSpan(d.t0, timeAt(e.clientX));
      if (span) setDragSel({ a: span[0], b: span[1] });
    }
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const hd = headerDown.current;
    if (hd) {
      headerDown.current = null;
      if (e.button !== 0 || Math.abs(e.clientX - hd.x) > 5) return;
      const now = performance.now(), prev = lastHeaderClick.current;
      if (prev && prev.i === hd.i && now - prev.t < 400) {                      // double click: the loop is turned on, or off if it was on
        lastHeaderClick.current = null;
        if (onActivateLoop) onActivateLoop(hd.i === activeLoop ? null : hd.i);
      } else {                                                                 // the first click of a possible double click: nothing else happens
        lastHeaderClick.current = { i: hd.i, t: now };
      }
      return;
    }
    const d = dragRef.current;
    dragRef.current = null;
    if (!d) return;
    if (d.moved) {
      const span = barSpan(d.t0, timeAt(e.clientX));
      setDragSel(null);
      if (span && span[1] > span[0]) {
        onDragLoop(span[0], span[1]);
        onSeek(span[0]);
      }
    } else {
      onSeek(d.t0);
    }
  };

  // ---- derived numbers for the header -------------------------------------------------------------
  const barIdx = barTimes.length > 0 ? Math.max(0, lastLE(barTimes, position)) : 0;
  const totalBars = barTimes.length;
  const btn =
    "h-8 px-2.5 inline-flex items-center justify-center text-center text-xs font-bold rounded-lg bg-control hover:bg-control-hover text-ink-2 border border-outline transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed";

  return (
    <div className="mt-3.5 rounded-2xl border border-line bg-surface p-3 sm:p-4 space-y-3">
      {/* clock, bar navigation, zoom */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-baseline gap-2 shrink-0">
          <span className="text-2xl font-black font-mono text-ink tabular-nums">{fmt(position / sp)}</span>
          <span className="text-xs font-mono text-ink-3">/ {fmt(duration / sp)}</span>
        </div>

        <div className="ml-auto flex shrink-0 h-10 items-center gap-1.5 bg-canvas border border-line rounded-xl px-1 select-none">
          <button className={btn} disabled={!song} onClick={() => onJumpBar(-1)} title={L("Такт назад (←)", "Previous bar (←)")}>
            <span className="inline-flex items-center justify-center gap-0.5"><ChevronLeft className="icon-sm" />{L("Такт", "Bar")}</span>
          </button>
          <span className="px-2 text-xs text-ink-2 inline-flex items-center gap-1.5 whitespace-nowrap">
            {L("Такт", "Bar")} <strong className="font-mono text-ink">{totalBars ? barIdx + 1 : "—"}</strong>
            <span className="text-ink-4">/ {totalBars || "—"}</span>
            <span className="text-ink-4">•</span>
            <strong className="font-mono text-emerald-500">{song ? `${currentBeat + 1}/${beatsPerBar}` : "—"}</strong>
          </span>
          <button className={btn} disabled={!song} onClick={() => onJumpBar(1)} title={L("Такт вперед (→)", "Next bar (→)")}>
            <span className="inline-flex items-center justify-center gap-0.5">{L("Такт", "Bar")}<ChevronRight className="icon-sm" /></span>
          </button>
        </div>
      </div>

      {/* sections */}
      {/* one block of one height: the status while loading, then the sections (also a single one) */}
      {(loading || sections.length > 0) && (
        <SmoothHeight>
        <div id="sections-block" className="flex min-h-[50px] items-center gap-2 flex-wrap rounded-xl bg-canvas/60 border border-line px-3 py-2">
          {!song && loading ? loadingStatus : (<>
          <span className="text-xs font-semibold text-ink-3">{L("Секції:", "Sections:")}</span>
          {sections.map((s, i) => {
            const active = position >= s.startTime && position < s.endTime;
            return (
              <button
                key={i}
                onClick={() => onSeek(s.loopStart)}
                title={`${L("Такти", "Bars")} ${s.firstBar}–${s.lastBar}, ${fmt(s.startTime / sp)}`}
                className={`px-3 py-1 rounded-lg text-xs font-bold flex items-center gap-2 border-[3px] cursor-pointer transition-colors bg-control text-ink-2 hover:bg-control-hover ${
                  active ? "border-accent" : "border-transparent"
                }`}
              >
                <span className="w-2 h-2 rounded-full bg-accent" />
                <span>{sections.length === 1 ? L("Весь трек", "Whole track") : `${L("Секція", "Section")} ${i + 1}`}</span>
                <span className="font-mono text-xs opacity-80">{s.label}</span>
                {s.bpm > 0 && <span className="font-mono text-xs text-accent-text">{Math.round(s.bpm)}</span>}
              </button>
            );
          })}
          </>)}
        </div>
        </SmoothHeight>
      )}

      {/* minimap */}
      <div>
        <div className="flex items-center justify-between text-xs text-ink-3 mb-1">
          <span>{L("Мінікарта треку", "Track minimap")}</span>
          <span className="font-mono">{totalBars ? `${barsText(totalBars, lang)} (${fmt(duration / sp)})` : ""}</span>
        </div>
        <div ref={miniBox} className="relative rounded-lg overflow-hidden bg-canvas border border-line">
          {!view && previewSeek && <div className="absolute inset-0 flex items-center px-3">{previewSeek}</div>}
          <canvas
            ref={miniRef}
            style={{ width: "100%", height: MINI_H, display: "block", cursor: "pointer" }}
            onClick={(e) => {
              if (duration <= 0) return;
              const r = (e.target as HTMLCanvasElement).getBoundingClientRect();
              onSeek(((e.clientX - r.left) / r.width) * duration);
            }}
          />
        </div>
      </div>

      {/* main waveform */}
      <div ref={mainBox} className="rounded-lg overflow-hidden bg-canvas border border-line relative select-none">
        <canvas
          ref={mainRef}
          style={{ width: "100%", height: MAIN_H, display: "block", cursor: "crosshair", touchAction: "none" }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onContextMenu={onContextMenuMain}
          onWheel={onWheelMain}
        />
        {/* right click on the header of a loop: the menu */}
        {menu && loops[menu.i] && (
          <div ref={menuRef} role="menu" style={{ left: menu.x, top: menu.y }}
            className="absolute z-30 w-[170px] rounded-xl border border-line bg-surface py-1 text-sm shadow-lg">
            <button type="button" role="menuitem" onClick={() => { const i = menu.i; setMenu(null); onActivateLoop?.(activeLoop === i ? null : i); }}
              className="w-full flex items-center gap-2 px-3 py-2 text-left text-ink hover:bg-control cursor-pointer">
              <Power className="w-4 h-4" /> {activeLoop === menu.i ? L("Вимкнути", "Turn off") : L("Увімкнути", "Turn on")}
            </button>
            <button type="button" role="menuitem" onClick={() => startRename(menu.i)}
              className="w-full flex items-center gap-2 px-3 py-2 text-left text-ink hover:bg-control cursor-pointer">
              <Pencil className="w-4 h-4" /> {L("Перейменувати", "Rename")}
            </button>
            <button type="button" role="menuitem" onClick={() => { const i = menu.i; setMenu(null); onRemoveLoop(i); }}
              className="w-full flex items-center gap-2 px-3 py-2 text-left text-rose-400 hover:bg-control cursor-pointer">
              <Trash2 className="w-4 h-4" /> {L("Видалити", "Delete")}
            </button>
          </div>
        )}
        {renaming && (
          <input autoFocus value={renaming.text} maxLength={40}
            aria-label={L("Назва циклу", "Loop name")}
            style={{ left: renaming.left, top: 0, width: renaming.width, height: RULER_H }}
            className="absolute z-30 px-2 text-sm font-bold rounded-sm border-2 border-accent bg-surface text-ink outline-none"
            onChange={(e) => setRenaming({ ...renaming, text: e.target.value })}
            onFocus={(e) => e.currentTarget.select()}
            onKeyDown={(e) => { if (e.key === "Enter") commitRename(); else if (e.key === "Escape") setRenaming(null); e.stopPropagation(); }}
            onBlur={commitRename} />
        )}
        {/* handles on both edges of every loop (and a preview of the span while an edge is dragged) */}
        {song && duration > 0 && onUpdateLoop && loops.map((l, i) => {
          const lc = loopColor(i, isDark);
          const drag = edgeDrag && edgeDrag.idx === i ? edgeDrag : null;
          const s0 = drag?.edge === "start" ? drag.t : l.start;
          const e0 = drag?.edge === "end" ? drag.t : l.end;
          const xs = ((s0 - viewStart) / viewDur) * mainW, xe = ((e0 - viewStart) / viewDur) * mainW;
          const handle = (edge: "start" | "end", x: number) => {
            if (x < -8 || x > mainW + 8) return null;
            return (
              <div key={`${i}-${edge}`} role="slider" aria-label={`${edge === "start" ? L("Початок циклу", "Loop start") : L("Кінець циклу", "Loop end")} ${loopLabel(l, i, lang)}`}
                title={edge === "start" ? L("Потягніть, щоб змінити початок циклу", "Drag to move the start of the loop") : L("Потягніть, щоб змінити кінець циклу", "Drag to move the end of the loop")}
                onPointerDown={(e) => onEdgeDown(e, i, edge)} onPointerMove={onEdgeMove} onPointerUp={onEdgeUp} onPointerCancel={onEdgeUp}
                style={{ left: x - 9, top: RULER_H, height: MAIN_H - RULER_H, width: 18, cursor: "ew-resize", touchAction: "none" }}
                className="absolute z-10 flex items-center justify-center group">
                <span style={{ background: lc.solid, height: Math.min(44, MAIN_H - RULER_H - 8) }}
                  className="block w-1.5 rounded-full shadow ring-1 ring-black/25 opacity-80 group-hover:opacity-100 group-hover:w-2" />
              </div>
            );
          };
          return (
            <div key={`loop-handles-${i}`}>
              {drag && <div style={{ left: Math.max(0, xs), width: Math.max(0, Math.min(mainW, xe) - Math.max(0, xs)), top: RULER_H, height: MAIN_H - RULER_H, background: lc.solid, opacity: 0.22 }} className="absolute pointer-events-none" />}
              {handle("start", xs)}
              {handle("end", xe)}
            </div>
          );
        })}
        {view && zoom > 1 && !follow && (
          <button
            onClick={() => setFollow(true)}
            title={L("Повернутися до поточної позиції й стежити за нею", "Jump back to the current position and follow it")}
            className="absolute top-2 right-2 px-3 py-1 rounded-lg text-xs font-bold flex items-center gap-2 border border-accent bg-accent hover:bg-accent-hover text-accent-on shadow cursor-pointer"
          >
            <LocateFixed className="w-6 h-6" />
            {L("Стежити", "Follow")}
          </button>
        )}
        {analysisProgress !== null && (
          <div id="wave-analysis-fill" role="progressbar" aria-label={L("Розпізнавання треку", "Analysing the track")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(analysisProgress * 100)}
            className="absolute left-0 bottom-0 pointer-events-none transition-[width] duration-500 ease-linear"
            style={{ top: RULER_H, width: `${Math.max(0, Math.min(1, analysisProgress)) * 100}%`, background: `rgb(${accent} / 0.22)` }} />
        )}
        {!view && (loading
          ? (
            <WaveFill values={loadWave?.values ?? []} fake={loadWave?.fake ?? true} top={RULER_H} isDark={isDark} label={L("Завантаження треку", "Loading the track")} />
          )
          : (
            <div className="absolute inset-0 flex items-center justify-center text-xs text-ink-4">
              {L("Хвиля з’явиться після аналізу треку", "The waveform appears after the track is analysed")}
            </div>
          ))}
      </div>
      {/* always in its place, so that nothing moves when the zoom changes; at ×1 there is nothing to scroll */}
      <div id="wave-scrollbar" ref={scrollRef} onScroll={onScrollbar} onPointerDown={grab} onMouseDown={grab} onWheel={touched} onTouchStart={grab} className="overflow-x-scroll overflow-y-hidden -mt-2" style={{ height: 18 }}>
        <div style={{ width: `${Math.max(1, zoom) * 100}%`, height: 1 }} />
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 -mt-1">
        <InfoTip label={L("Підказка", "Hint")}>
          {L("Клік по хвилі – перемотати. Протягніть по хвилі, щоб задати цикл по тактах.", "Click on the waveform to seek. Drag across it to set a bar loop.")}
        </InfoTip>
        <div className="flex shrink-0 h-8 items-center gap-1 bg-canvas border border-line rounded-lg px-1 select-none">
          <button
            className="h-6 w-6 flex items-center justify-center rounded-md text-ink-2 hover:text-ink hover:bg-control-hover cursor-pointer disabled:opacity-40 disabled:cursor-default"
            disabled={!view || zoom <= 1} onClick={() => zoomStep(-1)}
            title={L("Зменшити масштаб (Ctrl + колесо вниз)", "Zoom out (Ctrl + wheel down)")} aria-label={L("Зменшити масштаб", "Zoom out")}
          ><ZoomOut className="icon-sm" /></button>
          <span className="text-xs text-ink-3 mx-0.5 whitespace-nowrap">{L("Масштаб", "Zoom")} <strong className="font-mono text-ink inline-block w-9 text-left">×{zoom < 10 ? zoom.toFixed(1) : Math.round(zoom)}</strong></span>
          {PRESET_ZOOMS.map((z) => (
            <button
              key={z} disabled={!view} onClick={() => changeZoom(z)}
              className={`h-6 min-w-[2.25rem] px-1.5 inline-flex items-center justify-center text-xs font-bold rounded-md border transition-colors cursor-pointer ${
                Math.abs(zoom - z) < 0.01 ? "bg-control-hover text-ink border-outline" : "bg-control text-ink-2 border-outline hover:bg-control-hover"
              }`}
            >×{z}</button>
          ))}
          <button
            className="h-6 w-6 flex items-center justify-center rounded-md text-ink-2 hover:text-ink hover:bg-control-hover cursor-pointer disabled:opacity-40 disabled:cursor-default"
            disabled={!view || zoom >= ZOOM_MAX} onClick={() => zoomStep(1)}
            title={L("Збільшити масштаб (Ctrl + колесо вгору)", "Zoom in (Ctrl + wheel up)")} aria-label={L("Збільшити масштаб", "Zoom in")}
          ><ZoomIn className="icon-sm" /></button>
        </div>
      </div>
      {/* keep "playing" referenced so the header re-renders predictably */}
      <span className="hidden">{playing ? "▶" : "⏸"}</span>
    </div>
  );
}
