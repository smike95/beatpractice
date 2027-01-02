#include "portable_path.h"
#include "player.h"
#include "package.h"
#include "audio_writer.h"
#include "sysmem.h"
#include "../third_party/json.hpp"
#include "audio_file.h"
#include "stem_separator.h"
#include "spleeter_separator.h"
#include "../third_party/miniaudio.h"
#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstdio>
#include <condition_variable>
#include <deque>
#include <fstream>
#include <map>
#ifdef _WIN32
extern "C" __declspec(dllimport) void* __stdcall GetCurrentThread(void);
extern "C" __declspec(dllimport) int __stdcall SetThreadPriority(void*, int);
#elif defined(__APPLE__)
#include <pthread/qos.h>
#else
#include <sys/resource.h>
#endif

namespace beatcore {

namespace {
constexpr int kEngineRate = 44100;

uint64_t fnv1a(const std::string& path, uint64_t seed, uint64_t* sizeOut) {
    std::ifstream f(bcpath::make(path), std::ios::binary);
    uint64_t h = 1469598103934665603ULL ^ seed, n = 0;
    std::vector<char> buf(1 << 16);
    while (f) { f.read(buf.data(), buf.size()); std::streamsize g = f.gcount();
        for (std::streamsize i = 0; i < g; ++i) { h ^= (unsigned char)buf[i]; h *= 1099511628211ULL; } n += (uint64_t)g; }
    if (sizeOut) *sizeOut = n;
    return h;
}
long fileSize(const std::string& p) { return bcpath::fileSize(p); }

// The name of the song's file without folders and extension, made safe for a file name, at most 80 bytes (cut between UTF-8 characters).
// The cache files begin with it, so one can tell which song a file belongs to.
std::string readableStem(const std::string& path) {
    size_t cut = path.find_last_of("/\\");
    std::string n = cut == std::string::npos ? path : path.substr(cut + 1);
    size_t dot = n.find_last_of('.');
    if (dot != std::string::npos && dot > 0) n.resize(dot);
    std::string o;
    for (unsigned char c : n) {
        if (c < 0x20 || c == '/' || c == '\\' || c == ':' || c == '*' || c == '?' || c == '"' || c == '<' || c == '>' || c == '|') o.push_back('_');
        else o.push_back((char)c);
    }
    size_t b = o.find_first_not_of(' ');
    o = b == std::string::npos ? std::string() : o.substr(b);
    while (!o.empty() && (o.back() == ' ' || o.back() == '.')) o.pop_back();
    if (o.size() > 80) { size_t k = 80; while (k > 0 && (((unsigned char)o[k]) & 0xC0) == 0x80) --k; o.resize(k); while (!o.empty() && (o.back() == ' ' || o.back() == '.')) o.pop_back(); }
    return o;
}

// A background job must not take the processor from the sound that is playing.
void lowerThreadPriority() {
#ifdef _WIN32
    SetThreadPriority(GetCurrentThread(), -1);                 // THREAD_PRIORITY_BELOW_NORMAL
#elif defined(__APPLE__)
    pthread_set_qos_class_self_np(QOS_CLASS_UTILITY, 0);
#else
    setpriority(PRIO_PROCESS, 0, 10);                          // on Linux 0 = the calling thread
#endif
}
struct BgStopped {};
struct BgYield {};       // a background analysis gives the network to a song that the person is opening now (it is queued again)
struct OpenAborted {};   // thrown while a song is being opened when abortOpen() asks to leave it   // thrown from the progress callback to end a background analysis early
}

struct Player::Impl {
    std::string modelDir, cacheDir;
    std::atomic<int> state{(int)PlayerState::Idle};
    std::atomic<float> prog{0.f};
    std::atomic<bool> cached{false};
    mutable std::mutex mu; std::string err; std::shared_ptr<const BeatMap> map;
    std::thread worker;

    // current engine; swapped atomically, the old one is deleted after the audio thread has surely left it
    std::atomic<PlaybackEngine*> engine{nullptr};
    // settings remembered so a newly opened song inherits them
    std::atomic<double> speedS{1.0}; MetronomeSettings metS; std::atomic<float> volS{1.0f}; CountInSettings ciS; std::atomic<int> clickS{0}, subS{0};

    // ---- stems ----
    std::thread stemWorker;
    std::atomic<int> stemState{(int)StemState::None};
    std::atomic<float> stemProg{0.f};
    std::atomic<bool> stemCancel{false}, stemsOn{false};
    std::atomic<float> stemGains[8];
    std::atomic<int> songGen{0};                  // changes whenever a new song is opened
    std::string songPath, cacheBase;              // set by run() before the state becomes Ready
    Activations lastActs; bool haveActs = false;  // network output of the current song (guarded by mu)
    std::atomic<int> meterMode{0};
    std::string stemErr; std::vector<std::string> stemNamesV;   // guarded by mu

    // ---- an opened .beatpack: the sound lives in memory (there is no source file and no cache to read it from) ----
    std::atomic<bool> lowMemory{false};           // phones: keep the song as 16-bit samples
    bool isPack = false;                          // set by the worker before Ready; read after Ready
    std::shared_ptr<StemSet> packSet;             // the separated tracks of the pack (null if the pack has none)
    std::shared_ptr<std::vector<int16_t>> packMix;// the original song of the pack, planar (null = sum of the tracks)
    PackMeta packMeta; std::vector<PackLoop> packLoops; bool packHadMix = false;   // guarded by mu

    // ---- export of the modified song to a WAV file (own engine, runs offline in the background) ----
    std::thread expWorker;
    std::atomic<int> expState{0};                 // 0 none, 1 running, 2 done, 3 error
    std::atomic<float> expProg{0.f};
    std::atomic<bool> expCancel{false};
    std::string expErr;                           // guarded by mu
    void expStopAndJoin() { expCancel = true; if (expWorker.joinable()) expWorker.join(); expCancel = false; }
    void expFail(const std::string& m) { { std::lock_guard<std::mutex> l(mu); expErr = m; } expState = 3; }

    struct ExpJob {
        std::string outPath, songPath, stemCache;
        std::vector<std::string> stemNames;
        bool metronome = false, useStems = false, separate = false;
        int countInBars = 0, clickIntoStem = -1;
        bool hasRange = false; double rangeA = 0, rangeB = 0;       // original-song seconds
        std::vector<int> stemIdx; std::vector<float> stemGain;      // parts to include and their levels
        std::shared_ptr<const BeatMap> map;
        double speed = 1.0; float vol = 1.0f; int click = 0; MetronomeSettings met;
        std::shared_ptr<StemSet> packSet; std::shared_ptr<std::vector<int16_t>> packMix;   // when the song is an opened pack
        AudioFormat format = AudioFormat::Wav; int quality = 6;     // the file format of the export (quality: Ogg Vorbis only)
    };
    AudioFormat curFmt = AudioFormat::Wav; int curQuality = 6;      // of the export that is running (set by runExport)

    // planar int16 (left then right) -> interleaved float
    static std::vector<float> planarToFloat(const std::vector<int16_t>& v, long frames) {
        std::vector<float> o((size_t)2 * frames);
        for (long i = 0; i < frames; ++i) { o[2*i] = v[(size_t)i] / 32768.f; o[2*i+1] = v[(size_t)frames + i] / 32768.f; }
        return o;
    }
    // the song of a pack as interleaved float: its mix, or the sum of its tracks
    static std::vector<float> packMainFloat(const StemSet* set, const std::vector<int16_t>* mix, long frames) {
        if (mix && mix->size() == (size_t)2 * frames) return planarToFloat(*mix, frames);
        std::vector<float> o((size_t)2 * frames, 0.f);
        if (set) for (auto& t : set->pcm) for (long i = 0; i < frames; ++i) { o[2*i] += t[(size_t)i] / 32768.f; o[2*i+1] += t[(size_t)frames + i] / 32768.f; }
        return o;
    }

    // Renders everything `e` plays into a stereo file of the chosen format (WAV is 16-bit). Progress goes from p0 to p1. Returns false when cancelled or
    // failed (cancel: expState is set to 0 and the file is removed; failure: expFail() was called).
    bool renderToFile(PlaybackEngine& e, const std::string& path, double a, double b, bool hasRange, double speed, float p0, float p1) {
        std::string err;
        auto w = AudioWriter::create(curFmt, path, kEngineRate, curQuality, err);
        if (!w) { expFail(err); return false; }
        auto removeFile = [&] { std::error_code ec; std::filesystem::remove(bcpath::make(path), ec); };
        const double songDur = std::max(1.0, e.durationSeconds());
        const double from = hasRange ? a : 0.0, to = hasRange ? b : songDur;
        const double span = std::max(0.25, to - from);
        if (hasRange) e.setStopAt(to);
        e.seekSeconds(from); e.play();
        // upper bound: the part itself at this speed, plus room for a count-in of up to 4 bars of 16 beats at 30 BPM
        const long maxFrames = (long)((span / std::max(0.25, speed) + 130.0) * kEngineRate);
        const int B = 4410;
        std::vector<float> blk(2 * B);
        long total = 0;
        while (e.isPlaying() && total < maxFrames) {
            if (expCancel.load()) { w->abort(); removeFile(); expState = 0; return false; }
            e.render(blk.data(), B);
            const int valid = std::max(0, std::min(B, e.lastRenderFrames()));   // the last block may be shorter: no trailing silence
            if (valid > 0 && !w->write(blk.data(), (size_t)valid)) { w->abort(); removeFile(); expFail("Cannot write the output file (disk full?)."); return false; }
            total += valid;
            const double frac = std::max(0.0, std::min(1.0, (e.positionSeconds() - from) / span));
            expProg = p0 + (p1 - p0) * (float)frac;
        }
        if (!w->finish()) { removeFile(); expFail("Cannot finish the output file (disk full?)."); return false; }
        expProg = p1;
        return true;
    }

    // one engine for one output file. tracks: the parts that are heard (empty = the song itself, or silence when `silentMain`)
    std::unique_ptr<PlaybackEngine> makeExportEngine(const ExpJob& j, std::vector<float> mainStereo,
                                                     std::vector<std::vector<float>> tracks, const std::vector<float>& gains,
                                                     bool metronome, int countInBars, bool silentCountIn, float songVol) {
        auto e = std::make_unique<PlaybackEngine>(kEngineRate);
        e->setSong(std::move(mainStereo)); e->setBeatMap(*j.map); e->setSpeed(j.speed);
        MetronomeSettings ms = j.met; ms.enabled = metronome; e->setMetronome(ms);
        e->setSongVolume(songVol); e->setClickSound(j.click);
        CountInSettings ci; ci.bars = metronome || silentCountIn ? countInBars : 0; e->setCountIn(ci);
        e->setCountInSilent(silentCountIn);
        if (!tracks.empty()) {
            e->setStems(std::move(tracks));
            for (size_t k = 0; k < gains.size(); ++k) e->setStemGain((int)k, gains[k]);
            e->setStemsEnabled(true);
        }
        return e;
    }

    static std::vector<float> stemToFloat(const StemSet& set, size_t k) {
        const long T = set.frames; const int16_t* p = set.pcm[k].data();
        std::vector<float> v((size_t)2 * T);
        for (long i = 0; i < T; ++i) { v[2*i] = p[i] / 32768.f; v[2*i+1] = p[T + i] / 32768.f; }
        return v;
    }
    static std::string stripWav(const std::string& p) { return stripAudioExt(p); }

    void runExport(const ExpJob& j) {
        curFmt = j.format; curQuality = j.quality;
        try {
            expProg = 0.01f;
            // the song itself: the original mix of the file (or of the pack), rendered with the same engine
            auto exportOriginal = [&]() {
                std::vector<float> stereo = j.packSet || j.packMix
                    ? packMainFloat(j.packSet.get(), j.packMix.get(), j.packSet ? j.packSet->frames : (long)(j.packMix->size() / 2))
                    : decodeAudioFile(j.songPath, 2, kEngineRate);
                if (stereo.size() < 2 * (size_t)kEngineRate) return expFail("Cannot decode the file for export.");
                if (j.hasRange && j.rangeA >= (double)(stereo.size() / 2) / kEngineRate) return expFail("The selected part is outside the song.");
                auto e = makeExportEngine(j, std::move(stereo), {}, {}, j.metronome, j.countInBars, false, j.vol);
                if (expCancel.load()) { expState = 0; return; }
                if (!renderToFile(*e, j.outPath, j.rangeA, j.rangeB, j.hasRange, j.speed, 0.05f, 0.99f)) return;
                expProg = 1.f; expState = 2;
            };
            // ---- the song itself (no separated parts) ----
            if (!j.useStems) { exportOriginal(); return; }
            // ---- separated parts ----
            StemSet loaded;
            if (!j.packSet && !loaded.load(j.stemCache)) return expFail("Separated parts of this song were not found on disk: " + j.stemCache);
            const StemSet& set = j.packSet ? *j.packSet : loaded;
            for (int k : j.stemIdx) if (k < 0 || (size_t)k >= set.pcm.size()) return expFail("A selected part does not exist in this song.");
            const size_t silentLen = (size_t)2 * set.frames;
            if (!j.separate) {                                       // all selected parts mixed into ONE file, at their levels
                // every part at its own level is the song: give the original, not a re-assembled copy of it (1.5.33)
                if (!j.packSet && stemsAreWholeMix(j.stemIdx, j.stemGain, set.pcm.size())) { exportOriginal(); return; }
                // The song minus the parts that are not selected (and the levels of the others): the original is the base, the parts are
                // taken out of it, like in the player. A pack has no original file: its parts are added up.
                std::vector<float> original;
                if (!j.packSet) original = decodeAudioFile(j.songPath, 2, kEngineRate);
                const bool subtract = !original.empty() && original.size() / 2 >= (size_t)set.frames / 2;
                std::vector<std::vector<float>> tracks; std::vector<float> gains;
                if (subtract) {
                    gains.assign(set.pcm.size(), 0.f);
                    for (size_t n = 0; n < j.stemIdx.size(); ++n) gains[(size_t)j.stemIdx[n]] = j.stemGain[n];
                    for (size_t k = 0; k < set.pcm.size(); ++k) tracks.push_back(stemToFloat(set, k));
                } else {
                    for (size_t n = 0; n < j.stemIdx.size(); ++n) {
                        tracks.push_back(stemToFloat(set, (size_t)j.stemIdx[n]));
                        gains.push_back(j.stemGain[n]);
                    }
                }
                auto e = makeExportEngine(j, subtract ? std::move(original) : std::vector<float>(silentLen, 0.f), std::move(tracks), gains, j.metronome, j.countInBars, false, j.vol);
                if (subtract) e->setStemsSubtractive(true);
                if (expCancel.load()) { expState = 0; return; }
                if (!renderToFile(*e, j.outPath, j.rangeA, j.rangeB, j.hasRange, j.speed, 0.05f, 0.99f)) return;
                expProg = 1.f; expState = 2; return;
            }
            // one file per selected part (original level, no volume changes: ready to be mixed elsewhere), plus a click file when the
            // metronome is on. Every file has the same length: a count-in is silent in the parts and audible in the click file.
            const std::string base = stripWav(j.outPath);
            const bool clickFile = j.metronome && j.clickIntoStem < 0;
            const int files = (int)j.stemIdx.size() + (clickFile ? 1 : 0);
            int done = 0;
            for (size_t n = 0; n < j.stemIdx.size(); ++n, ++done) {
                const bool withClick = j.metronome && j.clickIntoStem == j.stemIdx[n];   // this part carries the clicks
                std::vector<std::vector<float>> tracks; tracks.push_back(stemToFloat(set, (size_t)j.stemIdx[n]));
                auto e = makeExportEngine(j, std::vector<float>(silentLen, 0.f), std::move(tracks), {1.0f}, withClick, j.countInBars, !withClick, 1.0f);
                if (expCancel.load()) { expState = 0; return; }
                const std::string nm = (size_t)j.stemIdx[n] < set.names.size() ? set.names[(size_t)j.stemIdx[n]] : ("part" + std::to_string(n + 1));
                const float p0 = 0.02f + 0.97f * done / files, p1 = 0.02f + 0.97f * (done + 1) / files;
                if (!renderToFile(*e, base + " - " + nm + audioFormatExt(curFmt), j.rangeA, j.rangeB, j.hasRange, j.speed, p0, p1)) return;
            }
            if (clickFile) {
                auto e = makeExportEngine(j, std::vector<float>(silentLen, 0.f), {}, {}, true, j.countInBars, false, 0.f);
                if (expCancel.load()) { expState = 0; return; }
                if (!renderToFile(*e, base + " - click" + audioFormatExt(curFmt), j.rangeA, j.rangeB, j.hasRange, j.speed, 0.02f + 0.97f * done / files, 0.99f)) return;
            }
            expProg = 1.f; expState = 2;
        } catch (const std::exception& ex) {
            expFail(std::string("Export failed: ") + ex.what());
        }
    }

#ifdef BEATCORE_WITH_ANALYSIS
    std::unique_ptr<BeatAnalyzer> analyzer;
#endif

    // ---- file names of the cache of one song ("<song name>__<key>_<size>") ----
    struct CacheNames { std::string legacyBase, base, act; };
    CacheNames cacheNamesFor(const std::string& path) const {
        const std::string netP = modelDir + "/beat_this.onnx";
        uint64_t sz = 0; uint64_t key = fnv1a(path, (uint64_t)fileSize(netP) * 31 + 7, &sz);
        char b2[64]; std::snprintf(b2, sizeof b2, "%016llx_%llu", (unsigned long long)key, (unsigned long long)sz);
        const std::string stem = readableStem(path);
        CacheNames n; n.legacyBase = cacheDir + "/" + b2;                    // how the files were named before (no song name)
        n.base = stem.empty() ? n.legacyBase : cacheDir + "/" + stem + "__" + b2;
        n.act = n.base + ".act";
        return n;
    }
    // files of an older version are renamed once (the analysis and the separated parts are not lost)
    void migrateLegacyCache(const CacheNames& n) const {
        if (n.base == n.legacyBase) return;
        auto mv = [](const std::string& from, const std::string& to) {
            if (fileSize(from) > 0 && fileSize(to) == 0) { std::error_code ec; std::filesystem::rename(bcpath::make(from), bcpath::make(to), ec); }
        };
        mv(n.legacyBase + ".act", n.act);
        for (const char* m : {"htdemucs_6s_fp16weights.onnx", "htdemucs_6s.onnx", "htdemucs_fp16weights.onnx", "htdemucs.onnx"}) {
            long ms = fileSize(modelDir + "/" + m);
            if (ms > 0) mv(n.legacyBase + "_" + std::to_string(ms) + ".stems", n.base + "_" + std::to_string(ms) + ".stems");
        }
    }

    // ---- background analysis of other songs ----
    struct BgEntry { int state = 0; float prog = 0.f; std::string err; };   // 1 queued, 2 running, 3 done, 4 failed
    std::thread bgWorker;
    mutable std::mutex bgMu; std::condition_variable bgCv;
    std::deque<std::string> bgQueue; std::map<std::string, BgEntry> bgMap;
    std::atomic<bool> bgStop{false};
    std::atomic<bool> abortOpen{false};            // set by Player::abortOpen(): the song that is being opened is left
    std::mutex analysisMu;                         // only one network (about 1 GB) lives at a time: the foreground song or a background one
    std::atomic<int> fgWaiting{0};                 // > 0 while the song that is being opened needs the network: the background analyses step aside
    struct FgWait { std::atomic<int>& c; explicit FgWait(std::atomic<int>& x) : c(x) { ++c; } ~FgWait() { --c; } };
    void bgWaitForForeground() { while (fgWaiting.load() > 0 && !bgStop.load()) std::this_thread::sleep_for(std::chrono::milliseconds(50)); }
    // the old engine is stopped now and deleted a little later (the sound callback may still be inside it): the opening does not wait for that
    static void retireEngine(PlaybackEngine* old) {
        if (!old) return;
        old->pause();
        std::thread([old] { std::this_thread::sleep_for(std::chrono::milliseconds(250)); delete old; }).detach();
    }
    // timing of the opening: when the file <cache folder>/trace.on exists, one line per opened song is added to open_timing.log there
    struct Trace {
        std::chrono::steady_clock::time_point t0 = std::chrono::steady_clock::now(), last = t0; std::string text;
        void mark(const char* what) { auto n = std::chrono::steady_clock::now(); char b[96]; std::snprintf(b, sizeof b, " %s %.0f ms,", what, std::chrono::duration<double, std::milli>(n - last).count()); text += b; last = n; }
        double total() const { return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count(); }
    };
    void traceWrite(const Trace& t, const std::string& path, bool cachedAct) {
        { FILE* g = bcpath::open(cacheDir + "/trace.on", "rb"); if (!g) return; std::fclose(g); }   // the switch: an (empty) file trace.on
        FILE* f = bcpath::open(cacheDir + "/open_timing.log", "ab"); if (!f) return;
        std::fprintf(f, "%s | cached=%d |%s total %.0f ms\n", path.c_str(), cachedAct ? 1 : 0, t.text.c_str(), t.total());
        std::fclose(f);
    }

    void bgSet(const std::string& path, int st, float p, const std::string& e = std::string()) {
        std::lock_guard<std::mutex> l(bgMu); BgEntry& b = bgMap[path]; b.state = st; b.prog = p; b.err = e;
    }
    void bgStopAndJoin() {
        { std::lock_guard<std::mutex> l(bgMu); bgStop = true; }
        bgCv.notify_all();
        if (bgWorker.joinable()) bgWorker.join();
    }
    void bgLoop() {
        lowerThreadPriority();
        for (;;) {
            std::string p;
            { std::unique_lock<std::mutex> l(bgMu); bgCv.wait(l, [&] { return bgStop.load() || !bgQueue.empty(); });
              if (bgStop) return; p = bgQueue.front(); bgQueue.pop_front(); }
            bgWaitForForeground();
            if (bgStop) return;
            bgRun(p);
        }
    }
    bool bgCancelled(const std::string& path) { std::lock_guard<std::mutex> l(bgMu); return bgMap.find(path) == bgMap.end(); }
    void bgRun(const std::string& path) {
#ifdef BEATCORE_WITH_ANALYSIS
        try {
            if (bgCancelled(path)) return;                            // taken out of the queue while it waited for the foreground
            const CacheNames n = cacheNamesFor(path); migrateLegacyCache(n);
            Activations act;
            if (act.load(n.act)) return bgSet(path, 3, 1.f);
            bgSet(path, 1, 0.f);
            const std::string melP = modelDir + "/mel_spectrogram.onnx", netP = modelDir + "/beat_this.onnx";
            if (fileSize(melP) == 0 || fileSize(netP) == 0) return bgSet(path, 4, 0.f, "Model files not found in " + modelDir);
            std::vector<float> mono = decodeAudioFile(path, 1, kSampleRate);
            if (mono.empty()) return bgSet(path, 4, 0.f, "Cannot decode this file.");
            bgWaitForForeground();                                    // the song that the person is opening has the network first
            std::lock_guard<std::mutex> net(analysisMu);
            if (bgStop || bgCancelled(path)) return;
            if (act.load(n.act)) return bgSet(path, 3, 1.f);          // the foreground has made it meanwhile
            bgSet(path, 2, 0.f);
            BeatAnalyzer analyzer(melP, netP);
            act = analyzer.computeActivations(mono.data(), mono.size(), [this, &path](float p) {
                if (bgStop.load() || bgCancelled(path)) throw BgStopped();
                if (fgWaiting.load() > 0) throw BgYield();
                bgSet(path, 2, p);
            }, [this, &path] { return bgStop.load() || fgWaiting.load() > 0 || bgCancelled(path); });
            bcpath::makeDir(cacheDir);
            const std::string tmp = n.act + ".tmp";
            if (act.save(tmp) && StemSet::commit(tmp, n.act)) bgSet(path, 3, 1.f);
            else bgSet(path, 4, 0.f, "Cannot write the analysis to the cache folder.");
        } catch (const BgStopped&) {
        } catch (const BgYield&) {                                    // put back at the front of the queue: it starts again when the foreground is done
            { std::lock_guard<std::mutex> l(bgMu); if (!bgMap.count(path)) return; BgEntry& b = bgMap[path]; b.state = 1; b.prog = 0.f; b.err.clear(); bgQueue.push_front(path); }
        } catch (const std::exception& ex) { if (!bgCancelled(path)) bgSet(path, 4, 0.f, std::string("Analysis failed: ") + ex.what()); }
#else
        bgSet(path, 4, 0.f, "This version of the program has no analysis.");
#endif
    }
    ma_context ctx; bool ctxInit = false; ma_device dev; std::atomic<bool> devInit{false};
    // The sound device does not always survive the sleep of a computer (a closed lid): it stops asking for sound, and with it the position
    // and the metronome stand still. A watchdog opens it again; the engine (song, position, playing) is not touched.
    std::mutex devMu;                              // guards opening and closing of the device
    std::condition_variable devCv;
    std::thread devWatch;
    bool devQuit = false, devWanted = false;       // under devMu
    std::atomic<long long> lastAudioMs{0};         // when the device asked for sound the last time
    static long long steadyMs() { return std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now().time_since_epoch()).count(); }

    static void callback(ma_device* d, void* out, const void*, ma_uint32 frames) {
        auto* self = (Impl*)d->pUserData;
        self->lastAudioMs.store(steadyMs(), std::memory_order_relaxed);
        PlaybackEngine* e = self->engine.load();
        if (e) e->render((float*)out, (int)frames); else std::fill((float*)out, (float*)out + 2 * frames, 0.f);
    }

    bool openDeviceLocked() {
        ma_device_config cfg = ma_device_config_init(ma_device_type_playback);
        cfg.playback.format = ma_format_f32; cfg.playback.channels = 2; cfg.sampleRate = kEngineRate;
        cfg.dataCallback = callback; cfg.pUserData = this; cfg.performanceProfile = ma_performance_profile_low_latency;
        ma_context* pc = nullptr;
        if (std::getenv("BEATCORE_NULL_AUDIO")) {       // test mode: no sound card needed
            ma_backend nb[] = {ma_backend_null};
            if (ma_context_init(nb, 1, nullptr, &ctx) != MA_SUCCESS) return false;
            ctxInit = true; pc = &ctx;
        }
        if (ma_device_init(pc, &cfg, &dev) != MA_SUCCESS) { closeDeviceLocked(); return false; }
        devInit = true;
        lastAudioMs = steadyMs();                       // a new device gets its time before it is judged
        return ma_device_start(&dev) == MA_SUCCESS;
    }
    void closeDeviceLocked() {
        if (devInit) { ma_device_uninit(&dev); devInit = false; }
        if (ctxInit) { ma_context_uninit(&ctx); ctxInit = false; }
    }

    void watchDevice() {
        using Wall = std::chrono::system_clock;          // goes on while the computer sleeps
        std::unique_lock<std::mutex> l(devMu);
        auto before = Wall::now();
        while (!devQuit) {
            devCv.wait_for(l, std::chrono::milliseconds(500));
            if (devQuit) break;
            const auto now = Wall::now();
            const bool woke = now - before > std::chrono::seconds(5);   // this thread did not run for long: the computer slept
            before = now;
            if (!devWanted) continue;
            if (!woke && devInit && steadyMs() - lastAudioMs.load() < 1500) continue;
            closeDeviceLocked();
            openDeviceLocked();                          // if it fails (the device is not back yet) the next round tries again
        }
    }

    bool startDevice() {
        std::lock_guard<std::mutex> l(devMu);
        if (devInit) return true;
        const bool ok = openDeviceLocked();
        if (ok) { devWanted = true; if (!devWatch.joinable()) devWatch = std::thread([this] { watchDevice(); }); }
        return ok;
    }
    void shutDevice() {
        { std::lock_guard<std::mutex> l(devMu); devQuit = true; }
        devCv.notify_all();
        if (devWatch.joinable()) devWatch.join();
        std::lock_guard<std::mutex> l(devMu);
        closeDeviceLocked();
    }

    // The 6-part model (drums, bass, other, vocals, guitar, piano) is preferred; the 4-part model is the fallback.
    // stemSkip > 0 means: the first model(s) found could not be used, take the next one.
    std::atomic<int> stemSkip{0};
    std::atomic<int> stemEngineId{0};      // 0 = HT-Demucs, 1 = Spleeter
    static constexpr const char* kSpleeterModel = "spleeter_5stems_fp16.onnx";
    std::string stemModelPath() const { return stemModelPath(stemEngineId.load()); }
    // Desktop: every engine comes from its own plugin folder ("" = not installed). Never set (Android): both lie in modelDir.
    bool pluginStems = false;
    std::string stemDir[2];
    std::string stemModelPath(int which) const {
        const std::string dir = pluginStems ? stemDir[which == 1 ? 1 : 0] : modelDir;
        if (dir.empty()) return "";
        if (which == 1) { const std::string p = dir + "/" + kSpleeterModel; return fileSize(p) > 0 ? p : std::string(); }
        int skip = stemSkip.load();
        for (const char* n : {"htdemucs_6s_fp16weights.onnx", "htdemucs_6s.onnx", "htdemucs_fp16weights.onnx", "htdemucs.onnx"}) {
            std::string p = dir + "/" + n;
            if (fileSize(p) > 0) { if (skip > 0) { --skip; continue; } return p; }
        }
        return "";
    }
    std::string stemCacheFile(const std::string& model) const {
        return cacheBase + "_" + std::to_string(fileSize(model)) + ".stems";
    }
    void stemsStopAndJoin() {
        stemCancel = true;
        if (stemWorker.joinable()) stemWorker.join();
        stemCancel = false;
    }
    // stops a separation and takes the parts out of the player (they stay on disk); a pack keeps its own tracks
    void stemsReset() {
        stemsStopAndJoin();
        stemSkip = 0;
        if (isPack) return;
        if (auto* e = engine.load()) { e->setStemsEnabled(false); e->setStemsPcm16({}); }
        stemState = (int)StemState::None; stemProg = 0.f;
        std::lock_guard<std::mutex> l(mu); stemNamesV.clear(); stemErr.clear();
    }
    void stemFail(const std::string& m) { { std::lock_guard<std::mutex> l(mu); stemErr = m; } stemState = (int)StemState::Error; }

    void runStems(int gen) {
#ifndef BEATCORE_WITH_ANALYSIS
        (void)gen; return stemFail("Separating a song needs the full version of the program. Open a .beatpack made on a computer instead.");
#else
        try {
            PlaybackEngine* e = engine.load();
            if (!e) return stemFail("No song is loaded.");
            const bool spleeter = stemEngineId.load() == 1;
            const std::string model = stemModelPath();
            const std::string cachePath = model.empty() ? "" : stemCacheFile(model);
            if (!cachePath.empty()) StemSet::adoptTmp(cachePath);
            StemSet set;
            const long wantFrames = (long)std::llround(e->durationSeconds() * kEngineRate);
            bool got = !cachePath.empty() && set.load(cachePath) && std::labs(set.frames - wantFrames) < 4 * kEngineRate / 10;
            if (!got) {
                if (model.empty()) return stemFail("Stem model not found in " + modelDir + " (spleeter_5stems_fp16.onnx, htdemucs_6s_fp16weights.onnx, htdemucs_6s.onnx, htdemucs_fp16weights.onnx or htdemucs.onnx).");
                stemProg = 0.01f;
                std::vector<float> st = decodeAudioFile(songPath, 2, kEngineRate);
                if (st.size() < 2 * (size_t)kEngineRate) return stemFail("Cannot decode the file again for stem separation.");
                const long T = (long)(st.size() / 2);
                std::vector<float> L(T), R(T);
                for (long i = 0; i < T; ++i) { L[i] = st[2*i]; R[i] = st[2*i+1]; }
                std::vector<float>().swap(st);
                const auto step = [&](float p) {
                    stemProg = 0.02f + 0.93f * p;
                    return !stemCancel.load() && songGen.load() == gen;
                };
                if (spleeter) {
                    std::string why;
                    set = separateSpleeter(model, L.data(), R.data(), T, why, step);
                    if (set.pcm.empty() && !why.empty()) return stemFail("Spleeter: " + why);
                } else {
                // a computer with less than 8 GB of memory, or a phone, cannot load the model with graph optimisation
                const uint64_t ram = physicalMemoryBytes();
                StemSeparator sep(model, lowMemory.load() || (ram > 0 && ram < (8ull << 30)));
                if (!sep.ok()) {
                    if (stemSkip.load() == 0) {            // try the next model file (e.g. the 4-part one) once
                        stemSkip = 1;
                        if (!stemModelPath().empty()) return runStems(gen);
                        stemSkip = 0;
                    }
                    return stemFail("Stem model cannot be used: " + sep.error());
                }
                const uint32_t all = (1u << sep.sourceNames().size()) - 1;
                set = sep.separate(L.data(), R.data(), T, all, step);
                }
                if (set.pcm.empty()) {
                    if (stemCancel.load() || songGen.load() != gen) { stemState = (int)StemState::None; return; }
                    return stemFail("Stem separation failed.");
                }
                bcpath::makeDir(cacheDir);
                const std::string tmp = cachePath + ".tmp";
                // the move must understand non-ASCII names (std::rename does not on Windows): the cache name holds the song name
                if (set.save(tmp)) StemSet::commit(tmp, cachePath);
            }
            if (stemCancel.load() || songGen.load() != gen || engine.load() != e) { stemState = (int)StemState::None; return; }
            stemProg = 0.96f;
            // the separator makes 16-bit tracks: they go into the engine as they are (moved, no float copy, a quarter of the memory)
            std::vector<std::vector<int16_t>> tracks;
            for (size_t k = 0; k < set.pcm.size(); ++k) tracks.push_back(std::move(set.pcm[k]));
            e->setStemsPcm16(std::move(tracks));
            e->setStemsSubtractive(true);      // the song minus the parts that are turned down (the song itself is in this engine)
            for (int k = 0; k < 8; ++k) e->setStemGain(k, stemGains[k].load());
            e->setStemsEnabled(stemsOn.load());
            { std::lock_guard<std::mutex> l(mu); stemNamesV = set.names; stemErr.clear(); }
            stemProg = 1.f; stemState = (int)StemState::Ready;
        } catch (const std::exception& ex) { stemFail(std::string("Stem separation failed: ") + ex.what()); }
#endif
    }

    bool earlyPublished = false;   // the engine was handed to the sound device before the analysis finished (worker thread only)
    void fail(const std::string& m) {
        { std::lock_guard<std::mutex> l(mu); err = m; }
        if (earlyPublished) {      // do not leave a song playing that the player has given up on
            earlyPublished = false;
            PlaybackEngine* o = engine.exchange(nullptr);
            if (o) { o->pause(); std::this_thread::sleep_for(std::chrono::milliseconds(250)); delete o; }
        }
        state = (int)PlayerState::Error;
    }

    static bool isPackPath(const std::string& p) {
        const size_t n = p.size(); if (n < 9) return false;
        std::string e = p.substr(n - 9); for (auto& c : e) c = (char)std::tolower((unsigned char)c);
        return e == ".beatpack";
    }

    // Opens a .beatpack: no decoding of a source file, no analysis, no models.
    void runPack(const std::string& path) {
        try {
            state = (int)PlayerState::Decoding; prog = 0.f; cached = false;
            stemState = (int)StemState::None; stemProg = 0.f; stemsOn = false;
            { std::lock_guard<std::mutex> l(mu); stemErr.clear(); stemNamesV.clear(); haveActs = false; packLoops.clear(); packMeta = PackMeta(); }
            isPack = false; packSet.reset(); packMix.reset();
            songPath = path; songGen++;
            auto pkg = std::make_unique<Package>(); std::string perr;
            if (!readPackage(path, *pkg, &perr, true, [this](float p) { prog = 0.9f * p; return true; })) return fail(perr);
            const long T = pkg->frames;
            if (pkg->sampleRate != kEngineRate) return fail("This pack has a sample rate that this version cannot play.");
            if (pkg->map.beats.size() < 8) return fail("The pack has no usable beat map.");

            const bool hasTracks = !pkg->tracks.empty(), hadMix = !pkg->mix.empty();
            const std::vector<std::string> names = pkg->trackNames;
            std::vector<int16_t> main16;                                  // the song for the engine: the mix, or the sum of the tracks
            if (hadMix) main16 = pkg->mix;                                 // (a copy is kept below in the full version)
            else { std::vector<const std::vector<int16_t>*> all; for (auto& t : pkg->tracks) all.push_back(&t); main16 = sumTracks(all); }
            prog = 0.93f;
            std::shared_ptr<StemSet> keepSet; std::shared_ptr<std::vector<int16_t>> keepMix;
#ifdef BEATCORE_WITH_ANALYSIS
            // the full version keeps the sound also for export and for packing again; a phone does not (it has little memory)
            if (hasTracks) { keepSet = std::make_shared<StemSet>(); keepSet->frames = T; keepSet->sampleRate = pkg->sampleRate; keepSet->names = names; keepSet->pcm = pkg->tracks; }
            if (hadMix) keepMix = std::make_shared<std::vector<int16_t>>(std::move(pkg->mix));
#else
            std::vector<int16_t>().swap(pkg->mix);
#endif
            auto bm = std::make_shared<BeatMap>(pkg->map);
            auto* e = new PlaybackEngine(kEngineRate);
            e->setSongPcm16(std::move(main16), T); e->setBeatMap(*bm);
            e->setSpeed(speedS); e->setSongVolume(volS);
            e->setMetronome(metS); e->setCountIn(ciS); e->setClickSound(clickS); e->setClickSubdivision(subS);
            if (!startDevice()) { delete e; return fail("Cannot open the sound output device."); }
            if (hasTracks) {
                e->setStemsPcm16(std::move(pkg->tracks));                  // moved in: no second copy of the sound
                for (int k = 0; k < 8; ++k) e->setStemGain(k, stemGains[k].load());
                e->setStemsEnabled(false);
            }
            {
                std::lock_guard<std::mutex> l(mu);
                if (!pkg->acts.beat.empty()) { lastActs = pkg->acts; haveActs = true; }
                map = bm; packMeta = pkg->meta; packLoops = pkg->loops; packHadMix = hadMix;
                if (hasTracks) stemNamesV = names;
            }
            isPack = true; packMix = keepMix; packSet = keepSet;
            { PlaybackEngine* old = engine.exchange(e); if (old) { old->pause(); std::this_thread::sleep_for(std::chrono::milliseconds(250)); delete old; } }
            if (hasTracks) { stemProg = 1.f; stemState = (int)StemState::Ready; }
            prog = 1.f; state = (int)PlayerState::Ready;
        } catch (const std::exception& ex) { fail(std::string("Cannot open the pack: ") + ex.what()); }
    }

    std::atomic<bool> listenOnly{false};
    void run(std::string path) {
        if (isPackPath(path)) return runPack(path);
#ifndef BEATCORE_WITH_ANALYSIS
        return fail("This version of the program opens only .beatpack files. Make one on a computer and copy it here.");
#else
        isPack = false; packSet.reset(); packMix.reset();
        { std::lock_guard<std::mutex> l(mu); packLoops.clear(); packMeta = PackMeta(); }
        try {
            state = (int)PlayerState::Decoding; prog = 0.f; cached = false;
            stemState = (int)StemState::None; stemProg = 0.f; stemsOn = false;
            { std::lock_guard<std::mutex> l(mu); stemErr.clear(); stemNamesV.clear(); haveActs = false; }
            songPath = path; songGen++;
            Trace trace;
            const std::string melP = modelDir + "/mel_spectrogram.onnx", netP = modelDir + "/beat_this.onnx";
            const CacheNames names = cacheNamesFor(path);
            cacheBase = names.base;
            const std::string cacheFile = names.act;
            migrateLegacyCache(names);
            Activations act;
            const bool haveCache = act.load(cacheFile);          // known before decoding: a song that is already analysed needs no mono copy
            trace.mark("cache check");
            std::vector<float> stereo, mono;
            if (haveCache || listenOnly) stereo = decodeAudioFile(path, 2, kEngineRate);
            else decodeStereoAndMono(path, kEngineRate, kSampleRate, stereo, mono);   // stereo for playing and mono for the analysis at the same time (two threads)
            trace.mark("decode");
            if (abortOpen) throw OpenAborted();
            if (stereo.size() < 2 * kEngineRate || (!haveCache && !listenOnly && mono.empty())) {
                if (isVideoFilePath(path)) return fail("Cannot read the sound of this video file: it has no audio track, or this system has no codec for it (or it is shorter than 1 second).");
                return fail("Cannot decode this file (or it is shorter than 1 second).");
            }
            prog = 0.08f;

            // The original song can be played while the rhythm is still being analysed: the engine is published now
            // (without a beat map and without metronome); the beat map is added to the same engine when it is ready.
            auto* e = new PlaybackEngine(kEngineRate);
            if (lowMemory.load()) {                                    // phones: the song as 16-bit samples (half the memory)
                const long T = (long)(stereo.size() / 2);
                std::vector<int16_t> pl((size_t)2 * T);
                for (long i = 0; i < T; ++i) for (int c = 0; c < 2; ++c) { float v = stereo[(size_t)2 * i + c]; v = v > 1.f ? 1.f : (v < -1.f ? -1.f : v); pl[(size_t)c * T + i] = (int16_t)std::lrintf(v * 32767.f); }
                std::vector<float>().swap(stereo);
                e->setSongPcm16(std::move(pl), T);
            } else e->setSong(std::move(stereo));
            e->setSpeed(speedS); e->setSongVolume(volS);
            { MetronomeSettings off = metS; off.enabled = false; e->setMetronome(off); }
            if (!startDevice()) { delete e; return fail("Cannot open the sound output device."); }
            { PlaybackEngine* old = engine.exchange(e); earlyPublished = true; retireEngine(old); }
            trace.mark("engine and sound device");

            if (haveCache) { cached = true; }
            else if (listenOnly) {                                      // not analysed: it can be listened to, nothing more
                earlyPublished = false;
                prog = 1.f; state = (int)PlayerState::Listening;
                return;
            }
            else {
                state = (int)PlayerState::Analyzing;
                FgWait fgw(fgWaiting);                                           // the background analyses step aside (and give the network back at once)
                std::unique_lock<std::mutex> net(analysisMu, std::defer_lock);   // waits while a background analysis holds the network
                while (!net.try_lock()) { if (abortOpen) throw OpenAborted(); std::this_thread::sleep_for(std::chrono::milliseconds(20)); }
                if (act.load(cacheFile)) { cached = true; }            // ... which may have made exactly this analysis
                else {
                    if (!analyzer) {
                        if (fileSize(melP) == 0 || fileSize(netP) == 0) return fail("Model files not found in " + modelDir);
                        analyzer.reset(new BeatAnalyzer(melP, netP));
                    }
                    prog = 0.15f;
                    act = analyzer->computeActivations(mono.data(), mono.size(), [this](float p) { prog = 0.15f + 0.85f * p; if (abortOpen.load()) throw OpenAborted(); },
                                                       [this] { return abortOpen.load(); });
                    analyzer.reset();   // free the network (~1 GB): it is needed only while a song is being analysed
                    bcpath::makeDir(cacheDir); act.save(cacheFile);
                }
            }
            trace.mark(cached ? "cache" : "analysis");
            if (cached && act.onsetSec.empty() && stereo.empty()) stereo = decodeAudioFile(path, 2, kEngineRate);
            if (cached && act.onsetSec.empty() && !stereo.empty()) {   // analysed by an older version: find the attacks once
                std::vector<float> sum(stereo.size() / 2);
                for (size_t i = 0; i < sum.size(); ++i) sum[i] = 0.5f * (stereo[2 * i] + stereo[2 * i + 1]);
                findOnsets(act, sum.data(), sum.size(), kEngineRate);
                act.save(cacheFile);
            }
            { std::lock_guard<std::mutex> l(mu); lastActs = act; haveActs = true; }
            auto bm = std::make_shared<BeatMap>(decodeBeatMap(act, AnalyzerConfig::forMeterMode(meterMode.load())));
            if (bm->beats.size() < 8) return fail("Could not find a steady beat in this song.");

            e->setBeatMap(*bm);
            e->setMetronome(metS); e->setCountIn(ciS); e->setClickSound(clickS); e->setClickSubdivision(subS);
            { std::lock_guard<std::mutex> l(mu); map = bm; }
            earlyPublished = false;
            trace.mark("beat map");
            traceWrite(trace, path, cached);
            prog = 1.f; state = (int)PlayerState::Ready;
        } catch (const OpenAborted&) { earlyPublished = false; prog = 0.f; state = (int)PlayerState::Idle;
        } catch (const std::exception& ex) { fail(std::string("Analysis failed: ") + ex.what()); }
#endif
    }
};

Player::Player(const std::string& m, const std::string& c) : impl_(new Impl) { for (auto& g : impl_->stemGains) g = 1.0f; impl_->modelDir = m; impl_->cacheDir = c; bcpath::makeDir(c); }
Player::~Player() {
    auto& m = *impl_;
    m.expStopAndJoin();
    m.stemsStopAndJoin();
    if (m.worker.joinable()) m.worker.join();
    m.bgStopAndJoin();
    m.shutDevice();
    delete m.engine.exchange(nullptr);
}

bool Player::openFile(const std::string& path, bool analyse) {
    auto& m = *impl_; int s = m.state.load();
    if (s == (int)PlayerState::Decoding || s == (int)PlayerState::Analyzing) return false;
    m.stemsStopAndJoin();
    if (m.worker.joinable()) m.worker.join();
    m.state = (int)PlayerState::Decoding;
    m.listenOnly = !analyse;
    m.worker = std::thread([this, path] { impl_->run(path); });
    return true;
}
void Player::abortOpen() {
    auto& m = *impl_;
    const int st = m.state.load();
    if (st != (int)PlayerState::Decoding && st != (int)PlayerState::Analyzing) return;
    m.abortOpen = true;
    if (m.worker.joinable()) m.worker.join();
    m.abortOpen = false;
    m.state = (int)PlayerState::Idle;
}
int Player::bgAnalyzeStart(const std::string& path) {
#ifndef BEATCORE_WITH_ANALYSIS
    (void)path; return -1;
#else
    auto& m = *impl_;
    if (m.lowMemory.load() || path.empty()) return -1;
    if (Impl::isPackPath(path)) return 1;                       // a pack carries its analysis
    const Impl::CacheNames n = m.cacheNamesFor(path); m.migrateLegacyCache(n);
    if (fileSize(n.act) > 0) return 1;
    { std::lock_guard<std::mutex> l(m.bgMu);
      auto it = m.bgMap.find(path);
      if (it != m.bgMap.end() && (it->second.state == 1 || it->second.state == 2)) return 0;   // already on its way
      Impl::BgEntry& b = m.bgMap[path]; b.state = 1; b.prog = 0.f; b.err.clear();
      m.bgQueue.push_back(path);
      if (!m.bgWorker.joinable()) m.bgWorker = std::thread([&m] { m.bgLoop(); });
    }
    m.bgCv.notify_all();
    return 0;
#endif
}
void Player::bgAnalyzeCancel(const std::string& path) {
    auto& m = *impl_;
    std::lock_guard<std::mutex> l(m.bgMu);
    auto it = m.bgMap.find(path);
    if (it == m.bgMap.end() || (it->second.state != 1 && it->second.state != 2)) return;
    m.bgMap.erase(it);                                      // the worker drops a song that has no entry
    m.bgQueue.erase(std::remove(m.bgQueue.begin(), m.bgQueue.end(), path), m.bgQueue.end());
}
int Player::bgAnalyzeStatus(const std::string& path, float* progress, std::string* err) const {
    auto& m = *impl_;
    std::lock_guard<std::mutex> l(m.bgMu);
    auto it = m.bgMap.find(path);
    if (it == m.bgMap.end()) return 0;
    if (progress) *progress = it->second.prog;
    if (err) *err = it->second.err;
    return it->second.state;
}
void Player::forgetSong(const std::string& path) {
    bgAnalyzeCancel(path);
#ifdef BEATCORE_WITH_ANALYSIS
    auto& m = *impl_;
    if (path.empty() || Impl::isPackPath(path) || fileSize(path) <= 0) return;   // without the file its names cannot be computed
    const Impl::CacheNames n = m.cacheNamesFor(path);
    // every cached file of a song carries the same "hash_size" part, under the old and the new naming
    const std::string key = n.legacyBase.substr(n.legacyBase.find_last_of('/') + 1);
    std::error_code ec;
    for (std::filesystem::directory_iterator it(bcpath::make(m.cacheDir), ec), end; !ec && it != end; it.increment(ec))
        if (it->path().filename().u8string().find(reinterpret_cast<const decltype(it->path().filename().u8string())::value_type*>(key.c_str())) != std::string::npos) {
            std::error_code gone; std::filesystem::remove_all(it->path(), gone);
        }
#endif
}
std::string Player::analysisInfoJson(const std::string& path, int mode) const {
    nlohmann::json j; j["found"] = false;
#ifdef BEATCORE_WITH_ANALYSIS
    auto& m = *impl_;
    if (path.empty() || Impl::isPackPath(path)) return j.dump();
    try {
        const Impl::CacheNames n = m.cacheNamesFor(path); m.migrateLegacyCache(n);
        Activations a;
        if (!a.load(n.act)) return j.dump();
        const int preset = std::max(0, std::min(2, mode % 10)) + (mode >= 10 ? 10 : 0);
        const BeatMap bm = decodeBeatMap(a, AnalyzerConfig::forMeterMode(preset));
        if (bm.beats.size() < 8) return j.dump();
        j["found"] = true; j["duration"] = bm.durationSec > 0 ? bm.durationSec : a.durationSec; j["bpm"] = bm.bpm;
        j["times"] = bm.beats; j["posInBar"] = bm.posInBar; j["barLength"] = bm.barLength;
    } catch (const std::exception&) { j = {{"found", false}}; }
#else
    (void)path; (void)mode;
#endif
    return j.dump();
}
void Player::unload() {
    auto& m = *impl_; int s = m.state.load();
    if (s == (int)PlayerState::Decoding || s == (int)PlayerState::Analyzing) return;
    m.stemsStopAndJoin();
    m.stemState = (int)StemState::None; m.stemProg = 0.f; m.stemsOn = false;
    { std::lock_guard<std::mutex> l(m.mu); m.stemNamesV.clear(); m.stemErr.clear(); }
    if (m.worker.joinable()) m.worker.join();
    Impl::retireEngine(m.engine.exchange(nullptr));
    { std::lock_guard<std::mutex> l(m.mu); m.map.reset(); m.err.clear(); }
    m.prog = 0.f; m.state = (int)PlayerState::Idle;
}
PlayerState Player::state() const { return (PlayerState)impl_->state.load(); }
float Player::progress() const { return impl_->prog; }
std::string Player::error() const { std::lock_guard<std::mutex> l(impl_->mu); return impl_->err; }
bool Player::fromCache() const { return impl_->cached; }
bool Player::setMeterMode(int mode) {
    auto& m = *impl_;
    m.meterMode = std::max(0, std::min(2, mode % 10)) + (mode >= 10 ? 10 : 0);   // preset 0..2, +10 = tempo divided by two
    if (state() != PlayerState::Ready) return false;
    Activations a;
    { std::lock_guard<std::mutex> l(m.mu); if (!m.haveActs) return false; a = m.lastActs; }
    auto bm = std::make_shared<BeatMap>(decodeBeatMap(a, AnalyzerConfig::forMeterMode(m.meterMode.load())));
    if (bm->beats.size() < 8) return false;
    PlaybackEngine* e = m.engine.load();
    if (!e) return false;
    e->setBeatMap(*bm);
    { std::lock_guard<std::mutex> l(m.mu); m.map = bm; }
    return true;
}
int Player::meterMode() const { return impl_->meterMode.load(); }
std::shared_ptr<const BeatMap> Player::beatMap() const { std::lock_guard<std::mutex> l(impl_->mu); return impl_->map; }
double Player::songBpm() const { auto m = beatMap(); return m ? m->bpm : 0.0; }
double Player::durationSeconds() const { auto* e = impl_->engine.load(); return e ? e->durationSeconds() : 0.0; }

#define WITH_ENGINE(expr, fallback) do { auto* e = impl_->engine.load(); if (e) { return (expr); } return (fallback); } while (0)
void Player::play() { if (auto* e = impl_->engine.load()) e->play(); }
void Player::pause() { if (auto* e = impl_->engine.load()) e->pause(); }
bool Player::isPlaying() const { WITH_ENGINE(e->isPlaying(), false); }
void Player::seekSeconds(double s) { if (auto* e = impl_->engine.load()) e->seekSeconds(s); }
double Player::positionSeconds() const { WITH_ENGINE(e->positionSeconds(), 0.0); }
void Player::setSpeed(double r) { impl_->speedS = r; if (auto* e = impl_->engine.load()) e->setSpeed(r); }
double Player::speed() const { return impl_->speedS; }
MetronomeSettings Player::metronomeSettings() const { return impl_->metS; }
long Player::loopWraps() const { auto* e = impl_->engine.load(); return e ? e->loopWraps() : 0; }
void Player::setMetronome(const MetronomeSettings& s) { impl_->metS = s; if (auto* e = impl_->engine.load()) e->setMetronome(s); }
void Player::setSongVolume(float v) { impl_->volS = v; if (auto* e = impl_->engine.load()) e->setSongVolume(v); }
void Player::setCountIn(const CountInSettings& s) { impl_->ciS = s; if (auto* e = impl_->engine.load()) e->setCountIn(s); }
bool Player::isCountingIn() const { WITH_ENGINE(e->isCountingIn(), false); }
bool Player::countInBeat(int* beat, int* total) const { WITH_ENGINE(e->countInBeat(beat, total), false); }
void Player::setClickSubdivision(int mode) { impl_->subS = mode; if (auto* e = impl_->engine.load()) e->setClickSubdivision(mode); }
void Player::setClickSound(int id) { impl_->clickS = id; if (auto* e = impl_->engine.load()) e->setClickSound(id); }
bool Player::setLoop(double a, double b) { WITH_ENGINE(e->setLoop(a, b), false); }
void Player::clearLoop() { if (auto* e = impl_->engine.load()) e->clearLoop(); }
bool Player::loopEnabled() const { WITH_ENGINE(e->loopEnabled(), false); }
double Player::snapToBar(double s) const { WITH_ENGINE(e->snapToBar(s), s); }
double Player::snapToBeat(double s) const { WITH_ENGINE(e->snapToBeat(s), s); }
std::vector<std::vector<float>> Player::stemPeaks() const { auto* e = impl_->engine.load(); return e ? e->stemPeaks() : std::vector<std::vector<float>>(); }
std::vector<float> Player::waveBands() const { auto* e = impl_->engine.load(); return e ? e->bands() : std::vector<float>(); }
std::vector<float> Player::peaks() const { auto* e = impl_->engine.load(); return e ? e->peaks() : std::vector<float>(); }
bool Player::stemsAvailable() const { return state() == PlayerState::Ready && !impl_->stemModelPath().empty(); }
bool Player::stemsCached() const {
    if (state() != PlayerState::Ready) return false;
    const std::string m = impl_->stemModelPath();
    if (m.empty()) return false;
    StemSet::adoptTmp(impl_->stemCacheFile(m));
    return fileSize(impl_->stemCacheFile(m)) > 0;
}
int Player::stemEngine() const { return impl_->stemEngineId.load(); }
void Player::setStemEngine(int which) {
    auto& m = *impl_;
    which = which == 1 ? 1 : 0;
    if (m.stemEngineId.load() == which) return;
    m.stemsReset();                              // the parts of the other engine are not needed any more
    m.stemEngineId = which;
}
void Player::setStemDir(int which, const std::string& dir) {
    auto& m = *impl_;
    which = which == 1 ? 1 : 0;
    if (m.stemDir[which] == dir && m.pluginStems) return;
    if (m.stemEngineId.load() == which) m.stemsReset();
    m.pluginStems = true;
    m.stemDir[which] = dir;
}
bool Player::stemsCachedFor(int which) const {
    if (state() != PlayerState::Ready) return false;
    const std::string m = impl_->stemModelPath(which);
    if (m.empty()) return false;
    StemSet::adoptTmp(impl_->stemCacheFile(m));
    return fileSize(impl_->stemCacheFile(m)) > 0;
}
bool Player::stemsStart() {
    auto& m = *impl_;
    if (state() != PlayerState::Ready) return false;
    if (m.stemState.load() == (int)StemState::Ready) return true;
    if (m.isPack) return false;                                   // a pack has its tracks already (or none): nothing to separate here
    if (m.stemModelPath().empty()) { m.stemFail("Stem model not found in " + m.modelDir + (m.stemEngineId.load() == 1 ? " (spleeter_5stems_fp16.onnx)." : " (htdemucs.onnx or htdemucs_fp16weights.onnx).")); return false; }
    if (m.stemState.load() == (int)StemState::Running) return false;
    m.stemsStopAndJoin();
    m.stemState = (int)StemState::Running; m.stemProg = 0.f;
    const int gen = m.songGen.load();
    m.stemWorker = std::thread([this, gen] { impl_->runStems(gen); });
    return true;
}
void Player::stemsCancel() { auto& m = *impl_; if (m.stemState.load() == (int)StemState::Running) { m.stemsStopAndJoin(); m.stemState = (int)StemState::None; } }
StemState Player::stemsState() const { return (StemState)impl_->stemState.load(); }
float Player::stemsProgress() const { return impl_->stemProg; }
std::string Player::stemsError() const { std::lock_guard<std::mutex> l(impl_->mu); return impl_->stemErr; }
std::vector<std::string> Player::stemNames() const { std::lock_guard<std::mutex> l(impl_->mu); return impl_->stemNamesV; }
void Player::setStemsEnabled(bool on) { impl_->stemsOn = on; if (auto* e = impl_->engine.load()) e->setStemsEnabled(on); }
bool Player::stemsEnabled() const { auto* e = impl_->engine.load(); return e && e->stemsEnabled(); }
void Player::setStemGain(int i, float g) { if (i >= 0 && i < 8) { impl_->stemGains[i] = g; if (auto* e = impl_->engine.load()) e->setStemGain(i, g); } }
bool Player::exportStart(const std::string& path, bool withMetronome) {
    // legacy form: the song as it sounds now (parts with a non-zero level, at their levels)
    ExportRequest r; r.path = path; r.withMetronome = withMetronome;
    if (impl_->stemState.load() == (int)StemState::Ready && impl_->stemsOn.load())
        for (int k = 0; k < 8 && k < (int)stemNames().size(); ++k) { float g = impl_->stemGains[k].load(); if (g > 0.f) { r.stems.push_back(k); r.stemGains.push_back(g); } }
    return exportStart(r);
}
bool Player::exportStart(const ExportRequest& r) {
    auto& m = *impl_;
    if (m.state.load() != (int)PlayerState::Ready || m.expState.load() == 1) return false;
    m.expStopAndJoin();
    Impl::ExpJob j;
    { std::lock_guard<std::mutex> l(m.mu); j.map = m.map; j.stemNames = m.stemNamesV; }
    if (!j.map) return false;
    j.format = audioFormatFromInt(r.format); j.quality = std::max(0, std::min(10, r.quality));
    j.outPath = r.path; j.songPath = m.songPath; j.metronome = r.withMetronome; j.separate = r.separate;
    j.countInBars = r.withMetronome ? std::max(0, std::min(4, r.countInBars)) : 0;   // a count-in is made only with the metronome
    j.clickIntoStem = r.clickIntoStem;
    if (r.rangeB > r.rangeA && r.rangeA >= 0) { j.hasRange = true; j.rangeA = r.rangeA; j.rangeB = r.rangeB; }
    j.speed = r.speedRatio > 0 ? std::max(0.25, std::min(2.0, r.speedRatio)) : m.speedS.load();
    j.vol = m.volS.load(); j.click = m.clickS.load(); j.met = m.metS;
    if (r.accent >= 0) j.met.accentFirstBeat = r.accent != 0;
    if (r.quiet >= 0) j.met.quietEnabled = r.quiet != 0;
    if (!r.stems.empty()) {
        if (m.stemState.load() != (int)StemState::Ready) return false;
        j.useStems = true; j.stemIdx = r.stems;
        for (size_t k = 0; k < r.stems.size(); ++k) j.stemGain.push_back(k < r.stemGains.size() ? std::max(0.f, std::min(1.5f, r.stemGains[k])) : 1.0f);
        if (m.isPack) { j.packSet = m.packSet; if (!j.packSet) return false; }
        else { j.stemCache = m.stemCacheFile(m.stemModelPath()); StemSet::adoptTmp(j.stemCache); }
    }
    if (m.isPack) {
        j.packMix = m.packMix; if (!j.packSet) j.packSet = m.packSet;
        if (!j.packSet && !j.packMix) return false;      // this version did not keep the sound of the pack (a phone): it cannot export it
    }
    { std::lock_guard<std::mutex> l(m.mu); m.expErr.clear(); }
    m.expProg = 0.f; m.expState = 1;
    Impl* im = &m;
    m.expWorker = std::thread([im, j] { im->runExport(j); });
    return true;
}
void Player::setStandaloneClick(bool on, double bpm, int beats, bool accent, float volume, int sound) {
    auto& m = *impl_;
    PlaybackEngine* e = m.engine.load();
    if (!e) {                                    // no song yet: an empty engine only to make the clicks
        if (!on) return;
        auto* ne = new PlaybackEngine(kEngineRate);
        ne->setClickSound(sound); ne->setClickSubdivision(m.subS);
        if (!m.startDevice()) { delete ne; return; }
        PlaybackEngine* none = nullptr;
        if (!m.engine.compare_exchange_strong(none, ne)) delete ne;
        e = m.engine.load();
    } else if (on) m.startDevice();
    if (e) e->setStandaloneClick(on, bpm, beats, accent, volume, sound);
}
int Player::standaloneClickBeat() const { auto* e = impl_->engine.load(); return e ? e->standaloneBeat() : -1; }
void Player::setLowMemory(bool on) { impl_->lowMemory = on; }
bool Player::isPack() const { return impl_->isPack; }
std::string Player::packInfoJson() const {
    auto& m = *impl_; nlohmann::json j;
    std::lock_guard<std::mutex> l(m.mu);
    j["isPack"] = m.isPack;
    if (!m.isPack) return j.dump();
    j["title"] = m.packMeta.title; j["artist"] = m.packMeta.artist; j["owner"] = m.packMeta.ownerId; j["createdBy"] = m.packMeta.createdBy; j["model"] = m.packMeta.modelName;
    j["hasMix"] = m.packHadMix; j["tracks"] = m.stemNamesV;
    j["loops"] = nlohmann::json::array(); for (auto& lp : m.packLoops) j["loops"].push_back({{"name", lp.name}, {"start", lp.start}, {"end", lp.end}});
    return j.dump();
}

bool Player::packSave(const PackRequest& r) {
    auto& m = *impl_;
    if (m.state.load() != (int)PlayerState::Ready || m.expState.load() == 1) return false;
    m.expStopAndJoin();
    std::shared_ptr<const BeatMap> bm; Activations acts; bool haveActs;
    { std::lock_guard<std::mutex> l(m.mu); bm = m.map; acts = m.lastActs; haveActs = m.haveActs; }
    if (!bm) return false;
    if (m.isPack && !m.packSet && !m.packMix) return false;     // not kept in this version (a phone)
    const bool wantStems = !r.groups.empty();
    if (wantStems && m.stemState.load() != (int)StemState::Ready) return false;
    if (!wantStems && !r.includeMix) return false;
    const std::string songPath = m.songPath, stemCache = (wantStems && !m.isPack) ? m.stemCacheFile(m.stemModelPath()) : std::string();
    std::shared_ptr<StemSet> pset = m.isPack ? m.packSet : nullptr; std::shared_ptr<std::vector<int16_t>> pmix = m.isPack ? m.packMix : nullptr;
    const bool fromPack = m.isPack;
    { std::lock_guard<std::mutex> l(m.mu); m.expErr.clear(); }
    m.expProg = 0.f; m.expState = 1;
    Impl* im = &m;
    m.expWorker = std::thread([im, r, bm, acts, haveActs, wantStems, songPath, stemCache, pset, pmix, fromPack] {
        try {
            im->expProg = 0.02f;
            Package pkg;
            pkg.meta.title = r.title; pkg.meta.artist = r.artist; pkg.meta.ownerId = r.ownerId; pkg.meta.createdBy = r.createdBy;
            pkg.sampleRate = kEngineRate; pkg.map = *bm; pkg.loops = r.loops;
            if (r.includeActs && haveActs) pkg.acts = acts;
            StemSet loaded; const StemSet* set = nullptr;
            if (wantStems) {
                if (pset) set = pset.get();
                else { if (!loaded.load(stemCache)) return im->expFail("Separated parts of this song were not found on disk."); set = &loaded; }
                pkg.frames = set->frames;
                // groups: a single part keeps its own name, merged parts are summed; parts in no group go together into "rest"
                std::vector<bool> used(set->pcm.size(), false);
                auto addGroup = [&](const std::vector<int>& idx, const std::string& name) {
                    std::vector<const std::vector<int16_t>*> parts; std::vector<std::string> names;
                    for (int k : idx) { parts.push_back(&set->pcm[(size_t)k]); names.push_back((size_t)k < set->names.size() ? set->names[(size_t)k] : "part"); }
                    pkg.tracks.push_back(parts.size() == 1 ? *parts[0] : sumTracks(parts));
                    std::string nm = name; if (nm.empty()) { for (size_t i = 0; i < names.size(); ++i) nm += (i ? "+" : "") + names[i]; }
                    pkg.trackNames.push_back(nm);
                };
                for (size_t g = 0; g < r.groups.size(); ++g) {
                    std::vector<int> idx; for (int k : r.groups[g]) if (k >= 0 && (size_t)k < set->pcm.size() && !used[(size_t)k]) { used[(size_t)k] = true; idx.push_back(k); }
                    if (!idx.empty()) addGroup(idx, g < r.groupNames.size() ? r.groupNames[g] : std::string());
                }
                std::vector<int> rest; for (size_t k = 0; k < used.size(); ++k) if (!used[k]) rest.push_back((int)k);
                if (!rest.empty()) addGroup(rest, "rest");
                if (pkg.tracks.empty()) return im->expFail("No parts to pack.");
            }
            if (r.includeMix || !wantStems) {
                if (pmix) { pkg.mix = *pmix; if (!pkg.frames) pkg.frames = (long)(pkg.mix.size() / 2); }
                else if (fromPack) {                       // the opened pack has no mix: the song is the sum of its tracks
                    if (!pset) return im->expFail("The pack has no sound to pack again.");
                    std::vector<const std::vector<int16_t>*> all; for (auto& t : pset->pcm) all.push_back(&t);
                    pkg.mix = sumTracks(all); if (!pkg.frames) pkg.frames = pset->frames;
                }
                else {
                    std::vector<float> st = decodeAudioFile(songPath, 2, kEngineRate);
                    if (st.size() < 2 * (size_t)kEngineRate) return im->expFail("Cannot decode the song again to pack it.");
                    const long T = (long)(st.size() / 2); const long F = pkg.frames ? pkg.frames : T;   // the length of the parts decides
                    pkg.mix.assign((size_t)2 * F, 0);
                    for (long i = 0; i < std::min(T, F); ++i) {
                        for (int c = 0; c < 2; ++c) { float v = st[(size_t)2 * i + c]; v = v > 1.f ? 1.f : (v < -1.f ? -1.f : v); pkg.mix[(size_t)c * F + i] = (int16_t)std::lrintf(v * 32767.f); }
                    }
                    pkg.frames = F;
                }
                if (pkg.mix.size() != (size_t)2 * pkg.frames) return im->expFail("The song and its parts differ in length.");
            }
            if (im->expCancel.load()) { im->expState = 0; return; }
            std::string err;
            const bool ok = writePackage(r.path, pkg, &err, r.flacLevel, [im](float p) { im->expProg = 0.1f + 0.89f * p; return !im->expCancel.load(); });
            if (!ok) { if (err == "Cancelled.") { im->expState = 0; return; } return im->expFail(err); }
            im->expProg = 1.f; im->expState = 2;
        } catch (const std::exception& ex) { im->expFail(std::string("Cannot create the pack: ") + ex.what()); }
    });
    return true;
}

int Player::exportState() const { return impl_->expState.load(); }
float Player::exportProgress() const { return impl_->expProg.load(); }
std::string Player::exportError() const { std::lock_guard<std::mutex> l(impl_->mu); return impl_->expErr; }
void Player::exportCancel() { auto& m = *impl_; if (m.expState.load() == 1) { m.expStopAndJoin(); if (m.expState.load() == 1) m.expState = 0; } }

bool Player::deviceRunning() const { return impl_->devInit; }

BeatInfo Player::currentBeat() const {
    BeatInfo bi; auto m = beatMap(); auto* e = impl_->engine.load();
    if (!m || !e) return bi;
    bi.countingIn = e->isCountingIn();
    double t = e->positionSeconds();
    auto it = std::upper_bound(m->beats.begin(), m->beats.end(), t + 0.02);
    if (it == m->beats.begin()) return bi;
    int i = (int)(it - m->beats.begin()) - 1;
    bi.beatIndex = i; bi.posInBar = m->posInBar[i]; bi.barLength = m->barLength[i];
    return bi;
}

} // namespace beatcore
