//! Keeps the computer from going to sleep while an analysis or a separation runs, however long it takes, and the screen
//! on while music or the metronome sounds. Closing the lid or pressing the power button is the person's own order and is not blocked.

use std::sync::mpsc::{channel, Sender};
use std::sync::Mutex;

static WORKER: Mutex<Option<Sender<(bool, bool)>>> = Mutex::new(None);

pub fn set(on: bool, screen: bool) {
    let mut worker = WORKER.lock().unwrap();
    // On Windows the request belongs to the thread that made it, so one thread lives for all of them.
    let tx = worker.get_or_insert_with(|| {
        let (tx, rx) = channel::<(bool, bool)>();
        std::thread::spawn(move || {
            let mut held = Held::default();
            for (on, screen) in rx {
                held.set(on, screen);
            }
        });
        tx
    });
    let _ = tx.send((on, screen));
}

#[cfg(target_os = "windows")]
#[derive(Default)]
struct Held;

#[cfg(target_os = "windows")]
impl Held {
    fn set(&mut self, on: bool, screen: bool) {
        #[link(name = "kernel32")]
        extern "system" {
            fn SetThreadExecutionState(flags: u32) -> u32;
        }
        const CONTINUOUS: u32 = 0x8000_0000;
        const SYSTEM_REQUIRED: u32 = 0x0000_0001;
        const DISPLAY_REQUIRED: u32 = 0x0000_0002;
        let mut flags = CONTINUOUS;
        if on { flags |= SYSTEM_REQUIRED; }
        if on && screen { flags |= DISPLAY_REQUIRED; }
        unsafe { SetThreadExecutionState(flags) };
    }
}

#[cfg(target_os = "macos")]
#[derive(Default)]
struct Held(Option<(std::process::Child, bool)>);   // caffeinate and whether it holds the screen

#[cfg(target_os = "macos")]
impl Held {
    fn set(&mut self, on: bool, screen: bool) {
        if self.0.as_ref().map(|h| h.1) == on.then_some(screen) {
            return;
        }
        if let Some((mut child, _)) = self.0.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        if on {
            // -i: no idle sleep; -d: the screen stays on; -w: ends by itself when the app ends
            self.0 = std::process::Command::new("/usr/bin/caffeinate")
                .args([if screen { "-di" } else { "-i" }, "-w", &std::process::id().to_string()])
                .spawn()
                .ok()
                .map(|c| (c, screen));
        }
    }
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
#[derive(Default)]
struct Held;

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
impl Held {
    fn set(&mut self, _on: bool, _screen: bool) {}
}
