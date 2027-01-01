import { useEffect, useState } from "react";
import { Pencil, Plus, Repeat, Trash2 } from "lucide-react";
import { LoopSlot, barsText, loopColor, loopLabel } from "../types";
import { Switch } from "./Switch";
import { SmoothHeight } from "./ui/SmoothHeight";
import { SpinField } from "./ui/SpinField";
import { Segmented } from "./ui/Segmented";
import { StableLabel } from "./ui/StableLabel";
import { PanelCard } from "./ui/PanelCard";
import { btn as btnStyle } from "./ui/styles";

interface Props {
  loops: LoopSlot[];
  activeLoop: number | null;
  selectedLoop: number;
  barTimes: number[];
  duration: number;
  ready: boolean;
  lang: "uk" | "en";
  maxLoops: number;
  isDark: boolean;
  onSelect: (i: number) => void;
  onActivate: (i: number | null) => void;
  onUpdate: (i: number, slot: LoopSlot) => void;
  onAdd: () => void;
  onRemove: (i: number) => void;
  currentBar: number; // 1-based bar the playhead is in
  speed: number;      // the times are shown as on the clock of the player
  countInOn: boolean;               // the count-in is switched on (metronome settings)
  countInBars: number;              // the same setting as in the metronome settings: 0 = off, 1 or 2 bars
  onCountInBars: (n: number) => void;
  countInOnLoop: boolean;           // count-in before every round of the loop, not only at the launch
  onCountInOnLoop: (everyRound: boolean) => void;
}

function lastLE(arr: number[], t: number): number {
  let lo = 0, hi = arr.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

/** Bar number: type it, use the up / down buttons, or right click to take the bar under the playhead. */
function BarInput(props: { value: number; min: number; max: number; disabled?: boolean; blank?: boolean; hint: string; onCommit: (v: number) => void; onMenu: (x: number, y: number) => void }) {
  return <SpinField value={props.value} min={props.min} max={props.max} disabled={props.disabled} blank={props.blank} onChange={props.onCommit}
    title={props.hint} onContextMenu={props.onMenu} label="№" widthClass="w-14" />;
}

const MS_KEY = "loopTimeMs";

function timeText(sec: number, ms: boolean): string {
  const total = ms ? Math.round(sec * 1000) : Math.round(sec) * 1000;
  const m = Math.floor(total / 60000), s = Math.floor(total / 1000) % 60;
  return `${m}:${String(s).padStart(2, "0")}${ms ? "." + String(total % 1000).padStart(3, "0") : ""}`;
}

/** The loop's name with a pencil (as for the track title): the pencil turns the name into a field; Enter / leaving applies, Esc cancels; empty = "Loop N". */
function NameEditor(props: { value: string; shown: string; label: string; onCommit: (v: string) => void }) {
  const { value, shown, label, onCommit } = props;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const commit = () => { setEditing(false); if (draft.trim() !== value) onCommit(draft.trim()); };
  if (!editing) {
    return (
      <span className="inline-flex items-center gap-1.5 min-w-0">
        <span className="truncate text-sm font-bold text-ink" title={shown}>{shown}</span>
        <button type="button" aria-label={label} title={label}
          onClick={(e) => { e.stopPropagation(); setDraft(value); setEditing(true); }}
          className="p-3 -m-3 sm:p-0.5 sm:m-0 rounded-md text-ink-3 hover:text-ink hover:bg-control cursor-pointer shrink-0 transition-colors duration-150">
          <Pencil className="icon-xs" />
        </button>
      </span>
    );
  }
  return (
    <input
      type="text" autoFocus value={draft} maxLength={40} placeholder={shown} aria-label={label}
      onClick={(e) => e.stopPropagation()}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        if (e.key === "Escape") { setDraft(value); setEditing(false); }
      }}
      className="min-w-0 w-40 sm:w-56 h-11 sm:h-8 px-2 rounded-lg bg-canvas border border-accent text-sm font-bold text-ink"
    />
  );
}

export function LoopsPanel(props: Props) {
  const { loops, activeLoop, selectedLoop, barTimes, duration, ready, lang, maxLoops, currentBar, isDark } = props;
  const L = (uk: string, en: string) => (lang === "en" ? en : uk);
  const total = barTimes.length;

  const fromBar = (s: LoopSlot) => Math.max(1, lastLE(barTimes, s.start + 0.001) + 1);
  const toBar = (s: LoopSlot) => Math.max(fromBar(s), lastLE(barTimes, s.end - 0.001) + 1);
  const slotFromBars = (from: number, to: number): LoopSlot => {
    const a = Math.min(Math.max(1, from), total);
    const b = Math.min(Math.max(a, to), total);
    return { start: barTimes[a - 1], end: b < total ? barTimes[b] : duration };
  };

  const keepName = (old: LoopSlot, next: LoopSlot): LoopSlot => (old.name ? { ...next, name: old.name } : next);

  const btn = btnStyle.secondary;

  // the precision of the times over the fields: seconds, or milliseconds (right click on a time)
  const [ms, setMs] = useState(() => localStorage.getItem(MS_KEY) === "1");
  const [menu, setMenu] = useState<{ x: number; y: number; what: "time" | "start" | "end"; loop?: number } | null>(null);
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    document.addEventListener("click", close);
    document.addEventListener("keydown", key);
    window.addEventListener("scroll", close, true);
    return () => { document.removeEventListener("click", close); document.removeEventListener("keydown", key); window.removeEventListener("scroll", close, true); };
  }, [menu]);
  /** The bar under the playhead becomes the first / the last bar of the loop. */
  const takeCurrent = (i: number, edge: "start" | "end") => {
    const s = loops[i]; if (!s) return;
    const next = edge === "start" ? slotFromBars(currentBar, Math.max(currentBar, toBar(s))) : slotFromBars(Math.min(fromBar(s), currentBar), currentBar);
    props.onUpdate(i, keepName(s, next));
  };
  const toggleMs = () => { localStorage.setItem(MS_KEY, ms ? "0" : "1"); setMs(!ms); setMenu(null); };
  const time = (t: number) => (
    <span className="font-mono text-xs tabular-nums text-ink-3 cursor-context-menu select-none"
      onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, what: "time" }); }}>
      {timeText(t / (props.speed || 1), ms)}
    </span>
  );

  return (
    <PanelCard
      info={<>{L(
          "Одночасно грає один цикл. Протягніть по хвилі, щоб задати цикл: його межі завжди збігаються з початком такту. Цикл можна редагувати на хвилі.",
          "One loop plays at a time. Drag across the waveform to set a loop: its edges always snap to bar starts. A loop can be edited on the waveform.",
        )}</>}
      icon={<Repeat className="w-6 h-6" />}
      title={L("Цикли по тактах", "Bar loops")}
      actions={
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <span className="text-xs font-semibold text-ink-2">{L("Відлік", "Count-in")}</span>
          <Segmented
            id="select-countin-bars-loops-tab"
            ariaLabel={L("Відлік", "Count-in")}
            value={props.countInBars}
            onChange={props.onCountInBars}
            options={[{ value: 0, label: L("Вимк", "Off") }, { value: 1, label: L("1 такт", "1 bar") }, { value: 2, label: L("2 такти", "2 bars") }]}
          />
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <span className="text-xs font-semibold text-ink-2">{L("У циклі", "In a loop")}</span>
          <Segmented
            id="switch-countin-on-loop-loops-tab"
            ariaLabel={L("Відлік у циклі", "Count-in in a loop")}
            value={props.countInOnLoop}
            onChange={props.onCountInOnLoop}
            disabled={!props.countInOn}
            options={[{ value: false, label: L("Перед запуском", "At the launch") }, { value: true, label: L("Перед кожним колом", "Before every round"), title: props.countInOn ? undefined : L("Спершу оберіть тривалість відліку", "Choose the length of the count-in first") }]}
          />
          </div>
        </div>
      }
    >

      {/* the cards of the loops stand side by side in one row (they wrap onto the next row only when the window is narrow) */}
      <SmoothHeight>
      <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(min(350px, 100%), 1fr))" }}>
      {loops.map((s, i) => {
        const on = activeLoop === i;
        const sel = selectedLoop === i;
        const fb = fromBar(s), tb = toBar(s);
        const col = loopColor(i, isDark);
        return (
          <div
            key={i}
            onClick={() => props.onSelect(i)}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); props.onSelect(i); } }}
            style={{ borderColor: col.solid, background: sel ? col.fill : undefined }}
            className="rounded-xl border-2 p-3 space-y-3 cursor-pointer transition-colors duration-150"
          >
            {/* the first row: the number, the name, the length; the switch and the trash can at the right edge */}
            <div className="flex flex-wrap items-center gap-x-2 gap-y-2">
              <span style={{ background: on ? col.solid : undefined, color: on ? col.text : undefined, borderColor: col.solid }}
                className={`w-5 h-5 shrink-0 rounded-md border text-xs flex items-center justify-center font-mono ${on ? "" : "bg-control text-ink-2"}`}>{i + 1}</span>
              <NameEditor value={s.name ?? ""} shown={loopLabel(s, i, lang)} label={L("Змінити назву циклу", "Rename the loop")}
                onCommit={(v) => props.onUpdate(i, { start: s.start, end: s.end, ...(v ? { name: v } : {}) })} />
              <span className="text-xs font-normal text-ink-3 whitespace-nowrap">{total ? <>{barsText(tb - fb + 1, lang)} · <span title={L("Тривалість одного проходу циклу", "Length of one pass of the loop")}>{timeText((s.end - s.start) / (props.speed || 1), ms)}</span></> : ""}</span>
              <div className="ml-auto flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
                <span className="text-xs font-semibold text-ink-3"><StableLabel align="text-right" active={on ? 1 : 0} labels={[L("Вимкнено", "Off"), L("Грає", "Playing")]} /></span>
                <Switch
                  checked={on}
                  disabled={!ready}
                  onChange={() => props.onActivate(on ? null : i)}
                  label={on ? L("Вимкнути цикл", "Turn the loop off") : L("Увімкнути цикл", "Turn the loop on")}
                />
                <button
                  disabled={!ready}
                  className="p-2.5 sm:p-1.5 rounded-lg text-ink-3 hover:text-rose-400 hover:bg-control cursor-pointer transition-colors duration-150"
                  title={L("Видалити цикл", "Delete loop")} aria-label={L("Видалити цикл", "Delete loop")}
                  onClick={() => props.onRemove(i)}
                >
                  <Trash2 className="w-6 h-6" />
                </button>
              </div>
            </div>
            {/* the second row: the two bars, evenly spread, each with its time over the field */}
            <div className="grid grid-cols-2 gap-x-3 text-xs text-ink-2" onClick={(e) => e.stopPropagation()}>
              <div className="justify-self-center grid grid-cols-[auto_auto] items-center justify-items-center gap-x-1.5 gap-y-1">
                <span className="col-start-2">{time(s.start)}</span>
                <span>{L("З такту", "From bar")}</span>
                <BarInput value={fb} blank={total === 0} min={1} max={Math.max(1, total)} disabled={!ready || total === 0}
                  hint={L("Правий клік — встановити поточний такт", "Right click to set the current bar")}
                  onCommit={(v) => props.onUpdate(i, keepName(s, slotFromBars(v, Math.max(v, tb))))}
                  onMenu={(x, y) => setMenu({ x, y, what: "start", loop: i })} />
              </div>
              <div className="justify-self-center grid grid-cols-[auto_auto] items-center justify-items-center gap-x-1.5 gap-y-1">
                <span className="col-start-2">{time(s.end)}</span>
                <span>{L("по такт", "to bar")}</span>
                <BarInput value={tb} blank={total === 0} min={1} max={Math.max(1, total)} disabled={!ready || total === 0}
                  hint={L("Правий клік — встановити поточний такт", "Right click to set the current bar")}
                  onCommit={(v) => props.onUpdate(i, keepName(s, slotFromBars(Math.min(fb, v), v)))}
                  onMenu={(x, y) => setMenu({ x, y, what: "end", loop: i })} />
              </div>
            </div>
          </div>
        );
      })}
      {/* "+ Loop" stands where the next loop will appear; with all the loops taken it is gone */}
      {loops.length < maxLoops && (
        <div className="flex items-center justify-start">
          <button className={btn} disabled={!ready} onClick={props.onAdd}
            title={L("Новий цикл з поточного такту", "New loop from the current bar")}>
            <span className="inline-flex items-center gap-1"><Plus className="w-6 h-6" />{L("Цикл", "Loop")}</span>
          </button>
        </div>
      )}
      </div>
      </SmoothHeight>
      {menu && (
        <div role="menu" style={{ left: Math.max(8, Math.min(menu.x, window.innerWidth - 390)), top: menu.y }} className="fixed z-50 rounded-xl border border-line bg-surface py-1 text-sm shadow-lg">
          <button type="button" role="menuitem" className="block w-full px-3 py-2 text-left text-ink hover:bg-control cursor-pointer"
            onClick={() => { if (menu.what === "time") toggleMs(); else { takeCurrent(menu.loop ?? 0, menu.what); setMenu(null); } }}>
            {menu.what === "time"
              ? (ms ? L("Точність — секунди", "Precision: seconds") : L("Точність — мілісекунди", "Precision: milliseconds"))
              : menu.what === "start"
                ? L("Встановити поточний такт як ПОЧАТОК циклу", "Set the current bar as the START of the loop")
                : L("Встановити поточний такт як КІНЕЦЬ циклу", "Set the current bar as the END of the loop")}
          </button>
        </div>
      )}
    </PanelCard>
  );
}
