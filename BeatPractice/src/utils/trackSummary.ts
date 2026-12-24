import { bpmSpan } from "./bpm";
import { computeSections } from "./sections";

/** What the playlist shows about an analysed song; the same rules as for the opened one (header, section list). */
export function summarizeTrack(times: number[], posInBar: number[], barLength: number[], duration: number, bpm: number) {
  const sections = computeSections(times, posInBar, barLength, duration);
  const counts = new Map<number, number>();
  for (const s of sections) for (const m of s.meters) counts.set(m, (counts.get(m) ?? 0) + s.bars);
  if (!counts.size) posInBar.forEach((p, i) => { if (p === 1) counts.set(barLength[i], (counts.get(barLength[i]) ?? 0) + 1); });
  const meters = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([len]) => `${len}/4`);
  const span = bpmSpan(sections.map((x) => x.bpm));
  return {
    duration,
    originalBpm: Math.round(bpm),
    originalBpmExact: Math.round(bpm * 10) / 10,
    bpmMin: span?.min,
    bpmMax: span?.max,
    timeSignature: meters[0] ?? "4/4",
    meters,
  };
}
