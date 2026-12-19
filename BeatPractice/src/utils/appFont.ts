/**
 * The typeface of the interface: a few standard ones and a few stylised ones. Everything is chosen in Settings and remembered.
 * Fonts that are not part of the system are bundled with the program (no internet needed) and loaded only when they are needed.
 * All of them have Cyrillic letters (Ukrainian).
 */
export type FontGroup = "standard" | "styled";
export interface AppFont {
  id: string;
  group: FontGroup;
  label: { uk: string; en: string };
  stack: string;                       // the CSS font-family list
  load?: () => Promise<unknown>;       // fetches the font files (bundled); none for the fonts of the system
}

const SANS_FALLBACK = 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
export const DEFAULT_FONT = "jura";

export const FONTS: AppFont[] = [
  // standard
  { id: "jura", group: "standard", label: { uk: "Jura (як було)", en: "Jura (default)" }, stack: `"Jura Tabular", "Jura", ${SANS_FALLBACK}` },
  { id: "system", group: "standard", label: { uk: "Системний", en: "System" }, stack: SANS_FALLBACK },
  { id: "roboto", group: "standard", label: { uk: "Roboto", en: "Roboto" }, stack: `"Roboto", ${SANS_FALLBACK}`,
    load: () => Promise.all([import("@fontsource/roboto/latin-400.css"), import("@fontsource/roboto/latin-700.css"), import("@fontsource/roboto/cyrillic-400.css"), import("@fontsource/roboto/cyrillic-700.css")]) },
  { id: "serif", group: "standard", label: { uk: "З засічками", en: "Serif" }, stack: 'Georgia, "Times New Roman", "Noto Serif", "Liberation Serif", serif' },
  { id: "mono", group: "standard", label: { uk: "Моноширинний", en: "Monospace" }, stack: 'ui-monospace, "Cascadia Mono", "SF Mono", Menlo, Consolas, "Liberation Mono", monospace' },
  // stylised
  { id: "comfortaa", group: "styled", label: { uk: "Comfortaa (округлий)", en: "Comfortaa (rounded)" }, stack: `"Comfortaa Variable", ${SANS_FALLBACK}`, load: () => import("@fontsource-variable/comfortaa/wght.css") },
  { id: "oswald", group: "styled", label: { uk: "Oswald (вузький)", en: "Oswald (condensed)" }, stack: `"Oswald Variable", "Arial Narrow", ${SANS_FALLBACK}`, load: () => import("@fontsource-variable/oswald/wght.css") },
  { id: "playfair", group: "styled", label: { uk: "Playfair Display (елегантний)", en: "Playfair Display (elegant)" }, stack: '"Playfair Display Variable", Georgia, serif', load: () => import("@fontsource-variable/playfair-display/wght.css") },
  { id: "marck", group: "styled", label: { uk: "Marck Script (рукописний)", en: "Marck Script (handwriting)" }, stack: '"Marck Script", "Segoe Script", cursive',
    load: () => Promise.all([import("@fontsource/marck-script/latin-400.css"), import("@fontsource/marck-script/cyrillic-400.css")]) },
];

const KEY = "beatpractice_font";
export const fontById = (id: string | null | undefined): AppFont => FONTS.find((f) => f.id === id) ?? FONTS[0];

export function loadFontId(): string {
  try { return fontById(localStorage.getItem(KEY)).id; } catch { return DEFAULT_FONT; }
}
export function saveFontId(id: string) { try { localStorage.setItem(KEY, id); } catch { /* ignore */ } }

let currentStack = FONTS[0].stack;
/** The font for the text that is drawn on a canvas (waveform, ruler): the font of the interface at the moment. */
export function canvasFont(sizePx: number, bold = false): string { return `${bold ? "bold " : ""}${sizePx}px ${currentStack}`; }
/** The name of the event that is sent when the font changes, so that the canvases draw their text again. */
export const FONT_EVENT = "beatpractice-font";

/** Makes the font the font of the whole interface (the files are fetched first, so the text does not jump). */
export async function applyAppFont(id: string): Promise<void> {
  const f = fontById(id);
  try { await f.load?.(); } catch { /* the fallback of the list is used */ }
  const root = document.documentElement;
  root.style.setProperty("--app-font", f.stack);
  root.dataset.font = f.id;
  currentStack = f.stack;
  window.dispatchEvent(new Event(FONT_EVENT));
}

/** Fetches every bundled font (for the previews in Settings). */
export function preloadAllFonts(): void { FONTS.forEach((f) => { void f.load?.().catch(() => {}); }); }
