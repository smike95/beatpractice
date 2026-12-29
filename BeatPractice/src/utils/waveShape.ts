/**
 * The waveform with detail: the height is the LOUDNESS (not the highest sample, which is at the top almost everywhere in modern masters) with the
 * difference between quiet and loud places stretched; inside, three shades: low frequencies (kick, bass), middle (guitars, voice), high (cymbals).
 */
export interface WaveShape { bands: number[]; lo: number; hi: number; count: number }   // bands: [low, mid, high] for every 10 ms

/** From the darkest theme background outwards: light grey to dark grey in the dark theme, dark grey to light grey in the light one (never pure white or black). */
export const waveShades = (isDark: boolean): [string, string, string] => (isDark ? ["#c4c4cb", "#8b8b93", "#5b5b63"] : ["#55555d", "#86868e", "#b5b5bc"]);

export function makeWaveShape(bands: number[]): WaveShape | null {
  const count = Math.floor(bands.length / 3);
  if (!count) return null;
  // what "quiet" and "loud" mean for this song: from pieces of 50 ms
  const loud: number[] = [];
  for (let i = 0; i < count; i += 5) {
    let sum = 0, n = 0;
    for (let k = i; k < Math.min(count, i + 5); k++, n++) sum += bands[3 * k] ** 2 + bands[3 * k + 1] ** 2 + bands[3 * k + 2] ** 2;
    loud.push(Math.sqrt(sum / n));
  }
  loud.sort((a, b) => a - b);
  const at = (q: number) => loud[Math.min(loud.length - 1, Math.floor(q * loud.length))];
  return { bands, lo: at(0.02) * 0.5, hi: Math.max(at(0.99), at(0.02) * 0.5 + 1e-6), count };
}

const layers = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>();
/** An empty canvas of the same height (and a column wider) kept beside `of`. */
function layerFor(of: HTMLCanvasElement, col: number): CanvasRenderingContext2D | null {
  if (typeof document === "undefined") return null;
  let g = layers.get(of) ?? null;
  if (!g) { g = document.createElement("canvas").getContext("2d"); if (!g) return null; layers.set(of, g); }
  const W = of.width + 2 * col;
  if (g.canvas.width !== W || g.canvas.height !== of.height) { g.canvas.width = W; g.canvas.height = of.height; }
  else g.clearRect(0, 0, W, of.height);
  return g;
}

/**
 * Draws [tStart, tEnd) into a strip of width w, around the middle of [y0, y0 + h]. `scale(i)` lowers a piece (parts that are switched off).
 *
 * The columns stand on a FIXED grid of the song, in whole device pixels: a column holds the same pieces of sound wherever the window is,
 * so a scrolling waveform only moves and does not flicker. A horizontal shift set on the context (ctx.translate) is taken into the window.
 */
export function drawWave(ctx: CanvasRenderingContext2D, shape: WaveShape, shades: [string, string, string], w: number, y0: number, h: number,
  tStart: number, tEnd: number, scale?: (i: number) => number) {
  if (tEnd <= tStart || w <= 0) return;
  const { bands, lo, hi, count } = shape;
  const m0 = ctx.getTransform();
  const dpr = m0.a || 1;
  const pps = (w * dpr) / (tEnd - tStart);                     // device pixels per second of the song
  const exact = (tStart - m0.e / pps) * pps;                   // the left edge of the canvas on the grid
  const offset = Math.floor(exact), frac = exact - offset;     // the part of a pixel: the picture is moved by it, for an even motion
  const col = Math.max(1, Math.round(dpr));                    // width of a column
  const mid = Math.round((y0 + h / 2) * dpr), half = h / 2 - 1;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  // Columns drawn at fractions of a pixel would get pale seams. So they are drawn on whole pixels aside, and that picture is laid
  // over the canvas shifted by the fraction.
  const layer = frac > 0.001 ? layerFor(ctx.canvas, col) : null;
  const g2 = layer ?? ctx;
  const last = Math.ceil((offset + w * dpr) / col) + 1;
  for (let c = Math.floor(offset / col); c < last; c++) {
    const i0 = Math.max(0, Math.floor(((c * col) / pps) * 100));
    const i1 = Math.max(i0 + 1, Math.floor((((c + 1) * col) / pps) * 100));
    let l = 0, m = 0, t = 0, n = 0;
    for (let i = i0; i < i1 && i < count; i++, n++) {
      const g = scale ? scale(i) ** 2 : 1;
      l += g * bands[3 * i] ** 2; m += g * bands[3 * i + 1] ** 2; t += g * bands[3 * i + 2] ** 2;
    }
    if (!n || c < 0) continue;
    const rms = Math.sqrt((l + m + t) / n);
    const level = rms < 1e-4 ? 0 : 0.04 + 0.96 * Math.min(1, Math.max(0, (rms - lo) / (hi - lo))) ** 1.6;
    const a = Math.max(0.5, level * half);
    // the shares of the three; the high ones are quiet by nature and are given more room to be seen
    const sl = Math.sqrt(l), sm = Math.sqrt(m), st = Math.sqrt(t) * 2.5, all = sl + sm + st || 1;
    const inner = (a * sl) / all, middle = inner + (a * sm) / all;
    const x = c * col - offset;
    const bar = (v: number, shade: string) => { const p = Math.round(v * dpr); if (p > 0) { g2.fillStyle = shade; g2.fillRect(x, mid - p, col, p * 2); } };
    bar(a, shades[2]); bar(middle, shades[1]); bar(inner, shades[0]);
  }
  if (layer) ctx.drawImage(layer.canvas, -frac, 0);
  ctx.restore();
}
