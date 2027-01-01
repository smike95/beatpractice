import { useEffect, useRef } from "react";

/**
 * Media keys of the keyboard (play/pause, next, previous, stop) and the "now playing" panel of the system.
 *
 * The sound of the program does not come from the web view (it is made by the native core), so the system does not know that something
 * plays and does not send the media keys to the window. Two things are done here:
 *  1. the keys are caught when they reach the page as ordinary key presses (the window has the focus);
 *  2. a silent sound is played in a loop while a track is open, so that the web view counts as a media player: then Windows and macOS
 *     send the media keys to it (Media Session API) even when the window is in the background, and show the title in the system panel.
 * The same key can arrive both ways; a repeat within 300 ms is ignored.
 */
export interface MediaKeysOptions {
  enabled: boolean;          // a track is open
  playing: boolean;
  title: string;
  artist: string;
  onToggle: () => void;
  onNext: () => void;
  onPrev: () => void;
  onPause: () => void;       // pauses if it plays (does nothing when it is paused already)
  // macOS shows the silent sound itself (Touch Bar, Now Playing): there it is as long as the track and follows it
  mirror: boolean;
  duration: number;          // seconds of the track
  position: number;
  speed: number;
  onSeek: (t: number) => void;
}

function silentWavUrl(seconds: number): string {
  const rate = 8000, n = Math.round(rate * Math.min(3600, Math.max(1, seconds)));   // silence, 8 bit mono
  const b = new Uint8Array(44 + n);
  const dv = new DataView(b.buffer);
  const tag = (o: number, s: string) => { for (let i = 0; i < s.length; i++) b[o + i] = s.charCodeAt(i); };
  tag(0, "RIFF"); dv.setUint32(4, 36 + n, true); tag(8, "WAVE"); tag(12, "fmt "); dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true); dv.setUint16(22, 1, true); dv.setUint32(24, rate, true); dv.setUint32(28, rate, true);
  dv.setUint16(32, 1, true); dv.setUint16(34, 8, true); tag(36, "data"); dv.setUint32(40, n, true);
  b.fill(128, 44);                                   // 128 = the zero level of 8 bit sound
  return URL.createObjectURL(new Blob([b], { type: "audio/wav" }));
}

export function useMediaKeys(o: MediaKeysOptions): void {
  const ref = useRef(o);
  ref.current = o;
  const last = useRef<{ what: string; t: number }>({ what: "", t: 0 });
  const fire = (what: string, fn: () => void) => {
    const now = performance.now();
    if (last.current.what === what && now - last.current.t < 300) return;
    last.current = { what, t: now };
    fn();
  };

  // 1) the keys as key presses
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const c = ref.current;
      if (!c.enabled || e.repeat) return;
      switch (e.key) {
        case "MediaPlayPause": e.preventDefault(); fire("toggle", c.onToggle); break;
        case "MediaTrackNext": e.preventDefault(); fire("next", c.onNext); break;
        case "MediaTrackPrevious": e.preventDefault(); fire("prev", c.onPrev); break;
        case "MediaStop": e.preventDefault(); fire("pause", c.onPause); break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // the length in real time; a changed speed makes a new sound
  const length = o.mirror && o.duration > 0 ? Math.round((o.duration / o.speed) * 10) / 10 : 1;
  const shadow = useRef<HTMLAudioElement | null>(null);

  // 2) the system: a silent sound + the Media Session
  useEffect(() => {
    if (!o.enabled || typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
    const url = silentWavUrl(length);
    const audio = new Audio(url);
    audio.loop = !ref.current.mirror;
    audio.volume = 0.01;
    shadow.current = audio;
    let started = false;                             // the system knows a sound only after it has played once
    const tryPlay = () => {
      const c = ref.current;
      if (c.mirror && started && !c.playing) return;
      void audio.play().then(() => {
        started = true;
        if (ref.current.mirror && !ref.current.playing) audio.pause();
      }).catch(() => { /* needs a click first: tried again on the next one */ });
    };
    tryPlay();
    window.addEventListener("pointerdown", tryPlay);
    window.addEventListener("keydown", tryPlay);
    const ms = navigator.mediaSession;
    const set = (a: MediaSessionAction, f: (() => void) | null) => { try { ms.setActionHandler(a, f); } catch { /* not supported */ } };
    set("play", () => fire("toggle-play", () => { if (!ref.current.playing) ref.current.onToggle(); }));
    set("pause", () => fire("pause", () => ref.current.onPause()));
    set("stop", () => fire("pause", () => ref.current.onPause()));
    set("nexttrack", () => fire("next", () => ref.current.onNext()));
    set("previoustrack", () => fire("prev", () => ref.current.onPrev()));
    if (ref.current.mirror) {
      try { ms.setActionHandler("seekto", (d) => { if (d.seekTime != null) ref.current.onSeek(d.seekTime * ref.current.speed); }); } catch { /* not supported */ }
    }
    return () => {
      window.removeEventListener("pointerdown", tryPlay);
      window.removeEventListener("keydown", tryPlay);
      audio.pause(); audio.src = ""; URL.revokeObjectURL(url);
      shadow.current = null;
      (["play", "pause", "stop", "nexttrack", "previoustrack", "seekto"] as MediaSessionAction[]).forEach((a) => set(a, null));
      ms.metadata = null;
    };
  }, [o.enabled, length]);

  // macOS: the shadow plays, stands and jumps with the track
  useEffect(() => {
    const a = shadow.current;
    if (!a || !o.mirror || !o.enabled) return;
    const at = Math.min(Math.max(0, o.position / o.speed), Math.max(0, length - 0.05));
    if (Math.abs(a.currentTime - at) > (o.playing ? 1 : 0.2)) a.currentTime = at;
    if (o.playing && a.paused) void a.play().catch(() => {});
    else if (!o.playing && !a.paused) a.pause();
  }, [o.mirror, o.enabled, o.playing, o.position, o.speed, length]);

  useEffect(() => {
    if (!o.enabled || typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({ title: o.title, artist: o.artist, album: "BeatPractice" });
      navigator.mediaSession.playbackState = o.playing ? "playing" : "paused";
    } catch { /* ignore */ }
  }, [o.enabled, o.playing, o.title, o.artist]);
}
