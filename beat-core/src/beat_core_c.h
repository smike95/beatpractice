/* Flat C interface to beat-core. It is loaded at run time by the BeatPractice application (Rust, libloading) and can be used from
   any language with a C FFI. All functions are thread-safe with respect to each other (call from the UI thread).
   Strings and file paths are UTF-8 (also on Windows). */
#ifndef BEAT_CORE_C_H
#define BEAT_CORE_C_H
#ifdef __cplusplus
extern "C" {
#endif
#if defined(_WIN32)
#define BC_API __declspec(dllexport)
#else
#define BC_API __attribute__((visibility("default")))
#endif

typedef struct bc_player bc_player;

/* state values */
enum { BC_IDLE = 0, BC_DECODING = 1, BC_ANALYZING = 2, BC_READY = 3, BC_ERROR = 4 };

BC_API bc_player* bc_create(const char* model_dir, const char* cache_dir);
BC_API void       bc_destroy(bc_player*);

/* opening is asynchronous: poll bc_state / bc_progress. Returns 1 if started, 0 if busy. */
BC_API int         bc_open_file(bc_player*, const char* path);
/* background analysis of ANOTHER song while the current one keeps playing. bc_bg_start: 1 = nothing to do (already analysed, or a pack),
   0 = queued / running, -1 = not supported (no analysis in this build, or low-memory mode). Afterwards bc_open_file() of that song takes
   about a second. bc_bg_status: 0 unknown, 1 queued, 2 running (*progress 0..1), 3 done, 4 failed (err gets the reason, at most errCap-1 bytes).
   progress and err may be NULL. */
/* leaves the song that is being decoded / analysed (state becomes IDLE) so that another one can be opened at once */
BC_API void        bc_abort_open(bc_player*);
BC_API int         bc_bg_start(bc_player*, const char* path);
BC_API int         bc_bg_status(bc_player*, const char* path, float* progress, char* err, int errCap);
/* JSON: the beat map of an already analysed song, read from the cache by its path (see Player::analysisInfoJson); valid until the next call */
BC_API double      bc_file_duration(const char* path);   /* seconds, 0 if not known without decoding; needs no player */
BC_API int         bc_open_listen(bc_player*, const char* path);   /* like bc_open_file, but never analyses */
BC_API int         bc_get_bands(bc_player*, float* out, int cap);   /* 3 per peak (low, mid, high); returns the count */
BC_API void        bc_forget_song(bc_player*, const char* path);   /* deletes the cached analysis and parts, never the audio */
BC_API void        bc_bg_cancel(bc_player*, const char* path);   /* removes a song from the background analyses (waiting or running) */
BC_API const char* bc_analysis_info(bc_player*, const char* path, int meter_mode);
BC_API void        bc_unload(bc_player*);               /* forget the current song (no-op while loading) */
BC_API int         bc_state(bc_player*);
BC_API float       bc_progress(bc_player*);            /* 0..1 */
BC_API const char* bc_error(bc_player*);               /* valid until the next call of bc_error */
BC_API int         bc_from_cache(bc_player*);

BC_API double bc_duration(bc_player*);                 /* seconds */
BC_API double bc_song_bpm(bc_player*);                 /* average tempo of the original recording */

BC_API void   bc_play(bc_player*);
BC_API void   bc_pause(bc_player*);
BC_API int    bc_is_playing(bc_player*);
BC_API void   bc_seek(bc_player*, double seconds);     /* original-song seconds */
BC_API double bc_position(bc_player*);                 /* original-song seconds */
/* Export the song as it sounds now (tempo, volume, parts on/off and levels) to a 16-bit WAV file, in the background.
   bc_export_state: 0 none, 1 running, 2 done, 3 error. Returns 1 if started. */
BC_API int         bc_export_start(bc_player*, const char* wav_path, int with_metronome);
/* Extended export. Options (fill the whole struct; unused fields = 0, use -1 where noted):
   count_in_bars 0..4 (only with the metronome). range_a/range_b (seconds of the original song): if range_b > range_a >= 0, only that part is
   exported (e.g. an A-B loop). stems/gains/n_stems: the parts to include and their levels (n_stems = 0: the song as it is).
   separate = 0: one mix file. separate = 1: one file per part, "<path without .wav> - <part>.wav" (original level), plus "... - click.wav" with the
   metronome when with_metronome is set, unless click_into_stem (index of a part, else -1) says that part gets the clicks. All files have the same
   length (a count-in is silent in the parts that carry no clicks) so they stay aligned.
   speed_ratio: tempo of the export (target_bpm / song_bpm, 0.25..2), <= 0 = the current tempo of the player.
   accent / quiet: -1 as set in the player, 0 off, 1 on (accent on the first beat; quiet bars with the player's bar counts). */
typedef struct {
    const char* path;
    int with_metronome, count_in_bars;
    double range_a, range_b;
    int separate;
    const int* stems; const float* gains; int n_stems;
    double speed_ratio;
    int accent, quiet, click_into_stem;
    int format;    /* 0 WAV, 1 FLAC, 2 Ogg Vorbis */
    int quality;   /* Ogg Vorbis only, 0..10 (6 is about 192 kbit/s) */
} bc_export_opts;
BC_API int         bc_export_start_ex(bc_player*, const bc_export_opts* opts);
/* .beatpack (see PACK-FORMAT.md). bc_open_file() also opens a pack (no analysis, no models). bc_pack_info: JSON about the opened pack
   ({"isPack":false} for an ordinary song). bc_pack_save runs in the background: use bc_export_state / progress / error to follow it.
   groups: indices of the parts, ',' inside a group, ';' between groups ("" = no parts, only the song; then include_mix must be 1);
   group_names: names for the groups, ';' between ("" = the part names joined with '+'); loops: lines "start|end|name\n". */
typedef struct {
    const char* path; const char* title; const char* artist; const char* owner; const char* created_by;
    const char* groups; const char* group_names; const char* loops;
    int include_mix, include_acts, flac_level;
} bc_pack_opts;
/* Call before bc_open_file on devices with little memory: the song is kept as 16-bit samples (half the memory). Separated parts always are. */
/* metronome with no song: endless clicks at bpm, beats per bar, own accent / volume / sound (0..); works also with no song open. bc_click_beat: position in the bar of the last click, -1 = off */
BC_API void        bc_click_set(bc_player*, int on, double bpm, int beats, int accent, float volume, int sound);
BC_API int         bc_click_beat(bc_player*);
BC_API void        bc_set_low_memory(bc_player*, int on);
BC_API const char* bc_pack_info(bc_player*);
BC_API int         bc_pack_save(bc_player*, const bc_pack_opts* opts);
BC_API int         bc_export_state(bc_player*);
BC_API float       bc_export_progress(bc_player*);
BC_API const char* bc_export_error(bc_player*);
BC_API void        bc_export_cancel(bc_player*);

BC_API void   bc_set_speed(bc_player*, double ratio);  /* 0.25 .. 2.0 ; target_bpm / song_bpm */
BC_API double bc_speed(bc_player*);

BC_API void bc_set_metronome(bc_player*, int enabled, float volume, int accent_first_beat);
/* Quiet bars: the clicks sound for click_bars bars (1..16), then are silent for quiet_bars bars (1..16), and so on. The bars are counted from the
   start of the A-B loop while it is on (every pass is the same), otherwise from the first bar. Count-in clicks are not affected. */
BC_API void bc_set_quiet_bars(bc_player*, int enabled, int click_bars, int quiet_bars);
/* number of times the A-B loop has wrapped from B to A since the song was opened (to count passes) */
BC_API long bc_loop_wraps(bc_player*);
BC_API void bc_set_song_volume(bc_player*, float volume);
BC_API void bc_set_count_in(bc_player*, int bars, int every_loop_restart);
BC_API int  bc_is_counting_in(bc_player*);
/* while counting in: *beat = number (1-based) of the latest click, *total = clicks in the count-in. Returns 1 while counting in. */
BC_API int  bc_count_in_beat(bc_player*, int* beat, int* total);
/* meter recognition: 0 automatic, 1 sensitive (follows the network more closely), 2 strict (only 3 and 4 beats).
   Applies instantly to the loaded song (re-reads the saved network output); returns 1 if the song's beat map was rebuilt.
   The chosen mode is also used for songs opened afterwards. After a change, read the beats again (bc_get_beats). */
/* mode: 0 auto, 1 sensitive, 2 strict; add 10 to also divide the tempo by two (10, 11, 12). */
BC_API int  bc_set_meter_mode(bc_player*, int mode);
BC_API int  bc_meter_mode(bc_player*);

/* stems: the song split into parts by a Demucs model from the models folder: 6 parts (drums, bass, other, vocals, guitar, piano)
   with htdemucs_6s*.onnx, otherwise 4 parts (drums, bass, other, vocals) with htdemucs*.onnx. The part names come from bc_stem_name.
   bc_stems_start runs in the background; poll bc_stems_state: 0 none, 1 running, 2 ready, 3 error. Results are cached on disk.
   When ready, bc_stems_enable(1) plays the parts instead of the original mix, each with its own level (bc_set_stem_gain 0..1.5). */
BC_API int         bc_stems_available(bc_player*);   /* a song is ready and the model file exists */
BC_API int         bc_stems_cached(bc_player*);      /* the parts of this song are already on disk */
/* which engine separates: 0 = HT-Demucs, 1 = Spleeter (5 parts); each keeps its own result on disk */
BC_API void bc_stems_set_engine(bc_player* h, int engine);
BC_API int bc_stems_cached_for(bc_player* h, int engine);
// The folder of the plugin that holds the model of an engine (UTF-8), "" = not installed. Once called, modelDir is not searched for stem models.
BC_API void bc_set_stem_dir(bc_player* h, int engine, const char* dir);
BC_API int         bc_stems_start(bc_player*);
BC_API void        bc_stems_cancel(bc_player*);
BC_API int         bc_stems_state(bc_player*);
BC_API float       bc_stems_progress(bc_player*);
BC_API const char* bc_stems_error(bc_player*);
BC_API int         bc_stems_count(bc_player*);
BC_API const char* bc_stem_name(bc_player*, int index);   /* valid until the next call of bc_stem_name */
BC_API void        bc_stems_enable(bc_player*, int on);
BC_API int         bc_stems_enabled(bc_player*);
BC_API void        bc_set_stem_gain(bc_player*, int index, float gain);

/* metronome sound: 0 classic, 1 wood block, 2 hi-hat, 3 rim click, 4 cowbell, 5 electronic beep */
BC_API void bc_set_click_sound(bc_player*, int id);
BC_API void bc_set_click_subdivision(bc_player*, int mode);   /* 0 off, 1 half-beat clicks */
BC_API int  bc_click_sound_count(void);

BC_API int    bc_set_loop(bc_player*, double a_seconds, double b_seconds); /* 1 = ok */
BC_API void   bc_clear_loop(bc_player*);
BC_API int    bc_loop_enabled(bc_player*);
BC_API double bc_snap_to_bar(bc_player*, double seconds);
BC_API double bc_snap_to_beat(bc_player*, double seconds);

/* beat the sound is currently at (for the visual metronome). Returns 1 if valid. */
BC_API int bc_current_beat(bc_player*, int* beat_index, int* pos_in_bar, int* bar_length);

/* the whole beat map (for waveform markers). Call with null buffers to get the count. */
BC_API int bc_beat_count(bc_player*);
BC_API int bc_get_beats(bc_player*, double* times, int* pos_in_bar, int* bar_length, int capacity);

/* waveform overview: 100 values per second of audio, each 0..1 (loudest sample in that 10 ms) */
BC_API int bc_peak_count(bc_player*);
/* waveform overview of every separated part: bc_stem_peak_count = number of parts (0 if not separated), bc_get_stem_peaks copies part k (same resolution as bc_get_peaks) */
BC_API int bc_stem_peak_count(bc_player*);
BC_API int bc_get_stem_peaks(bc_player*, int k, float* out, int capacity);
BC_API int bc_get_peaks(bc_player*, float* out, int capacity);

#ifdef __cplusplus
}
#endif
#endif
