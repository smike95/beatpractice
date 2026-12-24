import { groupsOf } from "../src/utils/trackLookup";
import { decodePreviewString, fakePreview, makePreviewString, reducePeaks } from "../src/utils/wavePreview";
let fails = 0; const t = (n: string, ok: boolean, v = "") => { console.log((ok ? "PASS " : "FAIL ") + n + " " + v); if (!ok) fails++; };
const rel = (id: string, gid: string, title: string, artist: string, date: string, prim = "Album", sec: string[] = [], status = "Official") =>
  ({ id, title, status, date, "artist-credit": [{ name: artist }], "release-group": { id: gid, title, "primary-type": prim, "secondary-types": sec } });

// the shape of the answer of the recording search (as far as it is known): the original album must win over a collection, a tribute and a later reissue
const releases = [
  rel("r1", "g-best", "Greatest Hits", "Metallica", "1999-01-01"),
  rel("r2", "g-tribute", "Master of Puppets", "Various Artists", "2006-05-05", "Album", ["Compilation"]),
  rel("r3", "g-reissue", "Master of Puppets (Remastered)", "Metallica", "2017-11-10"),
  rel("r4", "g-album", "Master of Puppets", "Metallica", "1986-03-03"),
  rel("r5", "g-other", "Master of Puppets", "Some Cover Band", "1990-01-01"),
];
const order = groupsOf(releases, "Metallica").map((g) => g.gid);
t("the original album is first", order[0] === "g-album", order.join(","));
t("a collection by other artists is last", order.indexOf("g-tribute") > order.indexOf("g-reissue") && order.indexOf("g-other") > order.indexOf("g-reissue"), order.join(","));
// no dates and no artist data (a thin answer): the order of the answer is kept
const thin = groupsOf([{ id: "a", "release-group": { id: "ga" } }, { id: "b", "release-group": { id: "gb" } }], "X").map((g) => g.gid);
t("a thin answer keeps its order", thin.join(",") === "ga,gb", thin.join(","));

// the small picture of the wave
const peaks = Array.from({ length: 30000 }, (_, i) => Math.abs(Math.sin(i / 300)) * 0.8);
const str = makePreviewString(peaks); const back = decodePreviewString(str);
t("the preview has 2000 values", !!back && back.length === 2000, String(back?.length));
t("the loudness is that of the finished waveform (not stretched)", !!back && Math.abs(Math.max(...back) - 0.8) < 0.01);
t("the preview is a few thousand characters", str.length < 2700, String(str.length));
t("a broken string gives null", decodePreviewString("%%%") === null && decodePreviewString("") === null);
const f1 = fakePreview("id-1"), f2 = fakePreview("id-1"), f3 = fakePreview("id-2");
t("the invented wave is the same for the same track and differs between tracks", f1.join() === f2.join() && f1.join() !== f3.join());
t("reducePeaks of nothing is empty", reducePeaks([]).length === 0);
if (fails) process.exit(1); console.log("ALL PASSED");
