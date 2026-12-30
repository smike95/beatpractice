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
  const [, refresh] = useState(0);
  const u = usage();
  const tracks = Object.entries(u.tracks);
  const count = (n: number) => String(Math.round(n));
  const clock = (n: number) => time(n, en);

  const perTrack: { field: TrackField; title: string; show: (n: number) => string }[] = [
    { field: "listenClick", title: L("Прослуховування з метрономом", "Listening with the metronome"), show: clock },
    { field: "listenPlain", title: L("Прослуховування без метронома", "Listening without the metronome"), show: clock },
    { field: "startsCount", title: L("Запуски з відліком", "Starts with a count-in"), show: count },
    { field: "startsPlain", title: L("Запуски без відліку", "Starts without a count-in"), show: count },
    { field: "loops", title: L("Повторені цикли", "Loop rounds"), show: count },
    { field: "analysis", title: L("Час розпізнавання", "Time of analysis"), show: clock },
    { field: "stems", title: L("Час розділення на партії", "Time of separation"), show: clock },
  ];

  const last = Array.from({ length: 14 }, (_, i) => { const d = new Date(); d.setDate(d.getDate() - 13 + i); return { d, sec: u.days[dayKey(d)] ?? 0 }; });
  const top = Math.max(60, ...last.map((x) => x.sec));
  const tile = "rounded-xl border border-line bg-canvas/60 p-3";
  const label = "text-xs font-semibold text-ink-3";
  const value = "mt-0.5 font-mono text-xl font-black tabular-nums text-ink";
  const row = streak(u.days);

  return (
    <Modal id="stats-dialog" width="lg" onClose={onClose} layer="z-[100]">
      <ModalHeader title={L("Моя статистика", "My statistics")} onClose={onClose} closeLabel={L("Закрити", "Close")} />
      <div className="max-h-[70vh] space-y-2 overflow-y-auto">
        <div className={tile}>
          <div className="flex items-baseline justify-between gap-2">
            <p className={label}>{L("Заняття за 14 днів", "Practice in the last 14 days")}</p>
            <p className="text-xs text-ink-3">{L("Днів поспіль:", "Days in a row:")} <strong className="font-mono text-ink">{row}</strong> · {L("усього днів:", "days in all:")} <strong className="font-mono text-ink">{Object.values(u.days).filter((s) => s >= 60).length}</strong></p>
          </div>
          <div className="mt-2 flex h-20 items-end gap-1" role="img" aria-label={L("Час занять по днях", "Practice time by day")}>
            {last.map(({ d, sec }) => (
              <div key={dayKey(d)} title={`${d.toLocaleDateString(en ? "en" : "uk")}: ${time(sec, en)}`} className="flex h-full flex-1 flex-col justify-end gap-0.5 text-center">
                <div className={`rounded-t ${sec > 0 ? "bg-accent" : "bg-control"}`} style={{ height: `${Math.max(3, (sec / top) * 80)}%` }} />
                <span className="text-xs leading-none text-ink-4">{d.getDate()}</span>
              </div>
            ))}
          </div>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {perTrack.map(({ field, title, show }) => {
            const rows = tracks.map(([path, t]) => ({ path, name: names[path] ?? t.name, n: t[field] })).filter((r) => r.n > 0).sort((a, b) => b.n - a.n);
            const total = rows.reduce((s, r) => s + r.n, 0);
            const isOpen = open === field;
            return (
              <div key={field} data-stat={field} className={`${tile} ${isOpen ? "sm:col-span-2" : ""}`}>
                <p className={label}>{title}</p>
                <div className="flex items-end justify-between gap-2">
                  <p className={value}>{show(total)}</p>
                  {rows.length > 1 && (
                    <button type="button" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : field)}
                      className="h-7 shrink-0 cursor-pointer rounded-lg bg-control px-2.5 text-xs font-semibold text-ink-2 hover:bg-control-hover">
                      {isOpen ? L("Згорнути", "Less") : L("Детально", "Details")}
                    </button>
                  )}
                </div>
                {rows.length === 1 && <p className="truncate text-xs text-ink-3">{rows[0].name}</p>}
                {isOpen && rows.length > 1 && (
                  <ul className="mt-2 space-y-1 border-t border-line pt-2 text-xs">
                    {rows.map((r) => <li key={r.path} className="flex justify-between gap-3"><span className="truncate text-ink-2">{r.name}</span><span className="shrink-0 font-mono text-ink">{show(r.n)}</span></li>)}
                  </ul>
                )}
              </div>
            );
          })}
          <div className={tile}><p className={label}>{L("Вільний метроном", "Free metronome")}</p><p className={value}>{clock(u.freeClick)}</p></div>
          <div className={tile}><p className={label}>{L("Простій (нічого не грає й не рахується)", "Idle (nothing plays or is worked out)")}</p><p className={value}>{clock(u.idle)}</p></div>
        </div>
        <div className="flex items-center justify-between gap-3 text-xs text-ink-4">
          <span>{L("Збирається з", "Collected since")} {new Date(u.since).toLocaleDateString(en ? "en" : "uk")}. {L("Зберігається лише на цьому комп’ютері.", "Kept on this computer only.")}</span>
          <button type="button" onClick={() => refresh((n) => n + 1)} className="shrink-0 cursor-pointer rounded-lg px-2 py-1 font-semibold text-ink-3 hover:bg-control">{L("Оновити", "Refresh")}</button>
        </div>
      </div>
    </Modal>
  );
}
