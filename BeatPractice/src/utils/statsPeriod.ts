import { dayKey } from "./usageStats";

/** The days of a chosen period, gathered into bars: by days up to a month, by weeks up to half a year, by months above. */
export const PERIODS = [7, 14, 30, 91, 182, 365] as const;
export interface Bar { from: Date; to: Date; sec: number }
export type Unit = "day" | "week" | "month";

const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const plus = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

export function periodBars(days: Record<string, number>, from: Date, to: Date): { unit: Unit; bars: Bar[]; total: number; practised: number } {
  let a = midnight(from), b = midnight(to);
  if (a > b) [a, b] = [b, a];
  const count = Math.round((b.getTime() - a.getTime()) / 86400000) + 1;   // rounded: a change of clocks makes a day 23 or 25 hours
  const unit: Unit = count <= 31 ? "day" : count <= 190 ? "week" : "month";
  const bars: Bar[] = [];
  let total = 0, practised = 0;
  for (let i = 0; i < count && i < 3700; i++) {
    const d = plus(a, i), sec = days[dayKey(d)] ?? 0;
    total += sec;
    if (sec >= 60) practised++;
    const last = bars[bars.length - 1];
    const joins = !!last && (unit === "week" ? i % 7 !== 0 : unit === "month" && last.from.getMonth() === d.getMonth());
    if (joins) { last.to = d; last.sec += sec; }
    else bars.push({ from: d, to: d, sec });
  }
  return { unit, bars, total, practised };
}

/** "YYYY-MM-DD" of a date field as a local day. */
export const fromKey = (key: string) => { const [y, m, d] = key.split("-").map(Number); return new Date(y, m - 1, d); };
