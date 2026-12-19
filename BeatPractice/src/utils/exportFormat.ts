/** The file format of an exported track: WAV, or one of the free compressed formats (FLAC lossless, Ogg Vorbis lossy). */
export interface ExportFormat { id: "wav" | "flac" | "ogg"; code: number; ext: string; name: string; note: { uk: string; en: string } }
export const EXPORT_FORMATS: ExportFormat[] = [
  { id: "wav", code: 0, ext: "wav", name: "WAV", note: { uk: "без стиснення, найбільший файл", en: "uncompressed, the largest file" } },
  { id: "flac", code: 1, ext: "flac", name: "FLAC", note: { uk: "без втрат, приблизно вдвічі менший за WAV", en: "lossless, about half the size of WAV" } },
  { id: "ogg", code: 2, ext: "ogg", name: "OGG", note: { uk: "Ogg Vorbis, стиснення з втратами, найменший файл", en: "Ogg Vorbis, lossy, the smallest file" } },
];
/** Ogg Vorbis quality (0..10) */
export const OGG_QUALITIES = [4, 6, 8];

const KF = "beatpractice_export_format", KQ = "beatpractice_export_ogg_quality";
export const formatByCode = (code: number): ExportFormat => EXPORT_FORMATS.find((f) => f.code === code) ?? EXPORT_FORMATS[0];
export function loadExportFormat(): number { try { return formatByCode(Number(localStorage.getItem(KF))).code; } catch { return 0; } }
export function saveExportFormat(code: number) { try { localStorage.setItem(KF, String(code)); } catch { /* ignore */ } }
export function loadOggQuality(): number { try { const q = Number(localStorage.getItem(KQ)); return OGG_QUALITIES.includes(q) ? q : 6; } catch { return 6; } }
export function saveOggQuality(q: number) { try { localStorage.setItem(KQ, String(q)); } catch { /* ignore */ } }
/** takes .wav / .flac / .ogg off the end of a file name */
export const stripAudioExt = (p: string) => p.replace(/\.(wav|flac|ogg)$/i, "");
