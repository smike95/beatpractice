mod awake;
mod core;
mod plugins;

use core::{Core, BC_ERROR};
use serde::Serialize;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State};

#[derive(Default)]
struct AppState {
    core: Mutex<Option<Core>>,
    dir: Mutex<Option<String>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct InitInfo {
    loaded: bool,
    dir: Option<String>,
    error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BeatNow {
    index: i32,
    pos_in_bar: i32,
    bar_length: i32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    state: i32,
    progress: f32,
    error: String,
    from_cache: bool,
    duration: f64,
    song_bpm: f64,
    playing: bool,
    position: f64,
    speed: f64,
    counting_in: bool,
    loop_enabled: bool,
    loop_wraps: i64,
    click_beat: i32,
    beat: Option<BeatNow>,
    count_in: Option<CountInNow>,
    stems: StemsNow,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StemsNow {
    state: i32,       // 0 none, 1 running, 2 ready, 3 error
    progress: f32,
    enabled: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StemsInfo {
    supported: bool,  // the core library has stem separation
    available: bool,  // ... and the model file is installed and a song is ready
    cached: bool,     // the parts of this song are already on disk
    error: String,
    names: Vec<String>,
    engines: bool,
    #[serde(rename = "cachedDemucs")] cached_demucs: bool,
    #[serde(rename = "cachedSpleeter")] cached_spleeter: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BgStatus {
    state: i32,      // 0 unknown, 1 queued, 2 running, 3 done, 4 failed
    progress: f32,
    error: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CountInNow {
    beat: i32,
    total: i32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Caps {
    click_sounds: i32,
    count_in_beats: bool,
    stems: bool,
    meter_modes: bool,
    packs: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SongData {
    times: Vec<f64>,
    pos_in_bar: Vec<i32>,
    bar_length: Vec<i32>,
    peaks: Vec<f32>,
}

fn config_file(app: &AppHandle) -> Option<std::path::PathBuf> {
    let dir = app.path().app_config_dir().ok()?;
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir.join("core_dir.txt"))
}

/// Windows gives resource paths a `\\?\` prefix; the native library and the C++ core prefer plain paths.
fn plain_path(p: &std::path::Path) -> String {
    let s = p.to_string_lossy().to_string();
    match s.strip_prefix(r"\\?\") {
        Some(rest) if !rest.starts_with("UNC\\") => rest.to_string(),
        _ => s,
    }
}

/// The core shipped inside the installed application (`<resources>/core-bundle`), if present.
fn bundled_core(app: &AppHandle) -> Option<String> {
    let dir = app.path().resource_dir().ok()?.join("core-bundle");
    if dir.join(core::LIB_REL).exists() { Some(plain_path(&dir)) } else { None }
}

/// Analysis results go to a writable per-user folder (the install folder may be read-only).
fn user_cache_dir(app: &AppHandle) -> Option<std::path::PathBuf> {
    app.path().app_local_data_dir().ok().map(|d| d.join("cache"))
}

fn load_into(state: &AppState, dir: &str, cache: Option<&std::path::Path>) -> Result<(), String> {
    let core = Core::load(dir, cache)?;
    // Drop the previous core first (stops audio), then install the new one.
    *state.core.lock().unwrap() = None;
    *state.core.lock().unwrap() = Some(core);
    *state.dir.lock().unwrap() = Some(dir.to_string());
    Ok(())
}

fn with_core<R>(state: &State<AppState>, f: impl FnOnce(&Core) -> R) -> Result<R, String> {
    let guard = state.core.lock().unwrap();
    match guard.as_ref() {
        Some(c) => Ok(f(c)),
        None => Err("Ядро не завантажене".to_string()),
    }
}

/// Called once at start: tries the folder remembered from the previous run.
#[tauri::command]
fn keep_awake(on: bool, screen: bool) {
    awake::set(on, screen);
}

fn plugins_root(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("plugins");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

/// Tells the core where the model of every installed plugin is.
fn apply_plugins(app: &AppHandle, state: &AppState) {
    let Ok(root) = plugins_root(app) else { return };
    let dirs = plugins::dirs(&root);
    if let Some(core) = state.core.lock().unwrap().as_ref() {
        for (engine, dir, installed) in dirs {
            core.set_stem_dir(engine, &if installed { plain_path(&dir) } else { String::new() });
        }
    }
}

/// The core lets go of a plugin before its files are replaced or deleted.
fn release_plugin(state: &AppState, id: &str) {
    if let Some(core) = state.core.lock().unwrap().as_ref() {
        core.set_stem_dir(if id == "spleeter" { 1 } else { 0 }, "");
    }
}

#[tauri::command]
fn plugins_list(app: AppHandle) -> Result<Vec<plugins::Plugin>, String> {
    Ok(plugins::list(&plugins_root(&app)?))
}

#[tauri::command(async)]
fn plugin_install(app: AppHandle, state: State<AppState>, path: String) -> Result<(), String> {
    let file = std::path::Path::new(&path);
    release_plugin(&state, &plugins::peek(file)?);
    let result = plugins::install(&plugins_root(&app)?, file);
    apply_plugins(&app, &state);
    result
}

#[tauri::command(async)]
fn plugin_remove(app: AppHandle, state: State<AppState>, id: String) -> Result<(), String> {
    release_plugin(&state, &id);
    let result = plugins::remove(&plugins_root(&app)?, &id);
    apply_plugins(&app, &state);
    result
}

#[tauri::command]
fn core_init(app: AppHandle, state: State<AppState>) -> InitInfo {
    if state.core.lock().unwrap().is_some() {
        return InitInfo { loaded: true, dir: state.dir.lock().unwrap().clone(), error: None };
    }
    if let Some(dir) = bundled_core(&app) {
        let cache = user_cache_dir(&app);
        return match load_into(&state, &dir, cache.as_deref()).map(|()| apply_plugins(&app, &state)) {
            Ok(()) => InitInfo { loaded: true, dir: Some(dir), error: None },
            Err(e) => InitInfo { loaded: false, dir: Some(dir), error: Some(e) },
        };
    }
    let saved = config_file(&app)
        .and_then(|f| std::fs::read_to_string(f).ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    match saved {
        None => InitInfo { loaded: false, dir: None, error: None },
        Some(dir) => match load_into(&state, &dir, None).map(|()| apply_plugins(&app, &state)) {
            Ok(()) => InitInfo { loaded: true, dir: Some(dir), error: None },
            Err(e) => InitInfo { loaded: false, dir: Some(dir), error: Some(e) },
        },
    }
}

#[tauri::command(async)]
fn core_load(app: AppHandle, state: State<AppState>, dir: String) -> Result<(), String> {
    load_into(&state, &dir, None)?;
    apply_plugins(&app, &state);
    if let Some(f) = config_file(&app) {
        let _ = std::fs::write(f, &dir);
    }
    Ok(())
}

#[tauri::command(async)]
fn core_open_file(state: State<AppState>, path: String, listen: Option<bool>) -> Result<bool, String> {
    with_core(&state, |c| if listen.unwrap_or(false) { c.open_listen(&path) } else { c.open_file(&path) })
}

/// Starts the analysis of another song in the background. 1 = nothing to do, 0 = started / queued, -1 = not supported.
#[tauri::command(async)]
fn core_bg_start(state: State<AppState>, path: String) -> Result<i32, String> {
    with_core(&state, |c| c.bg_start(&path))
}

#[tauri::command(async)]
fn core_abort_open(state: State<AppState>) -> Result<(), String> {
    with_core(&state, |c| c.abort_open())
}

#[tauri::command]
fn core_bg_status(state: State<AppState>, path: String) -> Result<BgStatus, String> {
    with_core(&state, |c| {
        let (state, progress, error) = c.bg_status(&path);
        BgStatus { state, progress, error }
    })
}

/// Opens the folder of a saved file in the file manager; the file is selected when `select` is true and it exists.
#[tauri::command]
fn reveal_in_folder(path: String, select: bool) -> Result<(), String> {
    use std::process::Command;
    let p = std::path::PathBuf::from(&path);
    let dir = if p.is_dir() { p.clone() } else { p.parent().map(|d| d.to_path_buf()).unwrap_or_else(|| p.clone()) };
    let select = select && p.is_file();
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let mut c = Command::new("explorer");
        if select {
            c.raw_arg(format!("/select,\"{}\"", path.replace('/', "\\")));
        } else {
            c.arg(&dir);
        }
        c.spawn().map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        let mut c = Command::new("open");
        if select { c.arg("-R").arg(&p); } else { c.arg(&dir); }
        c.spawn().map_err(|e| e.to_string())?;
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let _ = select;
        Command::new("xdg-open").arg(&dir).spawn().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command(async)]
fn core_unload(state: State<AppState>) -> Result<(), String> {
    with_core(&state, |c| c.unload())
}

/// Everything the UI needs every ~30 ms, in one call.
#[tauri::command]
fn core_snapshot(state: State<AppState>) -> Result<Snapshot, String> {
    with_core(&state, |c| {
        let st = c.state();
        Snapshot {
            state: st,
            progress: c.progress(),
            error: if st == BC_ERROR { c.error() } else { String::new() },
            from_cache: c.from_cache(),
            duration: c.duration(),
            song_bpm: c.song_bpm(),
            playing: c.is_playing(),
            position: c.position(),
            speed: c.speed(),
            counting_in: c.is_counting_in(),
            loop_enabled: c.loop_enabled(),
            loop_wraps: c.loop_wraps(),
            click_beat: c.click_beat(),
            count_in: c.count_in_beat().map(|(beat, total)| CountInNow { beat, total }),
            stems: StemsNow { state: c.stems_state(), progress: c.stems_progress(), enabled: c.stems_enabled() },
            beat: c.current_beat().map(|b| BeatNow {
                index: b.index,
                pos_in_bar: b.pos_in_bar,
                bar_length: b.bar_length,
            }),
        }
    })
}

/// Beat map and waveform peaks; call once after the song becomes READY.
#[tauri::command(async)]
fn core_song_data(state: State<AppState>) -> Result<SongData, String> {
    with_core(&state, |c| {
        let b = c.beats();
        SongData {
            times: b.times,
            pos_in_bar: b.pos_in_bar,
            bar_length: b.bar_length,
            peaks: c.peaks(),
        }
    })
}

/// Waveform peaks only (no beat map): available as soon as the sound is decoded, while the analysis still runs.
#[tauri::command(async)]
fn core_peaks(state: State<AppState>) -> Result<Vec<f32>, String> {
    with_core(&state, |c| c.peaks())
}

#[tauri::command(async)]
fn core_wave_bands(state: State<AppState>) -> Result<Vec<f32>, String> {
    with_core(&state, |c| c.wave_bands())
}

/// Waveform overview of every separated part (for drawing which parts are heard).
#[tauri::command(async)]
fn core_stem_peaks(state: State<AppState>) -> Result<Vec<Vec<f32>>, String> {
    with_core(&state, |c| c.stem_peaks())
}

/// What the loaded library can do (older libraries lack metronome sounds and count-in progress).
#[tauri::command]
fn core_caps(state: State<AppState>) -> Result<Caps, String> {
    with_core(&state, |c| {
        let sounds = c.click_sound_count();
        Caps { click_sounds: sounds, count_in_beats: sounds > 0, stems: c.has_stems(), meter_modes: c.has_meter_modes(), packs: c.has_packs() }
    })
}

/// Details about stem separation of the current song (call when a song becomes ready and when the state changes).
#[tauri::command]
fn core_stems_info(state: State<AppState>) -> Result<StemsInfo, String> {
    with_core(&state, |c| StemsInfo {
        supported: c.has_stems(),
        available: c.stems_available(),
        cached: c.stems_cached(),
        engines: c.has_stem_engines(),
        cached_demucs: c.stems_cached_for(0),
        cached_spleeter: c.stems_cached_for(1),
        error: if c.stems_state() == 3 { c.stems_error() } else { String::new() },
        names: if c.stems_state() == 2 { c.stem_names() } else { Vec::new() },
    })
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ExportStatus {
    supported: bool,
    state: i32, // 0 none, 1 running, 2 done, 3 error
    progress: f32,
    error: String,
}

#[tauri::command(async)]
fn core_export_start(state: State<AppState>, path: String, metronome: bool) -> Result<bool, String> {
    with_core(&state, |c| c.export_start(&path, metronome))?
}
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExportOptionsIn {
    path: String,
    metronome: bool,
    count_in_bars: i32,
    range_a: f64,
    range_b: f64,
    separate: bool,
    stems: Vec<i32>,
    gains: Vec<f32>,
    speed_ratio: f64,
    accent: i32,
    quiet: i32,
    click_into_stem: i32,
    #[serde(default)]
    format: i32,
    #[serde(default = "default_quality")]
    quality: i32,
}
fn default_quality() -> i32 { 6 }
#[tauri::command(async)]
fn core_export_start_ex(state: State<AppState>, options: ExportOptionsIn) -> Result<bool, String> {
    let o = options;
    with_core(&state, |c| {
        c.export_start_ex(&core::ExportArgs {
            path: o.path, metronome: o.metronome, count_in_bars: o.count_in_bars, range: (o.range_a, o.range_b), separate: o.separate,
            stems: o.stems, gains: o.gains, speed_ratio: o.speed_ratio, accent: o.accent, quiet: o.quiet, click_into_stem: o.click_into_stem,
            format: o.format, quality: o.quality,
        })
    })?
}
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct PackOptionsIn {
    path: String,
    title: String,
    artist: String,
    owner: String,
    created_by: String,
    groups: String,
    group_names: String,
    loops: String,
    include_mix: bool,
}
#[tauri::command(async)]
fn core_file_duration(state: State<AppState>, path: String) -> Result<f64, String> {
    with_core(&state, |c| c.file_duration(&path))
}
#[tauri::command(async)]
fn core_forget_song(state: State<AppState>, path: String) -> Result<(), String> {
    with_core(&state, |c| c.forget_song(&path))
}
#[tauri::command]
fn core_bg_cancel(state: State<AppState>, path: String) -> Result<(), String> {
    with_core(&state, |c| c.bg_cancel(&path))
}
/// JSON text: the beat map of an analysed song by its path (for the playlist, the song is not opened).
#[tauri::command(async)]
fn core_analysis_info(state: State<AppState>, path: String, mode: i32) -> Result<String, String> {
    with_core(&state, |c| c.analysis_info(&path, mode))
}
/// JSON text about the opened pack (the UI parses it).
#[tauri::command]
fn core_pack_info(state: State<AppState>) -> Result<String, String> {
    with_core(&state, |c| c.pack_info())
}
#[tauri::command(async)]
fn core_pack_save(state: State<AppState>, options: PackOptionsIn) -> Result<bool, String> {
    let o = options;
    with_core(&state, |c| {
        c.pack_save(&core::PackArgs {
            path: o.path, title: o.title, artist: o.artist, owner: o.owner, created_by: o.created_by,
            groups: o.groups, group_names: o.group_names, loops: o.loops, include_mix: o.include_mix,
        })
    })?
}
#[tauri::command]
fn core_click_set(state: State<AppState>, on: bool, bpm: f64, beats: i32, accent: bool, volume: f32, sound: i32) -> Result<(), String> {
    with_core(&state, |c| c.click_set(on, bpm, beats, accent, volume, sound))
}
#[tauri::command]
fn core_set_quiet_bars(state: State<AppState>, enabled: bool, click_bars: i32, quiet_bars: i32) -> Result<(), String> {
    with_core(&state, |c| c.set_quiet_bars(enabled, click_bars, quiet_bars))
}
#[tauri::command]
fn core_export_status(state: State<AppState>) -> Result<ExportStatus, String> {
    with_core(&state, |c| ExportStatus {
        supported: c.has_export(),
        state: c.export_state(),
        progress: c.export_progress(),
        error: if c.export_state() == 3 { c.export_error() } else { String::new() },
    })
}
#[tauri::command(async)]
fn core_export_cancel(state: State<AppState>) -> Result<(), String> { with_core(&state, |c| c.export_cancel()) }

#[tauri::command(async)]
fn core_stems_set_engine(state: State<AppState>, engine: i32) -> Result<(), String> { with_core(&state, |c| c.stems_set_engine(engine)) }
#[tauri::command(async)]
fn core_stems_start(state: State<AppState>) -> Result<bool, String> { with_core(&state, |c| c.stems_start()) }
#[tauri::command(async)]
fn core_stems_cancel(state: State<AppState>) -> Result<(), String> { with_core(&state, |c| c.stems_cancel()) }
#[tauri::command]
fn core_stems_enable(state: State<AppState>, on: bool) -> Result<(), String> { with_core(&state, |c| c.stems_enable(on)) }
#[tauri::command]
fn core_set_stem_gain(state: State<AppState>, index: i32, gain: f32) -> Result<(), String> {
    with_core(&state, |c| c.set_stem_gain(index, gain))
}

/// How eagerly bars follow the network: 0 automatic, 1 sensitive, 2 strict. Returns true when the loaded song was re-analysed.
#[tauri::command]
fn core_set_meter_mode(state: State<AppState>, mode: i32) -> Result<bool, String> { with_core(&state, |c| c.set_meter_mode(mode)) }

#[tauri::command]
fn core_set_click_subdivision(state: State<AppState>, mode: i32) -> Result<(), String> {
    with_core(&state, |c| c.set_click_subdivision(mode))
}

#[tauri::command]
fn core_set_click_sound(state: State<AppState>, id: i32) -> Result<(), String> {
    with_core(&state, |c| c.set_click_sound(id))
}

#[tauri::command]
fn core_play(state: State<AppState>) -> Result<(), String> { with_core(&state, |c| c.play()) }
#[tauri::command]
fn core_pause(state: State<AppState>) -> Result<(), String> { with_core(&state, |c| c.pause()) }
#[tauri::command]
fn core_seek(state: State<AppState>, seconds: f64) -> Result<(), String> { with_core(&state, |c| c.seek(seconds)) }
#[tauri::command]
fn core_set_speed(state: State<AppState>, ratio: f64) -> Result<(), String> { with_core(&state, |c| c.set_speed(ratio)) }
#[tauri::command]
fn core_set_metronome(state: State<AppState>, enabled: bool, volume: f32, accent: bool) -> Result<(), String> {
    with_core(&state, |c| c.set_metronome(enabled, volume, accent))
}
#[tauri::command]
fn core_set_song_volume(state: State<AppState>, volume: f32) -> Result<(), String> {
    with_core(&state, |c| c.set_song_volume(volume))
}
#[tauri::command]
fn core_set_count_in(state: State<AppState>, bars: i32, every_loop: bool) -> Result<(), String> {
    with_core(&state, |c| c.set_count_in(bars, every_loop))
}
#[tauri::command]
fn core_set_loop(state: State<AppState>, a: f64, b: f64) -> Result<bool, String> { with_core(&state, |c| c.set_loop(a, b)) }
#[tauri::command]
fn core_clear_loop(state: State<AppState>) -> Result<(), String> { with_core(&state, |c| c.clear_loop()) }
#[tauri::command]
fn core_snap_to_bar(state: State<AppState>, seconds: f64) -> Result<f64, String> { with_core(&state, |c| c.snap_to_bar(seconds)) }
#[tauri::command]
fn core_snap_to_beat(state: State<AppState>, seconds: f64) -> Result<f64, String> { with_core(&state, |c| c.snap_to_beat(seconds)) }

// ---- library pack (.beatlib): many .beatpack files in one file -------------------------------------------------
// Layout: "BPLIB001" | u64 manifest length | manifest (JSON text) | u32 count | count x (u64 length | the .beatpack bytes)
const LIB_MAGIC: &[u8; 8] = b"BPLIB001";
const LIB_MAX_MANIFEST: u64 = 64 * 1024 * 1024;
const LIB_MAX_FILES: u32 = 20000;

#[derive(Serialize)]
struct LibraryRead {
    manifest: String,
    files: Vec<String>,
}

fn millis_now() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

/// A fresh temporary folder where the packs of a library are made one by one.
#[tauri::command]
fn library_temp_dir() -> Result<String, String> {
    let dir = std::env::temp_dir().join(format!("beatpractice-lib-{}", millis_now()));
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.to_string_lossy().to_string())
}

fn write_library(files: &[String], manifest: &str, out: &str) -> std::io::Result<()> {
    use std::io::Write;
    let part = format!("{}.part", out);
    {
        let mut w = std::io::BufWriter::new(std::fs::File::create(&part)?);
        w.write_all(LIB_MAGIC)?;
        w.write_all(&(manifest.len() as u64).to_le_bytes())?;
        w.write_all(manifest.as_bytes())?;
        w.write_all(&(files.len() as u32).to_le_bytes())?;
        for f in files {
            let len = std::fs::metadata(f)?.len();
            w.write_all(&len.to_le_bytes())?;
            let mut r = std::fs::File::open(f)?;
            let copied = std::io::copy(&mut r, &mut w)?;
            if copied != len {
                return Err(std::io::Error::new(std::io::ErrorKind::Other, "a pack changed while it was being written"));
            }
        }
        w.flush()?;
    }
    let _ = std::fs::remove_file(out);
    std::fs::rename(&part, out)
}

/// Writes the library file and removes the temporary folder (only a folder made by library_temp_dir).
#[tauri::command]
fn library_write(files: Vec<String>, manifest: String, out: String, temp_dir: Option<String>) -> Result<(), String> {
    let r = write_library(&files, &manifest, &out).map_err(|e| e.to_string());
    if let Some(d) = temp_dir {
        let is_ours = std::path::Path::new(&d)
            .file_name()
            .map_or(false, |n| n.to_string_lossy().starts_with("beatpractice-lib-"));
        if is_ours {
            let _ = std::fs::remove_dir_all(&d);
        }
    }
    if r.is_err() {
        let _ = std::fs::remove_file(format!("{}.part", out));
    }
    r
}

fn read_library(base: &std::path::Path, path: &str) -> std::io::Result<LibraryRead> {
    use std::io::Read;
    let bad = |m: &str| std::io::Error::new(std::io::ErrorKind::InvalidData, m.to_string());
    let mut r = std::io::BufReader::new(std::fs::File::open(path)?);
    let mut magic = [0u8; 8];
    r.read_exact(&mut magic)?;
    if &magic != LIB_MAGIC {
        return Err(bad("this is not a BeatPractice library file"));
    }
    let mut b8 = [0u8; 8];
    r.read_exact(&mut b8)?;
    let mlen = u64::from_le_bytes(b8);
    if mlen > LIB_MAX_MANIFEST {
        return Err(bad("the library file is damaged"));
    }
    let mut mbytes = vec![0u8; mlen as usize];
    r.read_exact(&mut mbytes)?;
    let manifest = String::from_utf8(mbytes).map_err(|_| bad("the library file is damaged"))?;
    let mut b4 = [0u8; 4];
    r.read_exact(&mut b4)?;
    let count = u32::from_le_bytes(b4);
    if count > LIB_MAX_FILES {
        return Err(bad("the library file is damaged"));
    }
    let dir = base.join(format!("lib-{}", millis_now()));
    std::fs::create_dir_all(&dir)?;
    let mut files = Vec::new();
    for i in 0..count {
        r.read_exact(&mut b8)?;
        let len = u64::from_le_bytes(b8);
        let p = dir.join(format!("{:03}.beatpack", i + 1));
        let mut out = std::io::BufWriter::new(std::fs::File::create(&p)?);
        let copied = std::io::copy(&mut (&mut r).take(len), &mut out)?;
        if copied != len {
            return Err(bad("the library file is incomplete"));
        }
        std::io::Write::flush(&mut out)?;
        files.push(p.to_string_lossy().to_string());
    }
    Ok(LibraryRead { manifest, files })
}

/// Unpacks a library file into the data folder of the app (the tracks stay there) and returns the manifest and the paths of the packs.
#[tauri::command]
fn library_read(app: AppHandle, path: String) -> Result<LibraryRead, String> {
    let base = app.path().app_data_dir().map_err(|e| e.to_string())?.join("libraries");
    std::fs::create_dir_all(&base).map_err(|e| e.to_string())?;
    read_library(&base, &path).map_err(|e| e.to_string())
}

/// macOS: the app has just been dragged to Applications from the installer disk image and started: eject the disk image,
/// its Finder window closes with it. Only when the app runs from Applications and a mounted volume holds a copy of this very app.
#[cfg(target_os = "macos")]
fn eject_install_disk() {
    std::thread::spawn(|| {
        let exe = match std::env::current_exe() {
            Ok(p) => p,
            Err(_) => return,
        };
        let path = exe.to_string_lossy().to_string();
        let user_apps = std::env::var("HOME").map(|h| format!("{}/Applications/", h)).unwrap_or_default();
        if !(path.starts_with("/Applications/") || (!user_apps.is_empty() && path.starts_with(&user_apps))) {
            return;
        }
        let app_name = match exe
            .ancestors()
            .find(|a| a.extension().map_or(false, |x| x == "app"))
            .and_then(|a| a.file_name())
        {
            Some(n) => n.to_string_lossy().to_string(),
            None => return,
        };
        for _ in 0..4 {
            let mut busy = false;
            if let Ok(entries) = std::fs::read_dir("/Volumes") {
                for e in entries.flatten() {
                    if e.path().join(&app_name).exists() {
                        // hdiutil only detaches disk images; the volume may still be in use by Finder for a moment
                        let ok = std::process::Command::new("/usr/bin/hdiutil")
                            .arg("detach")
                            .arg(e.path())
                            .output()
                            .map(|o| o.status.success())
                            .unwrap_or(false);
                        if !ok {
                            busy = true;
                        }
                    }
                }
            }
            if !busy {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(2000));
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();

    // Only one copy of the program may run: a second launch just brings the existing window to the front.
    // (This plugin has to be registered first.)
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
        if let Some(w) = app.get_webview_window("main") {
            let _ = w.unminimize();
            let _ = w.show();
            let _ = w.set_focus();
        }
    }));

    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_http::init())
        .manage(AppState::default())
        .setup(|app| {
            #[cfg(target_os = "macos")]
            eject_install_disk();
            // The window is created hidden (no white rectangle while the page loads) and the page shows it when it is drawn.
            // If the page never does (a broken load), the window is shown after 6 seconds anyway.
            #[cfg(desktop)]
            {
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(6));
                    if let Some(w) = handle.get_webview_window("main") {
                        let _ = w.show();
                    }
                });
            }
            #[cfg(not(desktop))]
            let _ = app;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            core_init,
            plugins_list,
            plugin_install,
            plugin_remove,
            core_load,
            core_open_file,
            reveal_in_folder,
            core_bg_start,
            core_abort_open,
            core_bg_status,
            core_bg_cancel,
            core_forget_song,
            core_file_duration,
            core_analysis_info,
            core_unload,
            core_snapshot,
            core_caps,
            core_set_click_sound,
            core_set_click_subdivision,
            core_set_meter_mode,
            core_stems_info,
            core_stems_set_engine,
            core_stems_start,
            core_export_start,
            core_export_start_ex,
            core_set_quiet_bars,
            core_click_set,
            core_pack_info,
            core_pack_save,
            library_temp_dir,
            library_write,
            library_read,
            core_export_status,
            core_export_cancel,
            core_stems_cancel,
            core_stems_enable,
            core_set_stem_gain,
            core_song_data,
            core_peaks,
            core_wave_bands,
            core_stem_peaks,
            core_play,
            core_pause,
            core_seek,
            core_set_speed,
            core_set_metronome,
            core_set_song_volume,
            core_set_count_in,
            core_set_loop,
            core_clear_loop,
            core_snap_to_bar,
            core_snap_to_beat,
            keep_awake,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
