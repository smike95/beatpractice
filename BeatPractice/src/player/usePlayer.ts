import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isDesktop, onFilesOpened, pickAudioFiles, pickFolder } from "../platform";
import type { Notice, NoticeKind } from "../components/Toast";
import { BC, Caps, core, InitInfo, Plugin, Snapshot, SongData, StemsInfo } from "../core";
import { AudioTrackInfo, LoopRange, LoopSlot, MetronomeConfig, PlayMode, PlaylistItem, PlaylistTag, StemMix } from "../types";
import { getOwnerId } from "../utils/license";
import { groupTracks } from "../utils/trackGroups";
import { recordRun } from "../utils/timeStats";
import { lookupTrackEx, loadLookupEnabled, type LookupResult } from "../utils/trackLookup";
import { decodePreviewString, fakePreview, makePreviewString, reducePeaks } from "../utils/wavePreview";
import { DupChoice, findDuplicate, mergeItems, replaceItem } from "./duplicates";
import { barStartTimes, computeSections, TempoSection, tempoVaries } from "../utils/sections";
import { bpmSpan } from "../utils/bpm";
import { summarizeTrack } from "../utils/trackSummary";
import { dropRemoved, keepRemoved, takeRemoved } from "./removedTracks";
import { addedFromPack, errorText, msg } from "../utils/messages";

// audio files, video files (only the sound of them is used) and BeatPack files
const AUDIO_EXTS = ["mp3", "wav", "flac", "ogg", "mp4", "m4v", "mov", "beatpack", "beatlib"];
const STORE_KEY = "rt_playlist_v1";
const LOOKUP_RULES = 5;
const MAX_NOTICES = 10;
const NO_LOOP: LoopRange = { active: false, start: 0, end: 0 };
export const MAX_LOOPS = 3;
const MAX_STEMS = 8;
const defaultMix = (): StemMix => ({
  gain: Array(MAX_STEMS).fill(1),
  mute: Array(MAX_STEMS).fill(false),
  solo: Array(MAX_STEMS).fill(false),
});
/** the level that actually goes to the core: mute and solo applied */
function effectiveGain(mix: StemMix, i: number): number {
  const anySolo = mix.solo.some(Boolean);
  if (mix.mute[i]) return 0;
  if (anySolo && !mix.solo[i]) return 0;
  return mix.gain[i];
}
const MODE_KEY = "rt_playmode_v1";
const SOUND_KEY = "rt_clicksound_v1";
const SUB_KEY = "rt_clicksub_v1";
const TAGS_KEY = "rt_tags_v1";
const TAG_ORDER_KEY = "rt_tagorder_v1";   // { tagId: [trackId, ...] }: the order of the tracks inside each tag
const TAG_VIEW_KEY = "rt_tagview_v1";     // the tag whose list is shown (null = the whole playlist)

function loadTags(): PlaylistTag[] {
  try {
    const j = JSON.parse(localStorage.getItem(TAGS_KEY) || "[]");
    if (Array.isArray(j)) return j.filter((t) => t && typeof t.id === "string" && typeof t.name === "string");
  } catch { /* ignore */ }
  return [];
}
function loadTagOrder(): Record<string, string[]> {
  try {
    const j = JSON.parse(localStorage.getItem(TAG_ORDER_KEY) || "{}");
    if (j && typeof j === "object" && !Array.isArray(j)) {
      const out: Record<string, string[]> = {};
      for (const k of Object.keys(j)) if (Array.isArray(j[k])) out[k] = j[k].filter((x: unknown) => typeof x === "string");
      return out;
    }
  } catch { /* ignore */ }
  return {};
}
const sameTag = (a: string, b: string) => a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();

function loadStored(): { items: PlaylistItem[]; activeId: string | null } {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) {
      const j = JSON.parse(raw);
      if (Array.isArray(j.items)) {
        const items = j.items.map((raw: any) => {
          // the rules for file names got better: tracks that are still without a name are searched again, once
          const it0 = raw.lookupRules === LOOKUP_RULES || raw.lookupDeclined || ((raw.artist || raw.title) && (raw.cover || raw.coverDeclined)) ? { ...raw, lookupRules: LOOKUP_RULES }
            : { ...raw, lookupRules: LOOKUP_RULES, lookupTried: false, lookupMisses: 0, suggestion: undefined };
          // a track that was marked "searched" but has neither a name nor a cover (a "nothing found" that was believed too early) is searched again,
          // for two more starts at most
          const it = it0.lookupTried && !it0.lookupDeclined && !it0.artist && !it0.title && !it0.cover && !it0.suggestion && (it0.lookupMisses ?? 0) < 2
            ? { ...it0, lookupTried: false, lookupMisses: (it0.lookupMisses ?? 0) + 1 } : it0;
          if (Array.isArray(it.loops)) return it;
          const old = it.loop;
          const has = old && old.end > old.start;
          const { loop: _drop, ...rest } = it;
          return { ...rest, loops: has ? [{ start: old.start, end: old.end }] : [], activeLoop: has && old.active ? 0 : null };
        });
        return { items, activeId: j.activeId ?? null };
      }
    }
  } catch {
    /* ignore */
  }
  return { items: [], activeId: null };
}

const recognising = new Set<string>();   // tracks whose search is running now
const givenUp = new Set<string>();       // tracks whose search failed on the network every time in this session (tried again at the next start or when the track is opened)
const ATTEMPT_PAUSES = [0, 4000, 12000]; // up to three attempts in a row; the first one at once
const MAX_MISSES = 3;                     // "searched, nothing found" is believed only the third time (it can be a hiccup of the database)
const retryTimes = new Map<string, number>();   // how many times a failed search was scheduled again in this session

/** Puts what a search found into the empty places of a track. */
function applyFound(x: PlaylistItem, r: LookupResult): PlaylistItem {
  if (x.lookupDeclined) return x;
  const fillText = !(x.artist || x.title);
  const wantCover = !x.cover && !x.coverDeclined && !!r.cover;
  if (!fillText && !wantCover) return x;
  if (r.sure) {
    return {
      ...x,
      artist: fillText ? r.artist : x.artist,
      title: fillText ? r.title : x.title,
      cover: wantCover ? r.cover : x.cover,
      suggestion: undefined,
      autoFilled: { ...x.autoFilled, ...(fillText ? { text: true } : {}), ...(wantCover ? { cover: true } : {}) },
    };
  }
  // the artist and the whole title are in the file name: the cover can go in (it is marked and can be cancelled), the text waits
  if (r.trusted && wantCover) {
    const text = x.suggestion?.artist || x.suggestion?.title ? { artist: x.suggestion.artist, title: x.suggestion.title } : fillText ? { artist: r.artist, title: r.title } : undefined;
    return { ...x, cover: r.cover, suggestion: text, autoFilled: { ...x.autoFilled, cover: true } };
  }
  // not sure enough: nothing is changed, the person decides (the "Auto" mark opens the dialog with this filled in)
  if (x.suggestion) return x;
  return { ...x, suggestion: { ...(fillText ? { artist: r.artist, title: r.title } : {}), ...(wantCover ? { cover: r.cover } : {}) } };
}

const quickTried = new Set<string>();   // tracks that had their fast pass in this session

/** The fast pass: one question to the fast catalogue. It fills in only what is certain enough; the rest is left to the full search. */
async function quickRecognise(it: PlaylistItem, patch: (id: string, f: (it: PlaylistItem) => PlaylistItem) => void): Promise<void> {
  quickTried.add(it.id);
  recognising.add(it.id);   // no other search for it at the same time
  const ac = new AbortController();
  const stop = setTimeout(() => ac.abort(), 20000);
  try {
    const input = it.artist && it.title ? `${it.artist} - ${it.title}` : it.name;
    const { result: r } = await lookupTrackEx(input, ac.signal, { maxCovers: 1, quickOnly: true });
    if (r && (r.sure || (r.trusted && r.cover))) patch(it.id, (x) => applyFound(x, r));
  } catch { /* silent; the full search follows */ } finally { clearTimeout(stop); recognising.delete(it.id); }
}

/**
 * Quietly recognises artist, title and cover from the file name (or from the tags the track already has) and never shows an error.
 * It fills only what is empty: the text of a track the person has not described, the cover of a track without one, and marks what it filled
 * (the person can cancel that). The text goes in as soon as it is known, the cover when it is found. If the network or the database does not answer,
 * it tries again after a few seconds, up to three times in a row.
 * Returns "done" when the search got its answers (found, or sure there is nothing), "failed" when it did not, "busy" when it is already running.
 */
async function recogniseTrack(id: string, getItem: () => PlaylistItem | undefined, patch: (id: string, f: (it: PlaylistItem) => PlaylistItem) => void): Promise<"done" | "none" | "failed" | "busy"> {
  if (recognising.has(id)) return "busy";
  recognising.add(id);
  try {
    for (let attempt = 0; attempt < ATTEMPT_PAUSES.length; attempt++) {
      if (ATTEMPT_PAUSES[attempt] > 0) await new Promise((r) => setTimeout(r, ATTEMPT_PAUSES[attempt]));
      const it = getItem();
      if (!it || it.lookupDeclined) return "done";
      const needText = !(it.artist || it.title);
      const needCover = !it.cover && !it.coverDeclined;
      if (!needText && !needCover) return "done";
      const ac = new AbortController();
      const stop = setTimeout(() => ac.abort(), 90000);
      try {
        const input = it.artist && it.title ? `${it.artist} - ${it.title}` : it.name;
        const res = await lookupTrackEx(input, ac.signal, {
          maxCovers: 1,
          onText: (txt) => {
            // a name that is the file name (word for word or very close, and clearly the best answer) is filled in at once; anything else waits as a suggestion (below)
            if (needText && txt.sure) patch(id, (x) => (x.artist || x.title || x.lookupDeclined ? x : { ...x, artist: txt.artist, title: txt.title, autoFilled: { ...x.autoFilled, text: true } }));
          },
        });
        if (res.reason === "off") return "done";
        const r = res.result;
        if (r) patch(id, (x) => applyFound(x, r));
        // found with everything it was asked for: no point in asking again
        if (res.completed && r && (r.cover || !needCover)) return "done";
        // the database answered and has nothing: believed only after several sessions (see MAX_MISSES), not at once
        if (res.completed && !r) return "none";
      } catch { /* silent by design; the next attempt follows */ } finally { clearTimeout(stop); }
    }
    return "failed";
  } finally { recognising.delete(id); }
}

function fileName(path: string): string {
  const n = path.split(/[\\/]/).pop() ?? path;
  return n.replace(/\.[^.]+$/, "");
}

function isAudio(path: string): boolean {
  const ext = (path.split(".").pop() ?? "").toLowerCase();
  return AUDIO_EXTS.includes(ext);
}

/** "Artist – Title" when the user filled them in, otherwise the file name */
export function displayName(it: { name: string; artist?: string; title?: string }): string {
  const a = (it.artist ?? "").trim(), t = (it.title ?? "").trim();
  if (a && t) return `${a} – ${t}`;
  return t || a || it.name;
}

function lastLE(arr: number[], t: number): number {
  let lo = 0, hi = arr.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

/** A track that looks like one already in the playlist, waiting for the user's decision. */
export interface DupAsk {
  existing: PlaylistItem;
  incoming: PlaylistItem;
  index: number;   // which duplicate of this batch it is
  total: number;   // how many duplicates the batch has
  bothNew: boolean; // both files are being added right now: neither is the old one
}

/** A new loop that shares bars with existing loops, waiting for the user's decision. */
export interface LoopChoice {
  start: number;
  end: number;
  hits: number[];                 // indices of the existing loops it shares bars with
  origin: "drag" | "add";
}

/** Indices of the loops that share at least some bars with start..end (loops that only touch at a bar line do not count). */
function overlappingLoops(loops: LoopSlot[], start: number, end: number): number[] {
  const out: number[] = [];
  loops.forEach((l, i) => { if (Math.min(l.end, end) - Math.max(l.start, start) > 0.02) out.push(i); });
  return out;
}

const sleep = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms));

/**
 * The snapshot of the core once it is READY again. After a meter mode is applied the core re-reads the saved analysis, and the tempo it reports
 * changes (the halved or doubled tempo), so the numbers of the track must be taken from here and not from the snapshot that came before.
 */
async function readySnapshot(isStale: () => boolean): Promise<Snapshot | null> {
  for (let i = 0; i < 600; i++) {
    if (isStale()) return null;
    const x = await core.snapshot();
    if (x.state === BC.READY) return x;
    if (x.state === BC.ERROR) return null;
    await sleep(100);
  }
  return null;
}

export function usePlayer() {
  const [init, setInit] = useState<InitInfo | null>(null);
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [song, setSong] = useState<SongData | null>(null);
  const [songReady, setSongReady] = useState(false);
  const infoAsked = useRef(new Set<string>());                       // tracks whose cached analysis was already asked for
  const [infoTick, setInfoTick] = useState(0);
  const resumeAt = useRef<{ id: string; pos: number; playing: boolean } | null>(null);
  const [openingId, setOpeningId] = useState<string | null>(null);   // the track on its way, until its data is on the screen
  const stored = useMemo(loadStored, []);
  const [playlist, setPlaylist] = useState<PlaylistItem[]>(stored.items);
  const [activeId, setActiveId] = useState<string | null>(stored.activeId);
  const [metronomeConfig, setMetronomeConfigState] = useState<MetronomeConfig>({
    enabled: true,
    volume: 1.15,
    accentFirstBeat: false,
    countInBars: 0,
    countInOnLoop: false,
    quietEnabled: false,
    quietClickBars: 2,
    quietBars: 1,
  });
  const [trackVolume, setTrackVolume] = useState(0.85);
  const [isTrackMuted, setIsTrackMuted] = useState(false);
  const [loops, setLoops] = useState<LoopSlot[]>([]);
  const [activeLoop, setActiveLoop] = useState<number | null>(null);
  const [selectedLoop, setSelectedLoop] = useState(0);
  // a new loop that shares bars with existing ones waits here until the user decides (new loop / change one of the hit loops)
  const [loopChoice, setLoopChoice] = useState<LoopChoice | null>(null);
  const [caps, setCaps] = useState<Caps>({ clickSounds: 0, countInBeats: false, stems: false, meterModes: false });
  const [stemsInfo, setStemsInfo] = useState<StemsInfo | null>(null);
  // which engine separates: 0 = HT-Demucs, 1 = Spleeter. The choice is kept; each engine has its own saved result per song.
  const [stemEngine, setStemEngine] = useState<number>(() => { try { return localStorage.getItem("rt_stem_engine") === "1" ? 1 : 0; } catch { return 0; } });
  const stemEngineRef = useRef(stemEngine);
  stemEngineRef.current = stemEngine;
  const [stemMix, setStemMixState] = useState<StemMix>(defaultMix());
  const [stemsStartedAt, setStemsStartedAt] = useState<number>(0);
  const stemsLoadedFor = useRef<string | null>(null);
  const [playMode, setPlayModeState] = useState<PlayMode>(() => {
    const v = localStorage.getItem(MODE_KEY);
    return v === "repeat" || v === "next" ? v : "stop";
  });
  const [clickSub, setClickSubState] = useState<number>(() => (localStorage.getItem(SUB_KEY) === "1" ? 1 : 0));   // 1 = half-beat clicks
  const [clickSound, setClickSoundState] = useState<number>(() => Number(localStorage.getItem(SOUND_KEY) ?? 0) || 0);

  const requestedId = useRef<string | null>(null);
  const handledId = useRef<string | null>(null);
  const autoPlayId = useRef<string | null>(null); // start playing as soon as this track is ready
  const wasPlaying = useRef(false);
  const playModeRef = useRef<PlayMode>(playMode);
  playModeRef.current = playMode;
  const opening = useRef(false);
  // Which snapshot belongs to which opened track: the core has no track id, so snapshots are numbered.
  // A READY snapshot is trusted only if its request started after core.openFile() returned for the requested track
  // (otherwise it is the previous track's snapshot and its tempo / length would land on the new track).
  const pollSeq = useRef(0);        // number of the latest snapshot request that was started
  const snapSeq = useRef(0);        // number of the request that produced the current `snap`
  const freshFrom = useRef(0);      // the first request number that already reflects the requested track
  const openGen = useRef(0);        // grows with every track opening; stale async work compares against it
  const playlistRef = useRef(playlist);
  playlistRef.current = playlist;
  // a short message in the corner (not an error line under the waveform)
  const [notices, setNotices] = useState<Notice[]>([]);
  const noticeSeq = useRef(0);
  const [loadWave, setLoadWave] = useState<{ values: number[]; fake: boolean } | null>(null);   // the picture drawn in the place of the waveform while loading
  const peaksFor = useRef(-1);
  const [waveBands, setWaveBands] = useState<number[] | null>(null);   // the detail of the waveform of the open track
  const openStartedAt = useRef(0);   // when the last track was asked to open (a green message appears only after a wait that was noticeable)
  const openIdRef = useRef<string | null>(null);   // the track on the screen (kept up to date below)
  // kinds: "error" = critical (red frame), "info" = informational (yellow frame), "success" = finished well (green frame).
  // Good news about the track that is on the screen is not shown: the person sees it anyway.
  // A text that is already shown is not repeated (the poll of the core could repeat one error every tick); at most MAX_NOTICES at once.
  const notify = useCallback((text: string, kind: NoticeKind = "info", trackId?: string, title?: string) => {
    if (kind === "success" && trackId && trackId === openIdRef.current) return;
    const id = ++noticeSeq.current;
    setNotices((list) => (list.some((n) => n.text === text && n.kind === kind && n.trackId === trackId && n.title === title)
      ? list : [...list, { id, title, text, kind, trackId }].slice(-MAX_NOTICES)));
  }, []);
  const dismissNotice = useCallback((id: number) => setNotices((list) => list.filter((n) => n.id !== id)), []);
  const dismissNoticeIfStarts = useCallback((prefix: string) => setNotices((list) => list.filter((n) => !n.text.startsWith(prefix))), []);
  const snapRef = useRef<Snapshot | null>(null);
  snapRef.current = snap;
  // Tracks whose rhythm is being analysed in the background while the current track keeps playing: id -> file path
  const bgJobs = useRef(new Map<string, string>());
  const [bgProgress, setBgProgress] = useState<Record<string, number>>({});   // id -> 0..1 for the playlist; -1 = queued

  // ---- start-up: find the core --------------------------------------------------------------
  useEffect(() => {
    core.init().then(setInit).catch((e) => notify(errorText(e, "coreMissing"), "error"));
  }, [notify]);

  const chooseCoreDir = useCallback(async () => {
    const dir = await pickFolder("Оберіть теку beat-core");
    if (!dir) return;
    try {
      await core.load(dir);
      setInit({ loaded: true, dir, error: null });
    } catch (e) {
      setInit({ loaded: false, dir, error: errorText(e, "coreMissing") });
    }
  }, []);

  // ---- polling (~30 Hz) ----------------------------------------------------------------------
  useEffect(() => {
    if (!init?.loaded) return;
    let stop = false;
    let busy = false;
    const tick = async () => {
      if (busy) return;
      busy = true;
      try {
        const my = ++pollSeq.current;
        const s = await core.snapshot();
        if (!stop) { snapSeq.current = my; setSnap(s); }
      } catch (e) {
        if (!stop) notify(errorText(e), "error");
      } finally {
        busy = false;
      }
    };
    const id = setInterval(tick, 33);
    return () => {
      stop = true;
      clearInterval(id);
    };
  }, [init?.loaded]);

  // ---- persistence of the playlist -------------------------------------------------------------
  useEffect(() => {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({ items: playlist, activeId }));
    } catch {
      /* ignore */
    }
  }, [playlist, activeId]);

  const setPlayMode = useCallback((m: PlayMode) => {
    setPlayModeState(m);
    try { localStorage.setItem(MODE_KEY, m); } catch { /* ignore */ }
  }, []);
  const setClickSubdivision = useCallback((mode: number) => {
    const m = mode === 1 ? 1 : 0;
    setClickSubState(m);
    try { localStorage.setItem(SUB_KEY, String(m)); } catch { /* ignore */ }
    core.setClickSubdivision(m).catch(() => {});
  }, []);
  const setClickSound = useCallback((id: number) => {
    setClickSoundState(id);
    try { localStorage.setItem(SOUND_KEY, String(id)); } catch { /* ignore */ }
    core.setClickSound(id).catch(() => {});
  }, []);
  // what can the loaded core do?
  useEffect(() => {
    if (!init?.loaded) return;
    core.caps().then(setCaps).catch(() => setCaps({ clickSounds: 0, countInBeats: false, stems: false, meterModes: false }));
  }, [init?.loaded]);

  // a pack from another owner: shown until the user confirms
  const [packNotice, setPackNotice] = useState<{ owner: string; title: string } | null>(null);

  // ---- tags of the tracks -----------------------------------------------------------------------
  const [tags, setTags] = useState<PlaylistTag[]>(loadTags);
  const tagsRef = useRef<PlaylistTag[]>(tags);
  useEffect(() => {
    tagsRef.current = tags;
    try { localStorage.setItem(TAGS_KEY, JSON.stringify(tags)); } catch { /* ignore */ }
  }, [tags]);

  /** Makes a tag (or finds the one with the same name) and returns its id; null for an empty name. */
  const createTag = useCallback((name: string): string | null => {
    const n = name.trim().slice(0, 32);
    if (!n) return null;
    const found = tagsRef.current.find((t) => sameTag(t.name, n));
    if (found) return found.id;
    const tag: PlaylistTag = { id: `tag_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, name: n };
    tagsRef.current = [...tagsRef.current, tag];
    setTags(tagsRef.current);
    return tag.id;
  }, []);
  const renameTag = useCallback((id: string, name: string): boolean => {
    const n = name.trim().slice(0, 32);
    if (!n || tagsRef.current.some((t) => t.id !== id && sameTag(t.name, n))) return false;
    tagsRef.current = tagsRef.current.map((t) => (t.id === id ? { ...t, name: n } : t));
    setTags(tagsRef.current);
    return true;
  }, []);
  /** Deletes the tag and takes it off every track that had it. */
  const deleteTag = useCallback((id: string) => {
    tagsRef.current = tagsRef.current.filter((t) => t.id !== id);
    setTags(tagsRef.current);
    setPlaylist((prev) => prev.map((it) => (it.tags?.includes(id) ? { ...it, tags: it.tags.filter((x) => x !== id) } : it)));
    setTagOrder((o) => { const { [id]: _gone, ...rest } = o; return rest; });
    setTagViewState((v) => (v === id ? null : v));
  }, []);
  /** Puts the tag on all these tracks, or takes it off all of them. */
  const setTagOnItems = useCallback((itemIds: string[], tagId: string, on: boolean) => {
    setPlaylist((prev) => prev.map((it) => {
      const cur = it.tags ?? [];
      if (!itemIds.includes(it.id) || cur.includes(tagId) === on) return it;
      return { ...it, tags: on ? [...cur, tagId] : cur.filter((x) => x !== tagId) };
    }));
  }, []);
  const addTagToItems = useCallback((itemIds: string[], name: string) => {
    const id = createTag(name);
    if (id) setTagOnItems(itemIds, id, true);
  }, [createTag, setTagOnItems]);

  // ---- a tag as a saved list: the tracks that have it, in the order the user gave them inside this tag ----
  const [tagOrder, setTagOrder] = useState<Record<string, string[]>>(loadTagOrder);
  const [tagView, setTagViewState] = useState<string | null>(() => {
    try { return localStorage.getItem(TAG_VIEW_KEY); } catch { return null; }
  });
  useEffect(() => { try { localStorage.setItem(TAG_ORDER_KEY, JSON.stringify(tagOrder)); } catch { /* ignore */ } }, [tagOrder]);
  useEffect(() => {
    try { if (tagView) localStorage.setItem(TAG_VIEW_KEY, tagView); else localStorage.removeItem(TAG_VIEW_KEY); } catch { /* ignore */ }
  }, [tagView]);
  const activeTagView = tagView && tags.some((t) => t.id === tagView) ? tagView : null;   // a deleted tag is no view
  /** The list that is shown (and played in order): the whole playlist, or the tracks of the chosen tag in their own order. */
  const viewList = useMemo(() => {
    if (!activeTagView) return groupTracks(playlist);
    const own = playlist.filter((it) => (it.tags ?? []).includes(activeTagView));
    const order = tagOrder[activeTagView] ?? [];
    const rank = (id: string) => { const k = order.indexOf(id); return k < 0 ? Number.MAX_SAFE_INTEGER : k; };
    return groupTracks(own.map((it, i) => ({ it, i })).sort((x, y) => rank(x.it.id) - rank(y.it.id) || x.i - y.i).map((x) => x.it));   // tracks without a place keep the playlist order, after the placed ones
  }, [playlist, tagOrder, activeTagView]);
  const tagOrderRef = useRef(tagOrder);
  tagOrderRef.current = tagOrder;
  const viewListRef = useRef<PlaylistItem[]>(viewList);
  viewListRef.current = viewList;
  /** The tracks that have the tag, in the order they have inside it. */
  const listForTag = useCallback((tagId: string): PlaylistItem[] => {
    const own = playlistRef.current.filter((it) => (it.tags ?? []).includes(tagId));
    const order = tagOrderRef.current[tagId] ?? [];
    const rank = (id: string) => { const k = order.indexOf(id); return k < 0 ? Number.MAX_SAFE_INTEGER : k; };
    return own.map((it, i) => ({ it, i })).sort((x, y) => rank(x.it.id) - rank(y.it.id) || x.i - y.i).map((x) => x.it);
  }, []);
  const setTagView = useCallback((id: string | null) => setTagViewState(id), []);
  /** Moves a track inside the list of the chosen tag (the order of the whole playlist stays as it is). */
  const reorderInTag = useCallback((from: number, to: number) => {
    const tagId = activeTagView;
    const ids = viewListRef.current.map((it) => it.id);
    if (!tagId || from < 0 || from >= ids.length || to < 0 || to >= ids.length || from === to) return;
    const [moved] = ids.splice(from, 1);
    ids.splice(to, 0, moved);
    setTagOrder((o) => ({ ...o, [tagId]: ids }));
  }, [activeTagView]);

  const patchItem = useCallback((id: string, patch: (it: PlaylistItem) => PlaylistItem) => {
    setPlaylist((prev) => prev.map((it) => (it.id === id ? patch(it) : it)));
  }, []);

  // ---- automatic recognition of artist, title and cover -----------------------------------------
  // It starts by itself for every track that has not been looked up yet: when files are added, when the app starts with such tracks in the list, and when a track is opened.
  const startRecognition = useCallback(async (id: string) => {
    if (!loadLookupEnabled()) return;
    const r = await recogniseTrack(id, () => playlistRef.current.find((p) => p.id === id), patchItem);
    if (r === "done") { givenUp.delete(id); patchItem(id, (it) => ({ ...it, lookupTried: true })); }
    else if (r === "none") {
      givenUp.add(id);                                          // not again in this session; the next start tries once more
      patchItem(id, (it) => { const m = (it.lookupMisses ?? 0) + 1; return { ...it, lookupMisses: m, ...(m >= MAX_MISSES ? { lookupTried: true } : {}) }; });
    } else if (r === "failed") {
      givenUp.add(id);
      const n = retryTimes.get(id) ?? 0;                        // the network was not there: again after a minute and a half, three times at most
      if (n < 3) { retryTimes.set(id, n + 1); setTimeout(() => { givenUp.delete(id); setLookupKick((k) => k + 1); }, 90000); }
    }
  }, [patchItem]);
  const [lookupKick, setLookupKick] = useState(0);
  useEffect(() => {                                            // the network is back: tracks that failed are tried again
    const on = () => { givenUp.clear(); setLookupKick((k) => k + 1); };
    window.addEventListener("online", on);
    return () => window.removeEventListener("online", on);
  }, []);
  const startRecognitionRef = useRef(startRecognition);
  startRecognitionRef.current = startRecognition;
  const workers = useRef(0);
  useEffect(() => {
    if (!loadLookupEnabled()) return;
    const wants = (p: PlaylistItem) => !p.lookupTried && !p.lookupDeclined && !p.suggestion && !recognising.has(p.id) && !givenUp.has(p.id) && (!(p.artist || p.title) || (!p.cover && !p.coverDeclined));
    const timer = setTimeout(() => {
      const worker = async () => {
        for (;;) {
          const list = playlistRef.current;
          const open = (p: PlaylistItem) => p.id === requestedId.current;
          // first the fast pass over every track (the open one first), then the full search for what is still missing
          const fresh = (p: PlaylistItem) => wants(p) && !quickTried.has(p.id);
          const quick = list.find((p) => open(p) && fresh(p)) ?? list.find(fresh);
          if (quick) { await quickRecognise(quick, patchItem); continue; }
          const next = list.find((p) => open(p) && wants(p)) ?? list.find(wants);
          if (!next) break;
          await startRecognitionRef.current(next.id);
        }
      };
      // always up to three at work, also for tracks added while others are being searched
      while (workers.current < 3) { workers.current++; void worker().finally(() => { workers.current--; }); }
    }, 150);
    return () => clearTimeout(timer);
  }, [playlist.length, lookupKick]);   // eslint-disable-line react-hooks/exhaustive-deps

  // ---- opening tracks -------------------------------------------------------------------------
  const bandsOf = useRef<string | null>(null);   // the track whose detailed waveform is held
  const openTrack = useCallback(async (item: PlaylistItem) => {
    requestedId.current = item.id;
    handledId.current = null;
    opening.current = true;
    openGen.current += 1;
    freshFrom.current = Number.MAX_SAFE_INTEGER;   // nothing is trusted until the core has accepted the file
    setSong(null);
    setSongReady(false);
    setOpeningId(item.id);
    if (bandsOf.current !== item.id) setWaveBands(null);   // the same track opened again (its analysis has ended): the waveform stays
    bandsOf.current = item.id;
    // the cards of the loops are there at once (not ready yet), so that the page does not change its height twice
    setLoops(item.loops ?? []);
    setActiveLoop(item.activeLoop ?? null);
    setSelectedLoop(item.activeLoop ?? 0);
    setLoopChoice(null);
    core.setSpeed(item.speed ?? 1).catch(() => {});   // the original that can be played during the analysis has this track's speed
    { const pv = decodePreviewString(item.wavePreview);                    // the wave of this track from the last time, or an invented blurred one
      setLoadWave(pv ? { values: pv, fake: false } : { values: fakePreview(item.id), fake: true }); }
    openStartedAt.current = Date.now();
    const gen = openGen.current;
    let opened = false;
    try {
      // The core refuses a new file while it still decodes / analyses the previous one (that can take minutes), so keep
      // asking for as long as it is busy; only real refusals count as attempts.
      let attempt = 0;
      while (!opened && attempt < 12) {
        if (openGen.current !== gen) return;          // another track was chosen: that call takes over
        opened = await core.openFile(item.path, true);   // only for listening: the analysis is started by its own button
        if (opened) break;
        const s = await core.snapshot().catch(() => null);
        if (!(s && (s.state === BC.DECODING || s.state === BC.ANALYZING))) attempt++;
        await sleep(300);
      }
      if (!opened && openGen.current === gen) setOpeningId(null);
      if (!opened && openGen.current === gen) notify(msg("openFailed"), "error", item.id, displayName(item));
    } catch (e) {
      if (openGen.current === gen) notify(errorText(e), "error");
    } finally {
      if (openGen.current === gen) {
        // Snapshots become trustworthy only once the core has really accepted THIS file. If it did not, whatever the core
        // reports still belongs to the previous track, and must never be applied to this one (its tempo, length, meter).
        if (opened) freshFrom.current = pollSeq.current + 1;
        opening.current = false;
      }
    }
  }, []);

  // ---- analysis of another track in the background -------------------------------------------
  // While a track plays (or is still being opened) a newly chosen track is NOT opened: the core analyses it in the background,
  // the current track goes on, and the new one opens in about a second when the analysis is done.

  /** Stops the analysis of a track: a waiting or a running one in the background, or the one of the open track. */
  const cancelAnalysis = useCallback((id: string) => {
    const path = bgJobs.current.get(id);
    if (path === undefined) {
      // the open track itself: leave the opening; the track stays in the playlist, a click on it starts again
      if (id !== requestedId.current || snapRef.current?.state !== BC.ANALYZING) return;
      openGen.current++;
      opening.current = false;
      requestedId.current = null;
      setOpeningId(null);
      void core.abortOpen().then(() => core.unload()).catch((e) => notify(errorText(e), "error"));
      return;
    }
    bgJobs.current.delete(id);
    setBgProgress((m) => { const { [id]: _drop, ...rest } = m; return rest; });
    core.bgCancel(path).catch(() => {});
  }, [notify]);

  /** Puts tracks into the queue of analyses (one is analysed at a time, the music goes on). */
  const analyseTracks = useCallback(async (ids: string[]) => {
    for (const id of ids) {
      const it = playlistRef.current.find((p) => p.id === id);
      if (!it || bgJobs.current.has(id)) continue;
      const r = await core.bgStart(it.path).catch(() => -1);
      if (r === -1) { notify(msg("analyseFailed"), "error", id, displayName(it)); continue; }
      if (r === 1) {                                        // analysed already: just show it
        infoAsked.current.delete(id);
        if (id === requestedId.current) void openTrack(it); else setInfoTick((n) => n + 1);
        continue;
      }
      bgJobs.current.set(id, it.path);
      setBgProgress((m) => ({ ...m, [id]: -1 }));
    }
  }, [notify, openTrack]);

  const bgActive = Object.keys(bgProgress).length > 0;
  // when a queued analysis began to run; spoiled = it was interrupted (or the computer slept), its time says nothing
  const bgClock = useRef(new Map<string, { start: number; seen: number; spoiled: boolean }>());
  useEffect(() => {
    if (!bgActive) return;
    let stop = false;
    const tick = async () => {
      for (const [id, path] of Array.from(bgJobs.current.entries())) {
        const st = await core.bgStatus(path).catch(() => null);
        if (stop || !st) return;
        if (!bgJobs.current.has(id)) continue;   // an earlier, slower round has dealt with it
        const item = playlistRef.current.find((p) => p.id === id);
        const finish = () => { bgJobs.current.delete(id); infoAsked.current.delete(id); setBgProgress((m) => { const { [id]: _drop, ...rest } = m; return rest; }); };
        const openHere = requestedId.current === id;
        if (!item || st.state === 0 || (openHere && snapRef.current?.state === BC.READY)) { finish(); continue; }   // removed, forgotten by the core, or analysed already
        if (st.state === 4) { finish(); const why = errorText(st.error, "analysis");
          notify(`${msg("analyseFailed")}. ${why}`, "error", id, displayName(item));  continue; }
        if (st.state === 3) {
          finish();
          const c = bgClock.current.get(id);
          bgClock.current.delete(id);
          if (c && !c.spoiled) recordRun("analysis", item.path, item.trackInfo.duration, (Date.now() - c.start) / 1000);
          // the track on the screen is opened again, now with its beat map, at the same place
          if (openHere) {
            resumeAt.current = { id, pos: snapRef.current?.position ?? 0, playing: !!snapRef.current?.playing };
            void openTrack(item);
            continue;
          }
          // never switch tracks by itself: the person may be listening to (or about to play) another one
          notify(msg("analysed"), "success", id, displayName(item));
          continue;
        }
        const c = bgClock.current.get(id), now = Date.now();
        if (st.state === 2) {
          if (!c) bgClock.current.set(id, { start: now, seen: now, spoiled: st.progress > 0.3 });
          else { if (now - c.seen > 30000) c.spoiled = true; c.seen = now; }
        } else if (c) c.spoiled = true;
        const shown = st.state === 1 ? -1 : st.progress;   // -1 = waits in the queue (not started yet, or stepped aside for the song that is being opened)
        setBgProgress((m) => (m[id] === shown ? m : { ...m, [id]: shown }));
      }
    };
    const timer = setInterval(() => { void tick(); }, 500);
    return () => { stop = true; clearInterval(timer); };
  }, [bgActive, openTrack, notify]);

  // the playlist knows about analysed songs without opening them: their data is read from the cache of the core
  const bgCount = Object.keys(bgProgress).length;
  useEffect(() => {
    if (!init?.loaded) return;
    let stop = false;
    void (async () => {
      for (const it of playlistRef.current) {
        if (stop) return;
        if (it.trackInfo.meters || infoAsked.current.has(it.id) || bgJobs.current.has(it.id)) continue;
        const a = await core.analysisInfo(it.path, it.meterMode ?? 0);
        infoAsked.current.add(it.id);
        if (!a.found || !a.times || !a.posInBar || !a.barLength) continue;
        const sum = summarizeTrack(a.times, a.posInBar, a.barLength, a.duration ?? 0, a.bpm ?? 0);
        patchItem(it.id, (x) => ({ ...x, trackInfo: { ...x.trackInfo, ...sum, currentBpm: Math.round((a.bpm ?? 0) * (x.speed || 1)) } }));
      }
    })();
    return () => { stop = true; };
  }, [init?.loaded, playlist.length, bgCount, infoTick, patchItem]);

  openIdRef.current = activeId;
  useEffect(() => { setNotices((list) => list.filter((n) => !(n.kind === "success" && n.trackId === activeId))); }, [activeId]);

  // the length is shown in the playlist at once, before any analysis: it is read from the file itself (not possible for video)
  const lengthAsked = useRef(new Set<string>());
  useEffect(() => {
    if (!init?.loaded) return;
    for (const it of playlistRef.current) {
      if (it.trackInfo.duration > 0 || lengthAsked.current.has(it.id)) continue;
      lengthAsked.current.add(it.id);
      void core.fileDuration(it.path).then((d) => {
        if (d > 0) patchItem(it.id, (x) => (x.trackInfo.duration > 0 ? x : { ...x, trackInfo: { ...x.trackInfo, duration: d } }));
      });
    }
  }, [init?.loaded, playlist.length, patchItem]);

  // open the remembered track once the core is available
  const autoOpened = useRef(false);
  useEffect(() => {
    if (!init?.loaded || autoOpened.current) return;
    autoOpened.current = true;
    const item = playlistRef.current.find((p) => p.id === activeId);
    if (item) void openTrack(item);
  }, [init?.loaded, activeId, openTrack]);

  // the song could not be opened (no steady beat, unreadable file...): say so, once for each attempt
  const errorShownFor = useRef(0);
  useEffect(() => {
    if (!snap || snap.state !== BC.ERROR || opening.current || snapSeq.current < freshFrom.current) return;
    if (!requestedId.current || errorShownFor.current === openGen.current) return;
    errorShownFor.current = openGen.current;
    setOpeningId(null);
    const item = playlistRef.current.find((p) => p.id === requestedId.current);
    notify(errorText(snap.error, "openFailed"), "error", item?.id, item ? displayName(item) : undefined);
  }, [snap, notify]);

  // when the core reports READY for the requested track: fetch data, apply the track's settings
  useEffect(() => {
    if (!snap || snap.state !== BC.READY) return;
    const id = requestedId.current;
    if (!id || opening.current || handledId.current === id) return;
    if (snapSeq.current < freshFrom.current) return;   // still the previous track's READY snapshot
    handledId.current = id;
    const gen = openGen.current;
    const stale = () => requestedId.current !== id || openGen.current !== gen;   // the user has switched tracks meanwhile
    (async () => {
      try {
        const item = playlistRef.current.find((p) => p.id === id);
        dismissNoticeIfStarts("Не вдалося відкрити файл");   // it opened after all
        await core.setMeterMode(item?.meterMode ?? 0).catch(() => false);   // re-reads the saved analysis: fast
        if (stale()) return;
        // the core keeps the meter mode of the previous track until now: the tempo has to be read after the mode of THIS track is applied
        const sNow = await readySnapshot(stale);
        if (!sNow || stale()) return;
        const data = await core.songData();
        if (stale()) return;
        const speed = item?.speed ?? 1;
        await core.setSpeed(speed);
        if (stale()) return;
        const slots = item?.loops ?? [];
        const act = item?.activeLoop ?? null;
        setLoops(slots);
        setSelectedLoop(act !== null && slots[act] ? act : 0);   // the highlighted card is the loop that is on
        if (act !== null && slots[act] && slots[act].end > slots[act].start) {
          const ok = await core.setLoop(slots[act].start, slots[act].end);
          if (stale()) return;
          setActiveLoop(ok ? act : null);
        } else {
          await core.clearLoop();
          if (stale()) return;
          setActiveLoop(null);
        }
        // a .beatpack brings its own title, loops and owner
        const pk = await core.packInfo();
        if (stale()) return;
        if (pk.isPack) {
          const mine = getOwnerId();
          if (pk.owner && mine && pk.owner !== mine) setPackNotice({ owner: pk.owner, title: pk.title || item?.name || "" });
          if (item) {
            const imported: LoopSlot[] = item.loops.length === 0 && pk.loops
              ? pk.loops.slice(0, MAX_LOOPS).filter((l) => l.end > l.start).map((l) => ({ start: l.start, end: l.end, ...(l.name ? { name: l.name } : {}) }))
              : [];
            patchItem(id, (it) => ({
              ...it,
              title: it.title || pk.title || undefined,
              artist: it.artist || pk.artist || undefined,
              loops: imported.length ? imported : it.loops,
            }));
            if (imported.length) setLoops(imported);
          }
        }
        // the detail of the waveform comes first, so that no plainer picture is drawn for a moment
        const detail = await core.waveBands().catch(() => [] as number[]);
        if (stale()) return;
        if (detail.length) setWaveBands(detail);
        setSong(data);
        { const str = makePreviewString(data.peaks); patchItem(id, (it) => (it.wavePreview === str ? it : { ...it, wavePreview: str })); }   // for the next time this track is opened
        if (item) {
          const sum = summarizeTrack(data.times, data.posInBar, data.barLength, sNow.duration, sNow.songBpm);
          patchItem(id, (it) => ({ ...it, trackInfo: { ...it.trackInfo, ...sum, currentBpm: Math.round(sNow.songBpm * speed) } }));
        }
        setSongReady(true);
        setOpeningId(null);
        const back = resumeAt.current;
        resumeAt.current = null;
        if (back && back.id === id && back.pos > 0) {   // the analysis of the track that was being listened to has ended: go on from there
          await core.seek(back.pos).catch(() => {});
          if (back.playing) await core.play().catch(() => {});
        }
        if (item && Date.now() - openStartedAt.current >= 1500) notify(msg(sNow.fromCache ? "decoded" : "analysed"), "success", id, displayName(item));
        // the first time a track is opened (the tempo is known now): look up artist, title and cover once; if it fails (no internet...), the pencil tries again
        const first = playlistRef.current.find((p) => p.id === id);
        // (also when the text is there but the cover is not; an attempt that failed on the network is repeated the next time the track is opened)
        if (first && !first.lookupTried && !first.lookupDeclined && (!first.artist || !first.title || !first.cover)) void startRecognitionRef.current(id);
        if (autoPlayId.current === id) {
          autoPlayId.current = null;
          await core.play();
        }
      } catch (e) {
        setOpeningId(null);
        notify(String(e), "error");
      }
    })();
  }, [snap, patchItem]);

  // push mixer / metronome settings to the core whenever they change (or a song becomes ready)
  useEffect(() => {
    if (!songReady) return;
    core.setMetronome(metronomeConfig.enabled, metronomeConfig.volume, metronomeConfig.accentFirstBeat).catch(() => {});
    core.setCountIn(metronomeConfig.countInBars, metronomeConfig.countInOnLoop).catch(() => {});
    core.setQuietBars(metronomeConfig.quietEnabled, metronomeConfig.quietClickBars, metronomeConfig.quietBars + (metronomeConfig.quietContinue ? 100 : 0)).catch(() => {});
  }, [songReady, metronomeConfig]);

  // the volume of the track does not wait for the song to be ready: the original can be played while it is analysed
  useEffect(() => {
    core.setSongVolume(isTrackMuted ? 0 : trackVolume).catch(() => {});
  }, [songReady, snap?.state, trackVolume, isTrackMuted]);

  // also at start and when a song is opened (the engine is made anew for every song)
  useEffect(() => { core.setClickSubdivision(clickSub).catch(() => {}); }, [songReady, clickSub]);

  useEffect(() => {
    if (songReady && caps.clickSounds > 0) core.setClickSound(clickSound).catch(() => {});
  }, [songReady, caps.clickSounds, clickSound]);

  // ---- derived values -------------------------------------------------------------------------
  const activeItem = playlist.find((p) => p.id === activeId) ?? null;
  const ready = songReady && snap?.state === BC.READY;
  // "loading" lasts until the data of the song is here: the core is ready a moment earlier, and the page must not empty itself in between
  const loading = snap?.state === BC.DECODING || snap?.state === BC.ANALYZING || (openingId !== null && openingId === activeId && !songReady && snap?.state !== BC.ERROR);
  // as soon as the sound is decoded the real waveform is there (the analysis still runs): it takes the place of the invented one
  useEffect(() => {
    if ((snap?.state !== BC.ANALYZING && snap?.state !== BC.LISTENING) || peaksFor.current === openGen.current) return;
    if (snapSeq.current < freshFrom.current) return;   // a snapshot of the previous track: its wave must not be taken for this one
    peaksFor.current = openGen.current;
    { const g = openGen.current; core.waveBands().then((b) => { if (openGen.current === g && b.length) setWaveBands(b); }).catch(() => {}); }
    const gen = openGen.current;
    core.peaks().then((pk) => {
      if (openGen.current !== gen || !pk.length) return;
      const values = reducePeaks(pk);
      setLoadWave({ values, fake: false });
      const id = requestedId.current, str = makePreviewString(pk);   // kept: the next time the real wave is there at once
      if (id) patchItem(id, (it) => (it.wavePreview === str ? it : { ...it, wavePreview: str }));
    }).catch(() => {});
  }, [snap, openingId, patchItem]);
  // a track that is only listened to: its length is known now (a video does not tell it from the file)
  useEffect(() => {
    if (snap?.state !== BC.LISTENING || snapSeq.current < freshFrom.current || !requestedId.current || !(snap.duration > 0)) return;
    const d = snap.duration;
    patchItem(requestedId.current, (x) => (x.trackInfo.duration > 0 ? x : { ...x, trackInfo: { ...x.trackInfo, duration: d } }));
  }, [snap?.state, snap?.duration, patchItem]);
  const sections: TempoSection[] = useMemo(
    () => (song && snap ? computeSections(song.times, song.posInBar, song.barLength, snap.duration) : []),
    [song, snap?.duration], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const barTimes = useMemo(() => (song ? barStartTimes(song.times, song.posInBar) : []), [song]);
  // a loop shorter than one bar is not turned on (it can only come from old or foreign data); the core itself refuses under 0.25 s
  const barsRef = useRef({ barTimes, duration: 0 });
  barsRef.current = { barTimes, duration: snap?.duration ?? 0 };
  const applyLoop = useCallback(async (start: number, end: number) => {
    const { barTimes: bars, duration } = barsRef.current;
    let i = -1;
    while (i + 1 < bars.length && bars[i + 1] <= start + 0.05) i++;
    const barEnd = i >= 0 ? bars[i + 1] ?? duration : 0;
    if (i >= 0 && end - start < barEnd - bars[i] - 0.05) return false;
    return core.setLoop(start, end);
  }, []);
  const variableTempo = useMemo(() => (song ? tempoVaries(song.times, song.posInBar, song.barLength) : false), [song]);
  // bar lengths of the song, most frequent first (e.g. ["4/4", "3/4"]). They are taken from the sections, so this line always agrees with the section
  // list: a stretch shorter than 4 bars at the edge of the song is absorbed into its neighbour and is not a meter of its own.
  const meters = useMemo(() => {
    if (!song) return [] as { len: number; n: number }[];
    const counts = new Map<number, number>();
    if (sections.length > 0) {
      for (const s of sections) for (const m of s.meters) counts.set(m, (counts.get(m) ?? 0) + s.bars);
    } else {
      for (let i = 0; i < song.posInBar.length; i++) if (song.posInBar[i] === 1) counts.set(song.barLength[i], (counts.get(song.barLength[i]) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([len, n]) => ({ len, n }));
  }, [song, sections]);
  // a second length counts as soon as it makes a section of its own (sections already need 4 bars in a row)
  const variableMeter = meters.length > 1;
  const meterLabels = useMemo(() => meters.map((m) => `${m.len}/4`), [meters]);
  const loop: LoopRange =
    activeLoop !== null && loops[activeLoop]
      ? { active: true, start: loops[activeLoop].start, end: loops[activeLoop].end }
      : NO_LOOP;

  const track: (AudioTrackInfo & {
    sections: TempoSection[]; bpmExact: number; bpmMin?: number; bpmMax?: number; variableTempo: boolean; variableMeter: boolean;
    meterLabels: string[]; originalBpmExact: number; displayName: string; fileName: string; artist: string; title: string; cover: string;
    autoFilled: boolean; lookupDeclined: boolean; coverDeclined: boolean; suggestion?: { artist?: string; title?: string; cover?: string };
  }) | null = activeItem
    ? {
        name: activeItem.name,
        fileName: activeItem.name,
        artist: activeItem.artist ?? "",
        title: activeItem.title ?? "",
        cover: activeItem.cover ?? "",
        autoFilled: !!(activeItem.autoFilled?.text || activeItem.autoFilled?.cover),
        lookupDeclined: !!activeItem.lookupDeclined,
        coverDeclined: !!activeItem.coverDeclined,
        suggestion: activeItem.suggestion,
        displayName: displayName(activeItem),
        originalBpmExact: ready && snap ? Math.round(snap.songBpm * 10) / 10 : activeItem.trackInfo.originalBpmExact ?? activeItem.trackInfo.originalBpm,
        meterLabels,
        duration: ready && snap ? snap.duration : activeItem.trackInfo.duration,
        originalBpm: ready && snap ? Math.round(snap.songBpm) : activeItem.trackInfo.originalBpm,
        currentBpm: ready && snap ? Math.round(snap.songBpm * snap.speed) : activeItem.trackInfo.currentBpm,
        timeSignature:
          ready && snap?.beat ? `${snap.beat.barLength}/4` : activeItem.trackInfo.timeSignature,
        sections,
        bpmExact: ready && snap ? snap.songBpm * snap.speed : activeItem.trackInfo.currentBpm,
        bpmMin: ready ? (bpmSpan(sections.map((x) => x.bpm))?.min ?? activeItem.trackInfo.bpmMin) : activeItem.trackInfo.bpmMin,
        bpmMax: ready ? (bpmSpan(sections.map((x) => x.bpm))?.max ?? activeItem.trackInfo.bpmMax) : activeItem.trackInfo.bpmMax,
        variableTempo,
        variableMeter,
      }
    : null;

  // ---- actions --------------------------------------------------------------------------------
  // The count-in has two separate "when" settings. A loop: before the launch only, or also before every round (countInOnLoop, the core
  // does that). The song without a loop: only when it plays from the start (repeats included), or before every play (countInOnlyAtStart).
  // Count-in switched off for one start (resuming in the middle with "count-in only at the start"); put back as soon as the sound runs.
  const countInHeld = useRef(false);
  useEffect(() => {
    if (snap?.playing && countInHeld.current) {
      countInHeld.current = false;
      core.setCountIn(metronomeConfig.countInBars, metronomeConfig.countInOnLoop).catch(() => {});
    }
  }, [snap?.playing]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Play: with an active loop it starts at the loop start, unless the paused position is inside the loop (then it just goes on). */
  const togglePlay = useCallback(async () => {
    if (!snap) return;
    // while the rhythm is still being analysed the original song can already be played: the same button, Space and media keys
    if (snap.state === BC.ANALYZING || snap.state === BC.LISTENING) {
      if (snap.duration > 0) await (snap.playing ? core.pause() : core.play());
      return;
    }
    if (!ready) return;
    if (snap.playing) { await core.pause(); return; }
    let pos = snap.position;
    if (loop.active && (pos < loop.start - 0.01 || pos >= loop.end - 0.01)) { pos = loop.start; await core.seek(pos); }
    if (metronomeConfig.countInBars > 0 && metronomeConfig.countInOnlyAtStart && !loop.active) {
      const atStart = pos <= 0.3 || pos <= (barTimes[0] ?? 0) + 0.05;
      if (!atStart) { countInHeld.current = true; await core.setCountIn(0, metronomeConfig.countInOnLoop).catch(() => {}); }
    }
    await core.play();
  }, [ready, snap, loop, metronomeConfig, barTimes]);

  const seek = useCallback((t: number) => {
    core.seek(Math.max(0, t)).catch(() => {});
  }, []);

  // "To the start": while playing this is pause + seek + play, so the count-in (if switched on) is played again.
  const restart = useCallback(async () => {
    const t = loop.active ? loop.start : 0;
    if (snap?.playing) {
      await core.pause();
      await core.seek(t);
      await core.play();
    } else {
      await core.seek(t);
    }
  }, [loop, snap?.playing]);

  const changeBpm = useCallback(
    (bpm: number) => {
      if (!ready || !snap || snap.songBpm <= 0 || !activeId) return;
      const ratio = Math.min(2, Math.max(0.25, bpm / snap.songBpm));
      core.setSpeed(ratio).catch(() => {});
      patchItem(activeId, (it) => ({ ...it, speed: ratio }));
    },
    [ready, snap, activeId, patchItem],
  );

  const resetBpm = useCallback(() => {
    if (!ready || !activeId) return;
    core.setSpeed(1).catch(() => {});
    patchItem(activeId, (it) => ({ ...it, speed: 1 }));
  }, [ready, activeId, patchItem]);

  const persistLoops = useCallback(
    (next: LoopSlot[], act: number | null) => {
      if (activeId) patchItem(activeId, (it) => ({ ...it, loops: next, activeLoop: act }));
    },
    [activeId, patchItem],
  );

  /** Switch the loop with this index on (null = off). Only one loop plays at a time. */
  const activateLoop = useCallback(
    async (idx: number | null) => {
      if (!ready || !activeId) return;
      if (idx === null) {
        await core.clearLoop();
        setActiveLoop(null);
        persistLoops(loops, null);
        return;
      }
      const slot = loops[idx];
      if (!slot) return;
      const ok = await applyLoop(slot.start, slot.end);
      if (!ok) {
        notify(msg("loopShort"), "info");
        return;
      }
      setActiveLoop(idx);
      setSelectedLoop(idx);
      persistLoops(loops, idx);
      await core.seek(slot.start).catch(() => {});     // playback goes to the loop at once (the previous loop is replaced in the core)
    },
    [ready, activeId, loops, persistLoops],
  );

  const updateLoop = useCallback(
    async (idx: number, slot: LoopSlot) => {
      if (!ready) return;
      const next = loops.map((l, i) => (i === idx ? slot : l));
      setLoops(next);
      if (activeLoop === idx) {
        const ok = await applyLoop(slot.start, slot.end);
        if (!ok) notify(msg("loopShort"), "info");
      }
      persistLoops(next, activeLoop);
    },
    [ready, loops, activeLoop, persistLoops],
  );

  /** Puts a loop from the "+" button into the list: `target` is "new" or the index of the loop it replaces. */
  const applyAddLoop = useCallback(
    async (slot: LoopSlot, target: "new" | number) => {
      const makeNew = target === "new";
      if (makeNew && loops.length >= MAX_LOOPS) return;
      if (!makeNew && !loops[target]) return;
      const idx = makeNew ? loops.length : target;
      const put: LoopSlot = makeNew || !loops[idx]?.name ? slot : { ...slot, name: loops[idx].name };   // a changed loop keeps its name
      const next = makeNew ? [...loops, put] : loops.map((l, i) => (i === idx ? put : l));
      setLoops(next);
      setSelectedLoop(idx);
      if (activeLoop === idx) {
        const ok = await applyLoop(put.start, put.end);
        if (!ok) notify(msg("loopShort"), "info");
      }
      persistLoops(next, activeLoop);
    },
    [loops, activeLoop, persistLoops],
  );

  /** New loop: the current bar and the next three bars. If it shares bars with existing loops, the user is asked first. */
  const addLoop = useCallback(() => {
    if (!ready || !snap || loops.length >= MAX_LOOPS || barTimes.length === 0) return;
    const bi = Math.max(0, lastLE(barTimes, snap.position));
    const endBar = Math.min(barTimes.length, bi + 4);
    const slot: LoopSlot = { start: barTimes[bi], end: endBar < barTimes.length ? barTimes[endBar] : snap.duration };
    const hits = overlappingLoops(loops, slot.start, slot.end);
    if (hits.length > 0) { setLoopChoice({ start: slot.start, end: slot.end, hits, origin: "add" }); return; }
    void applyAddLoop(slot, "new");
  }, [ready, snap, loops, barTimes, applyAddLoop]);

  const removeLoop = useCallback(
    async (idx: number) => {
      const next = loops.filter((_, i) => i !== idx);
      let act = activeLoop;
      if (act === idx) {
        act = null;
        await core.clearLoop();
      } else if (act !== null && act > idx) {
        act -= 1;
      }
      setLoops(next);
      setActiveLoop(act);
      setSelectedLoop(Math.max(0, Math.min(selectedLoop, next.length - 1)));
      persistLoops(next, act);
    },
    [loops, activeLoop, selectedLoop, persistLoops],
  );

  /** Puts a loop dragged on the waveform into the list: `target` is "new" or the index of the loop it replaces; it becomes the active loop. */
  const applyDragLoop = useCallback(
    async (start: number, end: number, target: "new" | number) => {
      if (!ready || !activeId) return;
      const makeNew = target === "new";
      if (makeNew && loops.length >= MAX_LOOPS) return;
      if (!makeNew && !loops[target]) return;
      const idx = makeNew ? loops.length : target;
      const slot: LoopSlot = makeNew ? { start, end } : { start, end, ...(loops[idx]?.name ? { name: loops[idx].name } : {}) };   // a replaced loop keeps its name
      const ok = await applyLoop(start, end);
      if (!ok) {
        notify(msg("loopShort"), "info");
        return;
      }
      const next = makeNew ? [...loops, slot] : loops.map((l, i) => (i === idx ? slot : l));
      setLoops(next);
      setSelectedLoop(idx);
      setActiveLoop(idx);
      persistLoops(next, idx);
      await core.seek(start).catch(() => {});
    },
    [ready, activeId, loops, persistLoops],
  );

  /**
   * A loop dragged on the waveform becomes a NEW loop while there is room for one (up to MAX_LOOPS); when they are all taken it replaces the selected one.
   * If it shares bars with existing loops, the user is asked first: a new loop, or change one of the loops it touches.
   */
  const dragLoop = useCallback(
    async (start: number, end: number) => {
      if (!ready || !activeId) return;
      const hits = overlappingLoops(loops, start, end);
      if (hits.length > 0) { setLoopChoice({ start, end, hits, origin: "drag" }); return; }
      await applyDragLoop(start, end, loops.length < MAX_LOOPS ? "new" : Math.min(selectedLoop, loops.length - 1));
    },
    [ready, activeId, loops, selectedLoop, applyDragLoop],
  );

  /**
   * The user's answer in the dialog about a loop that shares bars: the new loop (with the edges as set there) and the existing loops (their edges may
   * have been moved too). "replace": the new loop takes the place (and the name) of the loop `target`, the other loops stay; "separate": it is added
   * as one more loop. The new loop becomes the active one. null = cancel.
   */
  const resolveLoopChoice = useCallback(
    async (answer: { mode: "replace" | "separate"; target?: number; newLoop: { start: number; end: number }; loops: LoopSlot[] } | null) => {
      const c = loopChoice;
      setLoopChoice(null);
      if (!c || !answer || !ready || !activeId) return;
      const base = answer.loops.map((l) => ({ ...l }));
      const nl = answer.newLoop;
      const target = answer.mode === "replace" && answer.target !== undefined && base[answer.target] ? answer.target : -1;
      let next: LoopSlot[], idx: number;
      if (target >= 0) {
        idx = target;
        const put: LoopSlot = { start: nl.start, end: nl.end, ...(base[idx].name ? { name: base[idx].name } : {}) };   // the replacing loop keeps the name
        next = base.map((l, i) => (i === idx ? put : l));                                                           // the other loops stay
      } else {
        if (base.length >= MAX_LOOPS) return;
        idx = base.length;
        next = [...base, { start: nl.start, end: nl.end }];
      }
      const ok = await applyLoop(nl.start, nl.end);
      if (!ok) { notify(msg("loopShort"), "info"); return; }
      setLoops(next);
      setSelectedLoop(idx);
      setActiveLoop(idx);
      persistLoops(next, idx);
      await core.seek(nl.start).catch(() => {});
    },
    [loopChoice, ready, activeId, persistLoops],
  );

  const jumpBar = useCallback(
    (dir: -1 | 1) => {
      // not analysed yet: there are no bars, so the step is 5 seconds
      if (!ready && snap && (snap.state === BC.LISTENING || snap.state === BC.ANALYZING)) {
        seek(Math.min(Math.max(0, snap.duration - 0.1), snap.position + 5 * dir));
        return;
      }
      if (!ready || !snap || barTimes.length === 0) return;
      const pos = snap.position;
      const minBound = loop.active ? loop.start : 0;
      if (dir > 0) {
        const next = barTimes.find((t) => t > pos + 0.05);
        if (next !== undefined) seek(next);
      } else {
        let idx = -1;
        for (let i = 0; i < barTimes.length; i++) if (barTimes[i] <= pos - 0.4) idx = i;
        seek(Math.max(minBound, idx >= 0 ? barTimes[idx] : 0));
      }
    },
    [ready, snap, barTimes, loop, seek],
  );

  const selectTrack = useCallback(
    (item: PlaylistItem, _immediate = false) => {
      if (item.id === activeId && (songReady || snapRef.current?.state === BC.LISTENING)) return;
      core.pause().catch(() => {});
      core.abortOpen().catch(() => {});   // a track that is still being decoded gives way at once
      setActiveId(item.id);
      void openTrack(item);
    },
    [activeId, songReady, openTrack],
  );

  /** Opens the track in the core again even if it is the active one (after the core was used for something else, e.g. the export of a library). */
  const reloadTrack = useCallback(
    (item: PlaylistItem) => {
      core.pause().catch(() => {});
      setActiveId(item.id);
      void openTrack(item);
    },
    [openTrack],
  );

  const reorderTracks = useCallback((from: number, to: number) => {
    setPlaylist((prev) => {
      if (from < 0 || from >= prev.length || to < 0 || to >= prev.length || from === to) return prev;
      const next = [...prev];
      const [it] = next.splice(from, 1);
      next.splice(to, 0, it);
      return next;
    });
  }, []);

  /** Takes the tracks out of the playlist, all in one step (one by one each call would start from the same old list). */
  const removeTracks = useCallback(
    (ids: string[], everything = false) => {
      const gone = playlistRef.current.filter((p) => ids.includes(p.id));
      const rest = playlistRef.current.filter((p) => !ids.includes(p.id));
      if (!gone.length) return;
      playlistRef.current = rest;
      setPlaylist(rest);
      for (const t of gone) {
        // the analysis in the queue is not needed any more
        const job = bgJobs.current.get(t.id);
        if (job !== undefined) { bgJobs.current.delete(t.id); setBgProgress((m) => { const { [t.id]: _drop, ...left } = m; return left; }); core.bgCancel(job).catch(() => {}); }
        if (everything) dropRemoved(t.path); else keepRemoved(t);
      }
      let unloaded: Promise<unknown> = Promise.resolve();
      if (activeId && ids.includes(activeId)) {
        core.pause().catch(() => {});
        unloaded = core.unload().catch(() => {});
        setSong(null);
        setSongReady(false);
        setLoops([]);
        setActiveLoop(null);
        requestedId.current = null;
        if (rest.length > 0) {
          setActiveId(rest[0].id);
          void openTrack(rest[0]);
        } else {
          setActiveId(null);
        }
      }
      // all data: what the core computed goes too (not while another entry uses the same file); the audio files stay
      if (everything) for (const path of new Set(gone.map((t) => t.path))) {
        if (!rest.some((p) => p.path === path)) void unloaded.then(() => core.forgetSong(path)).catch((err) => notify(errorText(err), "error"));
      }
    },
    [activeId, openTrack, notify],
  );

  // ---- duplicates: a track that is already in the playlist (the same song) is not added silently ----
  const [dupAsk, setDupAsk] = useState<DupAsk | null>(null);
  const dupResolver = useRef<((a: { choice: DupChoice; all: boolean }) => void) | null>(null);
  const answerDup = useCallback((choice: DupChoice, all: boolean) => {
    setDupAsk(null);
    const r = dupResolver.current;
    dupResolver.current = null;
    r?.({ choice, all });
  }, []);
  /**
   * Adds the tracks to the playlist. For every one that is the same song as a track already there (or as an earlier one of this batch)
   * the user chooses: keep the existing one, keep the new one (it takes the place of the existing one), or merge them (they complete each other).
   * Returns, for every incoming id, the id of the track that stands for it in the playlist.
   */
  const integrateItems = useCallback(
    async (incoming: PlaylistItem[]): Promise<Map<string, string>> => {
      const finalId = new Map<string, string>();
      const pool: PlaylistItem[] = [...playlistRef.current];
      let total = 0;
      { const sim = [...pool]; for (const it of incoming) { if (findDuplicate(sim, it)) total++; else sim.push(it); } }
      const ops: PlaylistItem[] = [];
      let remembered = null as DupChoice | null;
      let n = 0;
      for (const it of incoming) {
        const ex = findDuplicate(pool, it);
        if (!ex) { pool.push(it); ops.push(it); finalId.set(it.id, it.id); continue; }
        n++;
        let choice: DupChoice | null = remembered;
        if (!choice) {
          const a = await new Promise<{ choice: DupChoice; all: boolean }>((res) => { dupResolver.current = res; setDupAsk({ existing: ex, incoming: it, index: n, total, bothNew: !playlistRef.current.some((p) => p.id === ex.id) }); });
          choice = a.choice;
          if (a.all) remembered = choice;
        }
        finalId.set(it.id, ex.id);
        if (choice === "keep-existing") continue;
        const updated = choice === "keep-new" ? replaceItem(ex, it) : mergeItems(ex, it);
        pool[pool.findIndex((p) => p.id === ex.id)] = updated;
        ops.push(updated);
      }
      setPlaylist((prev) => {
        const next = [...prev];
        for (const op of ops) {
          const k = next.findIndex((p) => p.id === op.id);
          if (k >= 0) next[k] = op; else next.push(op);
        }
        return next;
      });
      // the track that is open was replaced or merged: it is opened again from its new source
      const open = ops.find((op) => op.id === requestedId.current && playlistRef.current.some((p) => p.id === op.id));
      if (open) void openTrack(open);
      return finalId;
    },
    [openTrack],
  );

  /** A library file (.beatlib): its packs are unpacked into the data folder of the app and added to the playlist with their tags and order. */
  const importLibrary = useCallback(
    async (path: string) => {
      try {
        const { manifest, files } = await core.libraryRead(path);
        let m: { tags?: { id: string; name: string }[]; tracks?: { name?: string; artist?: string; title?: string; speed?: number; meterMode?: number; tags?: string[]; duration?: number; originalBpm?: number; cover?: string; hasStems?: boolean }[]; tagOrder?: Record<string, number[]> } = {};
        try { m = JSON.parse(manifest); } catch { /* a library without a manifest: only the packs */ }
        const tagMap: Record<string, string> = {};
        for (const t of m.tags ?? []) { const id = createTag(t.name); if (id) tagMap[t.id] = id; }
        const stamp = Date.now();
        const items: PlaylistItem[] = files.map((p, i) => {
          const t = m.tracks?.[i] ?? {};
          const nm = t.name || fileName(p);
          return {
            id: `${stamp}_${i}_${Math.random().toString(36).slice(2, 7)}`,
            name: nm,
            path: p,
            trackInfo: { name: nm, duration: t.duration ?? 0, originalBpm: t.originalBpm ?? 0, currentBpm: t.originalBpm ?? 0, timeSignature: "4/4" },
            ...(t.cover ? { cover: t.cover } : {}),
            ...(t.hasStems ? { hasStems: true } : {}),
            speed: typeof t.speed === "number" ? t.speed : 1,
            loops: [],
            activeLoop: null,
            ...(typeof t.meterMode === "number" ? { meterMode: t.meterMode } : {}),
            ...(t.artist ? { artist: t.artist } : {}),
            ...(t.title ? { title: t.title } : {}),
            ...((t.tags ?? []).map((x) => tagMap[x]).filter(Boolean).length ? { tags: (t.tags ?? []).map((x) => tagMap[x]).filter(Boolean) } : {}),
            addedAt: stamp + i,
          } as PlaylistItem;
        });
        if (items.length === 0) return;
        const finalId = await integrateItems(items);
        const added = items.filter((it) => finalId.get(it.id) === it.id);
        // the order inside every tag as it was in the library: after the tracks that were already placed there
        setTagOrder((o) => {
          const next = { ...o };
          for (const [oldTag, idx] of Object.entries(m.tagOrder ?? {})) {
            const local = tagMap[oldTag];
            if (!local) continue;
            const ids = idx.map((k) => (items[k] ? finalId.get(items[k].id) : undefined)).filter((x): x is string => !!x);
            next[local] = [...(next[local] ?? []).filter((x) => !ids.includes(x)), ...ids];
          }
          return next;
        });
        notify(addedFromPack(added.length, items.length - added.length), "info");
        if (added.length > 0 && (!activeId || !playlistRef.current.some((p) => p.id === activeId))) {
          setActiveId(added[0].id);
          void openTrack(added[0]);
        }
      } catch (e) {
        notify(`${msg("packFailed")}. ${errorText(e, "packBroken")}`, "error");
      }
    },
    [activeId, openTrack, createTag, integrateItems],
  );

  const addFiles = useCallback(
    (allPaths: string[]) => {
      const libs = allPaths.filter((p) => /\.beatlib$/i.test(p));
      libs.forEach((p) => { void importLibrary(p); });
      const paths = allPaths.filter((p) => !/\.beatlib$/i.test(p));
      if (libs.length > 0 && paths.length === 0) return;
      const good = paths.filter(isAudio);
      if (good.length === 0) {
        if (paths.length > 0) notify(msg("unsupported"), "error");
        return;
      }
      const known = new Set(playlistRef.current.map((p) => p.path));
      // the very same file again: say so (and offer to open it), do not stay silent
      for (const it of playlistRef.current.filter((p) => good.includes(p.path)).slice(0, 3)) notify(msg("alreadyListed"), "info", it.id, displayName(it));
      const items: PlaylistItem[] = good
        .filter((p) => !known.has(p))
        .map((p, i) => ({
          id: `${Date.now()}_${i}_${Math.random().toString(36).slice(2, 7)}`,
          name: fileName(p),
          path: p,
          trackInfo: { name: fileName(p), duration: 0, originalBpm: 0, currentBpm: 0, timeSignature: "4/4" },
          speed: 1,
          loops: [],
          activeLoop: null,
          addedAt: Date.now() + i,
        }));
      if (items.length === 0) return;
      // a file that was taken off the playlist only comes back with its name, cover, loops and tags
      items.forEach((it, i) => { const old = takeRemoved(it.path); if (old) items[i] = { ...old, id: it.id, addedAt: it.addedAt }; });
      void (async () => {
        const finalId = await integrateItems(items);
        const added = items.filter((it) => finalId.get(it.id) === it.id);
        if (added.length > 0 && (!activeId || !playlistRef.current.some((p) => p.id === activeId))) {
          setActiveId(added[0].id);
          const first = playlistRef.current.find((p) => p.id === added[0].id) ?? added[0];   // the file that was chosen in the duplicate dialog
          void openTrack(first);
        }
      })();
    },
    [activeId, openTrack, importLibrary, integrateItems, notify],
  );

  const openFilesDialog = useCallback(async () => {
    const paths = await pickAudioFiles(AUDIO_EXTS, "Додати аудіо", "Аудіо та пакети BeatPack");
    if (paths.length) addFiles(paths);
  }, [addFiles]);

  // files dropped onto the window (desktop) or sent to the app with "Open with" (Android)
  const addFilesRef = useRef(addFiles);
  addFilesRef.current = addFiles;
  useEffect(() => onFilesOpened((paths) => addFilesRef.current(paths)), []);

  // ---- stems ---------------------------------------------------------------------------------------------
  // Desktop: the engines are plugins, and without one nothing about the parts is shown. Android has them built in.
  const [plugins, setPlugins] = useState<Plugin[]>([]);
  const [pluginBusy, setPluginBusy] = useState(false);
  const refreshPlugins = useCallback(async () => {
    if (isDesktop) await core.pluginsList().then((p) => setPlugins(Array.isArray(p) ? p : [])).catch(() => setPlugins([]));
  }, []);
  useEffect(() => { if (init?.loaded) void refreshPlugins(); }, [init?.loaded, refreshPlugins]);
  const stemsState = snap?.stems?.state ?? 0;
  const refreshStemsInfo = useCallback(() => {
    core.stemsInfo().then(setStemsInfo).catch(() => setStemsInfo(null));
  }, []);

  useEffect(() => {
    if (activeId && (stemsInfo?.cached || stemsState === 2)) {
      patchItem(activeId, (it) => (it.hasStems ? it : { ...it, hasStems: true }));
    }
  }, [activeId, stemsInfo?.cached, stemsState, patchItem]);

  const persistMix = useCallback(
    (mix: StemMix, on?: boolean) => {
      if (!activeId) return;
      patchItem(activeId, (it) => ({ ...it, stemMix: mix, ...(on === undefined ? {} : { stemsOn: on }) }));
    },
    [activeId, patchItem],
  );

  // a song became ready: look up what is possible; restore this track's mix; load cached parts straight away if they were in use
  useEffect(() => {
    if (!songReady || !activeId || stemsLoadedFor.current === activeId) return;
    stemsLoadedFor.current = activeId;
    const item = playlistRef.current.find((p) => p.id === activeId);
    setStemMixState(item?.stemMix ?? defaultMix());
    core
      .stemsSetEngine(stemEngineRef.current)
      .catch(() => {})                    // an older core has one engine only
      .then(() => core.stemsInfo())
      .then((info) => {
        setStemsInfo(info);
        if (info.supported && info.cached && item?.stemsOn) {
          setStemsStartedAt(Date.now());
          core.stemsStart().catch(() => {});
        }
      })
      .catch(() => setStemsInfo(null));
  }, [songReady, activeId]);
  useEffect(() => {
    if (!songReady) stemsLoadedFor.current = null;
  }, [songReady]);

  // state of the separation changed (ready / error / reset): refresh the details
  const openClock = useRef<{ id: string; start: number } | null>(null);
  useEffect(() => {
    if (snap?.state === BC.ANALYZING) { if (activeId && openClock.current?.id !== activeId) openClock.current = { id: activeId, start: Date.now() }; return; }
    const c = openClock.current;
    openClock.current = null;
    const item = c && playlistRef.current.find((p) => p.id === c.id);
    if (c && item && c.id === activeId && snap?.state === BC.READY && !snap.fromCache) recordRun("analysis", item.path, snap.duration, (Date.now() - c.start) / 1000);
  }, [snap?.state, activeId]);
  const stemsFresh = useRef<string | null>(null);   // the track whose stems are being made now (not just loaded from disk)
  const lastStemsState = useRef(0);
  useEffect(() => {
    if (lastStemsState.current === stemsState) return;
    const was = lastStemsState.current;
    lastStemsState.current = stemsState;
    if (songReady) refreshStemsInfo();
    // the separation has just finished (it was running): a green message, unless it was a quick load of parts that were already made
    if (was === 1 && stemsState === 2 && Date.now() - stemsStartedAt >= 1500) {
      const item = playlistRef.current.find((p) => p.id === activeId);
      if (item && stemsFresh.current === item.id) recordRun(stemEngineRef.current === 1 ? "spleeter" : "stems", item.path, item.trackInfo.duration, (Date.now() - stemsStartedAt) / 1000);
      stemsFresh.current = null;
      notify(msg("separated"), "success", item?.id, item ? displayName(item) : undefined);
    }
  }, [stemsState, songReady, refreshStemsInfo, stemsStartedAt, activeId, notify]);

  // parts are ready: send their levels and the on/off choice to the core
  const stemsReadyFor = useRef<string | null>(null);
  useEffect(() => {
    if (stemsState !== 2 || !activeId) {
      if (stemsState !== 2) stemsReadyFor.current = null;
      return;
    }
    const names = stemsInfo?.names ?? [];
    names.forEach((_, i) => core.setStemGain(i, effectiveGain(stemMix, i)).catch(() => {}));
    if (stemsReadyFor.current !== activeId) {
      stemsReadyFor.current = activeId;
      const item = playlistRef.current.find((p) => p.id === activeId);
      core.stemsEnable(true).catch(() => {});
      if (item && item.stemsOn !== true) persistMix(stemMix, true);
    }
  }, [stemsState, activeId, stemMix, stemsInfo]);

  // waveform overview of every part (fetched when the parts are ready) and the levels that are really heard
  const [stemPeaks, setStemPeaks] = useState<number[][]>([]);
  useEffect(() => {
    if (stemsState !== 2 || !songReady) { setStemPeaks([]); return; }
    let live = true;
    core.stemPeaks().then((p) => { if (live) setStemPeaks(p); }).catch(() => { if (live) setStemPeaks([]); });
    return () => { live = false; };
  }, [stemsState, songReady, activeId]);
  const stemsEnabledNow = snap?.stems?.enabled ?? false;
  const stemEffectiveGains = useMemo(
    () => (stemsState === 2 && stemsEnabledNow ? (stemsInfo?.names ?? []).map((_, i) => effectiveGain(stemMix, i)) : []),
    [stemsState, stemsEnabledNow, stemsInfo, stemMix],
  );

  const startStems = useCallback(() => {
    setStemsStartedAt(Date.now());
    persistMix(stemMix, true);
    stemsFresh.current = stemsInfo?.cached ? null : activeId;
    core.stemsStart().then((ok) => { if (!ok) refreshStemsInfo(); }).catch((e) => notify(errorText(e, "separateFailed"), "error"));
  }, [refreshStemsInfo, persistMix, stemMix, notify, stemsInfo?.cached, activeId]);
  /** Another engine: its parts are connected at once when they are already made, so the two can be compared by switching. */
  const chooseStemEngine = useCallback(async (engine: number) => {
    if (engine === stemEngineRef.current) return;
    stemEngineRef.current = engine;
    setStemEngine(engine);
    try { localStorage.setItem("rt_stem_engine", String(engine)); } catch { /* kept until the app is closed */ }
    // the fifth part is the guitar in one engine and the keys in the other: the keys keep their level
    setStemMixState((m) => {
      const move = <T,>(a: T[], none: T) => { const b = [...a]; if (engine === 1) b[4] = a[5]; else { b[5] = a[4]; b[4] = none; } return b; };
      return { gain: move(m.gain, 1), mute: move(m.mute, false), solo: move(m.solo, false) };
    });
    try {
      await core.stemsSetEngine(engine);
      stemsReadyFor.current = null;
      const info = await core.stemsInfo();
      setStemsInfo(info);
      if (info.cached) { setStemsStartedAt(Date.now()); stemsFresh.current = null; await core.stemsStart(); }
    } catch (e) { notify(errorText(e, "separateFailed"), "error"); }
  }, [notify]);
  // the engine that was chosen has no plugin: take one that is installed
  useEffect(() => {
    if (plugins.length && !plugins.some((p) => p.engine === stemEngine)) void chooseStemEngine(plugins[0].engine);
    else if (songReady) refreshStemsInfo();
  }, [plugins, songReady]); // eslint-disable-line react-hooks/exhaustive-deps

  const changePlugins = useCallback(async (job: () => Promise<void>) => {
    setPluginBusy(true);
    try { await job(); } catch (e) { notify(errorText(e, "pluginFailed"), "error"); }
    stemsReadyFor.current = null;
    await refreshPlugins();
    refreshStemsInfo();
    setPluginBusy(false);
  }, [notify, refreshPlugins, refreshStemsInfo]);
  const installPlugin = useCallback(async () => {
    const [path] = await pickAudioFiles(["bpplugin"], "BeatPractice", "BeatPractice plugin");
    if (path) await changePlugins(() => core.pluginInstall(path));
  }, [changePlugins]);
  const removePlugin = useCallback((id: string) => changePlugins(() => core.pluginRemove(id)), [changePlugins]);

  const cancelStems = useCallback(() => {
    core.stemsCancel().catch(() => {});
  }, []);
  const setStemsOn = useCallback(
    (on: boolean) => {
      core.stemsEnable(on).catch(() => {});
      persistMix(stemMix, on);
    },
    [persistMix, stemMix],
  );
  const updateMix = useCallback(
    (fn: (m: StemMix) => StemMix, on?: boolean) => {
      const next = fn({ gain: [...stemMix.gain], mute: [...stemMix.mute], solo: [...stemMix.solo] });
      setStemMixState(next);
      persistMix(next, on);
      if (on !== undefined) core.stemsEnable(on).catch(() => {});
    },
    [stemMix, persistMix],
  );
  const setStemGainUi = useCallback((i: number, g: number) => updateMix((m) => { m.gain[i] = g; return m; }), [updateMix]);
  const toggleStemMute = useCallback((i: number) => updateMix((m) => { m.mute[i] = !m.mute[i]; return m; }), [updateMix]);
  const toggleStemSolo = useCallback((i: number) => updateMix((m) => { m.solo[i] = !m.solo[i]; return m; }), [updateMix]);
  /** quick mixes; they also switch the parts on */
  const stemPreset = useCallback(
    (kind: "reset" | { only: string }) => {
      const names = stemsInfo?.names ?? [];
      updateMix((m) => {
        m.gain.fill(1); m.mute.fill(false); m.solo.fill(false);
        if (kind !== "reset") {
          const k = names.indexOf(kind.only);
          if (k >= 0) { m.mute.fill(true); m.mute[k] = false; }      // only this part is heard
        }
        return m;
      }, true);
    },
    [stemsInfo, updateMix],
  );

  // ---- meter mode, track details, next / previous ------------------------------------------------------
  const setMeterMode = useCallback(
    async (mode: number) => {
      if (!ready || !activeId) return;
      // the loops belong to the meter mode they were made in: they are put aside now and come back when this mode is chosen again
      const cur = playlistRef.current.find((p) => p.id === activeId);
      const key = String(cur?.meterMode ?? 0);
      const saved = { ...(cur?.modeLoops ?? {}), [key]: { loops: cur?.loops ?? [], activeLoop: cur?.activeLoop ?? null } };
      const back = saved[String(mode)];
      const backLoops = key === String(mode) ? [] : (back?.loops ?? []);
      const backActive = key === String(mode) ? null : (back?.activeLoop ?? null);
      patchItem(activeId, (it) => ({ ...it, meterMode: mode, modeLoops: saved, loops: backLoops, activeLoop: backActive }));
      setLoops(backLoops);
      setActiveLoop(null);
      await core.clearLoop().catch(() => {});
      const ok = await core.setMeterMode(mode).catch(() => false);
      if (!ok) { notify(msg("meterFailed"), "error"); return; }
      const fresh = await readySnapshot(() => false);   // the tempo is halved / doubled together with the mode
      const data = await core.songData();
      setSong(data);
      if (backActive !== null && backLoops[backActive]) {   // a loop that was playing in this mode plays again
        const okLoop = await core.setLoop(backLoops[backActive].start, backLoops[backActive].end).catch(() => false);
        if (okLoop) setActiveLoop(backActive);
      }
      if (fresh) {
        const sum = summarizeTrack(data.times, data.posInBar, data.barLength, fresh.duration, fresh.songBpm);
        patchItem(activeId, (it) => ({ ...it, trackInfo: { ...it.trackInfo, ...sum, currentBpm: Math.round(fresh.songBpm * it.speed) } }));
      }
    },
    [ready, activeId, patchItem],
  );

  /** Tempo found twice too fast (210 instead of 105): divide it by two for the whole track. Bars change, so the loops are cleared like with a meter mode. */
  const setHalveTempo = useCallback(
    async (on: boolean) => {
      if (!ready || !activeId) return;
      const preset = (activeItem?.meterMode ?? 0) % 10;
      core.setSpeed(1).catch(() => {});
      patchItem(activeId, (it) => ({ ...it, speed: 1 }));
      await setMeterMode(preset + (on ? 10 : 0));
    },
    [ready, activeId, activeItem, patchItem, setMeterMode],
  );

  const updateTrackMeta = useCallback(
    (id: string, meta: { artist: string; title: string; cover: string }, opts?: { coverRemoved?: boolean }) => {
      // what the person saved is theirs now: the automatic marks go, and the search does not overwrite it
      patchItem(id, (it) => ({
        ...it, artist: meta.artist.trim() || undefined, title: meta.title.trim() || undefined, cover: meta.cover || undefined,
        autoFilled: undefined, suggestion: undefined, lookupTried: true,
        coverDeclined: meta.cover ? false : opts?.coverRemoved ? true : it.coverDeclined,
      }));
    },
    [patchItem],
  );
  // cancels what the automatic recognition filled in, and keeps it from doing it again for this track
  const undoAutoRecognition = useCallback((id: string) => {
    patchItem(id, (it) => ({
      ...it,
      artist: it.autoFilled?.text ? undefined : it.artist,
      title: it.autoFilled?.text ? undefined : it.title,
      cover: it.autoFilled?.cover ? undefined : it.cover,
      autoFilled: undefined, suggestion: undefined, lookupDeclined: true, lookupTried: true,
    }));
  }, [patchItem]);

  // "next" and "back" go along the list that is shown: the chosen tag in its own order, or the whole playlist (also when the playing track is not in the tag)
  const queueOf = (id: string | null) => (viewListRef.current.some((p) => p.id === id) ? viewListRef.current : playlistRef.current);
  const queue = viewList.some((p) => p.id === activeId) ? viewList : playlist;
  const activeIndex = queue.findIndex((p) => p.id === activeId);
  const hasNext = activeIndex >= 0 && activeIndex + 1 < queue.length;
  const hasPrev = activeIndex > 0;
  const playNext = useCallback(() => {
    const list = queueOf(activeId);
    const i = list.findIndex((p) => p.id === activeId);
    if (i < 0 || i + 1 >= list.length) return;
    if (snap?.playing) autoPlayId.current = list[i + 1].id;
    selectTrack(list[i + 1], true);
  }, [activeId, snap?.playing, selectTrack]);
  /** like a normal player: after the first seconds "back" goes to the start of the song, otherwise to the previous track */
  const skipBack = useCallback(() => {
    const list = queueOf(activeId);
    const i = list.findIndex((p) => p.id === activeId);
    const pos = snap?.position ?? 0;
    if (pos > 2 * Math.max(0.25, snap?.speed ?? 1) || i <= 0) { void restart(); return; }
    if (snap?.playing) autoPlayId.current = list[i - 1].id;
    selectTrack(list[i - 1], true);
  }, [activeId, snap?.position, snap?.playing, snap?.speed, restart, selectTrack]);
  const cyclePlayMode = useCallback(() => {
    setPlayMode(playModeRef.current === "stop" ? "repeat" : playModeRef.current === "repeat" ? "next" : "stop");
  }, [setPlayMode]);

  // ---- what to do when the song reaches its end -----------------------------------------------
  useEffect(() => {
    const playing = !!snap?.playing;
    const was = wasPlaying.current;
    wasPlaying.current = playing;
    if (!snap || !was || playing || !ready) return;
    if (snap.duration <= 0 || snap.position < snap.duration - 0.2) return; // paused by the user, not the end
    const mode = playModeRef.current;
    (async () => {
      if (mode === "repeat") {
        await core.seek(0);
        await core.play(); // play() from a stop: the count-in (if on) is played again
        return;
      }
      if (mode === "next") {
        const list = queueOf(activeId);
        const i = list.findIndex((p) => p.id === activeId);
        const nxt = i >= 0 && i + 1 < list.length ? list[i + 1] : null;
        if (nxt) {
          autoPlayId.current = nxt.id;
          selectTrack(nxt, true);
          return;
        }
      }
      await core.seek(0);
    })();
  }, [snap, ready, activeId, selectTrack]);

  // ---- visual metronome: real beats while playing, count-in clicks while counting in ------------------
  const ci = snap?.countIn ?? null;
  const beatsPerBarNow = snap?.beat ? snap.beat.barLength : 4;
  let visBeat = snap?.beat ? snap.beat.posInBar - 1 : 0;
  let visAccent = snap?.beat ? snap.beat.posInBar === 1 : false;
  if (ci) {
    visBeat = ci.beat > 0 ? (ci.beat - 1) % beatsPerBarNow : -1;
    visAccent = ci.beat > 0 && (ci.beat - 1) % beatsPerBarNow === 0;
  }

  return {
    init,
    chooseCoreDir,
    packNotice,
    stemPeaks,
    stemEffectiveGains,
    dismissPackNotice: () => setPackNotice(null),
    snap,
    song,
    ready,
    loading,
    loadWave,
    track,
    playlist,
    activeId,
    sections,
    meterLabels,
    variableMeter,
    meterMode: (activeItem?.meterMode ?? 0) % 10,         // recognition preset 0 auto, 1 sensitive, 2 strict
    halveTempo: (activeItem?.meterMode ?? 0) >= 10,        // the tempo is divided by two for this track
    setMeterMode: (preset: number) => setMeterMode(preset + ((activeItem?.meterMode ?? 0) >= 10 ? 10 : 0)),   // keeps the "halve" choice
    setHalveTempo,
    updateTrackMeta,
    undoAutoRecognition,
    hasNext,
    hasPrev,
    playNext,
    skipBack,
    cyclePlayMode,
    barTimes,
    isPlaying: !!snap?.playing,
    currentTime: snap?.position ?? 0,
    speed: snap?.speed ?? 1,
    currentBeat: visBeat,
    currentBeatsPerBar: beatsPerBarNow,
    isAccentBeat: visAccent,
    countingIn: !!snap?.countingIn,
    countIn: ci,
    caps,
    stemsInfo,
    plugins,
    pluginBusy,
    installPlugin,
    removePlugin,
    // the parts are part of the interface: with a plugin, on Android, or when the open file (a pack) brought its own
    stemsShown: !isDesktop || plugins.length > 0 || stemsState === 2,
    stemEngine,
    chooseStemEngine,
    stemsState,
    stemsProgress: snap?.stems?.progress ?? 0,
    stemsEnabled: !!snap?.stems?.enabled,
    stemsStartedAt,
    stemMix,
    refreshStems: refreshStemsInfo,
    startStems,
    cancelStems,
    setStemsOn,
    setStemGainUi,
    toggleStemMute,
    toggleStemSolo,
    stemPreset,
    clickSound,
    setClickSound,
    clickSub,
    setClickSubdivision,
    playMode,
    setPlayMode,
    metronomeConfig,
    setMetronomeConfig: setMetronomeConfigState,
    trackVolume,
    setTrackVolume,
    isTrackMuted,
    setIsTrackMuted,
    loop,
    loops,
    activeLoop,
    selectedLoop,
    setSelectedLoop,
    addLoop,
    loopChoice,
    resolveLoopChoice,
    removeLoop,
    updateLoop,
    activateLoop,
    dragLoop,
    togglePlay,
    seek,
    restart,
    changeBpm,
    resetBpm,
    jumpBar,
    selectTrack,
    bgProgress,
    cancelAnalysis,
    analyseTracks,
    waveBands,
    // the open track is shown in the playlist like the ones in the background
    analysingId: snap?.state === BC.ANALYZING ? activeId : null,
    analysingProgress: snap?.progress ?? 0,
    notices,
    dismissNotice,
    removeTracks,
    reorderTracks,
    viewList,
    tagView: activeTagView,
    setTagView,
    reorderInTag,
    listForTag,
    reloadTrack,
    dupAsk,
    answerDup,
    tags,
    createTag,
    renameTag,
    deleteTag,
    setTagOnItems,
    addTagToItems,
    openFilesDialog,
  };
}
