import { toBlob } from "html-to-image";

/** The element as a picture: to the system's "Share", or else to the clipboard. Buttons (data-noshare) are left out. */
export async function shareAsImage(node: HTMLElement, name: string): Promise<"shared" | "copied" | "failed"> {
  const surface = getComputedStyle(node.closest("[role=dialog]") ?? document.body).backgroundColor;
  const picture = toBlob(node, {
    pixelRatio: 2, backgroundColor: surface,
    filter: (n) => !(n instanceof HTMLElement && n.dataset.noshare !== undefined),
  }).then((b) => { if (!b) throw new Error("no picture"); return b; });
  try {
    const file = new File([await picture], name, { type: "image/png" });
    if (navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file] }); return "shared"; }
      catch (e) { if ((e as Error).name === "AbortError") return "shared"; /* refused: the clipboard instead */ }
    }
    await navigator.clipboard.write([new ClipboardItem({ "image/png": picture })]);
    return "copied";
  } catch {
    return "failed";
  }
}
