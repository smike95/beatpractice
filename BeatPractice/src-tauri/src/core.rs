//! Runtime binding to the C++ beat-core shared library (`beat_core_c.h`).
//! The library is opened at run time (dlopen / LoadLibrary), so nothing is linked at build time.

use libloading::Library;
use std::ffi::{c_char, c_double, c_float, c_int, c_void, CStr, CString};
use std::path::Path;

/// Mirrors bc_export_opts of the core library (fields in the same order).
#[repr(C)]
struct ExportOpts {
    path: *const c_char,
    with_metronome: c_int,
    count_in_bars: c_int,
    range_a: c_double,
    range_b: c_double,
    separate: c_int,
    stems: *const c_int,
    gains: *const c_float,
    n_stems: c_int,
    speed_ratio: c_double,
    accent: c_int,
    quiet: c_int,
    click_into_stem: c_int,
    format: c_int,
    quality: c_int,
}

/// Mirrors bc_pack_opts of the core library (fields in the same order).
#[repr(C)]
struct PackOpts {
    path: *const c_char,
    title: *const c_char,
    artist: *const c_char,
    owner: *const c_char,
    created_by: *const c_char,
    groups: *const c_char,
    group_names: *const c_char,
    loops: *const c_char,
    include_mix: c_int,
    include_acts: c_int,
    flac_level: c_int,
}

/// What the UI asks for when saving a .beatpack (see PackOptions in core.ts).
pub struct PackArgs {
    pub path: String,
    pub title: String,
    pub artist: String,
    pub owner: String,
    pub created_by: String,
    pub groups: String,
    pub group_names: String,
    pub loops: String,
    pub include_mix: bool,
}

/// What the UI asks for in an export (see ExportOptions in core.ts).
pub struct ExportArgs {
    pub path: String,
    pub metronome: bool,
    pub count_in_bars: i32,
    pub range: (f64, f64),
    pub separate: bool,
    pub stems: Vec<i32>,
    pub gains: Vec<f32>,
    pub speed_ratio: f64,
    pub accent: i32,
    pub quiet: i32,
    pub click_into_stem: i32,
    pub format: i32,   // 0 WAV, 1 FLAC, 2 Ogg Vorbis
    pub quality: i32,  // Ogg Vorbis only, 0..10
}

type P = *mut c_void;

pub const BC_ERROR: i32 = 4;

pub struct Core {
    _lib: Library,
    p: P,
    destroy: unsafe extern "C" fn(P),
    open_file: unsafe extern "C" fn(P, *const c_char) -> c_int,
    unload: unsafe extern "C" fn(P),
    state: unsafe extern "C" fn(P) -> c_int,
    progress: unsafe extern "C" fn(P) -> c_float,
    error: unsafe extern "C" fn(P) -> *const c_char,
    from_cache: unsafe extern "C" fn(P) -> c_int,
    duration: unsafe extern "C" fn(P) -> c_double,
    song_bpm: unsafe extern "C" fn(P) -> c_double,
    play: unsafe extern "C" fn(P),
    pause: unsafe extern "C" fn(P),
    is_playing: unsafe extern "C" fn(P) -> c_int,
    seek: unsafe extern "C" fn(P, c_double),
    position: unsafe extern "C" fn(P) -> c_double,
    set_speed: unsafe extern "C" fn(P, c_double),
    speed: unsafe extern "C" fn(P) -> c_double,
    set_metronome: unsafe extern "C" fn(P, c_int, c_float, c_int),
    set_song_volume: unsafe extern "C" fn(P, c_float),
    set_count_in: unsafe extern "C" fn(P, c_int, c_int),
    is_counting_in: unsafe extern "C" fn(P) -> c_int,
    set_loop: unsafe extern "C" fn(P, c_double, c_double) -> c_int,
    clear_loop: unsafe extern "C" fn(P),
    loop_enabled: unsafe extern "C" fn(P) -> c_int,
    snap_to_bar: unsafe extern "C" fn(P, c_double) -> c_double,
    snap_to_beat: unsafe extern "C" fn(P, c_double) -> c_double,
    current_beat: unsafe extern "C" fn(P, *mut c_int, *mut c_int, *mut c_int) -> c_int,
    beat_count: unsafe extern "C" fn(P) -> c_int,
    get_beats: unsafe extern "C" fn(P, *mut c_double, *mut c_int, *mut c_int, c_int) -> c_int,
    peak_count: unsafe extern "C" fn(P) -> c_int,
    get_peaks: unsafe extern "C" fn(P, *mut c_float, c_int) -> c_int,
    // newer core versions only (the app still works with an older library, without these features)
    count_in_beat: Option<unsafe extern "C" fn(P, *mut c_int, *mut c_int) -> c_int>,
    set_click_sound: Option<unsafe extern "C" fn(P, c_int)>,
    set_click_subdivision: Option<unsafe extern "C" fn(P, c_int)>,
    click_sound_count: Option<unsafe extern "C" fn() -> c_int>,
    set_meter_mode: Option<unsafe extern "C" fn(P, c_int) -> c_int>,
    // analysis of ANOTHER song in the background while the current one plays (newer cores)
    abort_open: Option<unsafe extern "C" fn(P)>,
    bg_start: Option<unsafe extern "C" fn(P, *const c_char) -> c_int>,
    bg_status: Option<unsafe extern "C" fn(P, *const c_char, *mut c_float, *mut c_char, c_int) -> c_int>,
    // stem separation (core with htdemucs support)
    stems_available: Option<unsafe extern "C" fn(P) -> c_int>,
    stems_cached: Option<unsafe extern "C" fn(P) -> c_int>,
    stems_set_engine: Option<unsafe extern "C" fn(P, c_int)>,
    stems_cached_for: Option<unsafe extern "C" fn(P, c_int) -> c_int>,
    set_stem_dir: Option<unsafe extern "C" fn(P, c_int, *const c_char)>,
    stems_start: Option<unsafe extern "C" fn(P) -> c_int>,
    stems_cancel: Option<unsafe extern "C" fn(P)>,
    stems_state: Option<unsafe extern "C" fn(P) -> c_int>,
    stems_progress: Option<unsafe extern "C" fn(P) -> c_float>,
    export_start: Option<unsafe extern "C" fn(P, *const c_char, c_int) -> c_int>,
    export_start_ex: Option<unsafe extern "C" fn(P, *const ExportOpts) -> c_int>,
    click_set: Option<unsafe extern "C" fn(P, c_int, c_double, c_int, c_int, c_float, c_int)>,
    click_beat: Option<unsafe extern "C" fn(P) -> c_int>,
    stem_peak_count: Option<unsafe extern "C" fn(P) -> c_int>,
    get_stem_peaks: Option<unsafe extern "C" fn(P, c_int, *mut c_float, c_int) -> c_int>,
    pack_info: Option<unsafe extern "C" fn(P) -> *const c_char>,
    file_duration: Option<unsafe extern "C" fn(*const c_char) -> f64>,
    open_listen: Option<unsafe extern "C" fn(P, *const c_char) -> c_int>,
    forget_song: Option<unsafe extern "C" fn(P, *const c_char)>,
    get_bands: Option<unsafe extern "C" fn(P, *mut c_float, c_int) -> c_int>,
    bg_cancel: Option<unsafe extern "C" fn(P, *const c_char)>,
    analysis_info: Option<unsafe extern "C" fn(P, *const c_char, c_int) -> *const c_char>,
    pack_save: Option<unsafe extern "C" fn(P, *const PackOpts) -> c_int>,
    set_quiet_bars: Option<unsafe extern "C" fn(P, c_int, c_int, c_int)>,
    loop_wraps: Option<unsafe extern "C" fn(P) -> std::ffi::c_long>,
    export_state: Option<unsafe extern "C" fn(P) -> c_int>,
    export_progress: Option<unsafe extern "C" fn(P) -> c_float>,
    export_error: Option<unsafe extern "C" fn(P) -> *const c_char>,
    export_cancel: Option<unsafe extern "C" fn(P)>,
    stems_error: Option<unsafe extern "C" fn(P) -> *const c_char>,
    stems_count: Option<unsafe extern "C" fn(P) -> c_int>,
    stem_name: Option<unsafe extern "C" fn(P, c_int) -> *const c_char>,
    stems_enable: Option<unsafe extern "C" fn(P, c_int)>,
    stems_enabled: Option<unsafe extern "C" fn(P) -> c_int>,
    set_stem_gain: Option<unsafe extern "C" fn(P, c_int, c_float)>,
}

// The C API is documented as thread-safe; access is additionally serialised by a Mutex.
unsafe impl Send for Core {}

macro_rules! opt_sym {
    ($lib:expr, $name:literal, $t:ty) => {{
        match $lib.get::<$t>(concat!($name, "\0").as_bytes()) {
            Ok(s) => Some(*s),
            Err(_) => None,
        }
    }};
}

macro_rules! sym {
    ($lib:expr, $name:literal, $t:ty) => {{
        let s: libloading::Symbol<$t> = $lib
            .get(concat!($name, "\0").as_bytes())
            .map_err(|e| format!("{}: {}", $name, e))?;
        *s
    }};
}

#[cfg(target_os = "macos")]
pub const LIB_REL: &str = "build/libbeatcore_c.dylib";
#[cfg(target_os = "windows")]
pub const LIB_REL: &str = "build/beatcore_c.dll";
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub const LIB_REL: &str = "build/libbeatcore_c.so";

pub struct BeatData {
    pub times: Vec<f64>,
    pub pos_in_bar: Vec<i32>,
    pub bar_length: Vec<i32>,
}

pub struct CurrentBeat {
    pub index: i32,
    pub pos_in_bar: i32,
    pub bar_length: i32,
}

impl Core {
    /// `dir` is the beat-core folder that contains `build/` and `models/`.
    /// `cache_dir` is where analysis results are stored; `None` means `<dir>/cache`.
    pub fn load(dir: &str, cache_dir: Option<&Path>) -> Result<Core, String> {
        let base = Path::new(dir);
        // Join the parts one by one: on Windows a path with mixed `\` and `/` is not treated as absolute by
        // LoadLibraryEx, so the DLLs next to the core (onnxruntime.dll ...) would not be found.
        let lib_path = LIB_REL.split('/').fold(base.to_path_buf(), |p, part| p.join(part));
        if !lib_path.exists() {
            return Err(format!(
                "Не знайдено бібліотеку ядра: {}",
                lib_path.display()
            ));
        }
        let models = base.join("models");
        let cache = cache_dir.map(|p| p.to_path_buf()).unwrap_or_else(|| base.join("cache"));
        let _ = std::fs::create_dir_all(&cache);

        // Windows: load the helper DLLs that lie next to the core first (by full path), so the core finds them
        // even if the system has other copies (e.g. an old onnxruntime.dll in System32).
        #[cfg(windows)]
        {
            if let Some(dll_dir) = lib_path.parent() {
                for name in ["vcruntime140.dll", "vcruntime140_1.dll", "msvcp140.dll", "onnxruntime.dll"] {
                    let p = dll_dir.join(name);
                    if p.exists() {
                        if let Ok(l) = unsafe { Library::new(&p) } {
                            std::mem::forget(l); // keep it loaded for the whole run
                        }
                    }
                }
            }
        }

        unsafe {
            let lib = Library::new(&lib_path).map_err(|e| {
                let mut hint = String::new();
                if let Some(d) = lib_path.parent() {
                    if !d.join("onnxruntime.dll").exists() && cfg!(windows) {
                        hint = " (поруч немає onnxruntime.dll)".to_string();
                    }
                }
                format!("Не вдалося завантажити {}: {}{}", lib_path.display(), e, hint)
            })?;

            let create: unsafe extern "C" fn(*const c_char, *const c_char) -> P =
                sym!(lib, "bc_create", unsafe extern "C" fn(*const c_char, *const c_char) -> P);

            let models_c = CString::new(models.to_string_lossy().as_bytes())
                .map_err(|e| e.to_string())?;
            let cache_c =
                CString::new(cache.to_string_lossy().as_bytes()).map_err(|e| e.to_string())?;
            let p = create(models_c.as_ptr(), cache_c.as_ptr());
            if p.is_null() {
                return Err("bc_create повернув null (перевірте теку models)".into());
            }

            Ok(Core {
                destroy: sym!(lib, "bc_destroy", unsafe extern "C" fn(P)),
                open_file: sym!(lib, "bc_open_file", unsafe extern "C" fn(P, *const c_char) -> c_int),
                unload: sym!(lib, "bc_unload", unsafe extern "C" fn(P)),
                state: sym!(lib, "bc_state", unsafe extern "C" fn(P) -> c_int),
                progress: sym!(lib, "bc_progress", unsafe extern "C" fn(P) -> c_float),
                error: sym!(lib, "bc_error", unsafe extern "C" fn(P) -> *const c_char),
                from_cache: sym!(lib, "bc_from_cache", unsafe extern "C" fn(P) -> c_int),
                duration: sym!(lib, "bc_duration", unsafe extern "C" fn(P) -> c_double),
                song_bpm: sym!(lib, "bc_song_bpm", unsafe extern "C" fn(P) -> c_double),
                play: sym!(lib, "bc_play", unsafe extern "C" fn(P)),
                pause: sym!(lib, "bc_pause", unsafe extern "C" fn(P)),
                is_playing: sym!(lib, "bc_is_playing", unsafe extern "C" fn(P) -> c_int),
                seek: sym!(lib, "bc_seek", unsafe extern "C" fn(P, c_double)),
                position: sym!(lib, "bc_position", unsafe extern "C" fn(P) -> c_double),
                set_speed: sym!(lib, "bc_set_speed", unsafe extern "C" fn(P, c_double)),
                speed: sym!(lib, "bc_speed", unsafe extern "C" fn(P) -> c_double),
                set_metronome: sym!(lib, "bc_set_metronome", unsafe extern "C" fn(P, c_int, c_float, c_int)),
                set_song_volume: sym!(lib, "bc_set_song_volume", unsafe extern "C" fn(P, c_float)),
                set_count_in: sym!(lib, "bc_set_count_in", unsafe extern "C" fn(P, c_int, c_int)),
                is_counting_in: sym!(lib, "bc_is_counting_in", unsafe extern "C" fn(P) -> c_int),
                set_loop: sym!(lib, "bc_set_loop", unsafe extern "C" fn(P, c_double, c_double) -> c_int),
                clear_loop: sym!(lib, "bc_clear_loop", unsafe extern "C" fn(P)),
                loop_enabled: sym!(lib, "bc_loop_enabled", unsafe extern "C" fn(P) -> c_int),
                snap_to_bar: sym!(lib, "bc_snap_to_bar", unsafe extern "C" fn(P, c_double) -> c_double),
                snap_to_beat: sym!(lib, "bc_snap_to_beat", unsafe extern "C" fn(P, c_double) -> c_double),
                current_beat: sym!(lib, "bc_current_beat", unsafe extern "C" fn(P, *mut c_int, *mut c_int, *mut c_int) -> c_int),
                beat_count: sym!(lib, "bc_beat_count", unsafe extern "C" fn(P) -> c_int),
                get_beats: sym!(lib, "bc_get_beats", unsafe extern "C" fn(P, *mut c_double, *mut c_int, *mut c_int, c_int) -> c_int),
                peak_count: sym!(lib, "bc_peak_count", unsafe extern "C" fn(P) -> c_int),
                get_peaks: sym!(lib, "bc_get_peaks", unsafe extern "C" fn(P, *mut c_float, c_int) -> c_int),
                count_in_beat: opt_sym!(lib, "bc_count_in_beat", unsafe extern "C" fn(P, *mut c_int, *mut c_int) -> c_int),
                set_click_sound: opt_sym!(lib, "bc_set_click_sound", unsafe extern "C" fn(P, c_int)),
                set_click_subdivision: opt_sym!(lib, "bc_set_click_subdivision", unsafe extern "C" fn(P, c_int)),
                click_sound_count: opt_sym!(lib, "bc_click_sound_count", unsafe extern "C" fn() -> c_int),
                set_meter_mode: opt_sym!(lib, "bc_set_meter_mode", unsafe extern "C" fn(P, c_int) -> c_int),
                abort_open: opt_sym!(lib, "bc_abort_open", unsafe extern "C" fn(P)),
                bg_start: opt_sym!(lib, "bc_bg_start", unsafe extern "C" fn(P, *const c_char) -> c_int),
                bg_status: opt_sym!(lib, "bc_bg_status", unsafe extern "C" fn(P, *const c_char, *mut c_float, *mut c_char, c_int) -> c_int),
                stems_available: opt_sym!(lib, "bc_stems_available", unsafe extern "C" fn(P) -> c_int),
                stems_cached: opt_sym!(lib, "bc_stems_cached", unsafe extern "C" fn(P) -> c_int),
                stems_set_engine: opt_sym!(lib, "bc_stems_set_engine", unsafe extern "C" fn(P, c_int)),
                stems_cached_for: opt_sym!(lib, "bc_stems_cached_for", unsafe extern "C" fn(P, c_int) -> c_int),
                set_stem_dir: opt_sym!(lib, "bc_set_stem_dir", unsafe extern "C" fn(P, c_int, *const c_char)),
                stems_start: opt_sym!(lib, "bc_stems_start", unsafe extern "C" fn(P) -> c_int),
                stems_cancel: opt_sym!(lib, "bc_stems_cancel", unsafe extern "C" fn(P)),
                stems_state: opt_sym!(lib, "bc_stems_state", unsafe extern "C" fn(P) -> c_int),
                stems_progress: opt_sym!(lib, "bc_stems_progress", unsafe extern "C" fn(P) -> c_float),
                export_start: opt_sym!(lib, "bc_export_start", unsafe extern "C" fn(P, *const c_char, c_int) -> c_int),
                export_start_ex: opt_sym!(lib, "bc_export_start_ex", unsafe extern "C" fn(P, *const ExportOpts) -> c_int),
                click_set: opt_sym!(lib, "bc_click_set", unsafe extern "C" fn(P, c_int, c_double, c_int, c_int, c_float, c_int)),
                click_beat: opt_sym!(lib, "bc_click_beat", unsafe extern "C" fn(P) -> c_int),
                stem_peak_count: opt_sym!(lib, "bc_stem_peak_count", unsafe extern "C" fn(P) -> c_int),
                get_stem_peaks: opt_sym!(lib, "bc_get_stem_peaks", unsafe extern "C" fn(P, c_int, *mut c_float, c_int) -> c_int),
                pack_info: opt_sym!(lib, "bc_pack_info", unsafe extern "C" fn(P) -> *const c_char),
                file_duration: opt_sym!(lib, "bc_file_duration", unsafe extern "C" fn(*const c_char) -> f64),
                open_listen: opt_sym!(lib, "bc_open_listen", unsafe extern "C" fn(P, *const c_char) -> c_int),
                forget_song: opt_sym!(lib, "bc_forget_song", unsafe extern "C" fn(P, *const c_char)),
                get_bands: opt_sym!(lib, "bc_get_bands", unsafe extern "C" fn(P, *mut c_float, c_int) -> c_int),
                bg_cancel: opt_sym!(lib, "bc_bg_cancel", unsafe extern "C" fn(P, *const c_char)),
                analysis_info: opt_sym!(lib, "bc_analysis_info", unsafe extern "C" fn(P, *const c_char, c_int) -> *const c_char),
                pack_save: opt_sym!(lib, "bc_pack_save", unsafe extern "C" fn(P, *const PackOpts) -> c_int),
                set_quiet_bars: opt_sym!(lib, "bc_set_quiet_bars", unsafe extern "C" fn(P, c_int, c_int, c_int)),
                loop_wraps: opt_sym!(lib, "bc_loop_wraps", unsafe extern "C" fn(P) -> std::ffi::c_long),
                export_state: opt_sym!(lib, "bc_export_state", unsafe extern "C" fn(P) -> c_int),
                export_progress: opt_sym!(lib, "bc_export_progress", unsafe extern "C" fn(P) -> c_float),
                export_error: opt_sym!(lib, "bc_export_error", unsafe extern "C" fn(P) -> *const c_char),
                export_cancel: opt_sym!(lib, "bc_export_cancel", unsafe extern "C" fn(P)),
                stems_error: opt_sym!(lib, "bc_stems_error", unsafe extern "C" fn(P) -> *const c_char),
                stems_count: opt_sym!(lib, "bc_stems_count", unsafe extern "C" fn(P) -> c_int),
                stem_name: opt_sym!(lib, "bc_stem_name", unsafe extern "C" fn(P, c_int) -> *const c_char),
                stems_enable: opt_sym!(lib, "bc_stems_enable", unsafe extern "C" fn(P, c_int)),
                stems_enabled: opt_sym!(lib, "bc_stems_enabled", unsafe extern "C" fn(P) -> c_int),
                set_stem_gain: opt_sym!(lib, "bc_set_stem_gain", unsafe extern "C" fn(P, c_int, c_float)),
                p,
                _lib: lib,
            })
        }
    }

    pub fn open_file(&self, path: &str) -> bool {
        match CString::new(path) {
            Ok(c) => unsafe { (self.open_file)(self.p, c.as_ptr()) != 0 },
            Err(_) => false,
        }
    }
    /// Opens a song without analysing it (an old core analyses it, as before).
    pub fn open_listen(&self, path: &str) -> bool {
        match (self.open_listen, CString::new(path)) { (Some(f), Ok(c)) => unsafe { f(self.p, c.as_ptr()) != 0 }, _ => self.open_file(path) }
    }
    pub fn unload(&self) { unsafe { (self.unload)(self.p) } }
    pub fn state(&self) -> i32 { unsafe { (self.state)(self.p) } }
    pub fn progress(&self) -> f32 { unsafe { (self.progress)(self.p) } }
    pub fn error(&self) -> String {
        unsafe {
            let s = (self.error)(self.p);
            if s.is_null() { String::new() } else { CStr::from_ptr(s).to_string_lossy().into_owned() }
        }
    }
    pub fn from_cache(&self) -> bool { unsafe { (self.from_cache)(self.p) != 0 } }
    pub fn duration(&self) -> f64 { unsafe { (self.duration)(self.p) } }
    pub fn song_bpm(&self) -> f64 { unsafe { (self.song_bpm)(self.p) } }
    pub fn play(&self) { unsafe { (self.play)(self.p) } }
    pub fn pause(&self) { unsafe { (self.pause)(self.p) } }
    pub fn is_playing(&self) -> bool { unsafe { (self.is_playing)(self.p) != 0 } }
    pub fn seek(&self, s: f64) { unsafe { (self.seek)(self.p, s) } }
    pub fn position(&self) -> f64 { unsafe { (self.position)(self.p) } }
    pub fn set_speed(&self, r: f64) { unsafe { (self.set_speed)(self.p, r) } }
    pub fn speed(&self) -> f64 { unsafe { (self.speed)(self.p) } }
    pub fn set_metronome(&self, enabled: bool, volume: f32, accent: bool) {
        unsafe { (self.set_metronome)(self.p, enabled as c_int, volume, accent as c_int) }
    }
    pub fn set_song_volume(&self, v: f32) { unsafe { (self.set_song_volume)(self.p, v) } }
    pub fn set_count_in(&self, bars: i32, every_loop: bool) {
        unsafe { (self.set_count_in)(self.p, bars, every_loop as c_int) }
    }
    pub fn is_counting_in(&self) -> bool { unsafe { (self.is_counting_in)(self.p) != 0 } }
    pub fn set_loop(&self, a: f64, b: f64) -> bool { unsafe { (self.set_loop)(self.p, a, b) != 0 } }
    pub fn clear_loop(&self) { unsafe { (self.clear_loop)(self.p) } }
    pub fn loop_enabled(&self) -> bool { unsafe { (self.loop_enabled)(self.p) != 0 } }
    /// (beat, total) while the count-in is running and the library supports it.
    pub fn count_in_beat(&self) -> Option<(i32, i32)> {
        let f = self.count_in_beat?;
        let (mut b, mut t) = (0 as c_int, 0 as c_int);
        if unsafe { f(self.p, &mut b, &mut t) } != 0 { Some((b, t)) } else { None }
    }
    /// Half-beat clicks: 0 = off, 1 = on (an old library without this feature ignores it).
    pub fn set_click_subdivision(&self, mode: i32) {
        if let Some(f) = self.set_click_subdivision { unsafe { f(self.p, mode) } }
    }
    pub fn set_click_sound(&self, id: i32) {
        if let Some(f) = self.set_click_sound { unsafe { f(self.p, id) } }
    }
    /// Number of metronome sounds offered by the library (0 = old library without this feature).
    pub fn click_sound_count(&self) -> i32 {
        match self.click_sound_count { Some(f) => unsafe { f() }, None => 0 }
    }
    /// Meter recognition mode (0 automatic, 1 sensitive, 2 strict). None = the library is too old to offer it.
    pub fn has_meter_modes(&self) -> bool { self.set_meter_mode.is_some() }
    pub fn set_meter_mode(&self, mode: i32) -> bool { self.set_meter_mode.map_or(false, |f| unsafe { f(self.p, mode) } != 0) }

    // ---- analysis of another song in the background ------------------------------------------------
    /// Leaves the song that is being decoded / analysed, so that another one can be opened at once (newer cores only).
    pub fn abort_open(&self) {
        if let Some(f) = self.abort_open { unsafe { f(self.p) } }
    }
    /// 1 nothing to do (already analysed), 0 queued / running, -1 not supported (old core, or no analysis in this core)
    pub fn bg_start(&self, path: &str) -> i32 {
        match (self.bg_start, CString::new(path)) {
            (Some(f), Ok(c)) => unsafe { f(self.p, c.as_ptr()) },
            _ => -1,
        }
    }
    /// (state, progress, error): state 0 unknown, 1 queued, 2 running, 3 done, 4 failed
    pub fn bg_status(&self, path: &str) -> (i32, f32, String) {
        let (f, c) = match (self.bg_status, CString::new(path)) {
            (Some(f), Ok(c)) => (f, c),
            _ => return (0, 0.0, String::new()),
        };
        let mut progress: c_float = 0.0;
        let mut buf = vec![0 as c_char; 512];
        let st = unsafe { f(self.p, c.as_ptr(), &mut progress, buf.as_mut_ptr(), buf.len() as c_int) };
        let err = unsafe { CStr::from_ptr(buf.as_ptr()).to_string_lossy().into_owned() };
        (st, progress, err)
    }

    // ---- stems -----------------------------------------------------------------------------------
    /// True when the loaded library knows about stem separation at all.
    pub fn has_stems(&self) -> bool { self.stems_start.is_some() && self.stems_state.is_some() }
    pub fn stems_available(&self) -> bool { self.stems_available.map_or(false, |f| unsafe { f(self.p) } != 0) }
    pub fn stems_cached(&self) -> bool { self.stems_cached.map_or(false, |f| unsafe { f(self.p) } != 0) }
    pub fn has_stem_engines(&self) -> bool { self.stems_set_engine.is_some() }
    pub fn stems_set_engine(&self, engine: i32) { if let Some(f) = self.stems_set_engine { unsafe { f(self.p, engine) } } }
    pub fn stems_cached_for(&self, engine: i32) -> bool { self.stems_cached_for.map_or(false, |f| unsafe { f(self.p, engine) } != 0) }
    pub fn set_stem_dir(&self, engine: i32, dir: &str) {
        if let (Some(f), Ok(c)) = (self.set_stem_dir, CString::new(dir)) { unsafe { f(self.p, engine, c.as_ptr()) } }
    }
    pub fn stems_start(&self) -> bool { self.stems_start.map_or(false, |f| unsafe { f(self.p) } != 0) }
    pub fn stems_cancel(&self) { if let Some(f) = self.stems_cancel { unsafe { f(self.p) } } }
    /// 0 none, 1 running, 2 ready, 3 error
    pub fn stems_state(&self) -> i32 { self.stems_state.map_or(0, |f| unsafe { f(self.p) }) }
    pub fn has_export(&self) -> bool { self.export_start.is_some() && self.export_state.is_some() }
    pub fn export_start(&self, path: &str, metronome: bool) -> Result<bool, String> {
        let f = self.export_start.ok_or_else(|| "Ця версія ядра не вміє експортувати".to_string())?;
        let c = CString::new(path.as_bytes()).map_err(|e| e.to_string())?;
        Ok(unsafe { f(self.p, c.as_ptr(), metronome as c_int) } != 0)
    }
    pub fn set_quiet_bars(&self, enabled: bool, click_bars: i32, quiet_bars: i32) {
        if let Some(f) = self.set_quiet_bars { unsafe { f(self.p, enabled as c_int, click_bars, quiet_bars) } }
    }
    pub fn loop_wraps(&self) -> i64 { self.loop_wraps.map(|f| unsafe { f(self.p) } as i64).unwrap_or(0) }
    /// Waveform overview of every separated part (empty when the song is not separated or the library is older).
    pub fn stem_peaks(&self) -> Vec<Vec<f32>> {
        let (Some(count), Some(get)) = (self.stem_peak_count, self.get_stem_peaks) else { return Vec::new() };
        let k = unsafe { count(self.p) }.max(0) as usize;
        let n = unsafe { (self.peak_count)(self.p) }.max(0) as usize;
        (0..k).map(|i| {
            let mut out = vec![0f32; n];
            let got = if n > 0 { unsafe { get(self.p, i as c_int, out.as_mut_ptr(), n as c_int) }.max(0) as usize } else { 0 };
            out.truncate(got); out
        }).collect()
    }
    /// Metronome with no song (own tempo, beats per bar, accent, volume and sound).
    pub fn click_set(&self, on: bool, bpm: f64, beats: i32, accent: bool, volume: f32, sound: i32) {
        if let Some(f) = self.click_set { unsafe { f(self.p, on as c_int, bpm, beats, accent as c_int, volume, sound) } }
    }
    /// Position in the bar of the last click of that metronome, -1 when it is off.
    pub fn click_beat(&self) -> i32 { self.click_beat.map(|f| unsafe { f(self.p) }).unwrap_or(-1) }
    pub fn has_packs(&self) -> bool { self.pack_info.is_some() && self.pack_save.is_some() }
    /// The length of an audio file in seconds, 0 if it is not known without decoding (or the core is old).
    pub fn file_duration(&self, path: &str) -> f64 {
        match (self.file_duration, CString::new(path)) { (Some(f), Ok(c)) => unsafe { f(c.as_ptr()) }, _ => 0.0 }
    }
    /// Deletes what was computed for a song (never the audio file).
    pub fn forget_song(&self, path: &str) {
        if let (Some(f), Ok(c)) = (self.forget_song, CString::new(path)) { unsafe { f(self.p, c.as_ptr()) } }
    }
    /// Removes a song from the background analyses, waiting or running (nothing happens with an old core).
    pub fn bg_cancel(&self, path: &str) {
        if let (Some(f), Ok(c)) = (self.bg_cancel, CString::new(path)) { unsafe { f(self.p, c.as_ptr()) } }
    }
    /// JSON with the beat map of an analysed song, read from the cache ({"found":false} if there is none or the core is old).
    pub fn analysis_info(&self, path: &str, mode: i32) -> String {
        let none = || "{\"found\":false}".to_string();
        match (self.analysis_info, CString::new(path)) {
            (Some(f), Ok(c)) => unsafe { let s = f(self.p, c.as_ptr(), mode); if s.is_null() { none() } else { CStr::from_ptr(s).to_string_lossy().into_owned() } },
            _ => none(),
        }
    }
    /// JSON about the opened pack ({"isPack":false} for an ordinary song).
    pub fn pack_info(&self) -> String {
        match self.pack_info {
            Some(f) => unsafe { let s = f(self.p); if s.is_null() { "{\"isPack\":false}".into() } else { CStr::from_ptr(s).to_string_lossy().into_owned() } },
            None => "{\"isPack\":false}".into(),
        }
    }
    pub fn pack_save(&self, a: &PackArgs) -> Result<bool, String> {
        let f = self.pack_save.ok_or_else(|| "Ця версія ядра не вміє зберігати пакети: оновіть beat-core".to_string())?;
        let cs = |s: &str| CString::new(s.replace('\0', "")).map_err(|e| e.to_string());
        let (path, title, artist, owner, by, groups, names, loops) = (cs(&a.path)?, cs(&a.title)?, cs(&a.artist)?, cs(&a.owner)?, cs(&a.created_by)?, cs(&a.groups)?, cs(&a.group_names)?, cs(&a.loops)?);
        let o = PackOpts {
            path: path.as_ptr(), title: title.as_ptr(), artist: artist.as_ptr(), owner: owner.as_ptr(), created_by: by.as_ptr(),
            groups: groups.as_ptr(), group_names: names.as_ptr(), loops: loops.as_ptr(),
            include_mix: a.include_mix as c_int, include_acts: 1, flac_level: 5,
        };
        Ok(unsafe { f(self.p, &o) } != 0)
    }
    pub fn has_export_ex(&self) -> bool { self.export_start_ex.is_some() }
    /// Extended export: loop range, tempo, count-in, chosen parts, separate files, metronome options.
    pub fn export_start_ex(&self, a: &ExportArgs) -> Result<bool, String> {
        let f = self.export_start_ex.ok_or_else(|| "Ця версія ядра не вміє експортувати частину, відлік і окремі партії: оновіть beat-core".to_string())?;
        let c = CString::new(a.path.as_bytes()).map_err(|e| e.to_string())?;
        let n = a.stems.len().min(a.gains.len());
        let o = ExportOpts {
            path: c.as_ptr(), with_metronome: a.metronome as c_int, count_in_bars: a.count_in_bars,
            range_a: a.range.0, range_b: a.range.1, separate: a.separate as c_int,
            stems: a.stems.as_ptr(), gains: a.gains.as_ptr(), n_stems: n as c_int,
            speed_ratio: a.speed_ratio, accent: a.accent, quiet: a.quiet, click_into_stem: a.click_into_stem,
            format: a.format, quality: a.quality,
        };
        Ok(unsafe { f(self.p, &o) } != 0)
    }
    pub fn export_state(&self) -> i32 { self.export_state.map_or(0, |f| unsafe { f(self.p) }) }
    pub fn export_progress(&self) -> f32 { self.export_progress.map_or(0.0, |f| unsafe { f(self.p) }) }
    pub fn export_error(&self) -> String {
        match self.export_error {
            Some(f) => unsafe {
                let s = f(self.p);
                if s.is_null() { String::new() } else { CStr::from_ptr(s).to_string_lossy().into_owned() }
            },
            None => String::new(),
        }
    }
    pub fn export_cancel(&self) { if let Some(f) = self.export_cancel { unsafe { f(self.p) } } }
    pub fn stems_progress(&self) -> f32 { self.stems_progress.map_or(0.0, |f| unsafe { f(self.p) }) }
    pub fn stems_error(&self) -> String {
        match self.stems_error {
            Some(f) => unsafe {
                let s = f(self.p);
                if s.is_null() { String::new() } else { CStr::from_ptr(s).to_string_lossy().into_owned() }
            },
            None => String::new(),
        }
    }
    pub fn stem_names(&self) -> Vec<String> {
        let (count, name) = match (self.stems_count, self.stem_name) {
            (Some(c), Some(n)) => (c, n),
            _ => return Vec::new(),
        };
        let n = unsafe { count(self.p) }.max(0);
        (0..n)
            .map(|i| unsafe {
                let s = name(self.p, i);
                if s.is_null() { String::new() } else { CStr::from_ptr(s).to_string_lossy().into_owned() }
            })
            .collect()
    }
    pub fn stems_enable(&self, on: bool) { if let Some(f) = self.stems_enable { unsafe { f(self.p, on as c_int) } } }
    pub fn stems_enabled(&self) -> bool { self.stems_enabled.map_or(false, |f| unsafe { f(self.p) } != 0) }
    pub fn set_stem_gain(&self, i: i32, g: f32) { if let Some(f) = self.set_stem_gain { unsafe { f(self.p, i, g) } } }

    pub fn snap_to_bar(&self, s: f64) -> f64 { unsafe { (self.snap_to_bar)(self.p, s) } }
    pub fn snap_to_beat(&self, s: f64) -> f64 { unsafe { (self.snap_to_beat)(self.p, s) } }

    pub fn current_beat(&self) -> Option<CurrentBeat> {
        let (mut i, mut pos, mut len) = (0 as c_int, 0 as c_int, 0 as c_int);
        let ok = unsafe { (self.current_beat)(self.p, &mut i, &mut pos, &mut len) };
        if ok != 0 {
            Some(CurrentBeat { index: i, pos_in_bar: pos, bar_length: len })
        } else {
            None
        }
    }

    pub fn beats(&self) -> BeatData {
        let n = unsafe { (self.beat_count)(self.p) }.max(0) as usize;
        let mut times = vec![0f64; n];
        let mut pos_in_bar = vec![0i32; n];
        let mut bar_length = vec![0i32; n];
        if n > 0 {
            let got = unsafe {
                (self.get_beats)(
                    self.p,
                    times.as_mut_ptr(),
                    pos_in_bar.as_mut_ptr(),
                    bar_length.as_mut_ptr(),
                    n as c_int,
                )
            }
            .max(0) as usize;
            times.truncate(got);
            pos_in_bar.truncate(got);
            bar_length.truncate(got);
        }
        BeatData { times, pos_in_bar, bar_length }
    }

    /// Low / middle / high loudness for every peak (empty with an old core).
    pub fn wave_bands(&self) -> Vec<f32> {
        let Some(f) = self.get_bands else { return Vec::new() };
        let n = unsafe { (self.peak_count)(self.p) }.max(0) as usize * 3;
        let mut out = vec![0f32; n];
        if n > 0 { let got = unsafe { f(self.p, out.as_mut_ptr(), n as c_int) }.max(0) as usize; out.truncate(got); }
        out
    }
    pub fn peaks(&self) -> Vec<f32> {
        let n = unsafe { (self.peak_count)(self.p) }.max(0) as usize;
        let mut out = vec![0f32; n];
        if n > 0 {
            let got = unsafe { (self.get_peaks)(self.p, out.as_mut_ptr(), n as c_int) }.max(0) as usize;
            out.truncate(got);
        }
        out
    }
}

impl Drop for Core {
    fn drop(&mut self) {
        unsafe { (self.destroy)(self.p) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Runs against a tiny stub library built from beat_core_c.h (see BEATCORE_STUB_DIR).
    #[test]
    fn talks_to_stub_library() {
        let dir = match std::env::var("BEATCORE_STUB_DIR") {
            Ok(d) => d,
            Err(_) => return, // not configured: skip
        };
        let c = Core::load(&dir, None).expect("load stub");
        assert!(c.open_file("/some/song.mp3"));
        assert_eq!(c.state(), 3);
        assert!((c.duration() - 12.5).abs() < 1e-9);
        assert!((c.song_bpm() - 90.0).abs() < 1e-9);
        c.set_speed(0.75);
        assert!((c.speed() - 0.75).abs() < 1e-9);
        c.seek(4.25);
        assert!((c.position() - 4.25).abs() < 1e-9);
        c.play();
        assert!(c.is_playing());
        c.pause();
        assert!(!c.is_playing());
        assert!(c.set_loop(2.0, 6.0));
        assert!(!c.set_loop(6.0, 2.0));
        assert!(c.loop_enabled());
        c.clear_loop();
        assert!(!c.loop_enabled());
        assert!((c.snap_to_bar(5.3) - 4.0).abs() < 1e-9);
        let cb = c.current_beat().expect("beat");
        assert_eq!((cb.index, cb.pos_in_bar, cb.bar_length), (7, 3, 4));
        let b = c.beats();
        assert_eq!(b.times.len(), 25);
        assert_eq!(b.pos_in_bar[5], 2);
        assert_eq!(b.bar_length[24], 4);
        assert!((b.times[24] - 12.0).abs() < 1e-9);
        let p = c.peaks();
        assert_eq!(p.len(), 1250);
        assert!((p[149] - 0.49).abs() < 1e-6);
        c.set_metronome(true, 0.8, true);
        c.set_count_in(2, false);
        assert!(c.is_counting_in());
        assert_eq!(c.error(), "stub error");
        assert_eq!(c.click_sound_count(), 6);
        c.set_click_sound(3);
        assert_eq!(c.count_in_beat(), Some((2, 4)));
        // stems
        assert!(c.has_stems());
        assert!(c.has_meter_modes());
        assert!(c.set_meter_mode(1));
        assert!(c.stems_available());
        assert!(!c.stems_cached());
        assert!(c.stems_start());
        assert_eq!(c.stems_state(), 2);
        assert!((c.stems_progress() - 1.0).abs() < 1e-6);
        assert_eq!(c.stem_names(), vec!["drums", "bass", "other", "vocals"]);
        c.stems_enable(true);
        assert!(c.stems_enabled());
        c.set_stem_gain(0, 0.0);
        assert_eq!(c.stems_error(), "stems error");
    }

    #[test]
    fn missing_library_gives_error_text() {
        let e = Core::load("/definitely/not/here", None).err().expect("must fail");
        assert!(e.contains("Не знайдено"));
    }

    /// A library built before the metronome sounds / count-in progress existed must still load.
    #[test]
    fn older_library_without_new_functions_still_loads() {
        let dir = match std::env::var("BEATCORE_OLD_STUB_DIR") {
            Ok(d) => d,
            Err(_) => return,
        };
        let c = Core::load(&dir, None).expect("load old stub");
        assert_eq!(c.click_sound_count(), 0);
        assert_eq!(c.count_in_beat(), None);
        assert!(!c.has_stems());
        assert!(!c.has_meter_modes());
        assert!(!c.set_meter_mode(1));
        assert_eq!(c.stem_names(), Vec::<String>::new());
        assert_eq!(c.stems_state(), 0);
        c.stems_enable(true); // harmless no-ops
        c.set_stem_gain(1, 0.5);
        c.set_click_sound(2); // must be a harmless no-op
        assert!(c.open_file("/some/song.mp3"));
    }
}
