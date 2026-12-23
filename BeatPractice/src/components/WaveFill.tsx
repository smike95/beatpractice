import { useEffect, useRef } from "react";

/**
 * The place of the waveform while a track is being loaded: the waveform of THIS track (its small picture kept from the last time, or the real
 * peaks as soon as the sound is decoded) is drawn from left to right as the loading goes on. A track that has never been read gets an
 * invented wave, blurred so that nobody takes it for the real one.
 *
 * `progress` is the share that is drawn (the analysis reports it); null = no percent is known (the file is being read): the picture is
 * drawn by itself, quickly at first and then slowly, until the loading ends and the real waveform takes the place.
 */
export function WaveFill(props: { values: number[]; fake: boolean; progress: number | null; label: string }) {
  const { values, fake, progress, label } = props;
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
    let shown = 0;                                              // the share that is drawn now (it only grows)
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
        const t = (now - t0) / 1000;
        // where the drawing should be: the reported progress, or (no percent known) a curve that is quick at first and then creeps
        const target = prog.current !== null ? Math.max(0, Math.min(1, prog.current)) : (reduced ? 0.6 : 0.93 * (1 - Math.exp(-t / 0.5)) + Math.min(0.06, t * 0.004));
        shown = Math.max(shown, shown + (target - shown) * 0.18);   // smooth, never goes back
        const color = getComputedStyle(c).color;
        const v = vals.current; const n = v.length;
        ctx.clearRect(0, 0, w, h);
        if (n) {
          const mid = h / 2, front = shown * w;
          for (let x = 0; x < w; x++) {
            const a = Math.max(1, v[Math.min(n - 1, Math.floor((x / w) * n))] * (h / 2 - 6));
            ctx.globalAlpha = x <= front ? 0.85 : 0.1;          // drawn part, and a faint trace of what is still to come
            ctx.fillStyle = color;
            ctx.fillRect(x, mid - a, 1, a * 2);
          }
          ctx.globalAlpha = 1;
          const g = ctx.createLinearGradient(Math.max(0, front - 40), 0, front + 2, 0);   // a soft edge of the drawing
          g.addColorStop(0, "rgba(255,255,255,0)"); g.addColorStop(1, "rgba(255,255,255,0.25)");
          ctx.fillStyle = g; ctx.fillRect(Math.max(0, front - 40), 0, Math.min(w, 42), h);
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
