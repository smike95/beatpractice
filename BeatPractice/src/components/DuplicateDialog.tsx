import { core } from "../core";
import { useEffect, useState } from "react";
import { Modal, ModalHeader } from "./ui/Modal";
import { btn } from "./ui/styles";
import { CoverPlaceholder } from "./CoverPlaceholder";
import { isAnalysed, isSeparated, type DupChoice } from "../player/duplicates";
import type { DupAsk } from "../player/usePlayer";
import type { PlaylistItem, PlaylistTag } from "../types";

type Lang = "uk" | "en";
const fileOf = (p: string) => p.split(/[\\/]/).pop() ?? p;
const clock = (s: number) => { const t = Math.round(s); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`; };

/**
 * A track that looks like one already in the playlist: the two are shown side by side with what each of them has
 * (artist, title, cover, analysis, separated parts, tags), and the user chooses: keep the existing one, keep the new one, or merge them.
 */
export function DuplicateDialog(props: { lang: Lang; ask: DupAsk; tags: PlaylistTag[]; onAnswer: (choice: DupChoice, all: boolean) => void }) {
  const { lang, ask, tags, onAnswer } = props;
  const L = (uk: string, en: string) => (lang === "en" ? en : uk);
  const [all, setAll] = useState(false);
  const left = ask.total - ask.index;
  const yes = L("так", "yes"), no = L("ні", "no");
  const tagNames = (it: PlaylistItem) => (it.tags ?? []).map((id) => tags.find((t) => t.id === id)?.name).filter((x): x is string => !!x);

  // a file that is not analysed yet: its length is read from the file itself
  const [probed, setProbed] = useState<Record<string, number>>({});
  useEffect(() => {
    let stop = false;
    for (const it of [ask.existing, ask.incoming]) {
      if (it.trackInfo.duration > 0) continue;
      void core.fileDuration(it.path).then((d) => { if (!stop && d > 0) setProbed((m) => ({ ...m, [it.path]: d })); });
    }
    return () => { stop = true; };
  }, [ask.existing, ask.incoming]);
  const lengthOf = (it: PlaylistItem) => it.trackInfo.duration || probed[it.path] || 0;

  const column = (it: PlaylistItem, heading: string, choice: DupChoice) => {
    const tg = tagNames(it);
    const ext = /\.beatpack$/i.test(it.path) ? L("пакет", "pack") : L("аудіофайл", "audio file");
    return (
      <div role="button" tabIndex={0} id={`dup-tile-${choice}`} title={L("Натисніть, щоб залишити цей трек", "Click to keep this track")}
        onClick={() => onAnswer(choice, all)}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onAnswer(choice, all); } }}
        className="min-w-0 flex-1 space-y-1.5 rounded-xl border-2 border-outline/70 p-3 cursor-pointer transition-colors hover:border-accent hover:bg-control/60">
        <p className="text-xs font-bold uppercase tracking-wide text-accent-text">{heading}</p>
        <div className="flex items-center gap-3">
          {it.cover ? <img src={it.cover} alt="" className="h-14 w-14 shrink-0 rounded-lg object-cover" /> : <CoverPlaceholder className="h-14 w-14" rounded="rounded-lg" />}
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold" title={it.title || it.name}>{it.title || it.name}</p>
            <p className="truncate text-xs text-ink-3">{it.artist || L("без виконавця", "no artist")}</p>
          </div>
        </div>
        <dl className="space-y-1 text-xs">
          <div className="flex justify-between gap-2"><dt className="text-ink-3">{L("Файл", "File")}</dt><dd className="min-w-0 truncate text-right" title={it.path}>{fileOf(it.path)} · {ext}</dd></div>
          <div className="flex justify-between gap-2"><dt className="text-ink-3">{L("Тривалість", "Length")}</dt><dd>{lengthOf(it) > 0 ? clock(lengthOf(it)) : "—"}</dd></div>
          <div className="flex justify-between gap-2"><dt className="text-ink-3">{L("Розпізнано", "Analysed")}</dt><dd className={isAnalysed(it) ? "font-semibold text-emerald-600" : ""}>{isAnalysed(it) ? yes : no}</dd></div>
          <div className="flex justify-between gap-2"><dt className="text-ink-3">{L("Розділено на партії", "Separated into parts")}</dt><dd className={isSeparated(it) ? "font-semibold text-emerald-600" : ""}>{isSeparated(it) ? yes : no}</dd></div>
          <div className="flex justify-between gap-2"><dt className="text-ink-3">{L("Теги", "Tags")}</dt><dd className="min-w-0 truncate text-right">{tg.length ? tg.join(", ") : "—"}</dd></div>
        </dl>
      </div>
    );
  };

  return (
    // no closing by a press outside: the answer is given in the dialog itself
    <Modal id="duplicate-dialog" width="lg" layer="z-[100]">
      <ModalHeader title={ask.bothNew ? L("Це однакові треки", "These tracks are the same") : L("Такий трек уже є", "This track is already here")} onClose={() => onAnswer("keep-existing", false)} closeLabel={L("Пропустити", "Skip")} />
      <p className="text-sm text-ink-2">
        {ask.bothNew
          ? L("Натисніть на трек, який залишити, або об’єднайте обидва.", "Click the track to keep, or merge both.")
          : L("Новий трек схожий на той, що вже є в плейлісті. Натисніть на трек, який залишити.", "The new track looks like one that is already in the playlist. Click the one to keep.")}
        {ask.total > 1 && <span className="text-ink-3"> {L(`(дублікат ${ask.index} з ${ask.total})`, `(duplicate ${ask.index} of ${ask.total})`)}</span>}
      </p>
      <div className="flex flex-col gap-3 sm:flex-row">
        {column(ask.existing, ask.bothNew ? L("Перший", "First") : L("Старий", "Old"), "keep-existing")}
        {column(ask.incoming, ask.bothNew ? L("Другий", "Second") : L("Новий", "New"), "keep-new")}
      </div>
      <p className="text-xs text-ink-3">
        {L("«Об’єднати обидва» залишає один трек із найкращим з обох: виконавець, назва й обкладинка – з того, де вони є; звук – з того, де є партії чи розпізнавання; теги й цикли – з обох.", "“Merge both” keeps one track that has the best of both: artist, title and cover come from the one that has them; the sound comes from the one with separated parts or analysis; tags and loops are added from both.")}
      </p>
      {left > 0 && (
        <label className="flex cursor-pointer select-none items-center gap-3">
          <input type="checkbox" className="h-5 w-5" checked={all} onChange={(e) => setAll(e.target.checked)} />
          <span className="text-sm">{L(`Те саме для решти дублікатів (${left})`, `The same for the remaining duplicates (${left})`)}</span>
        </label>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        {!ask.bothNew && (<>
          <button type="button" id="btn-dup-keep-existing" className={btn.neutral} onClick={() => onAnswer("keep-existing", all)}>{L("Залишити старий", "Keep the old one")}</button>
          <button type="button" id="btn-dup-keep-new" className={btn.neutral} onClick={() => onAnswer("keep-new", all)}>{L("Замінити на новий", "Replace with the new one")}</button>
        </>)}
        <button type="button" id="btn-dup-merge" className={btn.cta} onClick={() => onAnswer("merge", all)}>{L("Об’єднати обидва", "Merge both")}</button>
      </div>
    </Modal>
  );
}
