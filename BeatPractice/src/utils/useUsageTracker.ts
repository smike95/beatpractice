import { useEffect, useRef } from "react";
import { addOther, addTrack, dayKey, saveUsage, usage } from "./usageStats";

export interface UsageNow {
  path: string | null; name: string;
  playing: boolean; countingIn: boolean; withClick: boolean;
  position: number; loop: { active: boolean; start: number; end: number };
  freeClick: boolean; working: boolean;
}

/** Watches what is going on and adds it to the statistics. */
export function useUsageTracker(now: UsageNow) {
  const state = useRef(now);
  state.current = now;

  // time: once a second (a long gap means the computer slept, it is not counted)
  useEffect(() => {
    let last = Date.now(), ticks = 0;
    const t = window.setInterval(() => {
      const s = state.current, at = Date.now(), dt = (at - last) / 1000;
      last = at;
      if (dt > 90) return;
      const u = usage(), listening = s.playing && !s.countingIn && !!s.path;
      if (listening) addTrack(s.path!, s.name, s.withClick ? "listenClick" : "listenPlain", dt);
      if (s.freeClick) addOther("freeClick", dt);
      if (listening || s.freeClick) u.days[dayKey()] = (u.days[dayKey()] ?? 0) + dt;
      else if (!s.playing && !s.countingIn && !s.working) addOther("idle", dt);
      if (++ticks % 5 === 0) saveUsage();
    }, 1000);
    window.addEventListener("beforeunload", saveUsage);
    return () => { window.clearInterval(t); window.removeEventListener("beforeunload", saveUsage); saveUsage(); };
  }, []);

  // a start: sound (or its count-in) after at least half a second of silence
  const active = now.playing || now.countingIn;
  const stopped = useRef(0);
  useEffect(() => {
    const s = state.current;
    if (!active) { stopped.current = Date.now(); return; }
    if (s.path && Date.now() - stopped.current > 500) addTrack(s.path, s.name, s.countingIn ? "startsCount" : "startsPlain", 1);
  }, [active]);

  // a round of a loop: the position jumps from the end of the loop back
  const before = useRef(now.position);
  useEffect(() => {
    const s = state.current, prev = before.current;
    before.current = now.position;
    const length = s.loop.end - s.loop.start;
    if (s.path && s.playing && s.loop.active && length > 0 && prev - now.position > length * 0.5 && prev > s.loop.end - 1.5) addTrack(s.path, s.name, "loops", 1);
  }, [now.position]);
}
