/** What the app was used for: per track and in all. Kept on this computer only. Times are in seconds. */
export interface TrackUse {
  name: string;
  listenClick: number; listenPlain: number;       // listening with and without the metronome
  startsCount: number; startsPlain: number;       // starts with and without a count-in
  loops: number;                                  // finished rounds of loops
  analysis: number; stems: number;                // time spent on the rhythm and on the parts
}
export interface Usage {
  since: number;
  tracks: Record<string, TrackUse>;               // by the path of the file
  idle: number;                                   // the app open, nothing playing and nothing being worked out
  freeClick: number;                              // the metronome without a track
  days: Record<string, number>;                   // practice per day (listening and the free metronome)
}
export type TrackField = Exclude<keyof TrackUse, "name">;

const KEY = "rt_usage_v1";
const empty = (): TrackUse => ({ name: "", listenClick: 0, listenPlain: 0, startsCount: 0, startsPlain: 0, loops: 0, analysis: 0, stems: 0 });
export const dayKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const baseName = (path: string) => (path.split(/[\\/]/).pop() ?? path).replace(/\.[^.]+$/, "");

let held: Usage | null = null;

export function usage(): Usage {
  if (held) return held;
  try { const d = JSON.parse(localStorage.getItem(KEY) ?? ""); if (d?.tracks) return (held = d as Usage); } catch { /* the first time */ }
  held = { since: Date.now(), tracks: {}, idle: 0, freeClick: 0, days: {} };
  // the measured analyses and separations of earlier versions are already known
  try {
    const t = JSON.parse(localStorage.getItem("rt_time_stats_v1") ?? "");
    for (const kind of ["analysis", "stems"] as const) for (const r of t[kind] ?? []) addTrack(r.path, "", kind, r.took);
  } catch { /* none yet */ }
  return held;
}

export function addTrack(path: string, name: string, field: TrackField, amount: number) {
  const u = usage();
  const t = (u.tracks[path] ??= empty());
  t.name = name || t.name || baseName(path);
  t[field] += amount;
}

export function saveUsage() {
  if (!held) return;
  try { localStorage.setItem(KEY, JSON.stringify(held)); } catch { /* no room: kept until the app is closed */ }
}

/** Days in a row with practice (at least a minute), up to today; a day not yet practised today does not break the row. */
export function streak(days: Record<string, number>, today = new Date()): number {
  const d = new Date(today);
  if ((days[dayKey(d)] ?? 0) < 60) d.setDate(d.getDate() - 1);
  let n = 0;
  while ((days[dayKey(d)] ?? 0) >= 60) { n++; d.setDate(d.getDate() - 1); }
  return n;
}
