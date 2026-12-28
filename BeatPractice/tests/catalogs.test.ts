import { lookupTrackEx } from "../src/utils/trackLookup";

// MusicBrainz knows nothing; the two catalogues answer as they would for a Ukrainian song
(globalThis as any).localStorage = { getItem: () => null, setItem: () => {} };
(globalThis as any).fetch = async (url: string) => {
  const json = (d: unknown) => new Response(JSON.stringify(d));
  if (url.includes("musicbrainz.org")) return json({ recordings: [] });
  if (url.includes("itunes.apple.com")) return json({ results: [{ artistName: "Карна", trackName: "Party на Прикарпатті" }] });
  if (url.includes("api.deezer.com")) return json({ data: [{ artist: { name: "KARNA" }, title: "Party на Прикарпатті", album: {} }] });
  return new Response("", { status: 404 });
};

let failed = 0;
const t = (name: string, ok: boolean, info = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${name} ${info}`); if (!ok) failed++; };
(async () => {
  const full = await lookupTrackEx("KARNA - Party на Прикарпатті", new AbortController().signal, { maxCovers: 1 });
  t("artist and title from a catalogue", full.result?.title === "Party на Прикарпатті" && /^(Карна|KARNA)$/.test(full.result?.artist ?? ""), JSON.stringify(full.result));
  t("sure, although one catalogue writes the artist in Cyrillic", !!full.result?.sure);
  const titleOnly = await lookupTrackEx("Party на Прикарпатті", new AbortController().signal, { maxCovers: 1 });
  t("a title alone is offered, not filled in", !!titleOnly.result && !titleOnly.result.sure, JSON.stringify(titleOnly.result));
  // the picture of the artist's own album wins over a compilation
  const asked: string[] = [];
  (globalThis as any).fetch = async (url: string) => {
    const json = (d: unknown) => new Response(JSON.stringify(d));
    if (url.includes("api.deezer.com")) return json({ data: [{ artist: { name: "Marilyn Manson" }, title: "The Beautiful People", album: { title: "Lest We Forget - The Best Of", cover_big: "https://x.dzcdn.net/best.jpg" } }] });
    if (url.includes("itunes.apple.com")) return json({ results: [
      { artistName: "Marilyn Manson", trackName: "The Beautiful People", collectionName: "Rock Hits", collectionArtistName: "Various Artists", artworkUrl100: "https://x.mzstatic.com/various100x100.jpg", releaseDate: "1996-01-01" },
      { artistName: "Marilyn Manson", trackName: "The Beautiful People", collectionName: "Antichrist Superstar", artworkUrl100: "https://x.mzstatic.com/album100x100.jpg", releaseDate: "1996-10-08" },
    ] });
    if (url.includes("musicbrainz.org")) return json({ recordings: [] });
    asked.push(url);
    return new Response("", { status: 404 });
  };
  await lookupTrackEx("Marilyn_Manson_-_The_Beautiful_People", new AbortController().signal, { maxCovers: 1 });
  t("the album's picture is tried first", !!asked[0] && asked[0].includes("album"), asked.join(" "));
  // a person is choosing: a compilation with a name of its own goes last, and the first picture does not wait for MusicBrainz
  (globalThis as any).Image = class { naturalWidth = 500; naturalHeight = 500; onload?: () => void; set src(v: string) { setTimeout(() => this.onload?.(), 0); } };
  let drawn = "";
  const blobs = new Map<string, string>();
  URL.createObjectURL = (b: any) => { const u = "blob:" + blobs.size; void b.text().then((x: string) => blobs.set(u, x.slice(0, 10).trim())); return u; };
  URL.revokeObjectURL = () => {};
  (globalThis as any).document = { createElement: () => ({ getContext: () => ({ drawImage: (i: any) => { drawn = "x"; } }), toDataURL: () => "data:" + last.shift() }) };
  const last: string[] = [];
  const picture = (name: string) => new Response(new Blob([name.padEnd(10) + "0".repeat(3000)], { type: "image/jpeg" }));
  (globalThis as any).fetch = async (url: string) => {
    const json = (d: unknown) => new Response(JSON.stringify(d));
    if (url.includes("/album/1")) return json({ title: "Loud Nineties", record_type: "compile", release_date: "1996-01-01", artist: { name: "Various Artists" } });
    if (url.includes("/album/2")) return json({ title: "Antichrist Superstar", record_type: "album", release_date: "1996-10-08", artist: { name: "Marilyn Manson" } });
    if (url.includes("api.deezer.com/search")) return json({ data: [
      { artist: { name: "Marilyn Manson" }, title: "The Beautiful People", album: { id: 1, title: "Loud Nineties", cover_big: "https://x.dzcdn.net/various.jpg" } },
      { artist: { name: "Marilyn Manson" }, title: "The Beautiful People", album: { id: 2, title: "Antichrist Superstar", cover_big: "https://x.dzcdn.net/album.jpg" } },
    ] });
    if (url.includes("dzcdn.net")) { const n = url.includes("album") ? "album" : "various"; last.push(n); return picture(n); }
    if (url.includes("musicbrainz.org")) return new Promise<Response>(() => {});   // never answers
    return json({ results: [] });
  };
  const ac = new AbortController();
  const begun = Date.now();
  const got = await new Promise<string>((resolve) => {
    void lookupTrackEx("Marilyn_Manson_-_The_Beautiful_People", ac.signal, { maxCovers: 8, onCover: (c) => resolve(c) });
    setTimeout(() => resolve("nothing"), 5000);
  });
  ac.abort();
  t("the first cover is the album's, before MusicBrainz answers", got === "data:album" && Date.now() - begun < 2000, `${got} ${Date.now() - begun} ms`);
  if (failed) process.exit(1);
  console.log("ALL PASSED");
  process.exit(0);
})();
