import type { PlaylistItem } from "../types";

/** A track taken "off the playlist only": its name, cover, loops and tags wait here until the same file is added again. */
const KEY = "rt_removed_v1";
const MAX = 100;

function load(): PlaylistItem[] {
  try { const a = JSON.parse(localStorage.getItem(KEY) ?? "[]"); return Array.isArray(a) ? a : []; } catch { return []; }
}
function save(list: PlaylistItem[]) {
  // when the storage is full the oldest ones give way
  for (let n = Math.min(list.length, MAX); n >= 0; n = Math.floor(n / 2) || -1) {
    try { localStorage.setItem(KEY, JSON.stringify(list.slice(0, n))); return; } catch { /* try fewer */ }
  }
}
export const keepRemoved = (item: PlaylistItem) => save([item, ...load().filter((x) => x.path !== item.path)]);
export const dropRemoved = (path: string) => save(load().filter((x) => x.path !== path));
/** What was kept for this file (and forgets it: it is in the playlist again). */
export function takeRemoved(path: string): PlaylistItem | null {
  const found = load().find((x) => x.path === path) ?? null;
  if (found) dropRemoved(path);
  return found;
}
