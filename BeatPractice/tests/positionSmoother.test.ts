import { PositionSmoother } from "../src/utils/positionSmoother";
let fails = 0; const t = (n: string, ok: boolean, v = "") => { console.log((ok ? "PASS " : "FAIL ") + n + " " + v); if (!ok) fails++; };
// the truth: position = 10 + 0.8 * seconds (speed 0.8). Reports every 33 ms +- up to 25 ms of delay; frames every 16.7 ms
let seed = 1; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const s = new PositionSmoother(); let nextReport = 0; let maxErr = 0, maxStep = 0, lastP = -1, rawMaxErr = 0; let lastRaw = 10;
for (let ms = 0; ms < 6000; ms += 16.7) {
  if (ms >= nextReport) { const delay = rnd() * 25; const truth = 10 + 0.8 * ((ms - delay) / 1000); s.update(truth, true, 0.8, ms); lastRaw = truth; nextReport = ms + 33 + rnd() * 20; }
  const p = s.at(ms); const truthNow = 10 + 0.8 * (ms / 1000);
  if (ms > 500) { maxErr = Math.max(maxErr, Math.abs(p - truthNow)); rawMaxErr = Math.max(rawMaxErr, Math.abs(lastRaw - truthNow)); if (lastP >= 0) maxStep = Math.max(maxStep, Math.abs(p - lastP - 0.8 * 0.0167)); }
  lastP = p;
}
t("smoothed position stays within 35 ms of the truth", maxErr < 0.035, `(max ${ (maxErr*1000).toFixed(1) } ms; as reported ${(rawMaxErr*1000).toFixed(1)} ms)`);
t("it moves evenly: no frame deviates from the even pace by more than 6 ms", maxStep < 0.006, `(max ${(maxStep*1000).toFixed(1)} ms)`);
// a seek is taken at once
const a = new PositionSmoother(); a.update(5, true, 1, 0); a.update(5.033, true, 1, 33); a.update(5.066, true, 1, 66);
a.update(40, true, 1, 100); t("a seek is taken at once", Math.abs(a.at(100) - 40) < 1e-9);
// no movement (count-in): the playhead does not run away
const c = new PositionSmoother(); for (let i = 0; i < 10; i++) c.update(0, true, 1, i * 33); t("count-in: no extrapolation", Math.abs(c.at(1000) - 0) < 1e-9);
// the end of a loop: not past the loop end
const l = new PositionSmoother(); l.update(9.9, true, 1, 0); l.update(9.933, true, 1, 33); t("does not run past the loop end", l.at(33 + 200, { loopEnd: 10 }) <= 10 + 1e-9);
// pause freezes
const p2 = new PositionSmoother(); p2.update(3, true, 1, 0); p2.update(3.033, true, 1, 33); p2.update(3.033, false, 1, 66); t("pause stops it", Math.abs(p2.at(500) - 3.033) < 1e-9);
console.log(fails ? "FAILURES " + fails : "ALL PASSED");
