import { useEffect, useRef, useState } from "react";
import { fromKey, periodBars, PERIODS } from "../utils/statsPeriod";
import { shareAsImage } from "../utils/shareImage";
import { Modal, ModalHeader } from "./ui/Modal";
import { dayKey, streak, usage, usageBetween, type TrackField } from "../utils/usageStats";

type Lang = "uk" | "en";

function time(sec: number, en: boolean): string {
  const s = Math.round(sec), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  if (h) return `${h} ${en ? "h" : "год"} ${m} ${en ? "min" : "хв"}`;
  if (m) return `${m} ${en ? "min" : "хв"} ${s % 60} ${en ? "s" : "с"}`;
  return `${s} ${en ? "s" : "с"}`;
}

export function StatsDialog(props: { lang: Lang; names: Record<string, string>; onClose: () => void }) {
  const { lang, names, onClose } = props;
  const en = lang === "en";
  const L = (uk: string, eng: string) => (en ? eng : uk);
  const [open, setOpen] = useState<TrackField | null>(null);
  const [all, setAll] = useState(false);
  const [, refresh] = useState(0);
  const [period, setPeriod] = useState<number>(-1);                    // days; 0 = the chosen dates, -1 = all the time
  const [range, setRange] = useState(() => { const d = new Date(); d.setDate(d.getDate() - 29); return { from: dayKey(d), to: dayKey() }; });
  const [shared, setShared] = useState("");
  const picture = useRef<HTMLDivElement>(null);
  // the numbers are alive: the dialog looks again every second
  useEffect(() => { const t = setInterval(() => refresh((n) => n + 1), 1000); return () => clearInterval(t); }, []);
  const u = usage();
  const ago = (n: number) => { const x = new Date(); x.setDate(x.getDate() - n); return x; };
  const oldest = Object.keys(u.days).sort()[0] ?? dayKey(new Date(u.since));
  const ends = period > 0 ? [dayKey(ago(period - 1)), dayKey()] : period < 0 ? [oldest, dayKey()] : [range.from, range.to].sort();
  const chart = periodBars(u.days, fromKey(ends[0]), fromKey(ends[1]));
  // "all the time" takes the totals: they also hold what was counted before the days were recorded
  const shown = period < 0 ? u : usageBetween(u, ends[0], ends[1]);
  const tracks = Object.entries(shown.tracks).map(([path, t]) => ({ ...t, path, name: names[path] ?? t.name }));
  const partly = period >= 0 && !!u.dailySince && ends[0] < u.dailySince;
  const sum = (field: TrackField) => tracks.reduce((s, t) => s + t[field], 0);
  const clock = (n: number) => time(n, en);
  const count = (n: number) => String(Math.round(n));

  const withClick = sum("listenClick"), withoutClick = sum("listenPlain"), listened = withClick + withoutClick;
  const played = tracks.map((t) => ({ ...t, total: t.listenClick + t.listenPlain })).filter((t) => t.total > 0).sort((a, b) => b.total - a.total);
  const longest = played[0]?.total ?? 1;
  const top = Math.max(60, ...chart.bars.map((x) => x.sec));
  const locale = en ? "en" : "uk";
  const date = (d: Date) => d.toLocaleDateString(locale);
  const monthName = (d: Date) => { const n = d.toLocaleDateString(locale, { month: "long" }); return n.charAt(0).toUpperCase() + n.slice(1); };
  const names_ = [L("Тиждень", "Week"), L("2 тижні", "2 weeks"), L("Місяць", "Month"), L("Квартал", "Quarter"), L("Пів року", "Half a year"), L("Рік", "Year"), L("Увесь час", "All time")];
  // the months under the bars (the years, when the bars are months): each over the bars it covers
  const groups: { label: string; n: number }[] = [];
  for (const x of chart.bars) {
    const label = chart.unit === "month" ? String(x.from.getFullYear()) : monthName(x.from);
    if (groups.length && groups[groups.length - 1].label === label) groups[groups.length - 1].n++;
    else groups.push({ label, n: 1 });
  }
  const share = async () => {
    if (!picture.current) return;
    const result = await shareAsImage(picture.current, `BeatPractice-${dayKey()}.png`);
    setShared(result === "copied" ? L("Зображення скопійовано: вставте його в повідомлення", "The picture is copied: paste it into a message")
      : result === "failed" ? L("Не вдалося створити зображення", "Could not make the picture") : "");
  };

  const second: { field: TrackField; title: string }[] = [
    { field: "loops", title: L("Повтори циклів", "Loop rounds") },
    { field: "startsCount", title: L("Запуски з відліком", "Starts with count-in") },
    { field: "startsPlain", title: L("Запуски без відліку", "Starts without count-in") },
  ];
  const openRows = open ? tracks.filter((t) => t[open] > 0).sort((a, b) => b[open] - a[open]) : [];

  const tile = "rounded-xl border border-line bg-canvas/60 p-3";
  const label = "text-xs font-semibold text-ink-3";
  const value = "mt-0.5 block font-mono text-xl font-black tabular-nums text-ink";

  return (
    <Modal id="stats-dialog" width="4xl" onClose={onClose} layer="z-[100]">
      <ModalHeader title={L("Моя статистика", "My statistics")} onClose={onClose} closeLabel={L("Закрити", "Close")} />
      <div className="max-h-[75vh] overflow-y-auto">
      <div ref={picture} className="space-y-3 p-1">
        {/* first: the time of practice */}
        <section className="rounded-xl border border-accent/40 bg-accent/10 p-4">
          <div className="flex flex-col gap-4 md:flex-row">
            <div className="md:w-64 md:shrink-0">
              <p className={label}>{period < 0 ? L("Прослухано за весь час", "Listened in all") : L("Прослухано за період", "Listened in the period")}</p>
              <p data-stat="listen" className="font-mono text-2xl font-black tabular-nums text-ink">{clock(listened)}</p>
              <dl className="mt-3 space-y-1 text-xs">
                {([[L("З метрономом", "With metronome"), clock(withClick)],
                  [L("Без метронома", "Without metronome"), clock(withoutClick)],
                  [L("Сьогодні заняття", "Practice today"), clock(u.days[dayKey()] ?? 0)],
                  [L("Днів поспіль", "Days in a row"), count(streak(u.days))]] as const).map(([k, v]) => (
                  <div key={k} className="flex justify-between gap-3"><dt className="text-ink-3">{k}</dt><dd className="font-mono font-bold text-ink">{v}</dd></div>
                ))}
              </dl>
            </div>
            <div className="flex min-w-0 flex-1 flex-col">
              <div className="flex flex-wrap gap-1" role="group" aria-label={L("Період", "Period")} data-noshare>
                {[...PERIODS, -1, 0].map((p, i) => (
                  <button key={p} type="button" aria-pressed={period === p} onClick={() => setPeriod(p)}
                    className={`cursor-pointer rounded-lg px-2 py-1 text-xs font-semibold ${period === p ? "bg-accent text-accent-on" : "bg-control text-ink-2 hover:bg-control-hover"}`}>
                    {p ? names_[i] : L("Період…", "Dates…")}
                  </button>
                ))}
              </div>
              {period === 0 && (
                <div className="mt-2 flex items-center gap-2 text-xs text-ink-2" data-noshare>
                  {(["from", "to"] as const).map((k) => (
                    <input key={k} type="date" value={range[k]} max={dayKey()} aria-label={k === "from" ? L("Від", "From") : L("До", "To")}
                      onChange={(e) => { if (e.target.value) setRange({ ...range, [k]: e.target.value }); }}
                      className="rounded-lg border border-line bg-canvas px-2 py-1 text-ink" />
                  ))}
                </div>
              )}
              <p className={`${label} mt-2`}>
                {L("Заняття", "Practice")} {date(chart.bars[0].from)} – {date(chart.bars[chart.bars.length - 1].to)}: <b className="font-mono text-ink">{clock(chart.total)}</b>, {L("днів із заняттями", "days practised")}: <b className="font-mono text-ink">{chart.practised}</b>
              </p>
              <div className="mt-2 flex h-32 flex-1 items-end gap-px" role="img" aria-label={L("Час занять по періодах", "Practice time by period")}>
                {chart.bars.map((x) => (
                  <div key={dayKey(x.from)} title={`${date(x.from)}${chart.unit === "day" ? "" : ` – ${date(x.to)}`}: ${clock(x.sec)}`} className="flex h-full min-w-0 flex-1 flex-col justify-end gap-1 text-center">
                    <div className={`rounded-t ${x.sec > 0 ? "bg-accent" : "bg-control"}`} style={{ height: `${Math.max(2, (x.sec / top) * 85)}%` }} />
                    <span className="h-3 overflow-visible text-[10px] leading-3 text-ink-4">
                      {chart.unit === "month" ? x.from.toLocaleDateString(locale, { month: "short" }) : chart.bars.length <= 16 || chart.bars.indexOf(x) % 2 === 0 ? x.from.getDate() : ""}
                    </span>
                  </div>
                ))}
              </div>
              <div className="mt-1 flex gap-px">
                {groups.map((g, i) => (
                  <div key={i} style={{ flexGrow: g.n, flexBasis: 0 }} className="min-w-0 overflow-hidden whitespace-nowrap border-t border-line pt-0.5 text-center text-[10px] text-ink-3">{g.n > 1 || groups.length < 4 ? g.label : ""}</div>
                ))}
              </div>
            </div>
          </div>
          {played.length > 0 && (
            <div className="mt-4 border-t border-line pt-3">
              <ul className="space-y-2 text-xs">
                {played.slice(0, all ? played.length : 5).map((t) => (
                  <li key={t.path}>
                    <div className="flex justify-between gap-3"><span className="truncate text-ink-2">{t.name}</span><span className="shrink-0 font-mono text-ink">{clock(t.total)}</span></div>
                    <div className="mt-1 h-1 rounded-full bg-control"><div className="h-full rounded-full bg-accent" style={{ width: `${(t.total / longest) * 100}%` }} /></div>
                  </li>
                ))}
              </ul>
              {played.length > 5 && (
                <button type="button" data-noshare aria-expanded={all} onClick={() => setAll((v) => !v)} className="mt-2 cursor-pointer rounded-lg bg-control px-2.5 py-1 text-xs font-semibold text-ink-2 hover:bg-control-hover">
                  {all ? L("Згорнути", "Less") : L(`Усі треки (${played.length})`, `All tracks (${played.length})`)}
                </button>
              )}
            </div>
          )}
        </section>

        {/* second: how the practice went; a press shows the tracks */}
        <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
          {second.map(({ field, title }) => (
            <button key={field} type="button" data-stat={field} disabled={!sum(field)} aria-expanded={open === field} title={sum(field) ? L("Показати по треках", "Show by tracks") : undefined} onClick={() => setOpen(open === field ? null : field)}
              className={`${tile} flex cursor-pointer flex-col items-start text-left hover:bg-control disabled:cursor-default disabled:hover:bg-canvas/60 ${open === field ? "!border-accent" : ""}`}>
              <span className={label}>{title}</span>
              <span className={value}>{count(sum(field))}</span>
            </button>
          ))}
          <div className={tile}><p className={label}>{L("Вільний метроном", "Free metronome")}</p><p className={value}>{clock(shown.freeClick)}</p></div>
        </div>
        {openRows.length > 0 && (
          <ul className={`${tile} space-y-1 text-xs`}>
            {openRows.map((t) => <li key={t.path} className="flex justify-between gap-3"><span className="truncate text-ink-2">{t.name}</span><span className="shrink-0 font-mono text-ink">{count(t[open!])}</span></li>)}
          </ul>
        )}

        {/* last: the time of the computer and of pauses */}
        <dl className="flex flex-wrap gap-x-6 gap-y-1 px-1 text-xs">
          {([[L("Розпізнавання", "Analysis"), sum("analysis")], [L("Розділення на партії", "Separation"), sum("stems")], [L("На паузі", "Paused"), shown.idle]] as const).filter(([, v], i) => i !== 1 || v > 0).map(([k, v]) => (
            <div key={k} className="flex gap-1.5"><dt className="text-ink-4">{k}</dt><dd className="font-mono text-ink-3">{clock(v)}</dd></div>
          ))}
        </dl>
        {partly && <p className="text-xs text-ink-3">{L("Треки й лічильники по днях записуються з", "Tracks and counters are recorded by days since")} {date(fromKey(u.dailySince!))}. {L("Раніші є лише в «Увесь час».", "Earlier ones are only in “All time”.")}</p>}
        <p className="text-xs text-ink-4">BeatPractice. {L("Статистика з", "Statistics since")} {date(new Date(u.since))}.</p>
      </div>
      </div>
      <div className="mt-3 flex items-center justify-between gap-3 text-xs text-ink-3">
        <span role="status">{shared || L("Статистика зберігається лише на цьому комп’ютері.", "The statistics are kept on this computer only.")}</span>
        <button type="button" id="btn-stats-share" onClick={() => void share()} className="shrink-0 cursor-pointer rounded-lg bg-control px-3 py-1.5 font-semibold text-ink-2 hover:bg-control-hover">{L("Поділитись", "Share")}</button>
      </div>
    </Modal>
  );
}
