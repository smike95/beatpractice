import { addTrack, saveUsage, usage } from "./usageStats";

/**
 * How long the analysis of the rhythm and the separation into stems really take on this computer. Every finished run is remembered;
 * the forecasts are made from the last ones. (Kept with the path of the file, for the statistics per track later.)
 */
export type TimedKind = "analysis" | "stems" | "spleeter";   // stems = HT-Demucs
export interface TimedRun { path: string; audio: number; took: number; at: number }   // audio and took in seconds

const KEY = "rt_time_stats_v1";
const KEPT = 500, USED = 20;

function load(): Record<TimedKind, TimedRun[]> {
  try { const d = JSON.parse(localStorage.getItem(KEY) ?? ""); return { analysis: d.analysis ?? [], stems: d.stems ?? [], spleeter: d.spleeter ?? [] }; }
  catch { return { analysis: [], stems: [], spleeter: [] }; }
}

export function recordRun(kind: TimedKind, path: string, audio: number, took: number) {
  if (!(audio > 0) || !(took >= 2)) return;            // nothing known, or it was only read from the cache
  usage();                                             // made first: at its very first use it takes in the runs saved before
  addTrack(path, "", kind === "analysis" ? "analysis" : "stems", took);
  saveUsage();
  const all = load();
  all[kind] = [...all[kind], { path, audio, took, at: Date.now() }].slice(-KEPT);
  try { localStorage.setItem(KEY, JSON.stringify(all)); } catch { /* no room: the forecast stays as it was */ }
}

/** Seconds that songs of these lengths will take; null while there is nothing to judge by. An unknown length (0) counts as a usual one. */
export function forecast(kind: TimedKind, lengths: number[]): number | null {
  const runs = load()[kind].slice(-USED);
  if (!runs.length || !lengths.length) return null;
  const audio = runs.reduce((s, r) => s + r.audio, 0), took = runs.reduce((s, r) => s + r.took, 0);
  const usual = audio / runs.length;
  return (lengths.reduce((s, l) => s + (l > 0 ? l : usual), 0) * took) / audio;
}

export function aboutTime(sec: number, en: boolean): string {
  if (sec < 60) return `≈ ${Math.max(5, Math.round(sec / 5) * 5)} ${en ? "s" : "с"}`;
  const min = Math.round(sec / 60);
  if (min < 60) return `≈ ${min} ${en ? "min" : "хв"}`;
  return `≈ ${Math.floor(min / 60)} ${en ? "h" : "год"} ${min % 60} ${en ? "min" : "хв"}`;
}
