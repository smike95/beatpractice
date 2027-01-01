import React, { useEffect, useRef, useState, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import { PlaylistItem, PlaylistTag } from '../types';
import { Check, ChevronRight, Pin, PinOff, Plus, Search, Trash2, Music, Tag, X } from 'lucide-react';
import { CoverPlaceholder } from './CoverPlaceholder';
import { Language, translations } from '../i18n';
import { displayName } from '../player/usePlayer';
import { Marquee } from './Marquee';
import { Modal } from './ui/Modal';
import { formatBpmRange } from '../utils/bpm';
import { groupTracks, isNotAnalysed } from '../utils/trackGroups';
import { aboutTime, forecast } from '../utils/timeStats';
import { btn } from './ui/styles';
import { ManageTagsDialog, TrackTagsDialog } from './TagDialogs';

interface PlaylistPanelProps {
  playlist: PlaylistItem[];
  activeTrackId: string | null;
  isPlaying: boolean;
  /** tracks being analysed in the background while another track plays: id -> 0..1 */
  onAnalyse?: (ids: string[]) => void;       // starts the analysis of tracks that have none
  onCancelAnalysis?: (id: string, running: boolean) => void;   // stops the analysis of a track (a running one is asked about)
  bgProgress?: Record<string, number>;
  onSelectTrack: (item: PlaylistItem) => void;
  onRemoveTracks: (ids: string[], everything?: boolean) => void;
  onOpenAddFiles: () => void;
  onReorder: (from: number, to: number) => void;
  footer?: React.ReactNode;
  isSidebar?: boolean;
  lang?: Language;
  /** narrow strip: the emblem, the covers of the tracks and an arrow at the bottom */
  compact?: boolean;
  pinned?: boolean;
  onTogglePin?: () => void;
  onExpand?: () => void;
  /** tags of the tracks (all optional: without `tags` the panel has no tag controls) */
  tags?: PlaylistTag[];
  onSetTag?: (itemIds: string[], tagId: string, on: boolean) => void;
  onAddTagToItems?: (itemIds: string[], name: string) => void;
  onCreateTag?: (name: string) => void;
  onRenameTag?: (id: string, name: string) => boolean;
  onDeleteTag?: (id: string) => void;
  /** a tag shown as a saved list with its own order of the tracks */
  tagView?: string | null;
  onTagView?: (id: string | null) => void;
  viewList?: PlaylistItem[];
  onReorderInTag?: (from: number, to: number) => void;
  /** save the playlist or a tag as one library file (desktop) */
}


export const formatDuration = (seconds: number): string => {
  if (isNaN(seconds) || seconds <= 0) return '0:00';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
};

const formatTotalDuration = (seconds: number): string => {
  if (isNaN(seconds) || seconds <= 0) return '0:00';
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  if (hrs > 0) {
    return `${hrs} год ${mins} хв`;
  }
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
};

/** The place of a waiting track in the queue of analyses (the entries are kept in the order they were added). */
const queuePlace = (bg: Record<string, number>, id: string) => Object.keys(bg).filter((k) => bg[k] < 0).indexOf(id) + 1;

/** Is there anything that would be lost with "all data": an analysis, separated parts, loops or tags? */
const hasData = (it: PlaylistItem) => it.trackInfo.originalBpm > 0 || !!it.hasStems || it.loops.length > 0 || (it.tags?.length ?? 0) > 0
  || Object.values(it.modeLoops ?? {}).some((m) => m.loops.length > 0) || /\.beatpack$/i.test(it.path);

type SectionKey = 'new' | 'done';
const NEW_SHOWN = 2;   // the new tracks take all the room that is free in the list; when there is room for this many or less, this many are shown
const GAP = 4;         // between the cards, px (space-y-1)

export const PlaylistPanel: React.FC<PlaylistPanelProps> = ({
  playlist,
  activeTrackId,
  isPlaying,
  bgProgress,
  onCancelAnalysis,
  onAnalyse,
  onSelectTrack,
  onRemoveTracks,
  onOpenAddFiles,
  onReorder,
  footer,
  isSidebar = false,
  lang = 'uk',
  compact = false,
  pinned = false,
  onTogglePin,
  onExpand,
  tags,
  onSetTag,
  onAddTagToItems,
  onCreateTag,
  onRenameTag,
  onDeleteTag,
  tagView = null,
  onTagView,
  viewList,
  onReorderInTag,
}) => {
  const t = (key: keyof typeof translations.uk) => (translations[lang] || translations.uk)[key] || key;
  const containerClasses = isSidebar
    ? 'flex flex-col h-full w-full'
    : 'border rounded-2xl p-4 shadow-sm flex flex-col bg-surface border-line shadow-xl';

  // ---- reordering: a tile is pulled sideways out of the list and put into a new place (pointer events: HTML5 drag-and-drop
  // does not work reliably in the app window). Its place in the list moves with the pointer, so it is seen where it will land.
  const listRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const [drag, setDrag] = useState<{ id: string; section: SectionKey; from: number; to: number } | null>(null);
  const sectionRefs = useRef<Partial<Record<SectionKey, HTMLDivElement | null>>>({});
  const [allNew, setAllNew] = useState(false);
  const [room, setRoom] = useState(NEW_SHOWN);   // how many new tracks fit into the free part of the list
  const dragged = useRef(false);                 // the click that ends a drag must not open the track
  const endDrag = useRef<(() => void) | null>(null);
  useEffect(() => () => endDrag.current?.(), []);
  const [pendingDelete, setPendingDelete] = useState<PlaylistItem[] | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; id: string } | null>(null);
  useEffect(() => {
    if (!menu) return;
    const close = (e: Event) => { if (!(e.target as Element | null)?.closest?.('#track-menu')) setMenu(null); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(null); };
    document.addEventListener('pointerdown', close, true);
    document.addEventListener('keydown', key);
    window.addEventListener('blur', close);
    window.addEventListener('scroll', close, true);
    return () => { document.removeEventListener('pointerdown', close, true); document.removeEventListener('keydown', key); window.removeEventListener('blur', close); window.removeEventListener('scroll', close, true); };
  }, [menu]);

  // the list that is shown: the whole playlist, or the tracks of the chosen tag in the order they have inside that tag
  const inTagView = !!tagView && !!viewList && !!onReorderInTag;
  const base = inTagView ? viewList! : playlist;
  const onCardDown = (e: React.PointerEvent<HTMLDivElement>, id: string, section: SectionKey, from: number, items: PlaylistItem[]) => {
    dragged.current = false;
    if (e.button !== 0 || query.trim() !== '' || (e.target as Element).closest('button')) return;
    const el = e.currentTarget, x0 = e.clientX, y0 = e.clientY, pointer = e.pointerId;
    const box = el.getBoundingClientRect();
    let ghost: HTMLElement | null = null, to = from;
    const others = items.filter((it) => it.id !== id);   // a card moves inside its own section
    const place = (y: number) => {
      const holder = sectionRefs.current[section];
      if (!holder) return from;
      // counted from the heights of the other tiles, not from where they are now: the moving gap must not push the target back and forth
      let top = holder.getBoundingClientRect().top, n = 0;
      for (const it of others) {
        const h = itemRefs.current[it.id]?.offsetHeight ?? box.height;
        if (y > top + h / 2) n++;
        top += h + GAP + (it.id === activeTrackId ? 12 : 0);   // the open track stands a little apart
      }
      return n;
    };
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointer) return;
      const dx = ev.clientX - x0, dy = ev.clientY - y0;
      if (!ghost) {
        if (Math.abs(dx) < 14 || Math.abs(dx) < Math.abs(dy)) return;      // only a pull to the side takes the tile out
        dragged.current = true;
        ghost = el.cloneNode(true) as HTMLElement;
        ghost.removeAttribute('id');
        Object.assign(ghost.style, { position: 'fixed', left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, margin: '0', zIndex: '200', pointerEvents: 'none', boxShadow: '0 12px 32px rgba(0,0,0,.4)' });
        ghost.classList.add('bg-control');
        document.body.appendChild(ghost);
      }
      ev.preventDefault();
      ghost.style.transform = `translate(${dx}px, ${dy}px) rotate(1.5deg)`;
      const list = listRef.current;
      if (list) {
        const r = list.getBoundingClientRect();
        if (ev.clientY < r.top + 24) list.scrollTop -= 14;
        else if (ev.clientY > r.bottom - 24) list.scrollTop += 14;
      }
      to = place(ev.clientY);
      setDrag({ id, section, from, to });
    };
    const stop = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', stop);
      window.removeEventListener('keydown', esc);
      ghost?.remove();
      ghost = null;
      endDrag.current = null;
      setDrag(null);
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== pointer) return;
      const moved = !!ghost && to !== from;
      stop();
      // the places inside the section, turned into the places in the whole list
      if (moved) (inTagView ? onReorderInTag! : onReorder)(base.findIndex((it) => it.id === items[from].id), base.findIndex((it) => it.id === items[to].id));
    };
    const esc = (ev: KeyboardEvent) => { if (ev.key === 'Escape') stop(); };
    endDrag.current?.();
    endDrag.current = stop;
    window.addEventListener('pointermove', move, { passive: false });
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', stop);
    window.addEventListener('keydown', esc);
  };

  // ---- search: the list is filtered while typing; Enter / the button opens the first track found ----
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const anchor = useRef<string | null>(null);
  const q = query.trim().toLowerCase();
  // ---- tags: filter chips (a track must have all the chosen tags), the dialogs ----
  const hasTags = !!tags && !!onSetTag && !!onAddTagToItems && !!onCreateTag && !!onRenameTag && !!onDeleteTag;
  const [tagIds, setTagIds] = useState<string[] | null>(null);   // the tracks whose tags are being edited
  const [manageTags, setManageTags] = useState(false);
  const allTags = tags ?? [];
  const tagName = (id: string) => allTags.find((t) => t.id === id)?.name;
  const tagCounts: Record<string, number> = {};
  playlist.forEach((it) => (it.tags ?? []).forEach((id) => { tagCounts[id] = (tagCounts[id] ?? 0) + 1; }));
  const filtered = q !== '';
  const visible = groupTracks(base)
    .filter((item) => q === '' || displayName(item).toLowerCase().includes(q))
    .map((item) => ({ item }));
  // another list is shown: the choice made in the old one is dropped
  useEffect(() => { setSelected([]); }, [query, tagView]);
  // Esc closes what is on top first. The listener hears the key before the menu and the windows do, while they are still open.
  const onTop = useRef(false);
  onTop.current = !!(pendingDelete || tagIds || menu || manageTags);
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !onTop.current) setSelected([]); };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, []);
  // two sections: still to be analysed, and analysed. The first is folded (not while searching and not in the list of a tag: there all is shown)
  const sections = (['new', 'done'] as SectionKey[]).map((key) => {
    const all = visible.map((v) => v.item).filter((it) => isNotAnalysed(it) === (key === 'new'));
    const foldable = key === 'new' && !filtered && !inTagView && all.length > NEW_SHOWN;
    let items = all;
    if (foldable && !allNew && all.length > room) {
      items = all.slice(0, room);
      // the open track stays in sight: it takes the last place
      const open = all.find((it) => it.id === activeTrackId);
      if (open && !items.includes(open)) items = [...items.slice(0, -1), open];
    }
    return { key, all, items, foldable: foldable && all.length > room };
  }).filter((sec) => sec.all.length > 0);
  // The free room: the height of the list less everything that is not a new track (the headings, the analysed tracks, the button).
  const [listHeight, setListHeight] = useState(0);
  useEffect(() => {
    const el = listRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(() => setListHeight(el.clientHeight));
    watch.observe(el);
    return () => watch.disconnect();
  }, [compact]);
  useLayoutEffect(() => {
    const list = listRef.current, holder = sectionRefs.current.new;
    if (!list || !holder || drag) return;
    const card = holder.querySelector<HTMLElement>('[id^="playlist-item-"]:not([aria-current="true"])') ?? (holder.firstElementChild as HTMLElement | null);
    if (!card) return;
    const parts = Array.from(list.children) as HTMLElement[];
    const top = parts[0].getBoundingClientRect().top, bottom = parts[parts.length - 1].getBoundingClientRect().bottom;
    const rest = bottom - top - holder.offsetHeight + (holder.parentElement!.querySelector('#btn-toggle-new') ? 0 : 36);   // 36 = the button that will be needed
    const free = list.clientHeight - rest - 8 - 12;                       // the list's own padding, the open track's margins
    const fits = Math.floor((free + GAP) / (card.offsetHeight + GAP));
    setRoom(Math.max(NEW_SHOWN, fits));
  }, [listHeight, playlist, activeTrackId, query, viewList, allNew, drag, room, lang, compact]);
  // the order on the screen: what Shift takes
  const onScreen = sections.flatMap((sec) => sec.items.map((it) => it.id));
  const onCardClick = (e: React.MouseEvent, item: PlaylistItem) => {
    const toggle = e.ctrlKey || e.metaKey;
    if (!toggle && !e.shiftKey) { setSelected([]); anchor.current = item.id; onSelectTrack(item); return; }
    // the open track counts as chosen when a choice begins
    const start = selected.length ? selected : activeTrackId && onScreen.includes(activeTrackId) ? [activeTrackId] : [];
    if (e.shiftKey) {
      const from = onScreen.indexOf(anchor.current && onScreen.includes(anchor.current) ? anchor.current : start[0] ?? item.id), to = onScreen.indexOf(item.id);
      const stretch = onScreen.slice(Math.min(from, to), Math.max(from, to) + 1);
      setSelected(toggle ? Array.from(new Set([...start, ...stretch])) : stretch);
    } else {
      setSelected(start.includes(item.id) ? start.filter((id) => id !== item.id) : [...start, item.id]);
      anchor.current = item.id;
    }
  };
  const waiting = playlist.filter((it) => isNotAnalysed(it) && !(bgProgress && it.id in bgProgress));
  const submitSearch = (e: React.FormEvent) => {
    e.preventDefault();
    if (q !== '' && visible.length > 0) onSelectTrack(visible[0].item);
  };
  const coverOf = (item: PlaylistItem, isActive: boolean, size: string) =>
    item.cover ? (
      <img src={item.cover} alt="" className={`${size} rounded-md object-cover shrink-0 ${isActive ? 'ring-2 ring-accent' : ''}`} />
    ) : (
      <CoverPlaceholder className={size} active={isActive} />
    );

  // the dialogs (tags, delete) are drawn in both states of the panel: if they lived only in the open one, folding the strip under a dialog
  // would hide it and hovering the strip would bring it back, in a loop
  const menuItem = 'flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-ink hover:bg-control cursor-pointer';
  const menuTrack = menu ? playlist.find((it) => it.id === menu.id) : undefined;
  // the cover and what is known of a track: the same in the list and in the question about deleting it
  const trackBody = (item: PlaylistItem, isActive: boolean) => (
                <div className="marquee-host flex items-center gap-1.5 min-w-0 flex-1">
                  {/* Play or active animated icon */}
                  {item.cover ? (
                    <img src={item.cover} alt="" className={`w-10 h-10 rounded-md object-cover shrink-0 ${isActive ? 'ring-2 ring-accent' : ''}`} />
                  ) : (
                  <CoverPlaceholder className="w-10 h-10" active={isActive}>
                    {isActive && isPlaying ? (
                      <div className="flex items-end gap-0.5 h-4">
                        <span className="w-0.5 bg-current rounded-full animate-bounce h-4" />
                        <span className="w-0.5 bg-current rounded-full animate-bounce h-2.5 [animation-delay:0.15s]" />
                        <span className="w-0.5 bg-current rounded-full animate-bounce h-4 [animation-delay:0.3s]" />
                      </div>
                    ) : undefined}
                  </CoverPlaceholder>
                  )}

                  {/* Song Details */}
                  <div className="min-w-0 flex-1">
                    <p className={`text-xs text-ink ${isActive ? 'font-black' : 'font-bold'}`}>
                      <Marquee onHover text={displayName(item)} />
                    </p>
                    <div className="flex flex-nowrap items-center gap-1.5 text-xs mt-0.5 font-mono whitespace-nowrap text-ink-3">
                      {bgProgress && item.id in bgProgress ? (
                        <span className="font-semibold text-accent-text">
                          {(bgProgress[item.id] ?? 0) < 0
                            ? (lang === 'en' ? `No. ${queuePlace(bgProgress, item.id)} in the queue` : `№${queuePlace(bgProgress, item.id)} в черзі`)
                            : `${lang === 'en' ? 'Analysis' : 'Аналіз'}: ${Math.round((bgProgress[item.id] ?? 0) * 100)}%`}
                        </span>
                      ) : item.trackInfo.originalBpm > 0 ? (
                        <>
                          <span>{formatDuration(item.trackInfo.duration)}</span>
                          <span>•</span>
                          <span className={`font-semibold ${isActive ? 'font-bold text-ink-2' : 'text-ink-3'}`}>
                            {formatBpmRange(item.trackInfo.bpmMin, item.trackInfo.bpmMax, item.trackInfo.originalBpmExact ?? item.trackInfo.originalBpm)}
                          </span>
                          <span>•</span>
                          <span className="truncate">{item.trackInfo.meters && item.trackInfo.meters.length > 1 ? item.trackInfo.meters.join(', ') : item.trackInfo.timeSignature}</span>
                        </>
                      ) : item.trackInfo.duration > 0 ? (
                        <span>{formatDuration(item.trackInfo.duration)}</span>
                      ) : (
                        <span aria-hidden="true">&nbsp;</span>
                      )}
                    </div>
                    {hasTags && (item.tags ?? []).some((id) => tagName(id)) && (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {(item.tags ?? []).map((id) => tagName(id) && (
                          <span key={id} className="rounded-full bg-accent/15 px-2 py-px text-xs font-semibold leading-4 text-accent-text">{tagName(id)}</span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
  );
  // ---- several tracks at once: Ctrl (⌘) + click adds or takes one, Shift + click takes the whole stretch on the screen ----
  const chosen = playlist.filter((it) => selected.includes(it.id));
  const isMany = (id: string) => selected.length > 1 && selected.includes(id);
  const targetsOf = (item: PlaylistItem) => (isMany(item.id) ? chosen : [item]);
  const askDelete = (item: PlaylistItem) => { if (!isMany(item.id)) setSelected([]); setPendingDelete(targetsOf(item)); };

  const dialogs = (
    <>
      {menu && menuTrack && createPortal(
        <div id="track-menu" role="menu" style={{ left: Math.max(8, Math.min(menu.x, window.innerWidth - 200)), top: Math.max(8, Math.min(menu.y, window.innerHeight - 100)) }}
          className="fixed z-[95] min-w-44 rounded-xl border border-outline bg-surface py-1 shadow-2xl">
          {hasTags && (
            <button type="button" role="menuitem" autoFocus className={menuItem} onClick={() => { setTagIds(targetsOf(menuTrack).map((it) => it.id)); setMenu(null); }}>
              <Tag className="w-4 h-4" />{lang === 'en' ? 'Add a tag' : 'Додати тег'}{isMany(menuTrack.id) && ` (${chosen.length})`}
            </button>
          )}
          <button type="button" role="menuitem" className={menuItem} onClick={() => { askDelete(menuTrack); setMenu(null); }}>
            <Trash2 className="w-4 h-4 text-rose-500" />{lang === 'en' ? 'Delete' : 'Видалити'}{isMany(menuTrack.id) && ` (${chosen.length})`}
          </button>
        </div>,
        document.body
      )}
      {pendingDelete && createPortal(
        <Modal id="confirm-delete-track" role="alertdialog" width="md" layer="z-[100]" onClose={() => setPendingDelete(null)}>
          <p className="text-base font-bold">{pendingDelete.length > 1
            ? (lang === 'en' ? `Delete the selected tracks (${pendingDelete.length})?` : `Видалити вибрані треки (${pendingDelete.length})?`)
            : (lang === 'en' ? 'Delete this track?' : 'Видалити цей трек?')}</p>
          <div className="max-h-[36vh] space-y-1 overflow-y-auto">
            {pendingDelete.map((it) => (
              <div key={it.id} className="flex items-center gap-2 rounded-xl border border-line bg-canvas/60 p-2">{trackBody(it, false)}</div>
            ))}
          </div>
          {pendingDelete.some(hasData) ? (
            <div className="space-y-1.5 text-xs text-ink-3">
              <p><b className="text-ink-2">{lang === 'en' ? 'From the playlist only' : 'Лише з плейліста'}</b>{lang === 'en' ? ' — the analysis, loops and tags are kept and come back when the file is added again.' : ' — розпізнавання, цикли й теги збережуться і повернуться, якщо додати файл знову.'}</p>
              <p><b className="text-ink-2">{lang === 'en' ? 'Delete all data' : 'Видалити всі дані'}</b>{lang === 'en' ? ' — the analysis, separated parts, loops and tags are deleted.' : ' — розпізнавання, партії, цикли й теги буде стерто.'}</p>
              <p>{pendingDelete.length > 1 ? (lang === 'en' ? 'The audio files themselves stay on the disk.' : 'Самі аудіофайли на диску залишаться.') : (lang === 'en' ? 'The audio file itself stays on the disk.' : 'Сам аудіофайл на диску залишиться.')}</p>
            </div>
          ) : (
            <p className="text-xs text-ink-3">{pendingDelete.length > 1 ? (lang === 'en' ? 'The audio files themselves stay on the disk.' : 'Самі аудіофайли на диску залишаться.') : (lang === 'en' ? 'The audio file itself stays on the disk.' : 'Сам аудіофайл на диску залишиться.')}</p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <button className={btn.neutral} onClick={() => setPendingDelete(null)}>{lang === 'en' ? 'Cancel' : 'Скасувати'}</button>
            {(pendingDelete.some(hasData) ? [false, true] : [false]).map((everything) => {
              const simple = !pendingDelete.some(hasData);
              return (
                <button key={String(everything)} id={simple ? 'btn-delete-track' : everything ? 'btn-delete-all-data' : 'btn-delete-from-playlist'} autoFocus={!everything}
                  className={everything || simple ? btn.danger : btn.primary}
                  onClick={() => { const ids = pendingDelete.map((it) => it.id); setPendingDelete(null); setSelected([]); onRemoveTracks(ids, everything); }}>
                  {simple ? (lang === 'en' ? 'Delete' : 'Видалити') : everything ? (lang === 'en' ? 'Delete all data' : 'Видалити всі дані') : (lang === 'en' ? 'From the playlist only' : 'Лише з плейліста')}
                </button>
              );
            })}
          </div>
        </Modal>,
        document.body
      )}
      {hasTags && tagIds && playlist.some((it) => tagIds.includes(it.id)) && createPortal(
        <TrackTagsDialog lang={lang === 'en' ? 'en' : 'uk'} items={playlist.filter((it) => tagIds.includes(it.id))} tags={allTags}
          onSet={onSetTag!} onCreateForItems={onAddTagToItems!} onClose={() => setTagIds(null)} />,
        document.body
      )}
      {hasTags && manageTags && createPortal(
        <ManageTagsDialog lang={lang === 'en' ? 'en' : 'uk'} tags={allTags} counts={tagCounts}
          onCreate={(n) => { onCreateTag!(n); }} onRename={onRenameTag!} onDelete={onDeleteTag!} onClose={() => setManageTags(false)} />,
        document.body
      )}
    </>
  );

  if (compact) {
    return (
      <div id="playlist-panel" className="flex h-full w-full flex-col items-center">
        <div className="mac-top-space" data-tauri-drag-region />
        <div className="shrink-0 h-2" data-tauri-drag-region />
        <div className="shrink-0 pb-2 text-center text-[11px] font-black leading-[1.05] tracking-tight text-ink pointer-events-none select-none" data-tauri-drag-region aria-label="BeatPractice">
          Beat<br />Practice
        </div>
        <div className="-mx-3 flex min-h-0 flex-1 flex-col items-center gap-1 overflow-y-auto py-1" style={{ width: 'calc(100% + 1.5rem)' }}>
          {groupTracks(base).map((item) => {
            const isActive = item.id === activeTrackId;
            return (
              <button key={item.id} type="button" onClick={() => onSelectTrack(item)} title={displayName(item)} aria-label={displayName(item)} aria-current={isActive ? 'true' : undefined}
                className={`relative shrink-0 rounded-xl p-1 cursor-pointer ${isActive ? 'my-1.5 bg-accent/20' : ''}`}>
                {coverOf(item, isActive, 'w-10 h-10')}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          id="btn-expand-playlist"
          onClick={onExpand}
          title={lang === 'en' ? 'Show the playlist' : 'Показати плейліст'}
          aria-label={lang === 'en' ? 'Show the playlist' : 'Показати плейліст'}
          className="mt-2 shrink-0 w-10 h-10 flex items-center justify-center rounded-xl text-ink-2 hover:text-ink hover:bg-control cursor-pointer"
        >
          <ChevronRight className="w-6 h-6" />
        </button>
        {dialogs}
      </div>
    );
  }

  return (
    <div id="playlist-panel" className={containerClasses}>
      {/* Emblem and name (left), the pin (right) */}
      <div className="mac-top-space" data-tauri-drag-region />
      <div className="flex items-center gap-2 shrink-0 -mt-2" data-tauri-drag-region>
        <span className="flex-1 min-w-0 truncate text-left text-2xl font-black tracking-tight pointer-events-none text-ink">BeatPractice</span>
        {onTogglePin && (
          <button
            type="button"
            id="btn-pin-playlist"
            onClick={onTogglePin}
            aria-pressed={pinned}
            title={pinned ? (lang === 'en' ? 'Unpin: the playlist folds into a strip' : 'Відкріпити: плейліст згортається у смугу') : (lang === 'en' ? 'Pin: keep the playlist open' : 'Закріпити: плейліст завжди відкритий')}
            aria-label={pinned ? (lang === 'en' ? 'Unpin the playlist' : 'Відкріпити плейліст') : (lang === 'en' ? 'Pin the playlist' : 'Закріпити плейліст')}
            className={`w-6 h-6 shrink-0 flex items-center justify-center rounded-md cursor-pointer transition-colors ${pinned ? 'text-ink' : 'text-ink-3 hover:text-ink'}`}
          >
            {pinned ? <Pin className="icon-xs" /> : <PinOff className="icon-xs" />}
          </button>
        )}
      </div>

      {/* Search (live) with its button, and adding tracks */}
      <form onSubmit={submitSearch} role="search" className="flex items-center gap-2 mt-3 shrink-0">
        <div className="relative flex-1 min-w-0">
          <input
            id="playlist-search"
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape') setQuery(''); }}
            placeholder={lang === 'en' ? 'Search the playlist' : 'Пошук у плейлісті'}
            aria-label={lang === 'en' ? 'Search the playlist' : 'Пошук у плейлісті'}
            className={`h-10 w-full rounded-lg border border-outline bg-canvas pr-8 text-sm text-ink placeholder:text-ink-4 ${query === '' ? 'pl-9' : 'pl-3'}`}
          />
          {query === '' && <Search className="icon-sm pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-4" aria-hidden="true" />}
          {query !== '' && (
            <button type="button" onClick={() => setQuery('')} title={lang === 'en' ? 'Clear' : 'Очистити'} aria-label={lang === 'en' ? 'Clear' : 'Очистити'}
              className="absolute right-1 top-1/2 -translate-y-1/2 w-7 h-7 flex items-center justify-center rounded-md text-ink-3 hover:text-ink cursor-pointer">
              <X className="icon-sm" />
            </button>
          )}
        </div>
        <button
          type="button"
          id="btn-add-more-tracks"
          onClick={onOpenAddFiles}
          className="h-10 px-3 shrink-0 text-xs font-semibold bg-control hover:bg-control-hover active:bg-surface text-ink rounded-lg flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
          title={t('addTrack')}
        >
          <Plus className="w-5 h-5" />
          <span className="whitespace-nowrap">{t('addTrack')}</span>
        </button>
      </form>

      {((hasTags && (playlist.length > 0 || allTags.length > 0)) || playlist.length > 0) && (
        <div className="mt-2 flex shrink-0 flex-wrap items-center gap-1.5" role="group" aria-label={lang === 'en' ? 'Filter by tags' : 'Фільтр за тегами'}>
          {hasTags && allTags.map((tg) => (
            <button key={tg.id} type="button" aria-pressed={tagView === tg.id}
              onClick={() => onTagView?.(tagView === tg.id ? null : tg.id)}
              // the same look as on the cards of the tracks; the chosen one is filled
              className={`cursor-pointer rounded-full px-2.5 py-1 text-xs font-semibold leading-4 ${tagView === tg.id ? 'bg-accent text-accent-on' : 'bg-accent/15 text-accent-text hover:bg-accent/25'}`}>
              {tg.name}
            </button>
          ))}
          {hasTags && (
            <button type="button" id="btn-manage-tags" onClick={() => setManageTags(true)}
              title={lang === 'en' ? 'Manage tags' : 'Керувати тегами'} aria-label={lang === 'en' ? 'Manage tags' : 'Керувати тегами'}
              className="inline-flex h-7 items-center gap-1 rounded-full px-2 text-xs font-semibold text-ink-3 hover:bg-control hover:text-ink cursor-pointer">
              <Tag className="icon-sm" />{lang === 'en' ? 'Tags' : 'Теги'}
            </button>
          )}
        </div>
      )}

      {inTagView && (
        <p className="mt-1.5 shrink-0 text-xs text-ink-3">
          {lang === 'en'
            ? `List of the tag “${tagName(tagView!) ?? ''}”. The order of the filtered tracks does not affect the order in the main playlist.`
            : `Список тегу «${tagName(tagView!) ?? ''}». Порядок відфільтрованих треків не впливає на порядок в основному плейлісті.`}
        </p>
      )}

      {/* Track List */}
      <div ref={listRef} className="flex-1 min-h-0 overflow-y-auto mt-3 -mx-2 px-2 py-1 space-y-3">
        {playlist.length === 0 ? (
          <div
            onClick={onOpenAddFiles}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onOpenAddFiles(); } }}
            className="group border-2 border-dashed rounded-xl p-5 text-center cursor-pointer transition-colors group mt-2 border-line/90 hover:border-outline bg-canvas/40 hover:bg-surface/40"
          >
            <Music className="w-6 h-6 mx-auto mb-1.5 transition-colors text-ink-4 group-hover:text-ink-2" />
            <p className="text-xs font-semibold text-ink-2 group-hover:text-ink">
              {t('emptyPlaylist')}
            </p>
            <p className="text-xs text-ink-3 mt-0.5">
              {t('emptyPlaylistSub')}
            </p>
          </div>
        ) : (
          visible.length === 0 ? (
            <p className="px-2 py-4 text-center text-xs text-ink-3">{lang === 'en' ? 'Nothing found' : 'Нічого не знайдено'}</p>
          ) : sections.map((sec) => {
            const cards = [...sec.items];
            // while a tile is carried, the list already shows it in its new place
            if (drag && drag.section === sec.key && !filtered) {
              const [moved] = cards.splice(drag.from, 1);
              if (moved) cards.splice(drag.to, 0, moved);
            }
            const heading = sec.key === 'new' ? (lang === 'en' ? 'New' : 'Нові') : (lang === 'en' ? 'My songs' : 'Мої пісні');
            return (
              <section key={sec.key} id={`playlist-section-${sec.key}`} aria-label={heading}>
                <div className="mb-1 flex min-h-8 items-center justify-between gap-2 px-1">
                  <h2 className="text-xs font-bold uppercase tracking-wide text-ink-3">{heading} <span className="ml-1 font-mono text-ink">{sec.all.length}</span></h2>
                  {sec.key === 'new' && onAnalyse && waiting.length > 1 && (
                    <button type="button" id="btn-analyse-all" onClick={() => onAnalyse(waiting.map((it) => it.id))}
                      className="shrink-0 rounded-lg border border-outline bg-control px-2.5 py-1.5 text-xs font-semibold text-ink hover:border-accent cursor-pointer">
                      {lang === 'en' ? `Analyse all (${waiting.length})` : `Розпізнати всі (${waiting.length})`}
                      {(() => { const t = forecast('analysis', waiting.map((it) => it.trackInfo.duration)); return t === null ? null : <span className="ml-1 font-normal text-ink-3">· {aboutTime(t, lang === 'en')}</span>; })()}
                    </button>
                  )}
                  {/* the queue is at work: what is left of it */}
                  {sec.key === 'new' && waiting.length <= 1 && (() => {
                    const queued = playlist.filter((it) => bgProgress && it.id in bgProgress);
                    const t = queued.length > 1 ? forecast('analysis', queued.map((it) => it.trackInfo.duration * (1 - Math.max(0, bgProgress![it.id])))) : null;
                    return t === null ? null : <span id="analysis-left" className="shrink-0 text-xs text-ink-3">{lang === 'en' ? 'left' : 'лишилось'} {aboutTime(t, lang === 'en')}</span>;
                  })()}
                </div>
                <div ref={(el) => { sectionRefs.current[sec.key] = el; }} className="space-y-1">
                  {cards.map((item) => {
            const index = sec.items.indexOf(item);
            const isActive = item.id === activeTrackId;
            return (
              <div
                key={item.id}
                ref={(el) => { itemRefs.current[item.id] = el; }}
                id={`playlist-item-${item.id}`}
                onClick={(e) => { if (!dragged.current) onCardClick(e, item); dragged.current = false; }}
                onPointerDown={(e) => { if (!e.ctrlKey && !e.metaKey && !e.shiftKey) onCardDown(e, item.id, sec.key, index, sec.items); }}
                onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, id: item.id }); }}
                onDragStart={(e) => e.preventDefault()}
                style={{ touchAction: 'pan-y' }}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onSelectTrack(item); } else if (e.key === 'Delete') askDelete(item); }}
                aria-current={isActive ? 'true' : undefined}
                data-selected={selected.includes(item.id) ? 'true' : undefined}
                className={`relative isolate overflow-hidden p-2 rounded-xl border transition-all cursor-pointer flex items-center justify-between gap-2 select-none ${
                  drag?.id === item.id ? 'opacity-40 !border-accent border-dashed ' : ''}${selected.includes(item.id) ? '!border-accent !bg-accent/20 ' : ''}${isActive
                    ? '!my-2.5 first:!mt-0 border-accent bg-accent/10 text-ink'
                    : 'bg-canvas/60 hover:bg-control/60 border-line hover:border-outline text-ink-2'
                }`}
              >
                  {/* while a track is analysed, a light fill spreads over its tile from the left (behind the text) */}
                  {(bgProgress?.[item.id] ?? -1) >= 0 && (
                    <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-0 -z-10 bg-accent/15 transition-[width] duration-500"
                      style={{ width: `${Math.round(bgProgress![item.id] * 100)}%` }} />
                  )}
                {/* a tick on the cover tells a chosen track from the open one */}
                {selected.includes(item.id) && (
                  <span aria-hidden="true" className="pointer-events-none absolute left-1 top-1 z-10 flex h-4 w-4 items-center justify-center rounded-full bg-accent text-accent-on shadow"><Check className="h-3 w-3" /></span>
                )}
                {trackBody(item, isActive)}
                {onAnalyse && isNotAnalysed(item) && !(bgProgress && item.id in bgProgress) && (
                  <button type="button" id={`analyse-${item.id}`}
                    onClick={(e) => { e.stopPropagation(); onAnalyse([item.id]); }}
                    onPointerDown={(e) => e.stopPropagation()}
                    className="relative z-20 shrink-0 rounded-lg border border-outline bg-control px-2.5 py-2 sm:py-1.5 text-xs font-semibold text-ink hover:border-accent cursor-pointer">
                    {lang === 'en' ? 'Analyse' : 'Розпізнати'}
                  </button>
                )}
                {onCancelAnalysis && bgProgress && item.id in bgProgress && (
                  <button type="button" id={`cancel-analysis-${item.id}`}
                    onClick={(e) => { e.stopPropagation(); onCancelAnalysis(item.id, (bgProgress[item.id] ?? -1) >= 0); }}
                    onPointerDown={(e) => e.stopPropagation()}
                    className="relative z-20 shrink-0 rounded-lg px-2.5 py-2 sm:py-1.5 text-xs font-semibold text-ink-3 hover:bg-control hover:text-ink cursor-pointer">
                    {lang === 'en' ? 'Cancel' : 'Скасувати'}
                  </button>
                )}

              </div>
            );
                  })}
                </div>
                {sec.foldable && (
                  <button type="button" id="btn-toggle-new" aria-expanded={allNew} onClick={() => setAllNew((v) => !v)}
                    className="mt-1 w-full rounded-lg px-3 py-1.5 text-xs font-semibold text-ink-2 hover:bg-control hover:text-ink cursor-pointer">
                    {allNew ? (lang === 'en' ? 'Show less' : 'Згорнути') : (lang === 'en' ? `Show ${sec.all.length - sec.items.length} more` : `Показати ще ${sec.all.length - sec.items.length}`)}
                  </button>
                )}
              </section>
            );
          })
        )}
      </div>

      {/* Bottom Summary Divider & Track Count / Total Duration */}
      <div
        id="playlist-bottom-summary"
        className="pt-3 mt-2 border-t shrink-0 grid h-10 grid-cols-2 items-center text-xs select-none px-1 border-line text-ink-3"
      >
        {selected.length > 0 ? (
          <div id="selection-bar" className="col-span-2 flex items-center gap-1.5" role="group" aria-label={lang === 'en' ? 'Selected tracks' : 'Вибрані треки'}>
            <span className="mr-auto" aria-live="polite">{lang === 'en' ? 'Selected:' : 'Вибрано:'} <b className="font-mono text-ink">{chosen.length}</b></span>
            {hasTags && (
              <button type="button" id="btn-selection-tags" onClick={() => setTagIds(chosen.map((it) => it.id))} className="inline-flex h-7 items-center gap-1 rounded-lg bg-control px-2 font-semibold text-ink hover:bg-control-hover cursor-pointer">
                <Tag className="icon-sm" />{lang === 'en' ? 'Tags' : 'Теги'}
              </button>
            )}
            <button type="button" id="btn-selection-delete" onClick={() => setPendingDelete(chosen)} className="inline-flex h-7 items-center gap-1 rounded-lg bg-control px-2 font-semibold text-ink hover:bg-control-hover cursor-pointer">
              <Trash2 className="icon-sm text-rose-500" />{lang === 'en' ? 'Delete' : 'Видалити'}
            </button>
            <button type="button" onClick={() => setSelected([])} title={lang === 'en' ? 'Clear the selection (Esc)' : 'Зняти вибір (Esc)'} aria-label={lang === 'en' ? 'Clear the selection' : 'Зняти вибір'}
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-ink-3 hover:bg-control hover:text-ink cursor-pointer">
              <X className="icon-sm" />
            </button>
          </div>
        ) : (<>
        <div className="flex items-center gap-1.5 justify-self-start">
          <span>Треків:</span>
          {/* a tag shown: how many tracks have it (no total); a search: found / all */}
          <span className="font-bold font-mono text-ink-2">{inTagView ? visible.length : filtered ? `${visible.length} / ${playlist.length}` : playlist.length}</span>
        </div>

        {/* the time of the tracks that are shown */}
        <div className="flex items-center gap-1.5 justify-self-end">
          <span>Час:</span>
          <span className="font-bold font-mono text-ink-2">
            {formatTotalDuration(visible.reduce((acc, { item }) => acc + (item.trackInfo?.duration || 0), 0))}
          </span>
        </div>
        </>)}
      </div>

      {footer && <div className="pt-3 mt-3 border-t shrink-0 border-line">{footer}</div>}

      {dialogs}

    </div>
  );
};
