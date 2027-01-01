/** The texts of notifications and errors in both languages. The language is set by the app; the raw (English) errors of the core are turned into plain sentences. */
type Lang = "uk" | "en";
let lang: Lang = "uk";
export const setMessageLang = (l: Lang) => { lang = l; };

const TEXT = {
  analysed: ["Розпізнано", "Recognised"],
  alreadyListed: ["Цей трек уже є в списку", "This track is already in the list"],
  decoded: ["Розкодовано", "Decoded"],
  separated: ["Розібрано на партії", "Separated into parts"],
  loopShort: ["Цикл не може бути коротшим за 1 такт", "A loop cannot be shorter than 1 bar"],
  unsupported: ["Формат не підтримується. Підійдуть mp3, wav, flac, ogg, mp4, m4v, mov, beatpack", "This format is not supported. Use mp3, wav, flac, ogg, mp4, m4v, mov or beatpack"],
  openFailed: ["Не вдалося відкрити файл. Перевірте, чи він існує і не пошкоджений", "Cannot open the file. Check that it exists and is not damaged"],
  analyseFailed: ["Не вдалося проаналізувати трек", "Cannot analyse the track"],
  packFailed: ["Не вдалося відкрити збірку", "Cannot open the library"],
  meterFailed: ["Не вдалося перерахувати темп і тактовий розмір", "Cannot recalculate the tempo and the time signature"],
  separateFailed: ["Не вдалося розділити пісню", "Cannot separate the song"],
  decode: ["Не вдалося прочитати файл, або він коротший за 1 с", "Cannot read the file, or it is shorter than 1 s"],
  videoSound: ["У відео немає звуку, або система не має потрібного кодека", "The video has no sound, or the system lacks the codec for it"],
  noBeat: ["Не вдалося знайти сталий ритм", "No steady beat found"],
  device: ["Не вдалося відкрити пристрій відтворення", "Cannot open the sound output device"],
  cacheWrite: ["Не вдалося зберегти аналіз. Перевірте вільне місце", "Cannot save the analysis. Check the free disk space"],
  models: ["Не знайдено файли програми для аналізу. Спробуйте перевстановити програму", "Analysis files of the program are missing. Try reinstalling the program"],
  analysis: ["Помилка аналізу", "Analysis error"],
  packBroken: ["Збірка пошкоджена або створена новішою версією", "The pack is damaged or was made by a newer version"],
  packOnly: ["Ця версія відкриває лише файли .beatpack", "This version opens only .beatpack files"],
  coreMissing: ["Не вдалося завантажити ядро програми. Спробуйте перевстановити програму", "Cannot load the core of the program. Try reinstalling the program"],
  pluginFailed: ["Не вдалося встановити або видалити плагін. Перевірте файл і вільне місце", "Cannot install or remove the plugin. Check the file and the free disk space"],
  needNewer: ["Ця дія потребує новішої версії програми", "This needs a newer version of the program"],
} as const;
export type MessageKey = keyof typeof TEXT;

export const msg = (key: MessageKey): string => TEXT[key][lang === "en" ? 1 : 0];
export const addedFromPack = (added: number, had: number): string =>
  lang === "en" ? `Added from the library: ${added}. Already in the playlist: ${had}` : `Додано зі збірки: ${added}. Вже були в плейлісті: ${had}`;

// the order matters: the more exact pattern first
const CORE: [RegExp, MessageKey][] = [
  [/sound of this video/i, "videoSound"],
  [/cannot decode/i, "decode"],
  [/steady beat/i, "noBeat"],
  [/sound output device/i, "device"],
  [/cannot write the analysis/i, "cacheWrite"],
  [/model files? not found|stem model not found/i, "models"],
  [/no usable beat map|sample rate that this version/i, "packBroken"],
  [/opens only \.beatpack/i, "packOnly"],
  [/has no analysis|Ця версія ядра не вміє/i, "needNewer"],
  [/бібліотеку ядра|Ядро не завантажене/i, "coreMissing"],
  [/analysis failed/i, "analysis"],
];

/** A plain sentence for an error of the core; `fallback` (or the raw text) when it is not a known one. */
export function errorText(raw: unknown, fallback?: MessageKey): string {
  const s = String(raw ?? "");
  const hit = CORE.find(([re]) => re.test(s));
  return hit ? msg(hit[1]) : fallback ? msg(fallback) : s;
}
