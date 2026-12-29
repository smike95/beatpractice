import { useState } from "react";
import { Check, Plus, Trash2, X } from "lucide-react";
import { Modal, ModalHeader } from "./ui/Modal";
import { btn } from "./ui/styles";
import type { PlaylistItem, PlaylistTag } from "../types";
import { displayName } from "../player/usePlayer";

type Lang = "uk" | "en";
const field = "track-edit-field w-full px-3 py-2 rounded-lg border text-base focus:outline-none focus:ring-2";

/** A line to type a new tag into: the field looks like the song-title field of the track details; Esc and the cross clear it. */
function NewTag(props: { lang: Lang; value: string; onValue: (v: string) => void; onCreate: (name: string) => void; autoFocus?: boolean }) {
  const { lang, value, onValue, onCreate, autoFocus = false } = props;
  const L = (uk: string, en: string) => (lang === "en" ? en : uk);
  return (
    <form
      className="flex items-center gap-2"
      onSubmit={(e) => { e.preventDefault(); if (value.trim()) onCreate(value); }}
    >
      <div className="relative min-w-0 flex-1">
        <input
          value={value} onChange={(e) => onValue(e.target.value)} maxLength={32} autoFocus={autoFocus}
          onKeyDown={(e) => {
            // Esc clears a filled field; the window closes on Esc only when the field is empty
            if (e.key === "Escape" && value !== "") { e.preventDefault(); e.stopPropagation(); e.nativeEvent.stopImmediatePropagation(); onValue(""); }
          }}
          placeholder={L("Новий тег", "New tag")} aria-label={L("Новий тег", "New tag")} className={`${field} pr-9`}
        />
        {value !== "" && (
          <button type="button" onClick={() => onValue("")} title={L("Очистити", "Clear")} aria-label={L("Очистити", "Clear")}
            className="absolute right-1.5 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-ink-3 hover:text-ink cursor-pointer">
            <X className="icon-sm" />
          </button>
        )}
      </div>
      <button type="submit" disabled={!value.trim()} className={btn.secondary} title={L("Додати тег", "Add the tag")}>
        <Plus className="h-5 w-5" />{L("Додати", "Add")}
      </button>
    </form>
  );
}

/** The tags of one track: switch the existing ones on and off, or make a new one for it. */
export function TrackTagsDialog(props: {
  lang: Lang; items: PlaylistItem[]; tags: PlaylistTag[];
  onSet: (itemIds: string[], tagId: string, on: boolean) => void;
  onCreateForItems: (itemIds: string[], name: string) => void;
  onClose: () => void;
}) {
  const { lang, items, tags, onSet, onCreateForItems, onClose } = props;
  const L = (uk: string, en: string) => (lang === "en" ? en : uk);
  const ids = items.map((it) => it.id);
  const many = items.length > 1;
  const count = (tagId: string) => items.filter((it) => (it.tags ?? []).includes(tagId)).length;
  const [draft, setDraft] = useState("");
  const done = () => { if (draft.trim()) onCreateForItems(ids, draft); onClose(); };   // "Done" takes the typed text as a new tag
  return (
    <Modal id="track-tags-dialog" width="md" onClose={onClose} layer="z-[100]">
      <ModalHeader title={many ? L(`Теги для вибраних треків (${items.length})`, `Tags of the selected tracks (${items.length})`) : L("Теги треку", "Tags of the track")} onClose={onClose} closeLabel={L("Закрити", "Close")} />
      {many ? (
        <ul className="max-h-24 space-y-0.5 overflow-y-auto text-xs text-ink-3">{items.map((it) => <li key={it.id} className="truncate">{displayName(it)}</li>)}</ul>
      ) : <p className="truncate text-xs text-ink-3">{displayName(items[0])}</p>}
      {tags.length === 0 ? (
        <p className="text-sm text-ink-3">{L("Тегів ще немає. Введіть назву нижче, щоб створити перший.", "There are no tags yet. Type a name below to make the first one.")}</p>
      ) : (
        <div className="flex flex-wrap gap-2" role="group" aria-label={L("Теги", "Tags")}>
          {tags.map((t) => {
            const n = count(t.id), all = n === items.length, some = n > 0 && !all;
            return (
              // a tag that only some have: a click gives it to all; a tag that all have: a click takes it off
              <button key={t.id} type="button" aria-pressed={all ? true : some ? "mixed" : false} onClick={() => onSet(ids, t.id, !all)}
                title={some ? L(`Є в ${n} з ${items.length}`, `On ${n} of ${items.length}`) : undefined}
                className={`${btn.chip(all)} rounded-full ${some ? "!border-dashed !border-accent" : ""}`}>
                {all && <Check className="icon-sm" />}{t.name}{some && <span className="font-mono text-ink-3">{n}/{items.length}</span>}
              </button>
            );
          })}
        </div>
      )}
      <NewTag lang={lang} value={draft} onValue={setDraft} autoFocus={items.every((it) => (it.tags ?? []).length === 0)}
        onCreate={(name) => { onCreateForItems(ids, name); setDraft(""); }} />
      <div className="flex justify-end"><button type="button" className={btn.cta} onClick={done}>{L("Готово", "Done")}</button></div>
    </Modal>
  );
}

/** All tags: rename, delete (the tag disappears from every track that had it) and make new ones. */
export function ManageTagsDialog(props: {
  lang: Lang; tags: PlaylistTag[]; counts: Record<string, number>;
  onCreate: (name: string) => void;
  onRename: (id: string, name: string) => boolean;
  onDelete: (id: string) => void;
  onClose: () => void;
}) {
  const { lang, tags, counts, onCreate, onRename, onDelete, onClose } = props;
  const L = (uk: string, en: string) => (lang === "en" ? en : uk);
  const [pending, setPending] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const commit = (t: PlaylistTag) => {
    const v = drafts[t.id];
    if (v !== undefined && v.trim() !== t.name) onRename(t.id, v);
    setDrafts((d) => { const { [t.id]: _drop, ...rest } = d; return rest; });
  };
  const doomed = tags.find((t) => t.id === pending);
  return (
    <Modal id="manage-tags-dialog" width="md" onClose={onClose} layer="z-[100]">
      <ModalHeader title={L("Керування тегами", "Manage tags")} onClose={onClose} closeLabel={L("Закрити", "Close")} />
      {tags.length === 0 && <p className="text-sm text-ink-3">{L("Тегів ще немає.", "There are no tags yet.")}</p>}
      <ul className="max-h-[50vh] space-y-2 overflow-y-auto">
        {tags.map((t) => (
          <li key={t.id} className="flex items-center gap-2">
            <input
              value={drafts[t.id] ?? t.name} maxLength={32} aria-label={L("Назва тегу", "Name of the tag")} className={field}
              onChange={(e) => setDrafts((d) => ({ ...d, [t.id]: e.target.value }))}
              onBlur={() => commit(t)} onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") setDrafts((d) => { const { [t.id]: _drop, ...rest } = d; return rest; }); }}
            />
            <span className="w-24 shrink-0 text-right text-xs text-ink-3">{L(`треків: ${counts[t.id] ?? 0}`, `tracks: ${counts[t.id] ?? 0}`)}</span>
            <button type="button" onClick={() => setPending(t.id)} title={L("Видалити тег", "Delete the tag")} aria-label={L("Видалити тег", "Delete the tag")}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-ink-3 hover:bg-rose-950/30 hover:text-rose-400 cursor-pointer">
              <Trash2 className="h-5 w-5" />
            </button>
          </li>
        ))}
      </ul>
      {doomed && (
        <div className="space-y-2 rounded-xl border border-rose-500/40 p-3" role="alert">
          <p className="text-sm">
            {L(`Видалити тег «${doomed.name}»? Його буде знято з усіх треків (${counts[doomed.id] ?? 0}).`, `Delete the tag “${doomed.name}”? It will be removed from all tracks (${counts[doomed.id] ?? 0}).`)}
          </p>
          <div className="flex justify-end gap-2">
            <button type="button" className={btn.neutral} onClick={() => setPending(null)}>{L("Скасувати", "Cancel")}</button>
            <button type="button" className={btn.danger} onClick={() => { onDelete(doomed.id); setPending(null); }}>{L("Видалити", "Delete")}</button>
          </div>
        </div>
      )}
      <NewTag lang={lang} value={newName} onValue={setNewName} onCreate={(n) => { onCreate(n); setNewName(""); }} />
      <div className="flex justify-end"><button type="button" className={btn.cta} onClick={() => { if (newName.trim()) onCreate(newName); onClose(); }}>{L("Готово", "Done")}</button></div>
    </Modal>
  );
}
