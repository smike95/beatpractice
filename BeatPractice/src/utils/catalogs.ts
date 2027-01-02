/**
 * The fast catalogue for the recognition of tracks, asked before MusicBrainz: Deezer (no key).
 * It does not allow requests from a web page, so inside the app the request goes through the HTTP plugin of Tauri
 * (only to the addresses listed in src-tauri/capabilities).
 */
export interface CatalogTrack { artist: string; title: string; cover: string; rank: number; year: number; albumId?: string }

/**
 * How good the picture of a release is likely to be for a song, the lower the better: 0 the artist's own album, 1 an EP,
 * 2 a single, 3 and more a remix / live / karaoke edition or a compilation (their covers are not what people know the song by).
 */
export function coverRank(album: string, albumArtist: string, title: string): number {
  const a = album.toLowerCase().trim(), t = title.toLowerCase().trim();
  let rank = 0;
  if (/\bvarious\b|різні|разные/i.test(albumArtist) || /greatest hits|\bbest\b|\bhits\b|collection|anthology|essential|ultimate|compilation|soundtrack|\bnow\b.*\d|playlist|\bvol\.? ?\d|збірк|сборник|лучш/i.test(a)) rank += 6;
  if (/karaoke|tribute|remix|\blive\b|instrumental|acoustic/i.test(a + " " + t)) rank += 3;
  if (/[-–(\[]\s*ep[)\]]?$/.test(a)) rank += 1;
  else if (/[-–(\[]\s*single[)\]]?$/.test(a) || a === t) rank += 2;
  return rank;
}

export const REQUEST_LIMIT_MS = 8000;

/**
 * One request with its own time limit, the body included. It ends in time even when the request ignores the abort signal:
 * a request that never answers must not hold back the tracks that wait behind it.
 */
export async function limitedFetch(url: string, init: RequestInit & { signal: AbortSignal }, send: (u: string, i: RequestInit) => Promise<Response> = (u, i) => fetch(u, i), ms = REQUEST_LIMIT_MS): Promise<Response> {
  const own = new AbortController();
  let fail: (e: Error) => void = () => {};
  const limit = new Promise<never>((_, reject) => { fail = reject; });
  const stop = () => { own.abort(); fail(new Error("no answer in time")); };
  const timer = setTimeout(stop, ms);
  init.signal.addEventListener("abort", stop);
  try {
    if (init.signal.aborted) throw new Error("aborted");
    return await Promise.race([(async () => {
      const r = await send(url, { ...init, signal: own.signal });
      const body = await r.arrayBuffer();
      return new Response([204, 205, 304].includes(r.status) ? null : body, { status: r.status, headers: r.headers });
    })(), limit]);
  } finally { clearTimeout(timer); init.signal.removeEventListener("abort", stop); }
}

export async function webFetch(url: string, init: { signal: AbortSignal }): Promise<Response> {
  if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
    const http = await import("@tauri-apps/plugin-http");
    return limitedFetch(url, init, (u, i) => http.fetch(u, i));
  }
  return limitedFetch(url, init);
}

// Deezer's terms allow non-commercial use only: the search there is off until it is switched on in the settings
const DEEZER_KEY = "beatpractice_deezer";
export function deezerEnabled(): boolean {
  try { return localStorage.getItem(DEEZER_KEY) === "1"; } catch { return false; }
}
export function saveDeezerEnabled(on: boolean) {
  try { localStorage.setItem(DEEZER_KEY, on ? "1" : "0"); } catch { /* no storage */ }
}
export async function deezer(term: string, signal: AbortSignal): Promise<CatalogTrack[]> {
  if (!deezerEnabled()) return [];
  const r = await webFetch(`https://api.deezer.com/search?limit=25&q=${encodeURIComponent(term)}`, { signal });
  if (!r.ok) throw new Error("deezer " + r.status);
  const data: any = await r.json();
  if (data?.error) throw new Error("deezer " + data.error.message);
  return (data?.data ?? []).map((x: any) => ({
    artist: String(x.artist?.name ?? ""), title: String(x.title ?? ""), cover: String(x.album?.cover_big ?? ""),
    rank: coverRank(String(x.album?.title ?? ""), "", String(x.title ?? "")), year: 9999, albumId: x.album?.id ? String(x.album.id) : undefined,   // the search does not tell the year: see deezerAlbum
  }));
}

/** What Deezer's search does not tell about an album: whose it is, whether it is a compilation, when it came out. null = no answer. */
export async function deezerAlbum(id: string, signal: AbortSignal): Promise<{ title: string; artist: string; compilation: boolean; year: number } | null> {
  if (!deezerEnabled()) return null;
  try {
    const r = await webFetch(`https://api.deezer.com/album/${encodeURIComponent(id)}`, { signal });
    const d: any = r.ok ? await r.json() : null;
    if (!d?.title) return null;
    return { title: String(d.title), artist: String(d.artist?.name ?? ""), compilation: d.record_type === "compile", year: Number(String(d.release_date ?? "").slice(0, 4)) || 9999 };
  } catch { return null; }
}
