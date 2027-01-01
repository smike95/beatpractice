#include "audio_file.h"
#include "beat_core_c.h"
#include "player.h"
#include <cstring>
#include <mutex>
#include <string>

using namespace beatcore;
struct bc_player { Player p; std::string err, tmp; bc_player(const char* m, const char* c) : p(m ? m : "", c ? c : "") {} };

extern "C" {
bc_player* bc_create(const char* m, const char* c) { try { return new bc_player(m, c); } catch (...) { return nullptr; } }
void bc_destroy(bc_player* h) { delete h; }
int bc_open_file(bc_player* h, const char* path) { return h && path && h->p.openFile(path) ? 1 : 0; }
void bc_abort_open(bc_player* h) { if (h) h->p.abortOpen(); }
int bc_bg_start(bc_player* h, const char* path) { return h && path ? h->p.bgAnalyzeStart(path) : -1; }
int bc_bg_status(bc_player* h, const char* path, float* progress, char* err, int errCap) {
    if (progress) *progress = 0.f;
    if (err && errCap > 0) err[0] = 0;
    if (!h || !path) return 0;
    std::string e; float pr = 0.f;
    const int st = h->p.bgAnalyzeStatus(path, &pr, &e);
    if (progress) *progress = pr;
    if (err && errCap > 0) { std::snprintf(err, (size_t)errCap, "%s", e.c_str()); }
    return st;
}
void bc_unload(bc_player* h) { if (h) h->p.unload(); }
int bc_state(bc_player* h) { return h ? (int)h->p.state() : BC_ERROR; }
float bc_progress(bc_player* h) { return h ? h->p.progress() : 0.f; }
const char* bc_error(bc_player* h) { if (!h) return ""; h->err = h->p.error(); return h->err.c_str(); }
int bc_from_cache(bc_player* h) { return h && h->p.fromCache() ? 1 : 0; }
double bc_duration(bc_player* h) { return h ? h->p.durationSeconds() : 0; }
double bc_song_bpm(bc_player* h) { return h ? h->p.songBpm() : 0; }
void bc_play(bc_player* h) { if (h) h->p.play(); }
void bc_pause(bc_player* h) { if (h) h->p.pause(); }
int bc_is_playing(bc_player* h) { return h && h->p.isPlaying() ? 1 : 0; }
void bc_seek(bc_player* h, double s) { if (h) h->p.seekSeconds(s); }
double bc_position(bc_player* h) { return h ? h->p.positionSeconds() : 0; }
void bc_set_speed(bc_player* h, double r) { if (h) h->p.setSpeed(r); }
double bc_speed(bc_player* h) { return h ? h->p.speed() : 1.0; }
void bc_set_metronome(bc_player* h, int en, float vol, int acc) { if (!h) return; MetronomeSettings s = h->p.metronomeSettings(); s.enabled = en != 0; s.volume = vol; s.accentFirstBeat = acc != 0; h->p.setMetronome(s); }
void bc_set_quiet_bars(bc_player* h, int on, int click_bars, int quiet_bars) {
    if (!h) return; MetronomeSettings s = h->p.metronomeSettings(); s.quietEnabled = on != 0; s.clickBars = click_bars; s.quietBars = quiet_bars; h->p.setMetronome(s);
}
long bc_loop_wraps(bc_player* h) { return h ? h->p.loopWraps() : 0; }
void bc_set_song_volume(bc_player* h, float v) { if (h) h->p.setSongVolume(v); }
void bc_set_count_in(bc_player* h, int bars, int every) { if (!h) return; CountInSettings s; s.bars = bars; s.everyLoopRestart = every != 0; h->p.setCountIn(s); }
int bc_is_counting_in(bc_player* h) { return h && h->p.isCountingIn() ? 1 : 0; }
int bc_set_meter_mode(bc_player* h, int mode) { return h && h->p.setMeterMode(mode) ? 1 : 0; }
int bc_meter_mode(bc_player* h) { return h ? h->p.meterMode() : 0; }
int bc_export_start(bc_player* h, const char* path, int met) { return h && path && h->p.exportStart(path, met != 0) ? 1 : 0; }
int bc_export_start_ex(bc_player* h, const bc_export_opts* o) {
    if (!h || !o || !o->path) return 0;
    beatcore::ExportRequest r; r.path = o->path; r.withMetronome = o->with_metronome != 0; r.countInBars = o->count_in_bars;
    r.rangeA = o->range_a; r.rangeB = o->range_b; r.separate = o->separate != 0;
    for (int i = 0; o->stems && i < o->n_stems; ++i) { r.stems.push_back(o->stems[i]); r.stemGains.push_back(o->gains ? o->gains[i] : 1.0f); }
    r.speedRatio = o->speed_ratio; r.accent = o->accent; r.quiet = o->quiet; r.clickIntoStem = o->click_into_stem;
    r.format = o->format; r.quality = o->quality;
    return h->p.exportStart(r) ? 1 : 0;
}
void bc_click_set(bc_player* h, int on, double bpm, int beats, int accent, float volume, int sound) { if (h) h->p.setStandaloneClick(on != 0, bpm, beats, accent != 0, volume, sound); }
int bc_click_beat(bc_player* h) { return h ? h->p.standaloneClickBeat() : -1; }
void bc_set_low_memory(bc_player* h, int on) { if (h) h->p.setLowMemory(on != 0); }
double bc_file_duration(const char* path) { return path ? beatcore::probeAudioDuration(path) : 0.0; }
int bc_open_listen(bc_player* h, const char* path) { return h && path && h->p.openFile(path, false) ? 1 : 0; }
void bc_forget_song(bc_player* h, const char* path) { if (h && path) h->p.forgetSong(path); }
void bc_bg_cancel(bc_player* h, const char* path) { if (h && path) h->p.bgAnalyzeCancel(path); }
const char* bc_analysis_info(bc_player* h, const char* path, int mode) { if (!h || !path) return "{\"found\":false}"; h->tmp = h->p.analysisInfoJson(path, mode); return h->tmp.c_str(); }
const char* bc_pack_info(bc_player* h) { if (!h) return "{}"; h->tmp = h->p.packInfoJson(); return h->tmp.c_str(); }
int bc_pack_save(bc_player* h, const bc_pack_opts* o) {
    if (!h || !o || !o->path) return 0;
    beatcore::PackRequest r; r.path = o->path;
    r.title = o->title ? o->title : ""; r.artist = o->artist ? o->artist : ""; r.ownerId = o->owner ? o->owner : ""; r.createdBy = o->created_by ? o->created_by : "";
    r.includeMix = o->include_mix != 0; r.includeActs = o->include_acts != 0; r.flacLevel = o->flac_level > 0 ? o->flac_level : 5;
    // groups come as a text: parts of a group separated by ',', groups by ';', e.g. "0,2;1;3,4" ; names by ';' too (may be empty)
    if (o->groups) { std::string g = o->groups; size_t pos = 0;
        while (pos <= g.size()) { size_t e = g.find(';', pos); if (e == std::string::npos) e = g.size(); std::vector<int> idx; std::string seg = g.substr(pos, e - pos); size_t q = 0;
            while (q < seg.size()) { size_t c = seg.find(',', q); if (c == std::string::npos) c = seg.size(); if (c > q) idx.push_back(std::atoi(seg.substr(q, c - q).c_str())); q = c + 1; }
            if (!idx.empty()) r.groups.push_back(idx); pos = e + 1; } }
    if (o->group_names) { std::string g = o->group_names; size_t pos = 0; while (pos <= g.size()) { size_t e = g.find(';', pos); if (e == std::string::npos) e = g.size(); r.groupNames.push_back(g.substr(pos, e - pos)); pos = e + 1; } }
    if (o->loops) { std::string s = o->loops; size_t pos = 0;   // loops as lines "start|end|name\n"
        while (pos < s.size()) { size_t e = s.find('\n', pos); if (e == std::string::npos) e = s.size(); std::string line = s.substr(pos, e - pos); pos = e + 1;
            size_t a1 = line.find('|'), a2 = a1 == std::string::npos ? a1 : line.find('|', a1 + 1); if (a2 == std::string::npos) continue;
            r.loops.push_back({line.substr(a2 + 1), std::atof(line.substr(0, a1).c_str()), std::atof(line.substr(a1 + 1, a2 - a1 - 1).c_str())}); } }
    return h->p.packSave(r) ? 1 : 0;
}
int bc_export_state(bc_player* h) { return h ? h->p.exportState() : 0; }
float bc_export_progress(bc_player* h) { return h ? h->p.exportProgress() : 0.f; }
const char* bc_export_error(bc_player* h) { if (!h) return ""; h->err = h->p.exportError(); return h->err.c_str(); }
void bc_export_cancel(bc_player* h) { if (h) h->p.exportCancel(); }
int bc_stems_available(bc_player* h) { return h && h->p.stemsAvailable() ? 1 : 0; }
int bc_stems_cached(bc_player* h) { return h && h->p.stemsCached() ? 1 : 0; }
void bc_stems_set_engine(bc_player* h, int engine) { if (h) h->p.setStemEngine(engine); }
int bc_stems_cached_for(bc_player* h, int engine) { return h && h->p.stemsCachedFor(engine) ? 1 : 0; }
void bc_set_stem_dir(bc_player* h, int engine, const char* dir) { if (h) h->p.setStemDir(engine, dir ? dir : ""); }
int bc_stems_start(bc_player* h) { return h && h->p.stemsStart() ? 1 : 0; }
void bc_stems_cancel(bc_player* h) { if (h) h->p.stemsCancel(); }
int bc_stems_state(bc_player* h) { return h ? (int)h->p.stemsState() : 0; }
float bc_stems_progress(bc_player* h) { return h ? h->p.stemsProgress() : 0.f; }
const char* bc_stems_error(bc_player* h) { if (!h) return ""; h->err = h->p.stemsError(); return h->err.c_str(); }
int bc_stems_count(bc_player* h) { return h ? (int)h->p.stemNames().size() : 0; }
const char* bc_stem_name(bc_player* h, int i) { if (!h) return ""; auto n = h->p.stemNames(); h->tmp = (i >= 0 && i < (int)n.size()) ? n[i] : std::string(); return h->tmp.c_str(); }
void bc_stems_enable(bc_player* h, int on) { if (h) h->p.setStemsEnabled(on != 0); }
int bc_stems_enabled(bc_player* h) { return h && h->p.stemsEnabled() ? 1 : 0; }
void bc_set_stem_gain(bc_player* h, int i, float g) { if (h) h->p.setStemGain(i, g); }
int bc_count_in_beat(bc_player* h, int* beat, int* total) { return h && h->p.countInBeat(beat, total) ? 1 : 0; }
void bc_set_click_subdivision(bc_player* h, int mode) { if (h) h->p.setClickSubdivision(mode); }
void bc_set_click_sound(bc_player* h, int id) { if (h) h->p.setClickSound(id); }
int bc_click_sound_count(void) { return PlaybackEngine::clickSoundCount(); }
int bc_set_loop(bc_player* h, double a, double b) { return h && h->p.setLoop(a, b) ? 1 : 0; }
void bc_clear_loop(bc_player* h) { if (h) h->p.clearLoop(); }
int bc_loop_enabled(bc_player* h) { return h && h->p.loopEnabled() ? 1 : 0; }
double bc_snap_to_bar(bc_player* h, double s) { return h ? h->p.snapToBar(s) : s; }
double bc_snap_to_beat(bc_player* h, double s) { return h ? h->p.snapToBeat(s) : s; }
int bc_current_beat(bc_player* h, int* bi, int* pos, int* len) {
    if (!h) return 0; BeatInfo b = h->p.currentBeat(); if (b.beatIndex < 0) return 0;
    if (bi) *bi = b.beatIndex; if (pos) *pos = b.posInBar; if (len) *len = b.barLength; return 1;
}
int bc_beat_count(bc_player* h) { if (!h) return 0; auto m = h->p.beatMap(); return m ? (int)m->beats.size() : 0; }
int bc_get_beats(bc_player* h, double* t, int* pos, int* len, int cap) {
    if (!h) return 0; auto m = h->p.beatMap(); if (!m) return 0;
    int n = std::min<int>(cap, (int)m->beats.size());
    for (int i = 0; i < n; ++i) { if (t) t[i] = m->beats[i]; if (pos) pos[i] = m->posInBar[i]; if (len) len[i] = m->barLength[i]; }
    return n;
}
int bc_stem_peak_count(bc_player* h) { return h ? (int)h->p.stemPeaks().size() : 0; }
int bc_get_stem_peaks(bc_player* h, int k, float* out, int cap) {
    if (!h || !out || k < 0) return 0; auto v = h->p.stemPeaks(); if ((size_t)k >= v.size()) return 0;
    int n = std::min<int>(cap, (int)v[(size_t)k].size()); std::copy(v[(size_t)k].begin(), v[(size_t)k].begin() + n, out); return n;
}
int bc_get_bands(bc_player* h, float* out, int cap) {
    if (!h || !out) return 0; auto v = h->p.waveBands(); int n = std::min<int>(cap, (int)v.size());
    for (int i = 0; i < n; ++i) out[i] = v[i]; return n;
}
int bc_peak_count(bc_player* h) { return h ? (int)h->p.peaks().size() : 0; }
int bc_get_peaks(bc_player* h, float* out, int cap) {
    if (!h || !out) return 0; auto v = h->p.peaks(); int n = std::min<int>(cap, (int)v.size());
    for (int i = 0; i < n; ++i) out[i] = v[i]; return n;
}
}
