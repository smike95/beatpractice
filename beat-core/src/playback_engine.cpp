#include "playback_engine.h"
#include "../third_party/signalsmith-stretch.h"
#include <algorithm>
#include <cmath>
#include <cstring>
#include <mutex>

namespace beatcore {

namespace {
constexpr int kMaxChunk = 512;      // frames processed per internal step

std::vector<float> makeTick(int sr, double freq, double ms, float amp) {
    int n = (int)(sr * ms / 1000.0);
    std::vector<float> w(n);
    for (int i = 0; i < n; ++i) {
        double t = (double)i / sr;
        w[i] = (float)(amp * std::sin(2 * M_PI * freq * t) * std::exp(-t * 60.0));
    }
    return w;
}
// Metronome sounds. `high` = the accented (first beat) version of the sound.
std::vector<float> makeSound(int sr, int id, bool high) {
    auto env = [](double t, double k) { return std::exp(-t * k); };
    std::vector<float> w;
    switch (id) {
    default:
    case 0: return high ? makeTick(sr, 1800.0, 80.0, 0.6f) : makeTick(sr, 1000.0, 50.0, 0.35f);   // classic
    case 1: {   // wood block: pitched knock with a short body
        double f = high ? 1250.0 : 850.0;
        int n = (int)(sr * 0.06); w.resize(n);
        for (int i = 0; i < n; ++i) { double t = (double)i / sr;
            w[i] = (float)((high ? 0.45 : 0.38) * (std::sin(2 * M_PI * f * t) + 0.35 * std::sin(2 * M_PI * f * 2.4 * t)) * env(t, 85.0)); }
        return w; }
    case 2: {   // hi-hat: high-passed noise burst, longer when accented
        int n = (int)(sr * (high ? 0.09 : 0.04)); w.resize(n);
        unsigned s = high ? 12345u : 6789u; float prev = 0.f;
        for (int i = 0; i < n; ++i) { double t = (double)i / sr;
            s = s * 1664525u + 1013904223u;
            float x = ((float)(s >> 8) / (float)(1 << 24)) * 2.f - 1.f;
            float hp = x - prev; prev = x;                      // first difference = crude high-pass
            w[i] = (float)((high ? 0.30 : 0.24) * hp * env(t, high ? 38.0 : 85.0)); }
        return w; }
    case 3: {   // rim click: very short, bright
        double f1 = high ? 2300.0 : 1700.0, f2 = high ? 4300.0 : 3100.0;
        int n = (int)(sr * 0.03); w.resize(n);
        for (int i = 0; i < n; ++i) { double t = (double)i / sr;
            w[i] = (float)((high ? 0.40 : 0.33) * (std::sin(2 * M_PI * f1 * t) + 0.6 * std::sin(2 * M_PI * f2 * t)) * env(t, 150.0)); }
        return w; }
    case 4: {   // cowbell: two inharmonic tones, slightly saturated
        double f1 = high ? 700.0 : 560.0, f2 = high ? 1050.0 : 845.0;
        int n = (int)(sr * 0.16); w.resize(n);
        for (int i = 0; i < n; ++i) { double t = (double)i / sr;
            double x = std::sin(2 * M_PI * f1 * t) + std::sin(2 * M_PI * f2 * t);
            w[i] = (float)((high ? 0.55 : 0.45) * std::tanh(1.6 * x) * env(t, 20.0)); }
        return w; }
    case 5: {   // electronic beep: square wave with a tiny attack
        double f = high ? 1320.0 : 880.0;
        int n = (int)(sr * 0.05); w.resize(n);
        for (int i = 0; i < n; ++i) { double t = (double)i / sr;
            double sq = std::sin(2 * M_PI * f * t) >= 0 ? 1.0 : -1.0;
            double att = std::min(1.0, t / 0.001);
            w[i] = (float)((high ? 0.45 : 0.36) * sq * att * env(t, 45.0)); }
        return w; }
    case 6: {   // drumsticks struck together: a sharp knock of wood, two short resonances and a burst of noise at the moment of contact
        double f1 = high ? 2750.0 : 2300.0, f2 = high ? 5200.0 : 4400.0;
        int n = (int)(sr * 0.035); w.resize(n);
        unsigned s = high ? 4242u : 2424u; float prev = 0.f;
        for (int i = 0; i < n; ++i) { double t = (double)i / sr;
            s = s * 1664525u + 1013904223u;
            float x = ((float)(s >> 8) / (float)(1 << 24)) * 2.f - 1.f;
            float hp = x - prev; prev = x;
            double att = std::min(1.0, t / 0.0004);
            w[i] = (float)((high ? 0.50 : 0.42) * att * (0.75 * std::sin(2 * M_PI * f1 * t) * env(t, 190.0)
                                                        + 0.40 * std::sin(2 * M_PI * f2 * t) * env(t, 320.0)
                                                        + 0.35 * hp * env(t, 700.0))); }
        return w; }
    }
}
struct ActiveClick { const std::vector<float>* wave; int pos; float gain; };

constexpr int kMaxStems = 8;

// One stereo track (the whole song, or one stem) with its own time stretcher.
struct Track {
    std::vector<float> L, R;                       // planar, with a second of zero padding at the end (float tracks)
    // 16-bit tracks (low memory, e.g. phones): planar left|right in one vector, converted to float chunk by chunk
    bool is16 = false; std::vector<int16_t> pcm16; long frames16 = 0;
    std::vector<float> scrL, scrR;                 // float copy of the chunk that is fed to the stretcher (16-bit tracks)
    inline float sampleL(long k) const { return is16 ? ((k >= 0 && k < frames16) ? pcm16[(size_t)k] * (1.f / 32768.f) : 0.f) : L[(size_t)k]; }
    inline float sampleR(long k) const { return is16 ? ((k >= 0 && k < frames16) ? pcm16[(size_t)frames16 + (size_t)k] * (1.f / 32768.f) : 0.f) : R[(size_t)k]; }
    // pointers to `n` float samples per channel starting at `start`; zero beyond the end
    void input(long start, int n, const float* in[2]) {
        if (!is16) { in[0] = L.data() + start; in[1] = R.data() + start; return; }
        if ((int)scrL.size() < n) { scrL.resize((size_t)n); scrR.resize((size_t)n); }   // grows once; sized up front in the constructor
        for (int i = 0; i < n; ++i) { const long k = start + i; scrL[(size_t)i] = sampleL(k); scrR[(size_t)i] = sampleR(k); }
        in[0] = scrL.data(); in[1] = scrR.data();
    }
    std::vector<float> outL, outR;                 // output of the last chunk
    signalsmith::stretch::SignalsmithStretch<float> stretch;
    explicit Track(int sr) {
        stretch.presetDefault(2, (float)sr);
        stretch.setTransposeFactor(1.0f);
        outL.resize(kMaxChunk); outR.resize(kMaxChunk);
        scrL.reserve(kMaxChunk * 4 + 65536); scrR.reserve(kMaxChunk * 4 + 65536);
    }
};
}

struct PlaybackEngine::Impl {
    int sr;
    // the song as one track, plus (optionally) the same song split into stems; the stems replace the main track while enabled
    Track main;
    std::vector<std::unique_ptr<Track>> stems;
    std::atomic<bool> stemsOnA{false};
    std::atomic<int> stemCountA{0};
    std::atomic<float> stemGainA[kMaxStems];
    bool stemsApplied = false;                    // audio-thread view of "stems are what is playing"
    std::atomic<bool> subtractiveA{false};        // see setStemsSubtractive()
    bool subActive = false;                       // audio-thread view: the song with the turned-down parts taken out is what is playing
    std::vector<float> blendL, blendR;            // that signal for the chunk that is fed to the stretcher
    std::mutex swapMu;                            // held by the audio thread while rendering, and while stems are swapped
    long totalFrames = 0;
    std::vector<double> beatSample;       // source-sample position of each beat
    std::vector<int> beatPos, beatBarLen;
    std::vector<float> peaks;
    std::vector<float> bands;             // per peak: loudness (RMS) of the low, middle and high frequencies
    // What the waveform shows inside its shape: the same pieces as `peaks`, split at about 200 Hz and 4 kHz.
    void computeBands(long hop) {
        bands.assign(peaks.size() * 3, 0.f);
        const float a1 = 1.f - std::exp(-2.f * 3.14159265f * 200.f / (float)sr), a2 = 1.f - std::exp(-2.f * 3.14159265f * 4000.f / (float)sr);
        float l1 = 0, l2 = 0, m1 = 0, m2 = 0;
        for (size_t p = 0; p < peaks.size(); ++p) {
            double lo = 0, mid = 0, hi = 0; long n = 0;
            for (long i = (long)p * hop; i < std::min(totalFrames, (long)(p + 1) * hop); ++i, ++n) {
                const float x = 0.5f * (main.sampleL(i) + main.sampleR(i));
                l1 += a1 * (x - l1); l2 += a1 * (l1 - l2);          // below 200 Hz
                m1 += a2 * (x - m1); m2 += a2 * (m1 - m2);          // below 4 kHz
                lo += (double)l2 * l2; mid += (double)(m2 - l2) * (m2 - l2); hi += (double)(x - m2) * (x - m2);
            }
            if (n) { bands[p*3] = (float)std::sqrt(lo / n); bands[p*3+1] = (float)std::sqrt(mid / n); bands[p*3+2] = (float)std::sqrt(hi / n); }
        }
    }
    long playFirst = -1, playLast = -1;   // beat index range

    std::atomic<bool> playing{false};
    std::atomic<double> speedA{1.0};
    std::atomic<double> seekReq{-1.0};
    std::atomic<float> songVol{1.0f}, metVol{0.8f};
    std::atomic<bool> metOn{true}, accent{true};
    std::atomic<bool> quietOnA{false}, quietContinueA{false}; std::atomic<int> clickBarsA{2}, quietBarsA{1};
    std::vector<int> beatOrd;                     // bar number (0-based) of each beat, counted over the whole song
    std::vector<std::vector<float>> stemPeaksV; mutable std::mutex stemPeaksMu;   // overview of every part (not touched by the audio thread)
    std::atomic<long> wrapCount{0};               // A-B loop wraps so far
    // true when the click of beat `idx` must be silent (quiet bars); `base` = bar number where the pattern starts
    bool quietBeat(size_t idx, int base) const {
        if (!quietOnA.load() || idx >= beatOrd.size()) return false;
        const int cb = std::max(1, clickBarsA.load()), qb = std::max(1, quietBarsA.load()), cyc = cb + qb;
        const int rel = beatOrd[idx] - base;
        return (((rel % cyc) + cyc) % cyc) >= cb;
    }
    std::atomic<double> posOut{0.0};
    std::atomic<uint64_t> loopPacked{0};          // (A frame << 32) | B frame ; 0 = no loop
    std::atomic<int> ciBarsA{0};
    std::atomic<bool> ciEveryLoopA{false}, ciActiveA{false}, ciSilentA{false};
    std::atomic<long> stopFrame{-1};              // export: stop here (source frames), -1 = play to the end
    std::atomic<int> lastFrames{0};               // frames of real sound in the last render() call

    // audio-thread state
    double srcPos = 0;                    // source sample that will be heard at the next output sample
    long inCursor = 0;                    // source samples already given to the stretcher
    long lead = 0;                        // how far the stretcher's input runs ahead of srcPos (its latency)
    double appliedRate = 0;
    bool needReseek = true;
    size_t nextBeat = 0;
    size_t nextMid = 0;                            // the half-beat click between beat k and k+1 that comes next
    std::atomic<int> subdivA{0};
    static constexpr float kSubGain = 0.5f;        // the half-beat click is quieter than the beat
    std::atomic<bool> pendingCountIn{false}, pendingSnap{false};
    bool ciActive = false;
    int ciN = 0, ciNext = 0; double ciPeriod = 0; long ciTotal = 0, ciPos = 0;
    int fadeInLeft = 0;
    static constexpr int kLoopFade = 44;           // ~1 ms fade at the loop seam, avoids a click
    std::vector<ActiveClick> active;
    std::vector<std::vector<float>> bankLow, bankHigh;   // metronome sounds, built once (pointers stay valid)
    std::atomic<int> clickSoundA{0};
    std::atomic<int> ciBeatA{0}, ciTotalA{0};            // count-in progress for the visual metronome

    explicit Impl(int rate) : sr(rate), main(rate) {
        for (auto& g : stemGainA) g = 1.0f;
        for (int id = 0; id < kClickSounds; ++id) { bankLow.push_back(makeSound(sr, id, false)); bankHigh.push_back(makeSound(sr, id, true)); }
    }

    // the half-beat pointer follows the beat pointer: the first midpoint at or after `pos`
    void syncMid(double pos) {
        nextMid = nextBeat;
        if (nextBeat > 0 && nextBeat < beatSample.size() && (beatSample[nextBeat - 1] + beatSample[nextBeat]) * 0.5 >= pos) nextMid = nextBeat - 1;
    }
    void locateNextBeat() {
        nextBeat = std::lower_bound(beatSample.begin(), beatSample.end(), srcPos - 0.5) - beatSample.begin();
        syncMid(srcPos - 0.5);
        active.clear();
    }

    // (re)start the stretcher so that its next output sample is exactly the sound at srcPos
    // tracks that are heard right now: the stems (when enabled and present) or the whole song
    int activeTracks(Track** out) {
        if (subActive) { out[0] = &main; return 1; }
        if (stemsApplied && !stems.empty()) { int n = 0; for (auto& s : stems) out[n++] = s.get(); return n; }
        out[0] = &main; return 1;
    }

    // the song with the parts that are turned down taken out of it (sum of (gain - 1) * part added to the song), for `n` frames from `start`
    void blendInput(long start, int n, const float* in[2]) {
        if ((int)blendL.size() < n) { blendL.resize((size_t)n); blendR.resize((size_t)n); }
        for (int i = 0; i < n; ++i) {
            const long k = start + i; const bool ok = k >= 0 && k < totalFrames;
            blendL[(size_t)i] = ok ? main.sampleL(k) : 0.f; blendR[(size_t)i] = ok ? main.sampleR(k) : 0.f;
        }
        for (size_t j = 0; j < stems.size() && j < (size_t)kMaxStems; ++j) {
            const float d = stemGainA[j].load() - 1.f; if (std::fabs(d) < 1e-6f) continue;
            const Track& t = *stems[j];
            for (int i = 0; i < n; ++i) {
                const long k = start + i; if (k < 0 || k >= totalFrames) continue;
                blendL[(size_t)i] += d * t.sampleL(k); blendR[(size_t)i] += d * t.sampleR(k);
            }
        }
        in[0] = blendL.data(); in[1] = blendR.data();
    }
    void trackInput(Track& t, long start, int n, const float* in[2]) { if (subActive && &t == &main) blendInput(start, n, in); else t.input(start, n, in); }

    void reseek(double rate) {
        Track* act[kMaxStems]; const int na = activeTracks(act);
        long start = std::max(0L, (long)std::floor(srcPos));
        int len = 0;
        for (int k = 0; k < na; ++k) {
            Track& t = *act[k];
            t.stretch.reset();
            t.stretch.setTransposeFactor(1.0f);
            len = t.stretch.outputSeekLength((float)rate);
            const float* in[2]; trackInput(t, start, len, in);
            t.stretch.outputSeek(in, len);
        }
        inCursor = start + len;
        lead = len;
        appliedRate = rate;
        needReseek = false;
    }

    // ---- a click-only metronome (no song) -----------------------------------------------------------
    std::atomic<bool> scOn{false}, scAccent{true}; std::atomic<double> scBpm{100.0}; std::atomic<int> scBeats{4}, scSound{0}, scLastBeat{-1}; std::atomic<float> scVol{1.f};
    double scCountdown = 0; long scBeatIdx = 0; bool scWasOn = false; std::vector<ActiveClick> scActive;
    void mixStandalone(float* out, int frames) {
        const bool on = scOn.load();
        if (on && !scWasOn) { scWasOn = true; scCountdown = 0; scBeatIdx = 0; scActive.clear(); }
        if (!on) { if (scWasOn) { scWasOn = false; scActive.clear(); scLastBeat = -1; } return; }
        while (scCountdown < frames) {                                   // every click that starts inside this block
            const int beats = std::max(1, scBeats.load());
            const int pos = (int)(scBeatIdx % beats), sid = std::max(0, std::min(kClickSounds - 1, scSound.load()));
            scActive.push_back({(scAccent.load() && pos == 0) ? &bankHigh[sid] : &bankLow[sid], -(int)std::max(0.0, scCountdown), scVol.load()});
            const double beatFrames = (double)sr * 60.0 / std::max(20.0, std::min(400.0, scBpm.load()));   // the tempo is read again for every click
            if (subdivA.load() == 1) scActive.push_back({&bankLow[sid], -(int)std::max(0.0, scCountdown + beatFrames * 0.5), scVol.load() * kSubGain});   // half-beat click
            scLastBeat = pos; ++scBeatIdx;
            scCountdown += beatFrames;
        }
        scCountdown -= frames;
        for (auto& c : scActive) {
            for (int i = 0; i < frames; ++i) {
                const int p = c.pos + i;
                if (p < 0) continue;
                if (p >= (int)c.wave->size()) break;
                const float v = (*c.wave)[(size_t)p] * c.gain; out[2*i] += v; out[2*i+1] += v;
            }
            c.pos += frames;
        }
        scActive.erase(std::remove_if(scActive.begin(), scActive.end(), [](const ActiveClick& c) { return c.pos >= (int)c.wave->size(); }), scActive.end());
    }

    void mixClicks(float* out, int n) {
        for (auto& c : active) {
            for (int i = 0; i < n; ++i) {
                int p = c.pos + i;
                if (p < 0) continue;
                if (p >= (int)c.wave->size()) break;
                float v = (*c.wave)[p] * c.gain;
                out[2*i] += v; out[2*i+1] += v;
            }
            c.pos += n;
        }
        active.erase(std::remove_if(active.begin(), active.end(),
            [](const ActiveClick& c) { return c.pos >= (int)c.wave->size(); }), active.end());
    }

    // A count-in must lead into a BAR START, otherwise the song seems to start late (silent intro, or mid-bar position).
    // So when playback starts, move the start to the first bar of the metronome range, or to the nearest bar start.
    void snapStartToBar() {
        long first = -1;
        for (size_t i = (size_t)std::max(0L, playFirst); i < beatSample.size(); ++i)
            if (beatPos[i] == 1) { first = (long)i; break; }
        double target = srcPos;
        if (first >= 0 && srcPos < beatSample[first]) target = beatSample[first];
        else {
            double bestD = 1e18;
            for (size_t i = 0; i < beatSample.size(); ++i)
                if (beatPos[i] == 1 && std::fabs(beatSample[i] - srcPos) < bestD) { bestD = std::fabs(beatSample[i] - srcPos); target = beatSample[i]; }
        }
        srcPos = target; needReseek = true; locateNextBeat();
    }

    void startCountIn(bool snap) {
        const int bars = ciBarsA.load();
        if (bars <= 0 || beatSample.size() < 2) return;
        if (snap) snapStartToBar();
        const double rate = speedA.load();
        long idx = std::lower_bound(beatSample.begin(), beatSample.end(), srcPos - 0.5) - beatSample.begin();
        idx = std::max(0L, std::min(idx, (long)beatSample.size() - 2));
        long span = std::min(4L, (long)beatSample.size() - 1 - idx);
        double periodSrc = (beatSample[idx + span] - beatSample[idx]) / (double)span;
        ciN = std::max(1, std::min(32, bars * beatBarLen[idx]));
        ciPeriod = periodSrc / rate;
        ciTotal = (long)std::llround(ciN * ciPeriod);
        ciPos = 0; ciNext = 0; ciActive = true; ciActiveA = true;
        ciTotalA = ciN; ciBeatA = 0;
        active.clear();
    }

    // one chunk of count-in: silence plus clicks
    void countInChunk(float* out, int n) {
        std::memset(out, 0, sizeof(float) * 2 * n);
        const float mv = metVol.load(); const bool acc = accent.load();
        const int sid = std::max(0, std::min(kClickSounds - 1, clickSoundA.load()));
        while (ciNext < ciN) {
            long off = (long)std::llround(ciNext * ciPeriod);
            if (off >= ciPos + n) break;
            if (!ciSilentA.load()) active.push_back({(acc && ciNext == 0) ? &bankHigh[sid] : &bankLow[sid], (int)-(off - ciPos), mv});
            ++ciNext;
            ciBeatA = ciNext;
        }
        mixClicks(out, n);
        ciPos += n;
        if (ciPos >= ciTotal) { ciActive = false; ciActiveA = false; }
    }

    // plays up to nReq frames of song (fewer if the loop end is reached); returns frames written
    int renderChunk(float* out, int nReq) {
        const double rate = speedA.load();
        const uint64_t lp = loopPacked.load();
        const bool loopOn = lp != 0;
        const double lo = (double)(lp >> 32), hi = (double)(lp & 0xffffffffu);
        if (loopOn && srcPos >= hi) {                   // loop switched on after we had already passed B
            srcPos = lo + std::fmod(srcPos - hi, hi - lo); needReseek = true; locateNextBeat();
        }
        int n = nReq; bool wrapNow = false, stopNow = false;
        if (loopOn) {
            int nl = (int)std::ceil((hi - srcPos) / rate - 1e-9);
            if (nl <= n) { n = std::max(1, nl); wrapNow = true; }
        } else {
            const long sf = stopFrame.load();
            if (sf >= 0) {
                int nl = (int)std::ceil(((double)sf - srcPos) / rate - 1e-9);
                if (nl <= n) { n = std::max(1, nl); stopNow = true; }
            }
        }
        {   // stems switched on/off from the UI: start the newly heard tracks exactly at srcPos
            const bool want = stemsOnA.load() && !stems.empty();
            if (want != stemsApplied) { stemsApplied = want; needReseek = true; }
            bool sub = false;
            if (want && subtractiveA.load()) { int audible = 0; for (size_t j = 0; j < stems.size() && j < (size_t)kMaxStems; ++j) if (stemGainA[j].load() > 0.001f) ++audible; sub = audible >= 2; }
            if (sub != subActive) { subActive = sub; needReseek = true; }
        }
        const bool bypass = std::fabs(rate - 1.0) < 1e-9;
        if (!bypass && (needReseek || rate != appliedRate)) reseek(rate);
        Track* act[kMaxStems]; const int na = activeTracks(act);
        const double srcStart = srcPos;
        const double srcEnd = srcPos + n * rate;

        if (bypass) {
            long base = (long)std::llround(srcPos);
            for (int a = 0; a < na; ++a) {
                Track& t = *act[a];
                for (int i = 0; i < n; ++i) {
                    long k = base + i;
                    t.outL[i] = (k >= 0 && k < totalFrames) ? t.sampleL(k) : 0.f;
                    t.outR[i] = (k >= 0 && k < totalFrames) ? t.sampleR(k) : 0.f;
                }
            }
            if (subActive) {                                     // the song, minus the parts that are turned down (plus the ones turned up)
                for (size_t j = 0; j < stems.size() && j < (size_t)kMaxStems; ++j) {
                    const float d = stemGainA[j].load() - 1.f; if (std::fabs(d) < 1e-6f) continue;
                    const Track& st = *stems[j];
                    for (int i = 0; i < n; ++i) { const long k = base + i; if (k < 0 || k >= totalFrames) continue; main.outL[i] += d * st.sampleL(k); main.outR[i] += d * st.sampleR(k); }
                }
            }
            appliedRate = 1.0; needReseek = true;       // stretcher state is stale after bypass
        } else {
            long target = std::max(inCursor, (long)std::floor(srcEnd) + lead);   // keep the constant lead
            int inN = (int)(target - inCursor);
            for (int a = 0; a < na; ++a) {
                Track& t = *act[a];
                const float* in[2]; trackInput(t, inCursor, inN, in);
                float* o[2] = {t.outL.data(), t.outR.data()};
                t.stretch.process(in, inN, o, n);
            }
            inCursor += inN;
        }

        const float sv = songVol.load();
        if (!stemsApplied || subActive) {
            for (int i = 0; i < n; ++i) { out[2*i] = main.outL[i] * sv; out[2*i+1] = main.outR[i] * sv; }
        } else {                                        // stems: each part has its own level
            for (int i = 0; i < n; ++i) { out[2*i] = 0.f; out[2*i+1] = 0.f; }
            for (int a = 0; a < na; ++a) {
                const float g = stemGainA[a].load() * sv;
                const Track& t = *act[a];
                if (g == 0.f) continue;
                for (int i = 0; i < n; ++i) { out[2*i] += t.outL[i] * g; out[2*i+1] += t.outR[i] * g; }
            }
        }
        if (fadeInLeft > 0) {
            for (int i = 0; i < n && fadeInLeft > 0; ++i, --fadeInLeft) {
                float g = (float)(kLoopFade - fadeInLeft + 1) / kLoopFade;
                out[2*i] *= g; out[2*i+1] *= g;
            }
        }
        if (wrapNow || stopNow) {
            int f = std::min(n, kLoopFade);
            for (int i = 0; i < f; ++i) {
                float g = (float)(i + 1) / (f + 1);              // goes 1 -> 0 over the last f frames
                out[2*(n-1-i)] *= g; out[2*(n-1-i)+1] *= g;
            }
        }

        // metronome: put each click at the output sample where its original beat is heard
        const double effEnd = wrapNow ? hi : (stopNow ? std::min(srcEnd, (double)stopFrame.load()) : srcEnd);
        if (metOn.load() && playFirst >= 0) {
            const float mv = metVol.load(); const bool acc = accent.load();
            const int sid = std::max(0, std::min(kClickSounds - 1, clickSoundA.load()));
            int qBase = 0;
            if (quietOnA.load() && !beatOrd.empty()) {
                size_t b0 = loopOn ? (size_t)(std::lower_bound(beatSample.begin(), beatSample.end(), lo - 1e-6) - beatSample.begin()) : (size_t)std::max(0L, playFirst);
                qBase = beatOrd[std::min(b0, beatOrd.size() - 1)];
                if (loopOn && quietContinueA.load()) {      // the pattern goes on over the loop repeats: move the start back by the bars already played
                    size_t b1 = (size_t)(std::lower_bound(beatSample.begin(), beatSample.end(), hi - 1e-6) - beatSample.begin());
                    const long loopBars = std::max(1, beatOrd[std::min(b1, beatOrd.size() - 1)] - qBase);
                    const long cyc = std::max(1, clickBarsA.load()) + std::max(1, quietBarsA.load());
                    qBase -= (int)(((wrapCount.load() % cyc) * (loopBars % cyc)) % cyc);
                }
            }
            while (nextBeat < beatSample.size() && beatSample[nextBeat] < effEnd) {
                long idx = (long)nextBeat;
                if (idx >= playFirst && idx <= playLast && !quietBeat(nextBeat, qBase)) {
                    int off = (int)std::floor((beatSample[nextBeat] - srcStart) / rate + 0.5);
                    off = std::max(0, std::min(n - 1, off));
                    bool first = acc && beatPos[nextBeat] == 1;
                    active.push_back({first ? &bankHigh[sid] : &bankLow[sid], -off, mv});
                }
                ++nextBeat;
            }
            if (subdivA.load() == 1) {                      // half-beat clicks: halfway between this beat and the next one
                while (nextMid + 1 < beatSample.size()) {
                    const double mid = (beatSample[nextMid] + beatSample[nextMid + 1]) * 0.5;
                    if (mid >= effEnd) break;
                    const long idx = (long)nextMid;
                    if (idx >= playFirst && idx + 1 <= playLast && !quietBeat(nextMid, qBase)) {
                        int off = (int)std::floor((mid - srcStart) / rate + 0.5);
                        off = std::max(0, std::min(n - 1, off));
                        active.push_back({&bankLow[sid], -off, mv * kSubGain});
                    }
                    ++nextMid;
                }
            } else {
                while (nextMid + 1 < beatSample.size() && (beatSample[nextMid] + beatSample[nextMid + 1]) * 0.5 < effEnd) ++nextMid;
            }
        } else {
            while (nextBeat < beatSample.size() && beatSample[nextBeat] < effEnd) ++nextBeat;
            while (nextMid + 1 < beatSample.size() && (beatSample[nextMid] + beatSample[nextMid + 1]) * 0.5 < effEnd) ++nextMid;
        }
        mixClicks(out, n);

        if (wrapNow) {
            ++wrapCount;
            srcPos = lo + (srcEnd - hi);                // carry the sub-sample overshoot: loops never drift
            needReseek = true; fadeInLeft = kLoopFade;
            nextBeat = std::lower_bound(beatSample.begin(), beatSample.end(), lo - 1e-6) - beatSample.begin();
            syncMid(lo - 1e-6);
            if (ciEveryLoopA.load()) pendingCountIn = true;
        } else {
            srcPos = srcEnd;
        }
        return n;
    }
};

PlaybackEngine::PlaybackEngine(int sr) : impl_(new Impl(sr)) {}
PlaybackEngine::~PlaybackEngine() = default;

void PlaybackEngine::setSong(std::vector<float> st) {
    auto& m = *impl_;
    m.totalFrames = (long)(st.size() / 2);
    m.main.L.assign(m.totalFrames + m.sr * 2, 0.f); m.main.R.assign(m.totalFrames + m.sr * 2, 0.f);
    for (long i = 0; i < m.totalFrames; ++i) { m.main.L[i] = st[2*i]; m.main.R[i] = st[2*i+1]; }
    m.srcPos = 0; m.needReseek = true; m.locateNextBeat(); m.posOut = 0;
    const long hop = std::max(1, m.sr / kPeaksPerSecond);
    m.peaks.assign((size_t)((m.totalFrames + hop - 1) / hop), 0.f);
    for (long i = 0; i < m.totalFrames; ++i) {
        float v = std::max(std::fabs(m.main.sampleL(i)), std::fabs(m.main.sampleR(i)));
        float& p = m.peaks[(size_t)(i / hop)]; if (v > p) p = v;
    }
    m.computeBands(hop);
}
// 16-bit variant: the vector is planar (left channel, then right channel) and is moved in, not copied
void PlaybackEngine::setSongPcm16(std::vector<int16_t> planar, long frames) {
    auto& m = *impl_;
    m.totalFrames = frames;
    m.main.L.clear(); m.main.R.clear(); m.main.L.shrink_to_fit(); m.main.R.shrink_to_fit();
    m.main.is16 = true; m.main.pcm16 = std::move(planar); m.main.frames16 = frames;
    m.srcPos = 0; m.needReseek = true; m.locateNextBeat(); m.posOut = 0;
    const long hop = std::max(1, m.sr / kPeaksPerSecond);
    m.peaks.assign((size_t)((m.totalFrames + hop - 1) / hop), 0.f);
    for (long i = 0; i < m.totalFrames; ++i) {
        float v = std::max(std::fabs(m.main.sampleL(i)), std::fabs(m.main.sampleR(i)));
        float& p = m.peaks[(size_t)(i / hop)]; if (v > p) p = v;
    }
    m.computeBands(hop);
}
const std::vector<float>& PlaybackEngine::peaks() const { return impl_->peaks; }
const std::vector<float>& PlaybackEngine::bands() const { return impl_->bands; }
void PlaybackEngine::setBeatMap(const BeatMap& map) {
    auto& m = *impl_;
    std::lock_guard<std::mutex> g(m.swapMu);                     // the audio thread is not inside render() while this runs
    m.beatSample.clear(); m.beatPos = map.posInBar; m.beatBarLen = map.barLength;
    for (double t : map.beats) m.beatSample.push_back(t * m.sr);
    m.beatOrd.assign(map.beats.size(), 0);
    { int ord = -1; for (size_t i = 0; i < map.beats.size(); ++i) { if (i < map.posInBar.size() && map.posInBar[i] == 1) ++ord; m.beatOrd[i] = std::max(0, ord); } }
    m.playFirst = map.playFirstBeat; m.playLast = map.playLastBeat;
    m.locateNextBeat();
}
void PlaybackEngine::setStems(std::vector<std::vector<float>> tracks) {
    auto& m = *impl_;
    std::vector<std::unique_ptr<Track>> ns;                      // built outside the lock: this is the slow part
    for (auto& st : tracks) {
        if ((int)ns.size() >= kMaxStems) break;
        auto t = std::make_unique<Track>(m.sr);
        t->L.assign(m.totalFrames + m.sr * 2, 0.f); t->R.assign(m.totalFrames + m.sr * 2, 0.f);
        const long frames = std::min<long>(m.totalFrames, (long)(st.size() / 2));
        for (long i = 0; i < frames; ++i) { t->L[i] = st[2*i]; t->R[i] = st[2*i+1]; }
        std::vector<float>().swap(st);                           // free the source copy early
        ns.push_back(std::move(t));
    }
    std::lock_guard<std::mutex> g(m.swapMu);                     // waits until the audio thread is not inside render()
    m.stems = std::move(ns);
    m.stemCountA = (int)m.stems.size();
    for (auto& x : m.stemGainA) x = 1.0f;
    m.needReseek = true;
}
void PlaybackEngine::setStemsPcm16(std::vector<std::vector<int16_t>> tracks) {
    auto& m = *impl_;
    std::vector<std::unique_ptr<Track>> ns;
    std::vector<std::vector<float>> sp;                              // overview of every part, made while the samples are at hand
    const long hop = std::max(1, m.sr / kPeaksPerSecond);
    for (auto& pc : tracks) {
        if ((int)sp.size() >= kMaxStems) break;
        const long fr = (long)(pc.size() / 2);
        std::vector<float> pk((size_t)((m.totalFrames + hop - 1) / hop), 0.f);
        for (long i = 0; i < std::min(fr, m.totalFrames); ++i) {
            const float v = std::max(std::abs((int)pc[(size_t)i]), std::abs((int)pc[(size_t)fr + i])) * (1.f / 32768.f);
            float& q = pk[(size_t)(i / hop)]; if (v > q) q = v;
        }
        sp.push_back(std::move(pk));
    }
    { std::lock_guard<std::mutex> g(m.stemPeaksMu); m.stemPeaksV = std::move(sp); }
    for (auto& pc : tracks) {
        if ((int)ns.size() >= kMaxStems) break;
        auto t = std::make_unique<Track>(m.sr);
        t->is16 = true; t->frames16 = std::min<long>(m.totalFrames, (long)(pc.size() / 2));
        if ((long)(pc.size() / 2) != m.totalFrames) {            // a different length: re-lay the planes to the song's length (rare)
            std::vector<int16_t> fit((size_t)2 * m.totalFrames, 0); const long n = t->frames16; const long src = (long)(pc.size() / 2);
            for (long i = 0; i < n; ++i) { fit[(size_t)i] = pc[(size_t)i]; fit[(size_t)m.totalFrames + i] = pc[(size_t)src + i]; }
            t->pcm16 = std::move(fit); t->frames16 = m.totalFrames;
        } else t->pcm16 = std::move(pc);
        ns.push_back(std::move(t));
    }
    std::lock_guard<std::mutex> g(m.swapMu);
    m.stems = std::move(ns);
    m.stemCountA = (int)m.stems.size();
    for (auto& x : m.stemGainA) x = 1.0f;
    m.needReseek = true;
}
std::vector<std::vector<float>> PlaybackEngine::stemPeaks() const { std::lock_guard<std::mutex> g(impl_->stemPeaksMu); return impl_->stemPeaksV; }
void PlaybackEngine::setStemsEnabled(bool on) { impl_->stemsOnA = on; }
void PlaybackEngine::setStemsSubtractive(bool on) { impl_->subtractiveA = on; }
bool PlaybackEngine::stemsEnabled() const { return impl_->stemsOnA && impl_->stemCountA > 0; }
int PlaybackEngine::stemCount() const { return impl_->stemCountA; }
void PlaybackEngine::setStemGain(int i, float g) {
    if (i >= 0 && i < kMaxStems) impl_->stemGainA[i] = std::max(0.f, std::min(1.5f, g));
}
void PlaybackEngine::play() { if (!impl_->playing.exchange(true)) { impl_->pendingSnap = true; impl_->pendingCountIn = true; } }
void PlaybackEngine::pause() { impl_->playing = false; }
bool PlaybackEngine::isPlaying() const { return impl_->playing; }
void PlaybackEngine::seekSeconds(double s) { impl_->seekReq = std::max(0.0, s); }
double PlaybackEngine::positionSeconds() const { return impl_->posOut / impl_->sr; }
double PlaybackEngine::durationSeconds() const { return (double)impl_->totalFrames / impl_->sr; }
void PlaybackEngine::setSpeed(double r) { impl_->speedA = std::max(0.25, std::min(2.0, r)); }
double PlaybackEngine::speed() const { return impl_->speedA; }
void PlaybackEngine::setMetronome(const MetronomeSettings& s) {
    impl_->metOn = s.enabled; impl_->metVol = s.volume; impl_->accent = s.accentFirstBeat;
    impl_->quietOnA = s.quietEnabled; impl_->clickBarsA = std::max(1, std::min(16, s.clickBars)); impl_->quietBarsA = std::max(1, std::min(16, s.quietBars % 100)); impl_->quietContinueA = s.quietBars >= 100;
}
long PlaybackEngine::loopWraps() const { return impl_->wrapCount.load(); }
void PlaybackEngine::setSongVolume(float v) { impl_->songVol = std::max(0.f, std::min(1.5f, v)); }
void PlaybackEngine::setCountIn(const CountInSettings& s) { impl_->ciBarsA = std::max(0, std::min(4, s.bars)); impl_->ciEveryLoopA = s.everyLoopRestart; }
bool PlaybackEngine::isCountingIn() const { return impl_->ciActiveA; }
bool PlaybackEngine::countInBeat(int* beat, int* total) const {
    if (!impl_->ciActiveA) return false;
    if (beat) *beat = impl_->ciBeatA;
    if (total) *total = impl_->ciTotalA;
    return true;
}
void PlaybackEngine::setStandaloneClick(bool on, double bpm, int beats, bool accent, float volume, int sound) {
    auto& m = *impl_;
    m.scBpm = bpm; m.scBeats = std::max(1, std::min(16, beats)); m.scAccent = accent; m.scVol = volume; m.scSound = sound; m.scOn = on;
}
int PlaybackEngine::standaloneBeat() const { return impl_->scOn.load() ? impl_->scLastBeat.load() : -1; }
void PlaybackEngine::setCountInSilent(bool silent) { impl_->ciSilentA = silent; }
void PlaybackEngine::setStopAt(double s) { impl_->stopFrame = s < 0 ? -1L : (long)std::llround(s * impl_->sr); }
int PlaybackEngine::lastRenderFrames() const { return impl_->lastFrames; }
void PlaybackEngine::setClickSubdivision(int mode) { impl_->subdivA = mode == 1 ? 1 : 0; }
void PlaybackEngine::setClickSound(int id) { impl_->clickSoundA = std::max(0, std::min(kClickSounds - 1, id)); }
bool PlaybackEngine::setLoop(double a, double b) {
    auto& m = *impl_;
    double dur = (double)m.totalFrames / m.sr;
    a = std::max(0.0, std::min(a, dur)); b = std::max(0.0, std::min(b, dur));
    if (b - a < 0.25) return false;
    uint64_t fa = (uint64_t)std::llround(a * m.sr), fb = (uint64_t)std::llround(b * m.sr);
    m.loopPacked = (fa << 32) | fb;
    return true;
}
void PlaybackEngine::clearLoop() { impl_->loopPacked = 0; }
bool PlaybackEngine::loopEnabled() const { return impl_->loopPacked != 0; }
double PlaybackEngine::snapToBeat(double sec) const {
    const auto& m = *impl_; if (m.beatSample.empty()) return sec;
    double s = sec * m.sr; size_t i = std::lower_bound(m.beatSample.begin(), m.beatSample.end(), s) - m.beatSample.begin();
    size_t best = (i == 0) ? 0 : std::min(i, m.beatSample.size() - 1);
    if (i > 0 && i < m.beatSample.size() && s - m.beatSample[i-1] < m.beatSample[i] - s) best = i - 1;
    return m.beatSample[best] / m.sr;
}
double PlaybackEngine::snapToBar(double sec) const {
    const auto& m = *impl_; if (m.beatSample.empty()) return sec;
    double s = sec * m.sr, bestD = 1e18, bestT = sec;
    for (size_t i = 0; i < m.beatSample.size(); ++i)
        if (m.beatPos[i] == 1 && std::fabs(m.beatSample[i] - s) < bestD) { bestD = std::fabs(m.beatSample[i] - s); bestT = m.beatSample[i] / m.sr; }
    return bestT;
}

void PlaybackEngine::render(float* out, int frames) {
    auto& m = *impl_;
    std::unique_lock<std::mutex> swapLock(m.swapMu, std::try_to_lock);   // only contended while stems are being swapped in
    if (!swapLock.owns_lock()) { std::memset(out, 0, sizeof(float) * 2 * frames); m.lastFrames = 0; return; }
    double req = m.seekReq.exchange(-1.0);
    if (req >= 0) {
        m.srcPos = req * m.sr; m.needReseek = true; m.locateNextBeat(); m.fadeInLeft = 0;
        m.ciActive = false; m.ciActiveA = false;       // a seek during the count-in cancels it (a pending count-in from play() stays)
    }
    std::memset(out, 0, sizeof(float) * 2 * frames);
    if (!m.playing || m.totalFrames == 0) {
        m.ciActive = false; m.ciActiveA = false; m.active.clear(); m.posOut = m.srcPos; m.lastFrames = 0;
        m.mixStandalone(out, frames); return;
    }
    int done = 0;
    while (done < frames) {
        if (m.pendingCountIn.exchange(false)) { m.startCountIn(m.pendingSnap.exchange(false)); }
        if (m.ciActive) {
            int n = (int)std::min<long>(std::min(kMaxChunk, frames - done), m.ciTotal - m.ciPos);
            n = std::max(1, n);
            m.countInChunk(out + 2 * done, n); done += n; continue;
        }
        if (m.srcPos >= m.totalFrames) { m.playing = false; break; }
        { const long sf = m.stopFrame.load(); if (sf >= 0 && m.srcPos >= (double)sf) { m.playing = false; break; } }
        done += m.renderChunk(out + 2 * done, std::min(kMaxChunk, frames - done));
    }
    m.posOut = m.srcPos;
    m.lastFrames = done;
    m.mixStandalone(out, frames);
}

} // namespace beatcore
