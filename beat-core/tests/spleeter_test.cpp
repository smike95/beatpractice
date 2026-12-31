// End-to-end: a song is separated by the Spleeter engine inside the player, saved, and switched.
// usage: spleeter_test <model dir with the analysis models and spleeter_5stems_fp16.onnx> <work dir>
#include "player.h"
#include "stem_separator.h"
#include <algorithm>
#include <filesystem>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <thread>
#include <vector>
using namespace beatcore;
static void wav(const char* p, int sec) {
    const int sr = 44100, n = sr * sec; std::ofstream f(p, std::ios::binary);
    auto u32 = [&](unsigned v) { f.write((char*)&v, 4); }; auto u16 = [&](unsigned short v) { f.write((char*)&v, 2); };
    f.write("RIFF", 4); u32(36 + n * 4); f.write("WAVEfmt ", 8); u32(16); u16(1); u16(2); u32(sr); u32(sr * 4); u16(4); u16(16); f.write("data", 4); u32(n * 4);
    unsigned s = 1;
    for (int i = 0; i < n; ++i) {
        const double t = (double)i / sr, b = std::fmod(t, 0.5);
        s = s * 1664525u + 1013904223u; const double noise = (int)(s >> 16) / 32768.0 - 1.0;
        const double v = 0.35 * std::sin(2 * M_PI * 60 * b) * std::exp(-b * 18) + 0.15 * noise * std::exp(-b * 40)
                       + 0.18 * std::sin(2 * M_PI * 98 * t) + 0.07 * (std::sin(2 * M_PI * 440 * t) + std::sin(2 * M_PI * 554 * t));
        short x = (short)(v * 32767); u16(x); u16(x);
    }
}
static bool waitFor(Player& p, int secs, bool (*done)(Player&)) {
    for (int i = 0; i < secs * 20; ++i) { if (done(p)) return true; std::this_thread::sleep_for(std::chrono::milliseconds(50)); } return false;
}
int main(int argc, char** argv) {
    if (argc < 3 || !std::ifstream(std::string(argv[1]) + "/spleeter_5stems_fp16.onnx")) { printf("SKIPPED: no Spleeter model\n"); return 0; }
    const std::string dir = argv[2], song = dir + "/spleeter_song.wav";
    setenv("BEATCORE_NULL_AUDIO", "1", 1);
    wav(song.c_str(), 30);
    Player p(argv[1], dir + "/spleeter_cache");
    int fails = 0; auto expect = [&](bool ok, const char* what) { printf("%s %s\n", ok ? "PASS" : "FAIL", what); if (!ok) ++fails; };
    expect(p.openFile(song), "open");
    expect(waitFor(p, 120, [](Player& q) { return q.state() == PlayerState::Ready; }), "song ready");
    p.setStemEngine(1);
    expect(p.stemsAvailable() && !p.stemsCachedFor(1), "spleeter available, nothing saved yet");
    const auto t0 = std::chrono::steady_clock::now();
    expect(p.stemsStart(), "start");
    waitFor(p, 280, [](Player& q) { return q.stemsState() != StemState::Running; });
    printf("separation of 30 s took %.1f s\n", std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count());
    expect(p.stemsState() == StemState::Ready, p.stemsError().empty() ? "ready" : p.stemsError().c_str());
    auto names = p.stemNames(); printf("parts:"); for (auto& n : names) printf(" %s", n.c_str()); printf("\n");
    expect(names.size() == 5 && p.stemsCachedFor(1) && !p.stemsCachedFor(0), "5 parts, saved for spleeter only");
    for (auto& pk : p.stemPeaks()) { float m = 0; for (float v : pk) m = std::max(m, v); printf("  part peak %.3f\n", m); }
    // the parts add up to the song (the level of muted parts is taken away from it, so nothing may be lost)
    {
        StemSet set; bool loaded = false;
        for (auto& e : std::filesystem::directory_iterator(dir + "/spleeter_cache")) if (e.path().extension() == ".stems") loaded = set.load(e.path().string());
        std::ifstream f(song, std::ios::binary); f.seekg(44);
        std::vector<short> x((size_t)set.frames * 2); f.read((char*)x.data(), (std::streamsize)(x.size() * 2));
        double err = 0, sig = 0;
        for (long i = 0; loaded && i < set.frames; ++i) {
            double sum = 0; for (auto& pc : set.pcm) sum += pc[(size_t)i];
            const double d = sum - x[(size_t)i * 2]; err += d * d; sig += (double)x[(size_t)i * 2] * x[(size_t)i * 2];
        }
        const double db = 10 * std::log10(sig / std::max(err, 1.0));
        printf("the parts added up differ from the song by %.1f dB below it\n", db);
        expect(loaded && db > 30, "the parts add up to the song");
    }
    p.setStemEngine(0);
    expect(p.stemsState() == StemState::None && p.stemNames().empty() && !p.stemsAvailable(), "other engine: parts leave, its model is not here");
    p.setStemEngine(1);
    const auto t1 = std::chrono::steady_clock::now();
    p.stemsStart(); waitFor(p, 60, [](Player& q) { return q.stemsState() != StemState::Running; });
    expect(p.stemsState() == StemState::Ready && std::chrono::duration<double>(std::chrono::steady_clock::now() - t1).count() < 3, "switching back loads the saved parts");
    printf(fails ? "FAILED\n" : "ALL PASSED\n"); return fails;
}
