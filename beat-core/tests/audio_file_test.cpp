// Opening a file: decoding stereo and mono at once must give exactly what two separate decodes give; video files are recognised
// by the extension; a file that nothing can decode (also with a video extension) gives an empty result and no crash. No audio device.
#include "../src/audio_file.h"
#include "../src/os_decoder.h"
#include "../src/portable_path.h"
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <vector>
using namespace beatcore;
static int fails = 0;
static void ok(bool c, const char* what) { std::printf("  %-76s %s\n", what, c ? "PASS" : "FAIL"); if (!c) ++fails; }

static void put32(std::vector<char>& v, uint32_t x) { for (int i = 0; i < 4; ++i) v.push_back((char)((x >> (8 * i)) & 255)); }
static void put16(std::vector<char>& v, uint16_t x) { v.push_back((char)(x & 255)); v.push_back((char)(x >> 8)); }
static void writeWav(const std::string& path, int rate, int frames) {
    std::vector<char> v; const uint32_t dataBytes = (uint32_t)frames * 4;
    v.insert(v.end(), {'R', 'I', 'F', 'F'}); put32(v, 36 + dataBytes); v.insert(v.end(), {'W', 'A', 'V', 'E', 'f', 'm', 't', ' '});
    put32(v, 16); put16(v, 1); put16(v, 2); put32(v, (uint32_t)rate); put32(v, (uint32_t)rate * 4); put16(v, 4); put16(v, 16);
    v.insert(v.end(), {'d', 'a', 't', 'a'}); put32(v, dataBytes);
    for (int i = 0; i < frames; ++i) {
        const double t = (double)i / rate;
        put16(v, (uint16_t)(int16_t)(12000 * std::sin(2 * M_PI * 440 * t)));
        put16(v, (uint16_t)(int16_t)(9000 * std::sin(2 * M_PI * 660 * t)));
    }
    FILE* f = bcpath::open(path, "wb"); if (!f) return; std::fwrite(v.data(), 1, v.size(), f); std::fclose(f);
}

int main() {
    const std::string dir = (std::filesystem::temp_directory_path() / std::filesystem::u8path(u8"bc_відкриття")).u8string();
    std::filesystem::remove_all(bcpath::make(dir)); bcpath::makeDir(dir);

    std::printf("stereo and mono at once\n");
    const std::string wav = dir + u8"/Пісня.wav";
    writeWav(wav, 48000, 48000 * 4);                                   // 4 s at 48 kHz: both decodes also have to change the rate
    const std::vector<float> s1 = decodeAudioFile(wav, 2, 44100), m1 = decodeAudioFile(wav, 1, 22050);
    std::vector<float> s2, m2; decodeStereoAndMono(wav, 44100, 22050, s2, m2);
    ok(!s1.empty() && !m1.empty(), "the separate decodes give samples");
    ok(s1.size() == s2.size() && m1.size() == m2.size(), "the same number of samples as two separate decodes");
    ok(s1 == s2 && m1 == m2, "exactly the same samples as two separate decodes");
    ok(s2.size() > (size_t)2 * 44100 * 3.9 && s2.size() < (size_t)2 * 44100 * 4.1, "the length is about 4 seconds");

    std::printf("a file that cannot be decoded\n");
    const std::string junk = dir + u8"/не_відео.mp4";
    { FILE* f = bcpath::open(junk, "wb"); const char t[] = "this is not a video"; if (f) { std::fwrite(t, 1, sizeof t, f); std::fclose(f); } }
    ok(decodeAudioFile(junk, 2, 44100).empty(), "a broken file with a video extension: empty result, no crash");
    std::vector<float> a, b; decodeStereoAndMono(junk, 44100, 22050, a, b);
    ok(a.empty() && b.empty(), "the same through decodeStereoAndMono");
    ok(decodeAudioFile(dir + u8"/нема_такого.mp4", 2, 44100).empty(), "a file that does not exist: empty result");

    std::printf("video extensions\n");
    ok(isVideoFilePath("a/b/clip.mp4") && isVideoFilePath("clip.MOV") && isVideoFilePath(u8"Відео.M4V"), "mp4, mov and m4v (any case) are video");
    ok(!isVideoFilePath("song.mp3") && !isVideoFilePath("song.wav") && !isVideoFilePath("mp4") && !isVideoFilePath("dir.mp4/song"), "audio files and names without an extension are not");
    std::printf("  the system decoder is %s in this build\n", systemDecoderAvailable() ? "available" : "not available (Linux: video is not supported)");

    std::filesystem::remove_all(bcpath::make(dir));
    std::printf("%s\n", fails ? "FAILED" : "ALL PASSED");
    return fails ? 1 : 0;
}
