import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

/** A block whose height follows its content smoothly (and quickly) instead of jumping. */
export function SmoothHeight(props: { children: ReactNode }) {
  const inner = useRef<HTMLDivElement>(null);
  const [h, setH] = useState<number | null>(null);
  const [moving, setMoving] = useState(false);
  useLayoutEffect(() => {
    const el = inner.current;
    if (!el) return;
    let last = el.offsetHeight;
    setH(last);
    const ro = new ResizeObserver(() => {
      const next = el.offsetHeight;
      if (next !== last) { last = next; setMoving(true); setH(next); }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div style={{ height: h ?? "auto", overflow: moving ? "hidden" : undefined }}
      className="transition-[height] duration-200 ease-out motion-reduce:transition-none"
      onTransitionEnd={(e) => { if (e.target === e.currentTarget) setMoving(false); }}>
      <div ref={inner} className="flow-root">{props.children}</div>
    </div>
  );
}
