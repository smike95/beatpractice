import { useEffect, useRef, useState } from "react";

/**
 * The analysis reports its progress in big steps (a whole part of the song at a time). The bar goes on between them at the pace of the
 * last step: it never goes back, runs ahead by less than one step and stops short of 100 % until the real end.
 */
export interface Smooth { real: number; shown: number; since: number; rate: number; step: number; at: number }

export function smoothStep(s: Smooth | undefined, real: number, now: number): Smooth {
  // a new job (or the first sight of one)
  if (!s || real < s.real - 0.01) return { real, shown: real, since: now, rate: 0.02, step: 0.12, at: now };
  let { rate, step, since } = s;
  if (real > s.real) {
    step = real - s.real;
    rate = step / Math.max(0.3, (now - since) / 1000);
    since = now;
  }
  const dt = Math.min(0.5, Math.max(0, (now - s.at) / 1000));
  const ahead = Math.min(0.99, real + step * 0.9);
  // behind the real value it catches up quickly (but not in one jump), ahead of it it goes at the usual pace
  const next = s.shown < real
    ? Math.min(real, s.shown + Math.max(rate, (real - s.shown) * 2) * dt)
    : Math.max(s.shown, Math.min(ahead, s.shown + rate * dt * 0.85));
  return { real, shown: real >= 1 ? 1 : next, since, rate, step, at: now };
}

/** The same values, made smooth. Negative values (waiting in the queue) pass as they are. */
export function useSmoothProgress(raw: Record<string, number>): Record<string, number> {
  const state = useRef<Record<string, Smooth>>({});
  const latest = useRef(raw);
  latest.current = raw;
  const [, tick] = useState(0);
  const running = Object.values(raw).some((v) => v >= 0);
  useEffect(() => {
    if (!running) { state.current = {}; return; }
    const step = () => {
      const now = performance.now(), next: Record<string, Smooth> = {};
      for (const [id, v] of Object.entries(latest.current)) if (v >= 0) next[id] = smoothStep(state.current[id], v, now);
      state.current = next;
      tick((n) => n + 1);
    };
    step();
    const t = setInterval(step, 100);
    return () => clearInterval(t);
  }, [running]);
  return Object.fromEntries(Object.entries(raw).map(([id, v]) => [id, v >= 0 ? state.current[id]?.shown ?? v : v]));
}
