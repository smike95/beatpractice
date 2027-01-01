// Typed wrappers around the Tauri commands that talk to the C++ core.
import { call } from "./platform";

const invoke = <T,>(command: string, args: Record<string, unknown> = {}) => call<T>(command, args);

export const BC = { IDLE: 0, DECODING: 1, ANALYZING: 2, READY: 3, ERROR: 4, LISTENING: 5 } as const;

export interface InitInfo {
  loaded: boolean;
  dir: string | null;
  error: string | null;
}

export interface BeatNow {
  index: number;
  posInBar: number;
  barLength: number;
}

export interface CountInNow {
  beat: number; // 1-based number of the latest count-in click (0 = none yet)
  total: number;
}

export interface StemsNow {
  state: number; // 0 none, 1 running, 2 ready, 3 error
  progress: number;
  enabled: boolean;
}

export interface StemsInfo {
  supported: boolean; // the core library has stem separation
  available: boolean; // ... and the model file is installed and a song is ready
  cached: boolean; // the parts of this song are already on disk
  engines?: boolean; // the core can separate with either of two engines
  cachedDemucs?: boolean;
  cachedSpleeter?: boolean;
  error: string;
  names: string[]; // e.g. drums, bass, other, vocals (when ready)
}

/** Background analysis of another song: state 0 unknown, 1 queued, 2 running, 3 done, 4 failed. */
export interface BgStatus { state: number; progress: number; error: string }

export interface AnalysisInfo { found: boolean; duration?: number; bpm?: number; times?: number[]; posInBar?: number[]; barLength?: number[] }

export interface Caps {
  clickSounds: number; // 0 = the loaded core is too old to offer metronome sounds
  countInBeats: boolean;
  stems: boolean; // the core can separate stems at all
  meterModes: boolean; // the core can re-read the bar structure in different modes
  packs?: boolean; // the core can open and save .beatpack files
}

export interface Snapshot {
  state: number;
  progress: number;
  error: string;
  fromCache: boolean;
  duration: number;
  songBpm: number;
  playing: boolean;
  position: number;
  speed: number;
  countingIn: boolean;
  loopEnabled: boolean;
  clickBeat?: number; // position in the bar of the last click of the metronome with no song; -1 = it is off
  loopWraps?: number; // how many times the A-B loop has wrapped (counts passes)
  beat: BeatNow | null;
  countIn: CountInNow | null;
  stems: StemsNow;
}

export interface ExportStatus {
  supported: boolean;
  state: number; // 0 none, 1 running, 2 done, 3 error
  progress: number;
  error: string;
}

export interface ExportOptions {
  path: string;
  metronome: boolean;
  countInBars: number; // 0 = no count-in (only used together with the metronome)
  rangeA: number; // seconds; rangeB <= rangeA = the whole song
  rangeB: number;
  separate: boolean; // one file per part (+ click file)
  stems: number[]; // indices of the parts to include; empty = the song as it is
  gains: number[]; // their levels, same order
  speedRatio: number; // tempo of the export as target_bpm / song_bpm; <= 0 = the current tempo
  accent: number; // accent on the first beat: -1 as in the player, 0 off, 1 on
  quiet: number; // quiet bars: -1 as in the player, 0 off, 1 on
  clickIntoStem: number; // separate files: index of the part that also gets the clicks, -1 = own click file
  format?: number;       // file format: 0 WAV, 1 FLAC, 2 Ogg Vorbis (default 0)
  quality?: number;      // Ogg Vorbis only, 0..10 (default 6)
}

export interface PackInfo {
  isPack: boolean;
  title?: string;
  artist?: string;
  owner?: string;
  createdBy?: string;
  model?: string;
  hasMix?: boolean;
  tracks?: string[];
  loops?: { name: string; start: number; end: number }[];
}

export interface PackOptions {
  path: string;
  title: string;
  artist: string;
  owner: string;
  createdBy: string;
  groups: string; // "0,2;1;3,4": parts of a group joined by ",", groups by ";" ("" = no parts, only the song)
  groupNames: string; // names of the groups joined by ";" (empty = the part names joined with "+")
  loops: string; // lines "start|end|name\n"
  includeMix: boolean;
}

export interface SongData {
  times: number[];
  posInBar: number[];
  barLength: number[];
  peaks: number[];
}

/** A stem separation engine that is installed as a plugin (desktop). */
export interface Plugin { id: string; engine: number; name: string; version: string; size: number }

export const core = {
  pluginsList: () => invoke<Plugin[]>("plugins_list"),
  pluginInstall: (path: string) => invoke<void>("plugin_install", { path }),
  pluginRemove: (id: string) => invoke<void>("plugin_remove", { id }),
  init: () => invoke<InitInfo>("core_init"),
  load: (dir: string) => invoke<void>("core_load", { dir }),
  openFile: (path: string, listen = false) => invoke<boolean>("core_open_file", { path, listen }),
  /** 1 = nothing to do (already analysed), 0 = queued / running, -1 = not supported by this core */
  /** leaves the track that is being decoded / analysed, so that another one can be opened at once */
  abortOpen: () => invoke<void>("core_abort_open"),
  bgStart: (path: string) => invoke<number>("core_bg_start", { path }),
  bgStatus: (path: string) => invoke<BgStatus>("core_bg_status", { path }),
  unload: () => invoke<void>("core_unload"),
  snapshot: () => invoke<Snapshot>("core_snapshot"),
  caps: () => invoke<Caps>("core_caps"),
  stemsInfo: () => invoke<StemsInfo>("core_stems_info"),
  exportStart: (path: string, metronome: boolean) => invoke<boolean>("core_export_start", { path, metronome }),
  exportStartEx: (o: ExportOptions) => invoke<boolean>("core_export_start_ex", { options: o }),
  clickSet: (on: boolean, bpm: number, beats: number, accent: boolean, volume: number, sound: number) =>
    invoke<void>("core_click_set", { on, bpm, beats, accent, volume, sound }),
  stemPeaks: () => invoke<number[][]>("core_stem_peaks"),
  packInfo: async (): Promise<PackInfo> => {
    try { return JSON.parse(await invoke<string>("core_pack_info")) as PackInfo; } catch { return { isPack: false }; }
  },
  packSave: (o: PackOptions) => invoke<boolean>("core_pack_save", { options: o }),
  libraryTempDir: () => invoke<string>("library_temp_dir"),
  libraryWrite: (files: string[], manifest: string, out: string, tempDir: string | null) => invoke<void>("library_write", { files, manifest, out, tempDir }),
  libraryRead: (path: string) => invoke<{ manifest: string; files: string[] }>("library_read", { path }),
  exportStatus: () => invoke<ExportStatus>("core_export_status"),
  exportCancel: () => invoke<void>("core_export_cancel"),
  stemsSetEngine: (engine: number) => invoke<void>("core_stems_set_engine", { engine }),
  stemsStart: () => invoke<boolean>("core_stems_start"),
  stemsCancel: () => invoke<void>("core_stems_cancel"),
  stemsEnable: (on: boolean) => invoke<void>("core_stems_enable", { on }),
  setStemGain: (index: number, gain: number) => invoke<void>("core_set_stem_gain", { index, gain }),
  setMeterMode: (mode: number) => invoke<boolean>("core_set_meter_mode", { mode }),
  setClickSound: (id: number) => invoke<void>("core_set_click_sound", { id }),
  setClickSubdivision: (mode: number) => invoke<void>("core_set_click_subdivision", { mode }),
  fileDuration: async (path: string): Promise<number> => {
    try { return Number(await invoke<number>("core_file_duration", { path })) || 0; } catch { return 0; }
  },
  forgetSong: (path: string) => invoke<void>("core_forget_song", { path }),
  bgCancel: (path: string) => invoke<void>("core_bg_cancel", { path }),
  analysisInfo: async (path: string, mode: number): Promise<AnalysisInfo> => {
    try { return JSON.parse(await invoke<string>("core_analysis_info", { path, mode })) as AnalysisInfo; } catch { return { found: false }; }
  },
  songData: () => invoke<SongData>("core_song_data"),
  /** the waveform only: usable as soon as the sound is decoded, while the analysis still runs */
  peaks: () => invoke<number[]>("core_peaks"),
  waveBands: () => invoke<number[]>("core_wave_bands"),
  play: () => invoke<void>("core_play"),
  pause: () => invoke<void>("core_pause"),
  seek: (seconds: number) => invoke<void>("core_seek", { seconds }),
  setSpeed: (ratio: number) => invoke<void>("core_set_speed", { ratio }),
  setQuietBars: (enabled: boolean, clickBars: number, quietBars: number) =>
    invoke<void>("core_set_quiet_bars", { enabled, clickBars, quietBars }),
  setMetronome: (enabled: boolean, volume: number, accent: boolean) =>
    invoke<void>("core_set_metronome", { enabled, volume, accent }),
  setSongVolume: (volume: number) => invoke<void>("core_set_song_volume", { volume }),
  setCountIn: (bars: number, everyLoop: boolean) =>
    invoke<void>("core_set_count_in", { bars, everyLoop }),
  setLoop: (a: number, b: number) => invoke<boolean>("core_set_loop", { a, b }),
  clearLoop: () => invoke<void>("core_clear_loop"),
  snapToBar: (seconds: number) => invoke<number>("core_snap_to_bar", { seconds }),
  snapToBeat: (seconds: number) => invoke<number>("core_snap_to_beat", { seconds }),
};
