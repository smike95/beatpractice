/**
 * The mark of a successful export, in the colours of the program: a round badge with a tick, between two small groups of sound bars
 * (the waveform the program is about). Decorative: the text next to it says the same.
 */
export function ExportSuccessMark() {
  const bars = [10, 18, 28, 18, 10];   // heights of the bars on each side
  const bar = (h: number, i: number, x0: number, dir: 1 | -1) => (
    <rect key={`${x0}-${i}`} className="bp-success-bar" x={x0 + dir * i * 8} y={40 - h / 2 + 6} width="4" height={h} rx="2"
      style={{ animationDelay: `${0.5 + i * 0.07}s` }} fill="currentColor" opacity={0.35 + (i === 2 ? 0.35 : 0.15)} />
  );
  return (
    <svg aria-hidden="true" viewBox="0 0 240 92" className="mx-auto h-24 w-60 text-emerald-500" role="presentation">
      <g className="text-accent-text">
        {bars.map((h, i) => bar(h, i, 14, 1))}
        {bars.map((h, i) => bar(h, i, 222 - 4, -1))}
      </g>
      <g className="bp-success-disc" style={{ animationDelay: "0.05s" }}>
        <circle cx="120" cy="46" r="34" fill="currentColor" opacity="0.14" />
        <circle className="bp-success-ring" cx="120" cy="46" r="30" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" transform="rotate(-90 120 46)" />
        <path className="bp-success-tick" d="M106 47 l10 10 l19 -21" fill="none" stroke="currentColor" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
      </g>
    </svg>
  );
}
