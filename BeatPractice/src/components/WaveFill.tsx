import { waveShades } from "../utils/waveShape";
import { useEffect, useRef } from "react";

/**
 * The place of the waveform while a file is being read: the small picture kept from the last time (or an invented, blurred one) in a quiet grey,
 * with a light running over it. It stands in the same place and has the same height as the finished waveform (`top` = the bar ruler),
 * which takes its place as soon as the sound is read.
 */
export function WaveFill(props: { values: number[]; fake: boolean; label: string; top: number; isDark: boolean }) {
  const { values, fake, label, top, isDark } = props;
  const cv = useRef<HTMLCanvasElement>(null);
  const vals = useRef(values);
  vals.current = values;
  const dark = useRef(isDark);
  dark.current = isDark;

  useEffect(() => {
    const c = cv.current; if (!c) return;
    const parent = c.parentElement as HTMLElement;
    let raf = 0, w = 0, h = 0;
    const t0 = performance.now();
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
        const v = vals.current; const n = v.length;
        ctx.clearRect(0, 0, w, h);
        if (n) {
          const waveH = h - top, mid = top + waveH / 2;
          const light = reduced ? null : (((now - t0) / 1600) % 1) * (w + 160) - 80;
          ctx.fillStyle = waveShades(dark.current)[1];
          for (let x = 0; x < w; x++) {
            const i0 = Math.floor((x * n) / w), i1 = Math.max(i0 + 1, Math.floor(((x + 1) * n) / w));
            let m = 0;
            for (let i = i0; i < i1 && i < n; i++) if (v[i] > m) m = v[i];
            const a = Math.max(0.5, m * (waveH / 2 - 1));
            const near = light === null ? 0 : Math.max(0, 1 - Math.abs(x - light) / 80);
            ctx.globalAlpha = 0.6 + 0.3 * near;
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
      <canvas ref={cv} className="block"
        style={fake ? { filter: "blur(7px)", opacity: 0.75 } : undefined} />
    </div>
  );
}
