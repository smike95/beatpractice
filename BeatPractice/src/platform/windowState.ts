/**
 * Window size of the desktop program. The window is created hidden and maximized (no white rectangle while the page loads). Here the
 * remembered size and place are put back while it is still hidden, and only then the window is shown: it appears once, ready.
 * If the person resized it in the last session (restored it to a normal window and set a size / place), that size and place come back;
 * otherwise it stays maximized. Nothing is restored that would leave the window outside every screen.
 */
const KEY = "beatpractice_window";
interface Saved { maximized: boolean; w?: number; h?: number; x?: number; y?: number }   // physical pixels

function load(): Saved | null {
  try { const s = localStorage.getItem(KEY); return s ? (JSON.parse(s) as Saved) : null; } catch { return null; }
}
function save(v: Saved) { try { localStorage.setItem(KEY, JSON.stringify(v)); } catch { /* ignore */ } }

export async function startWindowState(): Promise<() => void> {
  const { getCurrentWindow, PhysicalSize, PhysicalPosition, availableMonitors } = await import("@tauri-apps/api/window");
  const win = getCurrentWindow();

  // ---- restore (the window is still hidden) ----
  const s = load();
  if (s && !s.maximized && s.w && s.h && s.w >= 600 && s.h >= 400) {
    try {
      const mons = await availableMonitors();
      const inside = s.x !== undefined && s.y !== undefined && mons.some((m) => {
        const cx = s.x! + s.w! / 2, cy = s.y! + 40;     // the title strip must be on a screen, or the window could not be moved back
        return cx >= m.position.x && cx < m.position.x + m.size.width && cy >= m.position.y && cy < m.position.y + m.size.height;
      });
      if (inside) {
        await win.unmaximize();
        await win.setSize(new PhysicalSize(s.w, s.h));
        await win.setPosition(new PhysicalPosition(s.x!, s.y!));
      }
    } catch { /* stays maximized */ }
  }
  try { await win.show(); } catch { /* ignore */ }

  // ---- remember (not while minimized: Windows then reports a place far outside the screen) ----
  let timer: ReturnType<typeof setTimeout> | undefined;
  const remember = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(async () => {
      try {
        if (await win.isMinimized()) return;
        if (await win.isMaximized()) { save({ ...(load() ?? {}), maximized: true }); return; }
        const size = await win.outerSize(), pos = await win.outerPosition();
        save({ maximized: false, w: size.width, h: size.height, x: pos.x, y: pos.y });
      } catch { /* ignore */ }
    }, 600);
  };
  const offs = await Promise.all([win.onResized(remember), win.onMoved(remember)]);
  return () => { if (timer) clearTimeout(timer); offs.forEach((f) => f()); };
}
