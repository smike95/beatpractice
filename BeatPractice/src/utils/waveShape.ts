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

/** Draws [tStart, tEnd) into a strip of width w, around the middle of [y0, y0 + h]. `scale(i)` lowers a piece (parts that are switched off). */
export function drawWave(ctx: CanvasRenderingContext2D, shape: WaveShape, shades: [string, string, string], w: number, y0: number, h: number,
  tStart: number, tEnd: number, scale?: (i: number) => number) {
  if (tEnd <= tStart) return;
  const { bands, lo, hi, count } = shape;
  const mid = y0 + h / 2, half = h / 2 - 1;
  for (let x = 0; x < w; x++) {
    const i0 = Math.max(0, Math.floor((tStart + ((tEnd - tStart) * x) / w) * 100));
    const i1 = Math.max(i0 + 1, Math.floor((tStart + ((tEnd - tStart) * (x + 1)) / w) * 100));
    let l = 0, m = 0, t = 0, n = 0;
    for (let i = i0; i < i1 && i < count; i++, n++) {
      const g = scale ? scale(i) ** 2 : 1;
      l += g * bands[3 * i] ** 2; m += g * bands[3 * i + 1] ** 2; t += g * bands[3 * i + 2] ** 2;
    }
    if (!n) continue;
    const rms = Math.sqrt((l + m + t) / n);
    const level = rms < 1e-4 ? 0 : 0.04 + 0.96 * Math.min(1, Math.max(0, (rms - lo) / (hi - lo))) ** 1.6;
    const a = Math.max(0.5, level * half);
    // the shares of the three; the high ones are quiet by nature and are given more room to be seen
    const sl = Math.sqrt(l), sm = Math.sqrt(m), st = Math.sqrt(t) * 2.5, all = sl + sm + st || 1;
    const inner = (a * sl) / all, middle = inner + (a * sm) / all;
    ctx.fillStyle = shades[2]; ctx.fillRect(x, mid - a, 1, a * 2);
    ctx.fillStyle = shades[1]; ctx.fillRect(x, mid - middle, 1, middle * 2);
    ctx.fillStyle = shades[0]; ctx.fillRect(x, mid - inner, 1, inner * 2);
  }
}
