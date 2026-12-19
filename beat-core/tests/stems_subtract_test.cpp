// "The song minus the parts that are turned down": every part at 100% is exactly the song; a part that is switched off is taken out of the
// ORIGINAL (what the separation left unassigned stays in); a part heard alone is just that part. No audio device, no model.
#include "../src/playback_engine.h"
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <vector>
using namespace beatcore;
static const int SR = 44100, SECS = 12;
static int failures = 0;
static void expect(bool ok, const char* what, double v) { printf("%-74s %8.1f  %s\n", what, v, ok ? "PASS" : "FAIL"); if (!ok) ++failures; }
static BeatMap makeMap() { BeatMap m; m.durationSec = SECS; for (int k = 0; k < 20; ++k) { m.beats.push_back(0.5 * k); m.barLength.push_back(4); m.posInBar.push_back(k % 4 + 1); } m.playFirstBeat = 0; m.playLastBeat = 19; return m; }
static std::vector<float> part(double hz, double amp, bool pulse) {
    std::vector<float> v(2 * (size_t)SR * SECS);
    for (size_t i = 0; i < v.size() / 2; ++i) { double t = (double)i / SR, e = pulse ? std::exp(-std::fmod(t, 0.5) * 20) : 1.0; float s = (float)(amp * e * std::sin(2 * M_PI * hz * t)); v[2*i] = s; v[2*i+1] = s; }
    return v;
}
static std::vector<float> renderAll(PlaybackEngine& e, int frames) {
    e.seekSeconds(1.0); e.play(); std::vector<float> out; const int B = 2048; std::vector<float> blk(2 * B);
    while ((int)out.size() / 2 < frames) { e.render(blk.data(), B); out.insert(out.end(), blk.begin(), blk.end()); }
    out.resize((size_t)frames * 2); return out;
}
// the first frames are skipped: a short fade-in follows every start
static double snr(const std::vector<float>& ref, const std::vector<float>& t) { double a = 0, b = 0; for (size_t i = 2 * 8192; i < ref.size(); ++i) { a += (double)ref[i] * ref[i]; double d = ref[i] - t[i]; b += d * d; } return 10 * std::log10((a + 1e-18) / (b + 1e-18)); }
int main() {
    const std::vector<std::vector<float>> parts = {part(200, 0.3, true), part(440, 0.25, false), part(1500, 0.1, false)};
    std::vector<float> residual = part(3000, 0.02, false);                       // what the separation did not assign to any part
    std::vector<float> song(parts[0].size());
    for (size_t i = 0; i < song.size(); ++i) song[i] = parts[0][i] + parts[1][i] + parts[2][i] + residual[i];
    auto make = [&](bool sub, double speed) {
        auto e = std::make_unique<PlaybackEngine>(SR); e->setSong(song); e->setBeatMap(makeMap()); e->setSpeed(speed);
        MetronomeSettings ms; ms.enabled = false; e->setMetronome(ms); CountInSettings ci; ci.bars = 0; e->setCountIn(ci);
        e->setStems(parts); e->setStemsSubtractive(sub); e->setStemsEnabled(true); return e;
    };
    const int F = SR * 4;
    // reference signals, rendered from 1.0 s on at 100% speed (the engine passes the sound through unchanged there)
    auto at1 = [&](const std::vector<float>& v) { return std::vector<float>(v.begin() + 2 * SR, v.begin() + 2 * (SR + F)); };
    std::vector<float> noDrums(song.size()), solo = parts[1];
    for (size_t i = 0; i < song.size(); ++i) noDrums[i] = song[i] - parts[0][i];
    { auto e = make(true, 1.0); auto o = renderAll(*e, F); expect(snr(at1(song), o) > 90, "all parts at 100% = exactly the song (SNR dB)", snr(at1(song), o)); }
    { auto e = make(true, 1.0); e->setStemGain(0, 0.f); auto o = renderAll(*e, F); expect(snr(at1(noDrums), o) > 90, "drums off = the song minus the drums part (SNR dB)", snr(at1(noDrums), o)); }
    { auto e = make(false, 1.0); e->setStemGain(0, 0.f); auto o = renderAll(*e, F);
      expect(snr(at1(noDrums), o) < 40, "(old behaviour for comparison) the parts added up lose the residual", snr(at1(noDrums), o)); }
    { auto e = make(true, 1.0); e->setStemGain(0, 0.f); e->setStemGain(2, 0.5f); auto o = renderAll(*e, F);
      std::vector<float> want(song.size()); for (size_t i = 0; i < song.size(); ++i) want[i] = song[i] - parts[0][i] - 0.5f * parts[2][i];
      expect(snr(at1(want), o) > 90, "one part off and another at 50% = the song minus them", snr(at1(want), o)); }
    // exactly one audible part: it is heard alone (the parts are added up, nothing of the song's residual)
    { auto e = make(true, 1.0); e->setStemGain(0, 0.f); e->setStemGain(2, 0.f); auto o = renderAll(*e, F);
      expect(snr(at1(solo), o) > 90, "one part left = that part alone", snr(at1(solo), o)); }
    // a part turned up by 50%
    { auto e = make(true, 1.0); e->setStemGain(1, 1.5f); auto o = renderAll(*e, F);
      std::vector<float> want(song.size()); for (size_t i = 0; i < song.size(); ++i) want[i] = song[i] + 0.5f * parts[1][i];
      expect(snr(at1(want), o) > 90, "a part turned up to 150% = the song plus half of it", snr(at1(want), o)); }
    // other speeds: it plays, finite, about the level of the song
    for (double sp : {0.8, 1.25}) {
        auto e = make(true, sp); e->setStemGain(0, 0.f); auto o = renderAll(*e, F);
        double rms = 0; bool ok = true; for (float v : o) { if (!std::isfinite(v)) ok = false; rms += (double)v * v; } rms = std::sqrt(rms / o.size());
        std::vector<float> ref = at1(noDrums); double rr = 0; for (float v : ref) rr += (double)v * v; rr = std::sqrt(rr / ref.size());
        char nm[96]; snprintf(nm, sizeof nm, "speed %.2f: finite and at the level of the song without the drums (rms x1000)", sp);
        expect(ok && std::fabs(rms / rr - 1.0) < 0.2, nm, rms * 1000);
    }
    // switching modes while playing (a part switched off, then back on) does not break the sound
    { auto e = make(true, 0.9); e->seekSeconds(1.0); e->play(); std::vector<float> blk(2 * 2048); bool finite = true;
      for (int k = 0; k < 60; ++k) { if (k == 15) e->setStemGain(0, 0.f); if (k == 30) { e->setStemGain(0, 0.f); e->setStemGain(1, 0.f); e->setStemGain(2, 0.f); } if (k == 45) { e->setStemGain(1, 1.f); e->setStemGain(2, 1.f); e->setStemGain(0, 1.f); }
        e->render(blk.data(), 2048); for (float v : blk) if (!std::isfinite(v) || std::fabs(v) > 4.f) finite = false; }
      expect(finite, "changing the levels while playing stays finite and bounded", finite ? 1 : 0); }
    printf(failures ? "\nFAILURES: %d\n" : "\nALL PASSED\n", failures);
    return failures ? 1 : 0;
}
