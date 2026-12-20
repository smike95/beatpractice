// Export file formats: WAV and FLAC must read back exactly what was written (16-bit); Ogg Vorbis must be a valid Ogg Vorbis stream. No audio device.
#include "../src/audio_writer.h"
#include "../src/audio_file.h"
#include "../src/portable_path.h"
#include <algorithm>
#include <cmath>
#include <cstring>
#include <cstdio>
#include <filesystem>
#include <vector>
using namespace beatcore;
static int fails = 0;
static void ok(bool c, const char* what) { std::printf("  %-76s %s\n", what, c ? "PASS" : "FAIL"); if (!c) ++fails; }
static std::vector<char> slurp(const std::string& p) { std::vector<char> v; FILE* f = bcpath::open(p, "rb"); if (!f) return v; char b[65536]; size_t n; while ((n = std::fread(b, 1, sizeof b, f)) > 0) v.insert(v.end(), b, b + n); std::fclose(f); return v; }
int main(int argc, char** argv) {
    const int rate = 44100, frames = rate * 3;
    std::vector<float> sig((size_t)2 * frames);
    for (int i = 0; i < frames; ++i) { double t = (double)i / rate; sig[2*i] = (float)(0.5 * std::sin(2 * M_PI * 440 * t) + 0.2 * std::sin(2 * M_PI * 3000 * t)); sig[2*i+1] = (float)(0.4 * std::sin(2 * M_PI * 660 * t)); }
    sig[10] = 1.7f; sig[11] = -2.f;   // beyond full scale: must be clipped, not wrapped
    const std::string dir = (std::filesystem::temp_directory_path() / std::filesystem::u8path(u8"bc_формати")).u8string();
    std::filesystem::remove_all(bcpath::make(dir)); bcpath::makeDir(dir);
    for (AudioFormat fmt : {AudioFormat::Wav, AudioFormat::Flac, AudioFormat::OggVorbis}) {
        const std::string path = dir + u8"/Пісня" + audioFormatExt(fmt);
        std::printf("%s\n", audioFormatExt(fmt));
        if (!audioFormatAvailable(fmt)) { std::printf("  not built in: skipped\n"); continue; }
        std::string err; auto w = AudioWriter::create(fmt, path, rate, 6, err);
        ok(w != nullptr, "the file is created (path with Cyrillic letters)");
        if (!w) continue;
        bool wrote = true; for (int off = 0; off < frames; off += 4410) wrote &= w->write(sig.data() + (size_t)2 * off, (size_t)std::min(4410, frames - off));
        ok(wrote && w->finish(), "written and finished");
        const auto bytes = slurp(path);
        ok(bytes.size() > 1000, "the file has content");
        if (fmt == AudioFormat::Wav || fmt == AudioFormat::Flac) {
            const char* magic = fmt == AudioFormat::Wav ? "RIFF" : "fLaC";
            ok(bytes.size() > 4 && std::memcmp(bytes.data(), magic, 4) == 0, "the header is right");
            int fr = 0; std::vector<float> back = decodeAudioFile(path, 2, rate);
            double maxErr = 0; size_t n = std::min(back.size(), sig.size());
            for (size_t i = 0; i < n; ++i) { float s = std::max(-1.f, std::min(1.f, sig[i])); maxErr = std::max(maxErr, (double)std::fabs(s - back[i])); }
            (void)fr;
            ok(back.size() == sig.size(), "it has as many samples as were written");
            ok(maxErr < 2.0 / 32768, "it reads back as written (within 16-bit rounding)");
            std::printf("  max error %.6f\n", maxErr);
        } else {
            ok(bytes.size() > 4 && std::memcmp(bytes.data(), "OggS", 4) == 0, "starts with an Ogg page");
            bool vorbis = false; for (size_t i = 0; i + 6 < std::min<size_t>(bytes.size(), 200); ++i) if (std::memcmp(&bytes[i], "vorbis", 6) == 0) vorbis = true;
            ok(vorbis, "holds a Vorbis stream");
            ok(bytes.size() < (size_t)frames * 4 / 4, "it is much smaller than the WAV (lossy)");
            if (argc > 1) { FILE* o = std::fopen(argv[1], "wb"); if (o) { std::fwrite(bytes.data(), 1, bytes.size(), o); std::fclose(o); } }
        }
    }
    ok(stripAudioExt("a/b.FLAC") == "a/b" && stripAudioExt("x.ogg") == "x" && stripAudioExt("y.wav") == "y" && stripAudioExt("z.mp3") == "z.mp3", "extensions are taken off");
    std::filesystem::remove_all(bcpath::make(dir));
    std::printf(fails ? "\nFAILURES: %d\n" : "\nALL PASSED\n", fails);
    return fails ? 1 : 0;
}
