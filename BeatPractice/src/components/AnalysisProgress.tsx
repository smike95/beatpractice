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
 * The status of loading, in one row (it stands in the block that later holds the sections): what is going on, the percentage and a
 * funny phrase that changes every few seconds.
 * `phase` chooses the phrases: "reading" (the file is decoded) or "analysing" (the rhythm). `progress` is 0..1, or null while it is not known.
 */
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
    <div className="flex min-w-0 flex-1 items-center gap-3" id="analysis-progress" role="status" aria-label={label}>
      <span className="shrink-0 text-xs font-semibold text-ink">{label}</span>
      {pct !== null && <span className="shrink-0 font-mono text-xs font-bold tabular-nums text-accent-text">{pct}%</span>}
      <span className="truncate text-xs text-ink-3" aria-live="off">{list[i]}</span>
    </div>
  );
}
