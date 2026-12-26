import { lookupTrackEx } from "../src/utils/trackLookup";

// MusicBrainz knows nothing; the two catalogues answer as they would for a Ukrainian song
(globalThis as any).localStorage = { getItem: () => null, setItem: () => {} };
(globalThis as any).fetch = async (url: string) => {
  const json = (d: unknown) => ({ ok: true, status: 200, json: async () => d, blob: async () => new Blob() });
  if (url.includes("musicbrainz.org")) return json({ recordings: [] });
  if (url.includes("itunes.apple.com")) return json({ results: [{ artistName: "Карна", trackName: "Party на Прикарпатті" }] });
  if (url.includes("api.deezer.com")) return json({ data: [{ artist: { name: "KARNA" }, title: "Party на Прикарпатті", album: {} }] });
  return { ok: false, status: 404, json: async () => ({}), blob: async () => new Blob() };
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
    const json = (d: unknown) => ({ ok: true, status: 200, json: async () => d, blob: async () => new Blob() });
    if (url.includes("api.deezer.com")) return json({ data: [{ artist: { name: "Marilyn Manson" }, title: "The Beautiful People", album: { title: "Lest We Forget - The Best Of", cover_big: "https://x.dzcdn.net/best.jpg" } }] });
    if (url.includes("itunes.apple.com")) return json({ results: [
      { artistName: "Marilyn Manson", trackName: "The Beautiful People", collectionName: "Rock Hits", collectionArtistName: "Various Artists", artworkUrl100: "https://x.mzstatic.com/various100x100.jpg", releaseDate: "1996-01-01" },
      { artistName: "Marilyn Manson", trackName: "The Beautiful People", collectionName: "Antichrist Superstar", artworkUrl100: "https://x.mzstatic.com/album100x100.jpg", releaseDate: "1996-10-08" },
    ] });
    if (url.includes("musicbrainz.org")) return json({ recordings: [] });
    asked.push(url);
    return { ok: false, status: 404, json: async () => ({}), blob: async () => new Blob() };
  };
  await lookupTrackEx("Marilyn_Manson_-_The_Beautiful_People", new AbortController().signal, { maxCovers: 1 });
  t("the album's picture is tried first", !!asked[0] && asked[0].includes("album"), asked.join(" "));
  if (failed) process.exit(1);
  console.log("ALL PASSED");
})();
