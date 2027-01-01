import { useState } from "react";
import { Modal, ModalHeader } from "./ui/Modal";
import { dayKey, streak, usage, type TrackField } from "../utils/usageStats";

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
  const u = usage();
  const tracks = Object.entries(u.tracks).map(([path, t]) => ({ ...t, path, name: names[path] ?? t.name }));
  const sum = (field: TrackField) => tracks.reduce((s, t) => s + t[field], 0);
  const clock = (n: number) => time(n, en);
  const count = (n: number) => String(Math.round(n));

  const withClick = sum("listenClick"), withoutClick = sum("listenPlain"), listened = withClick + withoutClick;
  const played = tracks.map((t) => ({ ...t, total: t.listenClick + t.listenPlain })).filter((t) => t.total > 0).sort((a, b) => b.total - a.total);
  const longest = played[0]?.total ?? 1;
  const last = Array.from({ length: 14 }, (_, i) => { const d = new Date(); d.setDate(d.getDate() - 13 + i); return { d, sec: u.days[dayKey(d)] ?? 0 }; });
  const top = Math.max(60, ...last.map((x) => x.sec));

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
      <div className="max-h-[75vh] space-y-3 overflow-y-auto">
        {/* first: the time of practice */}
        <section className="rounded-xl border border-accent/40 bg-accent/10 p-4">
          <div className="flex flex-col gap-4 md:flex-row">
            <div className="md:w-64 md:shrink-0">
              <p className={label}>{L("Прослухано", "Listened")}</p>
              <p data-stat="listen" className="font-mono text-2xl font-black tabular-nums text-ink">{clock(listened)}</p>
              <dl className="mt-3 space-y-1 text-xs">
                {([[L("З метрономом", "With metronome"), clock(withClick)],
                  [L("Без метронома", "Without metronome"), clock(withoutClick)],
                  [L("Сьогодні заняття", "Practice today"), clock(last[13].sec)],
                  [L("Днів поспіль", "Days in a row"), count(streak(u.days))],
                  [L("Днів із заняттями", "Days practised"), count(Object.values(u.days).filter((s) => s >= 60).length)]] as const).map(([k, v]) => (
                  <div key={k} className="flex justify-between gap-3"><dt className="text-ink-3">{k}</dt><dd className="font-mono font-bold text-ink">{v}</dd></div>
                ))}
              </dl>
            </div>
            <div className="flex min-w-0 flex-1 flex-col">
              <p className={label}>{L("Заняття за 14 днів (з вільним метрономом)", "Practice in the last 14 days (with the free metronome)")}</p>
              <div className="mt-2 flex h-36 flex-1 items-end gap-1" role="img" aria-label={L("Час занять по днях", "Practice time by day")}>
                {last.map(({ d, sec }) => (
                  <div key={dayKey(d)} title={`${d.toLocaleDateString(en ? "en" : "uk")}: ${clock(sec)}`} className="flex h-full flex-1 flex-col justify-end gap-1 text-center">
                    <div className={`rounded-t ${sec > 0 ? "bg-accent" : "bg-control"}`} style={{ height: `${Math.max(2, (sec / top) * 85)}%` }} />
                    <span className="text-xs leading-none text-ink-4">{d.getDate()}</span>
                  </div>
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
                <button type="button" aria-expanded={all} onClick={() => setAll((v) => !v)} className="mt-2 cursor-pointer rounded-lg bg-control px-2.5 py-1 text-xs font-semibold text-ink-2 hover:bg-control-hover">
                  {all ? L("Згорнути", "Less") : L(`Усі треки (${played.length})`, `All tracks (${played.length})`)}
                </button>
              )}
            </div>
          )}
        </section>

        {/* second: how the practice went; a press shows the tracks */}
        <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
          {second.map(({ field, title }) => (
            <button key={field} type="button" data-stat={field} disabled={!sum(field)} aria-expanded={open === field} onClick={() => setOpen(open === field ? null : field)}
              className={`${tile} flex cursor-pointer flex-col items-start text-left hover:bg-control disabled:cursor-default disabled:hover:bg-canvas/60 ${open === field ? "!border-accent" : ""}`}>
              <span className={label}>{title}</span>
              <span className={value}>{count(sum(field))}</span>
            </button>
          ))}
          <div className={tile}><p className={label}>{L("Вільний метроном", "Free metronome")}</p><p className={value}>{clock(u.freeClick)}</p></div>
        </div>
        {openRows.length > 0 && (
          <ul className={`${tile} space-y-1 text-xs`}>
            {openRows.map((t) => <li key={t.path} className="flex justify-between gap-3"><span className="truncate text-ink-2">{t.name}</span><span className="shrink-0 font-mono text-ink">{count(t[open!])}</span></li>)}
          </ul>
        )}

        {/* last: the time of the computer and of pauses */}
        <dl className="flex flex-wrap gap-x-6 gap-y-1 px-1 text-xs">
          {([[L("Розпізнавання", "Analysis"), sum("analysis")], [L("Розділення на партії", "Separation"), sum("stems")], [L("На паузі", "Paused"), u.idle]] as const).filter(([, v], i) => i !== 1 || v > 0).map(([k, v]) => (
            <div key={k} className="flex gap-1.5"><dt className="text-ink-4">{k}</dt><dd className="font-mono text-ink-3">{clock(v)}</dd></div>
          ))}
        </dl>
        <div className="flex items-center justify-between gap-3 text-xs text-ink-4">
          <span>{L("Статистика з", "Statistics since")} {new Date(u.since).toLocaleDateString(en ? "en" : "uk")}. {L("Зберігається лише на цьому комп’ютері.", "Kept on this computer only.")}</span>
          <button type="button" onClick={() => refresh((n) => n + 1)} className="shrink-0 cursor-pointer rounded-lg px-2 py-1 font-semibold text-ink-3 hover:bg-control">{L("Оновити", "Refresh")}</button>
        </div>
      </div>
    </Modal>
  );
}
