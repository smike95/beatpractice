import { useEffect, useState } from "react";

type Lang = "uk" | "en";

type Phase = "reading" | "analysing";

// while the file is being read and unpacked (decoding) the phrases are about the sound, not about the rhythm
const READING_PHRASES: Record<Lang, string[]> = {
  uk: [
    "Відкриваю файл…",
    "Розпаковую звук…",
    "Читаю трек з диска…",
    "Перетворюю файл на звук…",
    "Збираю звук докупи…",
    "Ще трохи, і трек буде готовий…",
  ],
  en: [
    "Opening the file…",
    "Unpacking the sound…",
    "Reading the track from the disk…",
    "Turning the file into sound…",
    "Putting the sound together…",
    "Almost there, the track is nearly ready…",
  ],
};

const PHRASES: Record<Lang, string[]> = {
  uk: [
    "Спочатку я послухаю…",
    "Дай трохи подумати…",
    "Трохи магії…",
    "Рахую долі на пальцях…",
    "Киваю головою в такт, суто для науки…",
    "Шукаю, де тут перша доля…",
    "Питаю в метронома, що він думає…",
    "Розкладаю ритм по поличках…",
    "Налаштовую вуха…",
    "Дослухаю до кінця, обіцяю не перемотувати…",
    "Ще трохи, і буде ритм…",
  ],
  en: [
    "First, I'll have a listen…",
    "Let me think for a moment…",
    "A little bit of magic…",
    "Counting the beats on my fingers…",
    "Nodding along, purely for science…",
    "Looking for the downbeat…",
    "Asking the metronome what it thinks…",
    "Sorting the rhythm onto shelves…",
    "Tuning my ears…",
    "Listening to the end, no skipping, promise…",
    "Almost there, the rhythm is coming…",
  ],
};

/**
 * The waiting block of the analysis: a progress bar with the percentage and a funny phrase that changes every few seconds.
 * `phase` chooses the phrases: "reading" (the file is decoded) or "analysing" (the rhythm). `progress` is 0..1, or null while the length of the wait is not known (decoding): then the bar just moves.
 */
// heights of the bars of the wave (the same every time, they only look random)
const WAVE_BARS = Array.from({ length: 64 }, (_, i) => 0.25 + 0.75 * Math.abs(Math.sin(i * 0.73) * Math.cos(i * 0.21 + 1.3)));

/** A calm picture of a waveform whose bars swell one after another from left to right (loading of the content of the window). */
function LoadingWave(props: { label: string }) {
  return (
    <div className="flex h-10 items-center gap-[3px] overflow-hidden" role="status" aria-label={props.label}>
      {WAVE_BARS.map((h, i) => (
        <span key={i} className="bp-wave-bar flex-1 min-w-[2px] rounded-full bg-accent"
          style={{ height: `${Math.round(h * 100)}%`, animationDelay: `${i * 45}ms` }} />
      ))}
    </div>
  );
}

export function AnalysisProgress(props: { lang: Lang; progress: number | null; label: string; phase?: Phase }) {
  const { lang, progress, label, phase = "analysing" } = props;
  const list = (phase === "reading" ? READING_PHRASES : PHRASES)[lang];
  const [i, setI] = useState(() => Math.floor(Math.random() * list.length));
  useEffect(() => {
    setI(Math.floor(Math.random() * list.length));   // another set of phrases: start from a random one
    const t = window.setInterval(() => setI((k) => (k + 1) % list.length), 3500);
    return () => window.clearInterval(t);
  }, [list]);
  const pct = progress === null ? null : Math.max(0, Math.min(100, Math.round(progress * 100)));
  return (
    <div className="space-y-2" id="analysis-progress">
      <div className="flex items-center justify-between gap-3 text-xs font-medium">
        <span>{label}</span>
        {pct !== null && <span className="font-mono tabular-nums">{pct}%</span>}
      </div>
      {pct === null
        ? <LoadingWave label={label} />       // the file is being read: there is no percent to show, a quiet wave moves along instead
        : (
          <div className="h-2 overflow-hidden rounded-full bg-control" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
            <div className="h-full rounded-full bg-accent transition-[width] duration-300" style={{ width: `${pct}%` }} />
          </div>
        )}
      <p className="min-h-[1.25rem] text-center text-xs text-ink-3" aria-live="off">{list[i]}</p>
    </div>
  );
}
