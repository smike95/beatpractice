/**
 * A small picture of the waveform of a track (2000 values, one byte each), kept with the track in the playlist, so that the next time the
 * track is opened its wave can be drawn at once, while the file is still being read.
 */
export const PREVIEW_N = 2000;   // at least one value per column of a wide window

/** The peaks of the core (100 per second) -> PREVIEW_N values 0..1, as a base64 string of bytes. */
export function makePreviewString(peaks: number[]): string {
  const vals = reducePeaks(peaks, PREVIEW_N);
  const bytes = new Uint8Array(vals.length);
  for (let i = 0; i < vals.length; i++) bytes[i] = Math.round(Math.max(0, Math.min(1, vals[i])) * 255);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

/** the peaks -> n values 0..1 (the loudest of each piece), in the scale of the finished waveform (not stretched to full height) */
export function reducePeaks(peaks: number[], n = PREVIEW_N): number[] {
  if (!peaks.length) return [];
  const count = Math.min(n, peaks.length);
  const out = new Array<number>(count).fill(0);
  for (let k = 0; k < count; k++) {
    const a = Math.floor((k * peaks.length) / count), b = Math.max(a + 1, Math.floor(((k + 1) * peaks.length) / count));
    let m = 0;
    for (let i = a; i < b && i < peaks.length; i++) if (peaks[i] > m) m = peaks[i];
    out[k] = Math.min(1, m);
  }
  return out;
}

export function decodePreviewString(s: string | undefined): number[] | null {
  if (!s) return null;
  try {
    const bin = atob(s);
    if (bin.length < 16) return null;
    const out = new Array<number>(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i) / 255;
    return out;
  } catch { return null; }
}

/** An invented wave (the same for the same seed) for a track that has never been read: it is blurred when it is drawn, nobody can take it for the real one. */
export function fakePreview(seed: string, n = PREVIEW_N): number[] {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) { h ^= seed.charCodeAt(i); h = Math.imul(h, 16777619); }
  const rnd = () => { h ^= h << 13; h ^= h >>> 17; h ^= h << 5; return ((h >>> 0) % 10000) / 10000; };
  const out: number[] = [];
  let level = 0.5;
  for (let i = 0; i < n; i++) {
    if (i % 24 === 0) level = 0.3 + 0.6 * rnd();                    // a new "section" of the song
    out.push(Math.max(0.06, Math.min(1, level * (0.55 + 0.45 * rnd()))));
  }
  return out;
}
