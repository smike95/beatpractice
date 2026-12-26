/**
 * Two more catalogues for the recognition of tracks, asked when MusicBrainz has nothing sure: iTunes Search and Deezer (no keys).
 * They do not allow requests from a web page, so inside the app the request goes through the HTTP plugin of Tauri
 * (only to the addresses listed in src-tauri/capabilities).
 */
export interface CatalogTrack { artist: string; title: string; cover: string }

export async function webFetch(url: string, init: { signal: AbortSignal }): Promise<Response> {
  if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
    const http = await import("@tauri-apps/plugin-http");
    return http.fetch(url, init);
  }
  return fetch(url, init);
}

let lastItunes = 0;
async function itunes(term: string, signal: AbortSignal): Promise<CatalogTrack[]> {
  // Apple asks for about 20 requests a minute at most
  const wait = lastItunes + 3000 - Date.now();
  lastItunes = Date.now() + Math.max(0, wait);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  const r = await webFetch(`https://itunes.apple.com/search?media=music&entity=song&limit=25&country=UA&term=${encodeURIComponent(term)}`, { signal });
  if (!r.ok) throw new Error("itunes " + r.status);
  const data: any = await r.json();
  return (data?.results ?? []).map((x: any) => ({ artist: String(x.artistName ?? ""), title: String(x.trackName ?? ""), cover: String(x.artworkUrl100 ?? "").replace("100x100", "600x600") }));
}

export async function deezer(term: string, signal: AbortSignal): Promise<CatalogTrack[]> {
  const r = await webFetch(`https://api.deezer.com/search?limit=25&q=${encodeURIComponent(term)}`, { signal });
  if (!r.ok) throw new Error("deezer " + r.status);
  const data: any = await r.json();
  if (data?.error) throw new Error("deezer " + data.error.message);
  return (data?.data ?? []).map((x: any) => ({ artist: String(x.artist?.name ?? ""), title: String(x.title ?? ""), cover: String(x.album?.cover_big ?? "") }));
}

/** Both catalogues at once; `failed` = at least one did not answer. */
export async function searchCatalogs(term: string, signal: AbortSignal, quick?: CatalogTrack[]): Promise<{ tracks: CatalogTrack[]; failed: boolean }> {
  const got = await Promise.allSettled([itunes(term, signal), quick ? Promise.resolve(quick) : deezer(term, signal)]);   // what Deezer already answered is not asked again
  if (signal.aborted) throw new Error("aborted");
  return {
    tracks: got.flatMap((g) => (g.status === "fulfilled" ? g.value.filter((t) => t.artist && t.title) : [])),
    failed: got.some((g) => g.status === "rejected"),
  };
}
