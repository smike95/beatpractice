import { useEffect, useRef, useState } from "react";
import { canShareSaved, pickSavePath, shareSaved } from "../platform";
import { Package } from "lucide-react";
import { core, type ExportStatus } from "../core";
import { LoopSlot } from "../types";
import { NAMES } from "./StemsPanel";
import { getOwnerId } from "../utils/license";
import { ExportShell } from "./ui/ExportShell";
import { btn } from "./ui/styles";

type Lang = "uk" | "en";
type Mode = "separate" | "together" | "merge";
const MAX_GROUPS = 4;

/**
 * Saves the track as a .beatpack: a file that already holds the beat map and the separated parts, so another (weaker) device opens it
 * without analysing or separating. The user decides how the parts are packed: every part alone, all together (the song only),
 * or some of them merged into groups.
 */
export function PackDialog(props: {
  lang: Lang;
  displayName: string;
  title: string;
  artist: string;
  duration: number;       // seconds, for the size estimate
  stemNames: string[];    // empty when the song has not been separated
  loops: LoopSlot[];
  canSeparate: boolean;   // a separation plugin is installed: then it is said how to get parts
  onClose: () => void;
  onBack?: () => void;   // back to the first step (the choice of what to export)
}) {
  const { lang, displayName, title, artist, duration, stemNames, loops, onClose, onBack, canSeparate } = props;
  const L = (uk: string, en: string) => (lang === "en" ? en : uk);
  const nm = (n: string) => (NAMES[n] ?? [n, n])[lang === "en" ? 1 : 0];
  const hasStems = stemNames.length > 0;

  const [mode, setMode] = useState<Mode>(hasStems ? "separate" : "together");
  // merge mode: the group (0..3) of every part; by default the voice alone and everything else together
  const [group, setGroup] = useState<number[]>(() => stemNames.map((n) => (n === "vocals" ? 1 : 0)));
  const [groupNames, setGroupNames] = useState<string[]>(["", "", "", ""]);
  const [raw, setSt] = useState<ExportStatus | null>(null);
  const [started, setStarted] = useState(false);
  const st = started || raw?.state === 1 ? raw : null;
  const [outPath, setOutPath] = useState("");
  const [err, setErr] = useState("");
  const timer = useRef<number | null>(null);
  const running = st?.state === 1;
  const done = st?.state === 2;

  const poll = async () => {
    try {
      const s = await core.exportStatus();
      setSt(s);
      if (s.state !== 1 && timer.current) { window.clearInterval(timer.current); timer.current = null; }
    } catch (e) { setErr(String(e)); }
  };
  const startPolling = () => {
    if (timer.current) window.clearInterval(timer.current);
    timer.current = window.setInterval(poll, 300);
    void poll();
  };
  useEffect(() => { void poll(); return () => { if (timer.current) window.clearInterval(timer.current); }; }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // the groups as the core wants them
  const groupLists: number[][] =
    mode === "separate" ? stemNames.map((_, i) => [i])
    : mode === "merge" ? Array.from({ length: MAX_GROUPS }, (_, g) => stemNames.map((_, i) => i).filter((i) => group[i] === g)).filter((l) => l.length > 0)
    : [];
  const usedGroupIds = mode === "merge" ? Array.from({ length: MAX_GROUPS }, (_, g) => g).filter((g) => group.some((x, i) => x === g && i < stemNames.length)) : [];
  const mixOn = true;   // the original track is always in the pack (its sound is exact and the pack plays "without parts" from it)
  const tracksCount = (mode === "together" ? 0 : groupLists.length) + (mixOn ? 1 : 0);
  const estMb = Math.round((tracksCount * duration * 44100 * 4 * 0.55) / 1048576);
  const bad = mode === "merge" && groupLists.length < 1;

  const begin = async () => {
    setErr("");
    try {
      const safe = (displayName || "track").replace(/[\\/:*?"<>|]+/g, " ").trim();
      const path = await pickSavePath({
        title: L("Зберегти пакет", "Save the pack"),
        defaultName: `${safe}.beatpack`,
        extension: "beatpack",
        filterName: "BeatPack",
      });
      if (!path) return;
      const out = /\.beatpack$/i.test(path) ? path : path + ".beatpack";
      setOutPath(out);
      setStarted(true);
      const names = mode === "merge" ? usedGroupIds.map((g) => groupNames[g].replace(/[;\n|]/g, " ").trim()).join(";") : "";
      const ok = await core.packSave({
        path: out,
        title: title || displayName,
        artist,
        owner: getOwnerId(),
        createdBy: "BeatPractice",
        groups: groupLists.map((l) => l.join(",")).join(";"),
        groupNames: names,
        loops: loops.map((l) => `${l.start}|${l.end}|${(l.name ?? "").replace(/[|\n]/g, " ")}`).join("\n"),
        includeMix: mixOn,
      });
      if (!ok) { setErr(L("Не вдалося почати збереження: триває інша операція або трек ще не готовий.", "Could not start: another operation is running or the track is not ready yet.")); return; }
      startPolling();
    } catch (e) { setErr(String(e)); }
  };
  const cancel = async () => { try { await core.exportCancel(); } catch { /* ignore */ } void poll(); };
  const close = () => { if (running) void cancel(); onClose(); };
  const pct = Math.round((st?.progress ?? 0) * 100);
  const chk = "w-5 h-5 cursor-pointer";
  const row = "flex items-center gap-3 cursor-pointer select-none";

  if (done) {
    return (
      <ExportShell id="pack-dialog" title={<span className="inline-flex items-center gap-2"><Package className="w-6 h-6" />{L("Пакет BeatPractice", "BeatPractice pack")}</span>} onClose={onClose} closeLabel={L("Закрити", "Close")}
        footer={<button id="btn-pack-close" className={btn.primary} onClick={onClose}>{L("Закрити", "Close")}</button>}>
          <p className="text-base font-bold text-emerald-600">{L("Пакет збережено", "The pack was saved")}</p>
          <p className="text-sm break-all">{outPath}</p>
          {canShareSaved && <button id="btn-pack-share" className={btn.success} onClick={() => void shareSaved(outPath.replace(/\.beatpack$/i, ""))}>{L("Зберегти або надіслати", "Save or send")}</button>}
          <p className="track-edit-label text-xs">{L("Скопіюйте цей файл на інший ваш пристрій і відкрийте його в програмі: аналіз і розділення там не потрібні.", "Copy this file to your other device and open it in the program: no analysis or separation is needed there.")}</p>
      </ExportShell>
    );
  }

  return (
    <ExportShell id="pack-dialog" title={<span className="inline-flex items-center gap-2"><Package className="w-6 h-6" />{L("Пакет BeatPractice", "BeatPractice pack")}</span>} onClose={close} closeLabel={L("Закрити", "Close")} closeOnEscape={false}
      onBack={running ? undefined : onBack} backLabel={L("Назад", "Back")}
      footer={running
        ? <button className={btn.neutral} onClick={cancel}>{L("Скасувати", "Cancel")}</button>
        : (
          <button id="btn-pack-start" disabled={bad} className={btn.primary} onClick={begin}>
            <Package className="icon-sm" />{L("Зберегти пакет…", "Save the pack…")}
          </button>
        )}>
        <p className="track-edit-label text-sm truncate" title={displayName}>{displayName}</p>
        <p className="track-edit-label text-xs">{L(
          "Пакет – це трек разом із розпізнаним ритмом і партіями. Відкрийте його в BeatPractice на іншому пристрої, і нічого не доведеться аналізувати чи розділяти.",
          "A pack is the track together with its analysed rhythm and parts. Open it in BeatPractice on another device and nothing has to be analysed or separated.")}</p>

        <div className="space-y-1.5" role="radiogroup" aria-label={L("Партії в пакеті", "Parts in the pack")}>
          <div className="text-xs font-bold uppercase tracking-wide track-edit-label">{L("Партії", "Parts")}</div>
          {hasStems && (
            <label className={row}><input type="radio" name="pack-mode" className={chk} checked={mode === "separate"} disabled={running} onChange={() => setMode("separate")} />
              <span className="text-sm">{L("Усі окремо", "All separate")} <span className="track-edit-label text-xs">({stemNames.map(nm).join(", ")})</span></span></label>
          )}
          <label className={row}><input type="radio" name="pack-mode" className={chk} checked={mode === "together"} disabled={running} onChange={() => setMode("together")} />
            <span className="text-sm">{L("Тільки пісня з темпом", "Only the song with its tempo")}</span></label>
          {hasStems && (
            <label className={row}><input type="radio" name="pack-mode" className={chk} checked={mode === "merge"} disabled={running} onChange={() => setMode("merge")} />
              <span className="text-sm">{L("Об’єднати деякі", "Merge some of them")}</span></label>
          )}
          {!hasStems && canSeparate && <p className="track-edit-label text-xs">{L("Трек ще не розділено на партії: розділіть його в «Мікшері», щоб класти партії в пакет.", "The track is not split into parts yet: split it in the “Mixer” to put parts into the pack.")}</p>}
        </div>

        {mode === "merge" && (
          <div className="space-y-2 rounded-xl border track-edit-section p-3">
            <p className="track-edit-label text-xs">{L("Для кожної партії оберіть групу: партії однієї групи об’єднаються в одну.", "Choose a group for every part: parts of one group are merged into one.")}</p>
            {stemNames.map((n, i) => (
              <div key={n + i} className="flex items-center justify-between gap-3">
                <span className="text-sm">{nm(n)}</span>
                <select aria-label={`${nm(n)}: ${L("група", "group")}`} disabled={running} value={group[i] ?? 0} onChange={(e) => setGroup((g) => g.map((v, k) => (k === i ? parseInt(e.target.value, 10) : v)))}
                  className="track-edit-btn !w-auto px-2 py-1 text-xs rounded-lg border">
                  {Array.from({ length: MAX_GROUPS }, (_, g) => <option key={g} value={g}>{L("Група", "Group")} {g + 1}</option>)}
                </select>
              </div>
            ))}
            <div className="space-y-1.5 pt-1">
              {usedGroupIds.map((g) => (
                <label key={g} className="flex items-center gap-2 text-sm">
                  <span className="shrink-0">{L("Група", "Group")} {g + 1}:</span>
                  <input type="text" maxLength={30} disabled={running} value={groupNames[g]} onChange={(e) => setGroupNames((a) => a.map((v, k) => (k === g ? e.target.value : v)))}
                    placeholder={stemNames.filter((_, i) => group[i] === g).map(nm).join(" + ")} aria-label={`${L("Назва групи", "Group name")} ${g + 1}`}
                    className="flex-1 min-w-0 px-2 py-1 rounded-lg bg-transparent border border-outline text-sm" />
                </label>
              ))}
            </div>
          </div>
        )}

        <p className="track-edit-label text-xs">{L(`Приблизний розмір файлу: ${estMb} МБ`, `Approximate file size: ${estMb} MB`)}{loops.length ? L(`. Цикли (${loops.length}) і їхні назви зберігаються в пакеті.`, `. The loops (${loops.length}) and their names are saved in the pack.`) : ""}</p>

        {running && (
          <div className="space-y-1">
            <div className="track-edit-label text-xs">{L("Збереження", "Saving")}: {pct}%</div>
            <div className="h-2 rounded-full overflow-hidden track-edit-cover"><div className="h-full bg-accent transition-all" style={{ width: `${pct}%` }} /></div>
          </div>
        )}
        {(st?.state === 3 || err) && <p role="alert" className="text-sm text-rose-600 break-words">{err || st?.error}</p>}
    </ExportShell>
  );
}
