// The cache of separated parts must be moved into place also when the path holds non-ASCII letters (a song name), and a
// cache left behind as "<name>.tmp" by an older version must be adopted. No sound card, no models needed.
#include "stem_separator.h"
#include "portable_path.h"
#include <cstdio>
#include <filesystem>

using namespace beatcore;
static int fails = 0;
static void check(bool ok, const char* what) { std::printf("  %-70s %s\n", what, ok ? "PASS" : "FAIL"); if (!ok) ++fails; }

static StemSet makeSet() {
    StemSet s; s.sampleRate = 44100; s.frames = 1000; s.names = {"drums", "rest"};
    for (int k = 0; k < 2; ++k) { std::vector<int16_t> d(2 * 1000); for (size_t i = 0; i < d.size(); ++i) d[i] = (int16_t)(i * (k + 1)); s.pcm.push_back(d); }
    return s;
}

int main() {
    namespace fs = std::filesystem;
    const std::string dir = (fs::temp_directory_path() / fs::u8path(u8"bc_кеш_тест")).u8string();
    fs::remove_all(bcpath::make(dir)); bcpath::makeDir(dir);
    const std::string path = dir + u8"/Пісня — Тест__abc_1.stems";
    const StemSet s = makeSet();

    check(s.save(path + ".tmp"), "save to a .tmp with a non-ASCII name");
    check(StemSet::commit(path + ".tmp", path), "commit moves it into place");
    check(bcpath::fileSize(path + ".tmp") == 0 && bcpath::fileSize(path) > 0, "the .tmp is gone, the cache exists");
    StemSet a; check(a.load(path) && a.pcm == s.pcm && a.names == s.names, "the cache loads back unchanged");

    check(s.save(path + ".tmp") && StemSet::commit(path + ".tmp", path), "commit replaces an existing cache");

    fs::remove(bcpath::make(path));
    check(s.save(path + ".tmp"), "an orphan .tmp (older version)");
    StemSet::adoptTmp(path);
    StemSet b; check(b.load(path) && b.pcm == s.pcm, "adoptTmp recovers it");
    StemSet::adoptTmp(path);   // nothing to do: must not harm
    StemSet c; check(c.load(path), "adoptTmp leaves a good cache alone");

    // all parts at their own level = the song itself (the original is exported); anything else is a real mix of parts
    check(stemsAreWholeMix({0, 1, 2}, {1.f, 1.f, 1.f}, 3), "all 3 parts at 100% are the whole song");
    check(stemsAreWholeMix({2, 0, 1}, {1.f, 1.f, 1.f}, 3), "the order of the parts does not matter");
    check(!stemsAreWholeMix({0, 2}, {1.f, 1.f}, 3), "a part switched off is not the whole song");
    check(!stemsAreWholeMix({0, 1, 2}, {1.f, 0.8f, 1.f}, 3), "a part turned down is not the whole song");
    check(!stemsAreWholeMix({0, 1, 2}, {1.f, 1.f, 1.5f}, 3), "a part turned up is not the whole song");
    check(!stemsAreWholeMix({0, 0, 1}, {1.f, 1.f, 1.f}, 3), "a part twice is not the whole song");
    check(!stemsAreWholeMix({}, {}, 0), "no parts at all is not the whole song");

    fs::remove_all(bcpath::make(dir));
    std::printf(fails ? "\nFAILURES: %d\n" : "\nALL PASSED\n", fails);
    return fails ? 1 : 0;
}
