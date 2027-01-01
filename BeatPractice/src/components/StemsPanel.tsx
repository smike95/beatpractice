import { aboutTime, forecast } from "../utils/timeStats";
import { useEffect, useState } from "react";
import { errorText } from "../utils/messages";
import { Slider } from "./Slider";
import { Switch } from "./Switch";
import { Loader2, RotateCcw } from "lucide-react";
import type { usePlayer } from "../player/usePlayer";
import { btn as btnStyle } from "./ui/styles";
import { Segmented } from "./ui/Segmented";

type Player = ReturnType<typeof usePlayer>;
type Lang = "uk" | "en";

export const NAMES: Record<string, [string, string]> = {
  drums: ["Ударні", "Drums"],
  bass: ["Бас", "Bass"],
  other: ["Інше", "Other"],
  vocals: ["Вокал", "Vocals"],
  guitar: ["Гітара", "Guitar"],
  piano: ["Клавішні", "Keys"],
  rest: ["Решта", "Rest"],
};

function mmss(sec: number): string {
  if (!isFinite(sec) || sec < 0) return "—";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s < 10 ? "0" : ""}${s}`;
}

/** "Beta" plate: the stem separation is a work in progress. `onFill` = on a filled (accent) button. */
export function BetaBadge({ onFill = false, lang = "uk" }: { onFill?: boolean; lang?: Lang }) {
  return (
    <span
      title={lang === "en" ? "Beta: this feature is not perfect yet" : "Beta: ця функція ще не досконала"}
      className={`inline-flex shrink-0 items-center rounded-full px-1.5 py-px text-xs font-bold uppercase leading-4 tracking-wide ${onFill ? "bg-accent-on/20 text-accent-on" : "bg-accent/15 text-accent-text"}`}
    >
      Beta
    </span>
  );
}

export function StemsPanel({ player, lang }: { player: Player; lang: Lang }) {
  // lives inside the folded part of the mixer: a light block, not a separate card
  const L = (uk: string, en: string) => (lang === "en" ? en : uk);
  const { stemsInfo: info, stemsState: state, stemsProgress: progress, stemMix, ready } = player;
  const names = info?.names ?? [];
  
  // a clock for the elapsed / remaining time while separating
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (state !== 1) return;
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, [state]);
  const elapsed = state === 1 ? (now - player.stemsStartedAt) / 1000 : 0;
  // what songs of this length took here before: better than a guess from the first per cents
  const expected = forecast(player.stemEngine === 1 ? "spleeter" : "stems", [player.snap?.duration ?? 0]);
  const live = progress > 0.04 ? (elapsed * (1 - progress)) / progress : NaN;
  const eta = expected !== null && progress < 0.3 && expected > elapsed ? expected - elapsed : live;

  const card = "border-t pt-2 space-y-2 border-line";
  // two engines to compare: each keeps its own parts, a tick marks the ones already made for this song
  const installed = (engine: number) => player.plugins.length === 0 || player.plugins.some((p) => p.engine === engine);
  const engines = info?.engines && (player.plugins.length > 1 || (player.plugins.length === 0 && state !== 2)) && (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-xs text-ink-3">{L("Модель розділення:", "Separation model:")}</span>
      <Segmented id="stem-engine" ariaLabel={L("Модель розділення", "Separation model")} value={player.stemEngine} disabled={state === 1}
        onChange={(v) => void player.chooseStemEngine(v)}
        options={[
          { value: 0, label: `HT-Demucs${info.cachedDemucs ? " ✓" : ""}`, title: L("До 6 партій (з гітарою), точніша, повільніша", "Up to 6 parts (with guitar), more accurate, slower") },
          { value: 1, label: `Spleeter${info.cachedSpleeter ? " ✓" : ""}`, title: L("5 партій (без гітари), швидша", "5 parts (no guitar), faster") },
        ].filter((o) => installed(o.value))} />
    </div>
  );
  const btn = btnStyle.secondary;
  const primary = btnStyle.cta;

  const neuralNote = (
    <p className="text-xs text-ink-3">
      {L("Нейромережа розділяє пісню на ударні, бас, вокал та інше.", "A neural network splits the song into drums, bass, vocals and the rest.")}
    </p>
  );

  if (!ready) {
    return (
      <section className={card}>
        <p className="text-sm text-ink-3">{L("Трек завантажується…", "The track is loading…")}</p>
      </section>
    );
  }
  // ---- not started ----------------------------------------------------------------------------------
  if (state === 0 || state === 3) {
    return (
      <section className={card}>
        {engines}
        {state === 3 && <p className="text-sm text-rose-400">{errorText(info?.error, "separateFailed")}</p>}
        <div>
          <button id="btn-split-song" className={primary} onClick={player.startStems}>
            <span className="inline-flex items-center gap-2">
              {info?.cached ? L("Використати готові партії", "Use the finished stems") : L("Розділити пісню на партії", "Split the song into stems")}
              <BetaBadge onFill lang={lang} />
            </span>
          </button>
        </div>
        {!info?.cached && expected !== null && (
          <p id="stems-forecast" className="text-xs font-semibold text-ink-2">{L("На цьому комп’ютері для цієї пісні:", "On this computer, for this song:")} {aboutTime(expected, lang === "en")}</p>
        )}
        {neuralNote}
        <p className="flex flex-wrap items-center gap-2 text-xs text-ink-3">
        <BetaBadge lang={lang} />
        <span>{L("Бета-функція. Розділення поки не ідеальне: у партіях можуть бути чутні сліди інших інструментів.", "Beta feature. The separation is not perfect yet: the parts may contain traces of other instruments.")}</span>
        </p>
        <p className="text-xs text-ink-3">
          {info?.cached
            ? L("Для цієї пісні партії вже готові: підключення займе кілька секунд.", "The stems of this song are already done: connecting them takes a few seconds.")
            : L(
                "Це робиться один раз для пісні й може тривати кілька хвилин (залежить від комп’ютера). Результат зберігається. Поки йде розділення, пісню можна слухати як зазвичай.",
                "This is done once per song and can take a few minutes (depends on the computer). The result is saved. You can keep listening to the song while it runs.",
              )}
        </p>
      </section>
    );
  }

  // ---- running ----------------------------------------------------------------------------------------
  if (state === 1) {
    return (
      <section className={card}>
        {engines}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 text-sm text-ink-2">
            <span className="inline-flex items-center gap-2"><Loader2 className="w-6 h-6 animate-spin" />{L("Розділення…", "Separating…")} {Math.round(progress * 100)}%</span>
            <button className={btn} onClick={player.cancelStems}>{L("Скасувати", "Cancel")}</button>
          </div>
          <div className="h-2 rounded bg-control overflow-hidden"><div className="h-full bg-accent transition-all" style={{ width: `${Math.round(progress * 100)}%` }} /></div>
          <div className="text-xs text-ink-3 font-mono">
            {L("Минуло", "Elapsed")} {mmss(elapsed)} • {L("лишилось приблизно", "about")} {mmss(eta)} {lang === "en" ? "left" : ""}
          </div>
          <p className="text-xs text-ink-3">{L("Пісню можна слухати як зазвичай, поки йде розділення.", "You can keep listening to the song while it runs.")}</p>
        </div>
        {neuralNote}
      <p className="flex flex-wrap items-center gap-2 text-xs text-ink-3">
        <BetaBadge lang={lang} />
        <span>{L("Бета-функція. Розділення поки не ідеальне: у партіях можуть бути чутні сліди інших інструментів.", "Beta feature: the separation is not perfect yet, the parts may contain traces of other instruments.")}</span>
      </p>
      </section>
    );
  }

  // ---- ready: the mixer of parts ----------------------------------------------------------------------
  // quick mixes: only one part is heard. In this order; parts with other names (merged groups of a pack) follow.
  const ORDER = ["drums", "guitar", "piano", "vocals", "bass", "other"];
  const label = (n: string) => (NAMES[n] ?? [n, n])[lang === "en" ? 1 : 0];
  const onlyList = [...ORDER.filter((n) => names.includes(n)), ...names.filter((n) => !ORDER.includes(n) && n !== "rest")];
  return (
    <section className={card}>
        {engines}
      <p className="flex flex-wrap items-center gap-2 text-xs text-ink-3">
        <BetaBadge lang={lang} />
        <span>{L("Бета-функція. Розділення поки не ідеальне: у партіях можуть бути чутні сліди інших інструментів.", "Beta feature: the separation is not perfect yet, the parts may contain traces of other instruments.")}</span>
      </p>
      <div className="flex flex-wrap gap-2">
        {onlyList.map((n) => (
          <button key={n} className={btn} onClick={() => player.stemPreset({ only: n })}>{L(`Тільки ${label(n).toLowerCase()}`, `${label(n)} only`)}</button>
        ))}
        <button className={btn} onClick={() => player.stemPreset("reset")}>
          <span className="inline-flex items-center gap-1"><RotateCcw className="w-6 h-6" />{L("Скинути", "Reset")}</span>
        </button>
      </div>

      <div className="space-y-1.5">
        {names.map((n, i) => {
          const g = stemMix.gain[i] ?? 1;
          const muted = !!stemMix.mute[i];
          return (
            <div key={n + i} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-line px-3 py-2 sm:py-1">
              <div className="w-full sm:w-44 min-w-0 text-sm font-semibold text-ink truncate">{(NAMES[n] ?? [n, n])[lang === "en" ? 1 : 0]}</div>
              <Slider
                min={0}
                max={150}
                step={5}
                value={Math.round(g * 100)}
                onChange={(v) => player.setStemGainUi(i, v / 100)}
                ariaLabel={(NAMES[n] ?? [n, n])[lang === "en" ? 1 : 0]}
              />
              <span className="w-12 text-right text-xs font-mono text-ink-2">{Math.round(g * 100)}%</span>
              <Switch
                checked={!muted}
                onChange={() => player.toggleStemMute(i)}
                label={(NAMES[n] ?? [n, n])[lang === "en" ? 1 : 0]}
                title={muted ? L("Партію вимкнено – натисніть, щоб увімкнути", "Part is off – click to turn on") : L("Партію увімкнено – натисніть, щоб вимкнути", "Part is on – click to turn off")}
              />
            </div>
          );
        })}
      </div>
      <p className="text-xs text-ink-4">
        {L("Регулювання гучності «Трек» впливає на всі партії пропорційно.", "The “Track” volume applies to all the parts proportionally.")}
      </p>
    </section>
  );
}
