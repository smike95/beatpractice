import { useEffect, useState } from "react";
import { Settings } from "lucide-react";
import { loadLookupEnabled, saveLookupEnabled } from "../utils/trackLookup";
import type { Language } from "../i18n";
import { deezerEnabled, saveDeezerEnabled } from "../utils/catalogs";
import type { Plugin } from "../core";
import type { ThemeMode } from "../types";
import { Modal, ModalHeader } from "./ui/Modal";
import { Segmented } from "./ui/Segmented";
import { AccentPicker } from "./AccentPicker";
import { btn } from "./ui/styles";
import { Switch } from "./Switch";
import type { AccentChoice } from "../utils/accent";
import { FONTS, applyAppFont, loadFontId, preloadAllFonts, saveFontId } from "../utils/appFont";

/** The languages of the interface. Up to three are shown as a switch; with more, the setting becomes a drop-down list. */
export const LANGUAGES: { id: Language; label: string }[] = [
  { id: "uk", label: "Українська" },
  { id: "en", label: "English" },
];

/** Everything that is a setting of the interface and not of a track: theme, accent colour, language. */
export function SettingsDialog(props: {
  lang: Language;
  isDark: boolean;
  themeMode: ThemeMode;
  onTheme: (m: ThemeMode) => void;
  accent: AccentChoice;
  onAccent: (a: AccentChoice) => void;
  onLang: (l: Language) => void;
  onClose: () => void;
  scale?: { value: number; options: number[]; set: (v: number) => void };
  plugins?: { list: Plugin[]; busy: boolean; install: () => void; remove: (id: string) => void };
}) {
  const { lang, isDark, themeMode, onTheme, accent, onAccent, onLang, onClose, plugins, scale } = props;
  const L = (uk: string, en: string) => (lang === "en" ? en : uk);
  const label = "text-sm font-semibold text-ink";
  const [lookup, setLookup] = useState(loadLookupEnabled);
  const [useDeezer, setUseDeezer] = useState(deezerEnabled);
  const [fontId, setFontId] = useState(loadFontId);
  useEffect(() => { preloadAllFonts(); }, []);                       // so that every name below can be shown in its own typeface
  const chooseFont = (id: string) => { setFontId(id); saveFontId(id); void applyAppFont(id); };

  return (
    <Modal id="settings-dialog" width="md" onClose={onClose}>
      <ModalHeader title={<span className="inline-flex items-center gap-2"><Settings className="h-6 w-6" />{L("Налаштування", "Settings")}</span>} onClose={onClose} closeLabel={L("Закрити", "Close")} />

      <div className="space-y-2">
        <div className={label}>{L("Тема", "Theme")}</div>
        <Segmented fill id="settings-theme" ariaLabel={L("Тема", "Theme")} value={themeMode} onChange={onTheme}
          options={[
            { value: "system", label: L("Як у системі", "System") },
            { value: "light", label: L("Світла", "Light") },
            { value: "dark", label: L("Темна", "Dark") },
          ]} />
      </div>

      <div className="space-y-2">
        <div className={label}>{L("Колір", "Colour")}</div>
        {!accent.separate ? (
          <AccentPicker field lang={lang} isDark={isDark} value={accent.both} onChange={(id) => onAccent({ ...accent, both: id })} idSuffix="-settings" />
        ) : (
          <div className="space-y-2">
            <div className="space-y-1">
              <div className="text-xs text-ink-3">{L("Світла тема", "Light theme")}</div>
              <AccentPicker field lang={lang} isDark={false} value={accent.light} onChange={(id) => onAccent({ ...accent, light: id })} idSuffix="-settings-light" label={L("Колір світлої теми", "Light theme colour")} />
            </div>
            <div className="space-y-1">
              <div className="text-xs text-ink-3">{L("Темна тема", "Dark theme")}</div>
              <AccentPicker field lang={lang} isDark={true} value={accent.dark} onChange={(id) => onAccent({ ...accent, dark: id })} idSuffix="-settings-dark" label={L("Колір темної теми", "Dark theme colour")} />
            </div>
          </div>
        )}
        <label className="flex items-center justify-between gap-3 pt-1 text-sm text-ink-2 cursor-pointer">
          <span>{L("Різні кольори для світлої і темної теми", "Different colours for the light and dark theme")}</span>
          <Switch checked={accent.separate} onChange={(v) => onAccent(v ? { ...accent, separate: true, light: accent.both, dark: accent.both } : { ...accent, separate: false })} />
        </label>
      </div>

      <div className="space-y-2">
        <div className={label}>{L("Шрифт", "Font")}</div>
        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2" role="radiogroup" aria-label={L("Шрифт", "Font")}>
          {FONTS.map((f) => (
            <button key={f.id} type="button" role="radio" aria-checked={fontId === f.id} id={`settings-font-${f.id}`} onClick={() => chooseFont(f.id)}
              className={`rounded-lg border px-3 py-2 text-left text-sm cursor-pointer ${fontId === f.id ? "border-accent bg-accent/10 font-bold text-ink" : "border-outline text-ink-2 hover:bg-canvas"}`}
              style={{ fontFamily: f.stack }}>
              <span className="block truncate">{lang === "en" ? f.label.en : f.label.uk}</span>
              <span className="block truncate text-xs text-ink-3">{L("Аа Бб Її Єє 0123 ♩", "Aa Bb Cc Gg 0123 ♩")}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="space-y-2">
        <div className={label}>{L("Дані треку з інтернету", "Track data from the internet")}</div>
        <label className="flex items-center justify-between gap-3 text-sm text-ink-2 cursor-pointer">
          <span>{L("Розпізнавати виконавця, назву й обкладинку за назвою файлу", "Recognise the artist, title and cover from the file name")}</span>
          <Switch checked={lookup} onChange={(v) => { setLookup(v); saveLookupEnabled(v); }} />
        </label>
        <label className="flex items-center justify-between gap-3 text-sm text-ink-2 cursor-pointer">
          <span>{L("Шукати також у Deezer", "Search Deezer as well")}</span>
          <Switch id="settings-deezer" disabled={!lookup} checked={useDeezer} onChange={(v) => { setUseDeezer(v); saveDeezerEnabled(v); }} />
        </label>
      </div>

      <div className="space-y-2">
        <div className={label}>{L("Мова", "Language")}</div>
        {LANGUAGES.length <= 3 ? (
          <Segmented fill id="settings-lang" ariaLabel={L("Мова", "Language")} value={lang} onChange={onLang}
            options={LANGUAGES.map((l) => ({ value: l.id, label: l.label }))} />
        ) : (
          <select id="settings-lang" aria-label={L("Мова", "Language")} value={lang} onChange={(e) => onLang(e.target.value as Language)}
            className="w-full rounded-lg border border-outline bg-canvas px-3 py-2 text-sm font-semibold text-ink cursor-pointer">
            {LANGUAGES.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
          </select>
        )}
      </div>

      {scale && (
        <div className="space-y-2" id="settings-scale">
          <div className={label}>{L("Масштаб інтерфейсу", "Interface size")}</div>
          <div className="flex gap-2">
            {scale.options.map((v) => (
              <button key={v} type="button" aria-pressed={v === scale.value} onClick={() => scale.set(v)} className={v === scale.value ? btn.cta : btn.secondary}>{Math.round(v * 100)}%</button>
            ))}
          </div>
        </div>
      )}

      {plugins && (
        <div className="space-y-2" id="settings-plugins">
          <div className={label}>{L("Плагіни", "Plugins")}</div>
          {plugins.list.map((p) => (
            <div key={p.id} className="flex items-center justify-between gap-3 text-sm text-ink-2">
              <span className="min-w-0 truncate">{p.name} <span className="text-xs text-ink-3">{Math.round(p.size / 1e6)} {L("МБ", "MB")}</span></span>
              <button type="button" className={btn.secondary} disabled={plugins.busy} onClick={() => plugins.remove(p.id)}>{L("Видалити", "Remove")}</button>
            </div>
          ))}
          <button type="button" id="btn-plugin-install" className={btn.secondary} disabled={plugins.busy} onClick={plugins.install}>
            {plugins.busy ? L("Зачекайте…", "Please wait…") : L("Встановити плагін…", "Install a plugin…")}
          </button>
        </div>
      )}

      <div className="flex justify-end"><button className={btn.cta} onClick={onClose}>{L("Готово", "Done")}</button></div>
    </Modal>
  );
}
