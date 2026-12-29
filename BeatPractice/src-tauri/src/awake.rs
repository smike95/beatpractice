//! Keeps the computer from going to sleep while an analysis or a separation runs, however long it takes.
//! The screen may still switch off. Closing the lid or pressing the power button is the person's own order and is not blocked.

use std::sync::mpsc::{channel, Sender};
use std::sync::Mutex;

static WORKER: Mutex<Option<Sender<bool>>> = Mutex::new(None);

pub fn set(on: bool) {
    let mut worker = WORKER.lock().unwrap();
    // On Windows the request belongs to the thread that made it, so one thread lives for all of them.
    let tx = worker.get_or_insert_with(|| {
        let (tx, rx) = channel::<bool>();
        std::thread::spawn(move || {
            let mut held = Held::default();
            for on in rx {
                held.set(on);
            }
        });
        tx
    });
    let _ = tx.send(on);
}

#[cfg(target_os = "windows")]
#[derive(Default)]
struct Held;

#[cfg(target_os = "windows")]
impl Held {
    fn set(&mut self, on: bool) {
        #[link(name = "kernel32")]
        extern "system" {
            fn SetThreadExecutionState(flags: u32) -> u32;
        }
        const CONTINUOUS: u32 = 0x8000_0000;
        const SYSTEM_REQUIRED: u32 = 0x0000_0001;
        unsafe { SetThreadExecutionState(if on { CONTINUOUS | SYSTEM_REQUIRED } else { CONTINUOUS }) };
    }
}

#[cfg(target_os = "macos")]
#[derive(Default)]
struct Held(Option<std::process::Child>);

#[cfg(target_os = "macos")]
impl Held {
    fn set(&mut self, on: bool) {
        if on && self.0.is_none() {
            // -i: no idle sleep; -w: ends by itself when the app ends
            self.0 = std::process::Command::new("/usr/bin/caffeinate")
                .args(["-i", "-w", &std::process::id().to_string()])
                .spawn()
                .ok();
        } else if !on {
            if let Some(mut child) = self.0.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
#[derive(Default)]
struct Held;

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
impl Held {
    fn set(&mut self, _on: bool) {}
}
