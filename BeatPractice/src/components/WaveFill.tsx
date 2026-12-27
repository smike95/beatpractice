import { drawWave, waveShades, type WaveShape } from "../utils/waveShape";
import { useEffect, useRef } from "react";

/**
 * The place of the waveform while a track is being loaded: the waveform of THIS track (its small picture kept from the last time, or the real
 * peaks as soon as the sound is decoded) is drawn from left to right as the loading goes on. A track that has never been read gets an
 * invented wave, blurred so that nobody takes it for the real one.
 *
 * `progress` is the share that is drawn (the analysis reports it); null = no percent is known (the file is being read): nothing is filled,
 * only a light runs over the faint picture, so the drawing never runs ahead of the percent.
 * The wave stands in the same place and has the same height and column width as the finished one (`top` = the height of the bar ruler).
 */
export function WaveFill(props: { values: number[]; fake: boolean; progress: number | null; label: string; top: number; shape?: WaveShape | null; isDark?: boolean }) {
  const { values, fake, progress, label, top } = props;
  const detail = useRef<{ shape: WaveShape | null; isDark: boolean }>({ shape: null, isDark: false });
  detail.current = { shape: props.shape ?? null, isDark: !!props.isDark };
  const cv = useRef<HTMLCanvasElement>(null);
  const prog = useRef<number | null>(progress);
  prog.current = progress;
  const vals = useRef(values);
  vals.current = values;

  useEffect(() => {
    const c = cv.current; if (!c) return;
    const parent = c.parentElement as HTMLElement;
    let raf = 0, w = 0, h = 0;
    const t0 = performance.now();
    let shown = 0;                                              // the share that is filled now (it only grows)
    const size = () => {
      const r = parent.getBoundingClientRect(); const dpr = window.devicePixelRatio || 1;
      w = Math.max(1, Math.round(r.width)); h = Math.max(1, Math.round(r.height));
      c.width = Math.round(w * dpr); c.height = Math.round(h * dpr);
      c.style.width = w + "px"; c.style.height = h + "px";
      c.getContext("2d")?.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    size();
    const ro = new ResizeObserver(size); ro.observe(parent);
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    const frame = (now: number) => {
      const ctx = c.getContext("2d");
      if (ctx) {
        const known = prog.current !== null;
        const target = known ? Math.max(0, Math.min(1, prog.current as number)) : 0;
        shown = Math.max(shown, shown + (target - shown) * 0.18);   // smooth, never goes back and never passes the report
        const color = getComputedStyle(c).color;
        const v = vals.current; const n = v.length;
        ctx.clearRect(0, 0, w, h);
        const d = detail.current;
        if (d.shape) {   // a track that is only listened to: the same detailed picture as the finished one
          drawWave(ctx, d.shape, waveShades(d.isDark), w, top, h - top, 0, d.shape.count / 100);
        } else if (n) {
          const waveH = h - top, mid = top + waveH / 2, front = shown * w;
          const light = !known && !reduced ? (((now - t0) / 1600) % 1) * (w + 160) - 80 : null;
          for (let x = 0; x < w; x++) {
            const i0 = Math.floor((x * n) / w), i1 = Math.max(i0 + 1, Math.floor(((x + 1) * n) / w));
            let m = 0;
            for (let i = i0; i < i1 && i < n; i++) if (v[i] > m) m = v[i];
            const a = Math.max(0.5, m * (waveH / 2 - 1));
            const near = light === null ? 0 : Math.max(0, 1 - Math.abs(x - light) / 80);
            ctx.globalAlpha = x < front ? 0.85 : 0.14 + 0.3 * near;
            ctx.fillStyle = color;
            ctx.fillRect(x, mid - a, 1, a * 2);
          }
          ctx.globalAlpha = 1;
        }
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); };
  }, []);

  return (
    <div className="absolute inset-0 overflow-hidden" role="status" aria-label={label}>
      <canvas ref={cv} className="text-accent block"
        style={fake ? { filter: "blur(7px)", opacity: 0.75 } : undefined} />
    </div>
  );
}
