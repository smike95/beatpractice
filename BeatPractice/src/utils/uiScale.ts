import { useEffect, useState } from "react";
import { isDesktop } from "../platform";

/** The size of the whole interface (the zoom of the web view). The points of a MacBook screen are small: 115 % there at first. */
export const UI_SCALES = [1, 1.15, 1.3, 1.5];
const KEY = "beatpractice_ui_scale";
const first = () => (isDesktop && /Mac/i.test(navigator.userAgent) ? 1.15 : 1);

export function useUiScale(): [number, (v: number) => void] {
  const [scale, setScale] = useState(() => {
    let v = NaN;
    try { v = Number(localStorage.getItem(KEY)); } catch { /* no storage */ }
    return UI_SCALES.includes(v) ? v : first();
  });
  useEffect(() => {
    if (!isDesktop) return;
    void import("@tauri-apps/api/webview").then(({ getCurrentWebview }) => getCurrentWebview().setZoom(scale)).catch(() => {});
  }, [scale]);
  const choose = (v: number) => {
    setScale(v);
    try { localStorage.setItem(KEY, String(v)); } catch { /* no storage */ }
  };
  return [scale, choose];
}
