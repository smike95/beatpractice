// Tests of bar-structure and tempo recognition on saved network output (tests/data/meter/*.act), made from synthetic songs
// with known structure. No network and no audio needed.   ./meter_test tests/data/meter
#include "../src/beat_analyzer.h"
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <map>
#include <string>
using namespace beatcore;
static int failures = 0;
static void ok(bool c, const std::string& what) { printf("%-72s %s\n", what.c_str(), c ? "PASS" : "FAIL"); if (!c) ++failures; }

static std::map<int, int> barLengths(const BeatMap& m) {
    std::map<int, int> c;
    for (size_t i = 0; i < m.beats.size(); ++i) if (m.posInBar[i] == 1) c[m.barLength[i]]++;
    return c;
}
static std::string show(const std::map<int, int>& c) { std::string s; for (auto& kv : c) s += std::to_string(kv.first) + "x" + std::to_string(kv.second) + " "; return s; }
static BeatMap decode(const std::string& dir, const char* name, int mode) {
    Activations a; if (!a.load(dir + "/" + name + ".act")) { printf("cannot read %s\n", name); ++failures; return {}; }
    return decodeBeatMap(a, AnalyzerConfig::forMeterMode(mode));
}
static int total(const std::map<int, int>& c) { int t = 0; for (auto& kv : c) t += kv.second; return t; }
static int of(const std::map<int, int>& c, int len) { auto it = c.find(len); return it == c.end() ? 0 : it->second; }

int main(int argc, char** argv) {
    const std::string dir = argc > 1 ? argv[1] : "tests/data/meter";

    // beats are pulled onto the attacks in the sound: the network's lateness goes, the tempo stays
    {
        Activations a;
        const int hop = 25, count = 96, sr = 22050;
        a.beat.assign(count * hop + 50, -8.f); a.downbeat = a.beat; a.durationSec = a.beat.size() / 50.0;
        std::vector<float> sound((size_t)(a.durationSec * sr), 0.f);
        for (int i = 0; i < count; ++i) {
            a.beat[i * hop + 25] = 4.f; if (i % 4 == 0) a.downbeat[i * hop + 25] = 4.f;
            const size_t from = (size_t)((0.5 * i + 0.5 - 0.022) * sr);          // the hit is 22 ms before the network's beat
            for (int k = 0; k < sr / 20 && from + k < sound.size(); ++k) sound[from + k] = 0.8f * std::sin(k * 0.3f) * std::exp(-k / 200.f);
        }
        const BeatMap plain = decodeBeatMap(a, AnalyzerConfig::forMeterMode(0));
        findOnsets(a, sound.data(), sound.size(), sr);
        const BeatMap snapped = decodeBeatMap(a, AnalyzerConfig::forMeterMode(0));
        auto worst = [](const BeatMap& m) { double w = 0; for (double t : m.beats) if (t > 0.2) w = std::max(w, std::fabs(t - (std::round((t - 0.478) * 2) / 2 + 0.478))); return w * 1000; };
        ok(worst(plain) > 15, "without the sound the beats stay late (" + std::to_string(worst(plain)) + " ms)");
        ok(worst(snapped) < 4, "with it they sit on the hits (" + std::to_string(worst(snapped)) + " ms)");
        ok(std::fabs(snapped.bpm - 120.0) < 0.1, "the tempo is the same (" + std::to_string(snapped.bpm) + ")");
    }

    // quiet ends (a fade without drums, silence): the faint "downbeats" there must not make bars of another length
    for (int mode = 0; mode < 2; ++mode) {
        Activations a;
        const int hop = 25;                                   // 120 BPM: a beat every 25 frames
        const int lead = 24, body = 64, tail = 28;            // beats: silent start, the song in 4/4, silent end
        a.beat.assign((lead + body + tail) * hop, -8.f); a.downbeat = a.beat; a.durationSec = a.beat.size() / 50.0;
        for (int i = 0; i < lead + body + tail; ++i) {
            const bool music = i >= lead && i < lead + body;
            const int f = i * hop;
            a.beat[f] = music ? 4.f : -2.f;
            const bool down = music ? (i - lead) % 4 == 0 : i % 7 == 0;
            if (down) a.downbeat[f] = music ? 4.f : 0.5f;
        }
        const BeatMap m = decodeBeatMap(a, AnalyzerConfig::forMeterMode(mode));
        const auto c = barLengths(m);
        ok(total(c) > 20 && of(c, 4) == total(c), "quiet start and end keep the meter of the song, mode " + std::to_string(mode) + "  (" + show(c) + ")");
        bool chain = true;
        for (size_t i = 1; i < m.beats.size(); ++i) if (m.posInBar[i] != m.posInBar[i - 1] % 4 + 1) chain = false;
        ok(chain, "the count 1-2-3-4 never breaks, mode " + std::to_string(mode));
    }

    // steady 4/4 stays 4/4 in every mode
    for (int mode = 0; mode < 3; ++mode) {
        auto c = barLengths(decode(dir, "A_44_110", mode));
        ok(of(c, 4) == total(c) && total(c) > 25, "steady 4/4, mode " + std::to_string(mode) + ": all bars have 4 beats  (" + show(c) + ")");
    }
    // 7 beats per bar (automatic and sensitive): recognised as 7 instead of being forced into 4s
    for (int mode = 0; mode < 2; ++mode) {
        auto c = barLengths(decode(dir, "C_74_130", mode));
        ok(of(c, 7) >= total(c) * 8 / 10, "7/4 song, mode " + std::to_string(mode) + ": bars of 7 beats  (" + show(c) + ")");
        auto g = barLengths(decode(dir, "G_78_2_2_3", mode));
        ok(of(g, 7) >= total(g) * 8 / 10, "7-pulse song (2+2+3), mode " + std::to_string(mode) + "  (" + show(g) + ")");
    }
    // strict: only 3 and 4 beats
    { auto c = barLengths(decode(dir, "C_74_130", 2)); ok(of(c, 3) + of(c, 4) == total(c), "strict mode never uses other lengths  (" + show(c) + ")"); }
    // 4,4,3 pattern: mostly fours with a good share of threes
    { auto c = barLengths(decode(dir, "D_mixed_44_44_34", 0)); ok(of(c, 4) > of(c, 3) && of(c, 3) >= 6 && of(c, 3) + of(c, 4) >= total(c) * 8 / 10, "4+4+3 pattern keeps its threes (auto)  (" + show(c) + ")"); }
    // tempo change 100 -> 135 BPM at 35 s: expected about 58 + 79 = 137 beats; the old decoder produced 165
    {
        BeatMap m = decode(dir, "E_44_tempo_step", 0);
        ok(m.beats.size() >= 130 && m.beats.size() <= 145, "tempo step 100 -> 135 BPM: beat count about right  (" + std::to_string(m.beats.size()) + ", expected ~137)");
        double early = 0, late = 0; int ne = 0, nl = 0;
        for (size_t i = 0; i + 1 < m.beats.size(); ++i) {
            double bpm = 60.0 / (m.beats[i + 1] - m.beats[i]);
            if (m.beats[i] < 30) { early += bpm; ++ne; } else if (m.beats[i] > 40) { late += bpm; ++nl; }
        }
        early /= std::max(1, ne); late /= std::max(1, nl);
        ok(std::fabs(early - 100) < 8, "before the change the beats follow ~100 BPM  (" + std::to_string((int)early) + ")");
        ok(std::fabs(late - 135) < 8, "after the change the beats follow ~135 BPM  (" + std::to_string((int)late) + ")");
    }
    // steady tempo is untouched by local tempo tracking
    { BeatMap m = decode(dir, "A_44_110", 0); ok(std::fabs(m.bpm - 110.0) < 0.5, "steady song keeps its tempo (" + std::to_string(m.bpm) + ")"); }
    // The network found TWICE the real tempo (a 105 BPM 4/4 song reported as 210): mode +10 keeps every second beat
    {
        const double realBpm = 105.0, eighth = 60.0 / realBpm / 2.0;                 // peaks of the network every half beat
        const int n = 3600;                                                          // 72 s
        Activations a; a.durationSec = n / kFrameRate; a.beat.assign(n, -6.f); a.downbeat.assign(n, -6.f);
        for (int k = 0;; ++k) {
            int f = (int)std::lround((1.0 + k * eighth) * kFrameRate); if (f >= n - 2) break;
            for (int d = -1; d <= 1; ++d) a.beat[f + d] = (d == 0 ? 6.f : 2.f);       // every half beat
            if (k % 8 == 0) for (int d = -1; d <= 1; ++d) a.downbeat[f + d] = (d == 0 ? 6.f : 2.f);   // a real bar = 8 half beats
        }
        AnalyzerConfig noFix = AnalyzerConfig::forMeterMode(0); noFix.tempoDivide = 1;      // automatic octave check switched off
        BeatMap plain = decodeBeatMap(a, noFix);
        BeatMap autoFix = decodeBeatMap(a, AnalyzerConfig::forMeterMode(0));
        BeatMap half = decodeBeatMap(a, AnalyzerConfig::forMeterMode(10));
        auto c = barLengths(half);
        ok(plain.bpm > 190, "double-tempo song, octave check off: ~210 BPM  (" + std::to_string((int)plain.bpm) + ")");
        ok(std::fabs(autoFix.bpm - realBpm) < 1.5, "double-tempo song, automatic: ~105 BPM without the wrench  (" + std::to_string(autoFix.bpm) + ")");
        { auto ca = barLengths(autoFix); ok(of(ca, 4) >= total(ca) * 9 / 10, "double-tempo song, automatic: bars of 4 beats  (" + show(ca) + ")"); }
        ok(std::fabs(half.bpm - realBpm) < 1.5, "double-tempo song with mode 10: ~105 BPM  (" + std::to_string(half.bpm) + ")");
        ok(of(c, 4) >= total(c) * 9 / 10 && total(c) > 25, "double-tempo song with mode 10: bars of 4 beats  (" + show(c) + ")");
        ok(half.beats.size() * 2 + 4 >= plain.beats.size() && half.beats.size() * 2 <= plain.beats.size() + 4, "mode 10 keeps half of the beats");
        ok(AnalyzerConfig::forMeterMode(12).barLengths.size() == 2 && AnalyzerConfig::forMeterMode(12).tempoDivide == 2, "mode 12 = strict presets + divide by two");
        // every kept beat is a bar start of the original grid (the phase is chosen by the downbeats)
        int onDown = 0, starts = 0;
        for (size_t i = 0; i < half.beats.size(); ++i) if (half.posInBar[i] == 1) {
            ++starts; int f = (int)std::lround(half.beats[i] * kFrameRate);
            float mx = -9; for (int d = -2; d <= 2; ++d) mx = std::max(mx, a.downbeat[std::min(n - 1, std::max(0, f + d))]);
            if (mx > 3) ++onDown;
        }
        ok(starts > 20 && onDown * 10 >= starts * 9, "bar starts of mode 10 sit on the network's downbeats  (" + std::to_string(onDown) + "/" + std::to_string(starts) + ")");
    }
    // a long syncopated stretch (30 s of dotted-eighth pulses, 3/4 of the beat, with the real beats still there but weaker) is a pattern, not a new tempo
    {
        const double beat = 0.6; const int n = 6000;           // 100 BPM, 120 s
        Activations a; a.durationSec = n / kFrameRate; a.beat.assign(n, -6.f); a.downbeat.assign(n, -6.f);
        auto pulse = [&](double sec, float v) { int f = (int)std::lround(sec * kFrameRate); if (f < 1 || f >= n - 1) return; for (int d = -1; d <= 1; ++d) a.beat[f + d] = std::max(a.beat[f + d], d == 0 ? v : v * 0.4f); };
        for (int k = 0;; ++k) {
            double s = 1.0 + k * beat; if (s > 118) break;
            const bool syn = s >= 45 && s < 75;
            pulse(s, syn ? 0.5f : 6.f);
            if (k % 4 == 0) { int f = (int)std::lround(s * kFrameRate); for (int d = -1; d <= 1; ++d) a.downbeat[f + d] = d == 0 ? 6.f : 2.f; }
        }
        for (double s = 45; s < 75; s += beat * 0.75) pulse(s, 6.f);
        AnalyzerConfig on = AnalyzerConfig::forMeterMode(0), off = on; off.localFoldRatios = false;
        auto spread = [&](const AnalyzerConfig& c) {      // the fastest beat spacing seen in the syncopated stretch, in BPM
            BeatMap m = decodeBeatMap(a, c); double mx = 0;
            for (size_t i = 0; i + 1 < m.beats.size(); ++i) if (m.beats[i] > 50 && m.beats[i] < 70) mx = std::max(mx, 60.0 / (m.beats[i + 1] - m.beats[i]));
            return std::make_pair(mx, m.beats.size()); };
        auto pOn = spread(on), pOff = spread(off);
        ok(pOn.first < 108 && pOn.second >= 190 && pOn.second <= 205, "syncopated stretch keeps the beat: ~100 BPM, ~200 beats (" + std::to_string(pOn.first) + " BPM, " + std::to_string(pOn.second) + " beats)");
        // (the unreliable-window rule already keeps this synthetic stretch steady with the guard off too: the guard is a second line of defence for a stretch that stays reliable)
        ok(pOff.second >= 190 && pOff.second <= 205, "same with the guard off: the older rules alone keep it too (" + std::to_string(pOff.second) + " beats)");
    }
    // a genuinely fast 4/4 song (190 BPM, the network's downbeats on every 4th beat) must NOT be halved by the automatic check
    {
        const double bpm = 190.0, beat = 60.0 / bpm; const int n = 3600;
        Activations a; a.durationSec = n / kFrameRate; a.beat.assign(n, -6.f); a.downbeat.assign(n, -6.f);
        for (int k = 0;; ++k) {
            int f = (int)std::lround((1.0 + k * beat) * kFrameRate); if (f >= n - 2) break;
            for (int d = -1; d <= 1; ++d) a.beat[f + d] = (d == 0 ? 6.f : 2.f);
            if (k % 4 == 0) for (int d = -1; d <= 1; ++d) a.downbeat[f + d] = (d == 0 ? 6.f : 2.f);
        }
        BeatMap m = decodeBeatMap(a, AnalyzerConfig::forMeterMode(0));
        ok(std::fabs(m.bpm - bpm) < 3.0, "genuinely fast 4/4 song keeps ~190 BPM (not halved)  (" + std::to_string(m.bpm) + ")");
    }
    // "The Beautiful People" (Marilyn Manson, ~144 BPM): the network is unsure for the first ~25 s (a drum roll in 16ths, its
    // autocorrelation peaks at 4 x 0.14 s = 0.56 s), then it is rock steady. The intro must keep the song's tempo and 4/4 bars,
    // and the metronome must start where the drums enter (4.6 s), not 25 s later.
    {
        BeatMap m = decode(dir, "H_beautiful_people", 0);
        ok(std::fabs(m.bpm - 144.0) < 1.5, "weak intro: song tempo ~144 BPM  (" + std::to_string(m.bpm) + ")");
        std::vector<double> ibi;
        for (size_t i = 0; i + 1 < m.beats.size(); ++i) if (m.beats[i] >= 6.0 && m.beats[i + 1] < 25.0) ibi.push_back(m.beats[i + 1] - m.beats[i]);
        std::sort(ibi.begin(), ibi.end());
        double med = ibi.empty() ? 0 : ibi[ibi.size() / 2];
        ok(med > 0.40 && med < 0.44, "weak intro: beats keep the song's spacing, not the roll's  (median " + std::to_string(med) + " s)");
        auto c = barLengths(m);
        ok(of(c, 4) >= total(c) * 95 / 100, "weak intro: bars of 4 beats  (" + show(c) + ")");
        double startSec = m.playFirstBeat >= 0 ? m.beats[m.playFirstBeat] : 999;
        ok(startSec > 3.0 && startSec < 6.0, "weak intro: the metronome starts where the drums enter  (" + std::to_string(startSec) + " s)");
        BeatMap strict = decode(dir, "H_beautiful_people", 2);
        auto cs = barLengths(strict);
        ok(of(cs, 4) == total(cs), "mode 2 (coarse): every bar has 4 beats  (" + show(cs) + ")");
        BeatMap half = decode(dir, "H_beautiful_people", 10);
        ok(std::fabs(half.bpm - 72.0) < 1.0, "mode 10 halves it: ~72 BPM  (" + std::to_string(half.bpm) + ")");
    }
    printf(failures ? "\n%d FAILED\n" : "\nALL PASSED\n", failures);
    return failures ? 1 : 0;
}
