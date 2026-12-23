/**
 * The place of the waveform while a track is being loaded: the bars of a waveform appear one after another from left to right, as if the
 * real waveform were being filled in. With a known progress (the analysis) the filled part is exactly that share of the width; while the
 * file is only being read (no percent) the filling repeats calmly.
 */
const N = 96;
// heights of the bars: the same every time, they only look random (an envelope with some life in it)
const H = Array.from({ length: N }, (_, i) => {
  const env = 0.45 + 0.35 * Math.sin(i * 0.11 + 0.6) + 0.15 * Math.sin(i * 0.037);
  const det = 0.55 + 0.45 * Math.abs(Math.sin(i * 1.7) * Math.cos(i * 0.53 + 1.1));
  return Math.max(0.08, Math.min(1, env * det * 1.5));
});

export function WaveFill(props: { progress: number | null; label: string }) {
  const { progress, label } = props;
  const known = progress !== null;
  const filled = known ? Math.round(Math.max(0, Math.min(1, progress)) * N) : 0;
  return (
    <div className="absolute inset-0 flex items-center gap-[2px] px-2" role="status" aria-label={label}>
      {H.map((h, i) => (
        <span key={i}
          className={`flex-1 min-w-[1px] rounded-full bg-accent ${known ? "transition-[opacity,transform] duration-300" : "bp-wave-fill"}`}
          style={known
            ? { height: `${Math.round(h * 80)}%`, opacity: i < filled ? 0.8 : 0.1, transform: i < filled ? "scaleY(1)" : "scaleY(0.25)" }
            : { height: `${Math.round(h * 80)}%`, animationDelay: `${Math.round((i / N) * 1400)}ms` }} />
      ))}
    </div>
  );
}
