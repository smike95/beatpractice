import { useEffect } from "react";

// minimal type of the Screen Wake Lock API (not in every TypeScript lib version)
interface WakeLockSentinelLike { release(): Promise<void>; addEventListener(type: "release", cb: () => void): void }
interface WakeLockApi { request(type: "screen"): Promise<WakeLockSentinelLike> }

/**
 * Keeps the screen on while `active` is true (a musician plays along and does not touch the computer for minutes).
 * Uses the Screen Wake Lock API of the web view (WebView2 on Windows, WKWebView on macOS 13.3+). The browser drops the lock
 * when the window is hidden, so it is asked for again when the window becomes visible. If the API is not there, nothing happens.
 */
export function useKeepAwake(active: boolean): void {
  useEffect(() => {
    const api = (navigator as unknown as { wakeLock?: WakeLockApi }).wakeLock;
    if (!active || !api) return;
    let sentinel: WakeLockSentinelLike | null = null;
    let dead = false;
    const take = async () => {
      if (dead || sentinel || document.visibilityState !== "visible") return;
      try {
        const s = await api.request("screen");
        if (dead) { void s.release().catch(() => {}); return; }
        sentinel = s;
        s.addEventListener("release", () => { if (sentinel === s) sentinel = null; });
      } catch { /* refused (battery saver, no permission): the screen just follows the system settings */ }
    };
    const onVisible = () => { void take(); };
    document.addEventListener("visibilitychange", onVisible);
    void take();
    return () => {
      dead = true;
      document.removeEventListener("visibilitychange", onVisible);
      const s = sentinel; sentinel = null;
      if (s) void s.release().catch(() => {});
    };
  }, [active]);
}
