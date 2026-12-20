import { Segmented } from "./ui/Segmented";
import { EXPORT_FORMATS, OGG_QUALITIES, formatByCode } from "../utils/exportFormat";

/** The choice of the file format (and, for Ogg, the quality). Desktop only: the Android core writes WAV. */
export function ExportFormatPicker(props: {
  lang: "uk" | "en"; format: number; quality: number; disabled?: boolean;
  onFormat: (code: number) => void; onQuality: (q: number) => void;
}) {
  const { lang, format, quality, disabled, onFormat, onQuality } = props;
  const L = (uk: string, en: string) => (lang === "en" ? en : uk);
  const f = formatByCode(format);
  const q = (v: number) => (v <= 4 ? L("менший", "smaller") : v >= 8 ? L("вища", "higher") : L("звичайна", "normal"));
  return (
    <div className="space-y-1.5" id="export-format">
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-sm">{L("Формат файлу", "File format")}</span>
        <Segmented id="export-format-seg" ariaLabel={L("Формат файлу", "File format")} value={format} onChange={onFormat} disabled={disabled}
          options={EXPORT_FORMATS.map((x) => ({ value: x.code, label: x.name }))} />
      </div>
      {f.id === "ogg" && (
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm">{L("Якість", "Quality")}</span>
          <Segmented id="export-ogg-quality" ariaLabel={L("Якість Ogg", "Ogg quality")} value={quality} onChange={onQuality} disabled={disabled}
            options={OGG_QUALITIES.map((v) => ({ value: v, label: q(v) }))} />
        </div>
      )}
      <p className="track-edit-label text-xs">{lang === "en" ? f.note.en : f.note.uk}</p>
    </div>
  );
}
