import { useLayoutEffect, useRef, useState } from "react";

/**
 * One line of text: as it is while it fits. When it does not, it runs (.marquee-* in index.css); with `onHover` it stands cut
 * with an ellipsis and runs only while the pointer is on its track card (or on a .marquee-host).
 */
export function Marquee({ text, onHover = false }: { text: string; onHover?: boolean }) {
  const box = useRef<HTMLSpanElement>(null);
  const ruler = useRef<HTMLSpanElement>(null);
  const [width, setWidth] = useState(0);   // of the text when it does not fit, else 0

  useLayoutEffect(() => {
    const check = () => {
      const b = box.current, r = ruler.current;
      if (b && r) setWidth(r.offsetWidth > b.clientWidth + 1 ? r.offsetWidth : 0);
    };
    check();
    void document.fonts?.ready.then(check);
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(check);
    watch.observe(box.current!);
    watch.observe(ruler.current!);   // the font weight of the open track changes the width of the text
    return () => watch.disconnect();
  }, [text]);

  return (
    <span ref={box} className={`marquee ${onHover ? "marquee-hover" : ""} relative block overflow-hidden whitespace-nowrap`} title={width && !onHover ? text : undefined}>
      {/* the text at its own width: it also gives the box its wish for width */}
      <span ref={ruler} aria-hidden={width ? true : undefined} className={width ? "invisible inline-block" : "inline-block"}>{text}</span>
      {width > 0 && onHover && <span aria-hidden="true" className="marquee-still absolute inset-0 truncate">{text}</span>}
      {width > 0 && (
        <span key={text} className="marquee-run absolute left-0 top-0" style={{ ["--marquee-time" as string]: `${Math.max(8, (width + 48) / 35)}s` }}>
          <span>{text}</span><span aria-hidden="true">{text}</span>
        </span>
      )}
    </span>
  );
}
