// Background analysis: another song is analysed while the current one keeps playing. Needs the real beat models; no sound card.
//   BEATCORE_NULL_AUDIO=1 ./bg_analysis_test songA songB songC models cache
#include "../src/beat_core_c.h"
#include <chrono>
#include <cstdio>
#include <string>
#include <thread>
static int fails = 0;
static void ok(bool c, const char* what) { printf("%-70s %s\n", what, c ? "PASS" : "FAIL"); if (!c) ++fails; }
static void sleepMs(int ms) { std::this_thread::sleep_for(std::chrono::milliseconds(ms)); }
static double secs(std::chrono::steady_clock::time_point t0) { return std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count(); }
static bool waitReady(bc_player* p, int limitS) {
    auto t0 = std::chrono::steady_clock::now();
    while (bc_state(p) != BC_READY && bc_state(p) != BC_ERROR && secs(t0) < limitS) sleepMs(50);
    return bc_state(p) == BC_READY;
}
int main(int argc, char** argv) {
    if (argc < 7) { fprintf(stderr, "usage: bg_analysis_test songA songB songC songD models cache\n"); return 1; }
    const char *A = argv[1], *B = argv[2], *C = argv[3], *D = argv[4];
    bc_player* p = bc_create(argv[5], argv[6]);
    ok(p && bc_open_file(p, A) == 1 && waitReady(p, 300), "song A opens and is analysed in the foreground");
    if (bc_state(p) != BC_READY) { printf("  error: %s\n", bc_error(p)); return 1; }
    bc_set_count_in(p, 0, 0); bc_play(p);

    ok(bc_bg_start(p, B) == 0, "song B is queued for background analysis");
    ok(bc_bg_start(p, B) == 0, "asking again while it runs is harmless");
    float lastProg = 0, prog = 0; char err[200]; int st = 0; bool monotonic = true, stayedReady = true, moved = true;
    double lastPos = bc_position(p); auto t0 = std::chrono::steady_clock::now(); int polls = 0;
    while (secs(t0) < 600) {
        st = bc_bg_status(p, B, &prog, err, sizeof err);
        if (st == 3 || st == 4) break;
        if (prog + 1e-6f < lastProg) monotonic = false; lastProg = prog;
        if (bc_state(p) != BC_READY) stayedReady = false;
        if (++polls % 4 == 0) { double pos = bc_position(p); if (bc_is_playing(p) && pos <= lastPos) moved = false; lastPos = pos; }
        sleepMs(250);
    }
    printf("  background analysis took %.1f s, final status %d %s\n", secs(t0), st, st == 4 ? err : "");
    ok(st == 3, "background analysis of B finishes");
    ok(monotonic, "its progress never goes backwards");
    ok(stayedReady, "the foreground song stays READY the whole time");
    ok(moved, "the foreground song keeps playing (position advances)");
    ok(bc_bg_start(p, B) == 1, "B is now reported as already analysed");

    bc_pause(p);
    auto t1 = std::chrono::steady_clock::now();
    ok(bc_open_file(p, B) == 1 && waitReady(p, 60), "B opens");
    printf("  opening B took %.1f s, from cache: %d\n", secs(t1), bc_from_cache(p));
    ok(bc_from_cache(p) == 1 && secs(t1) < 15, "B opens from the cache, without a new analysis");
    ok(bc_song_bpm(p) > 40, "B has a tempo");

    // a new song is being analysed in the foreground, and the person chooses a song that is already analysed: the new one is left,
    // the chosen one opens at once, the abandoned one goes on in the background
    ok(bc_open_file(p, C) == 1, "song C starts to open (foreground)");
    { auto t = std::chrono::steady_clock::now(); while (bc_state(p) != BC_ANALYZING && secs(t) < 60) sleepMs(50); }
    ok(bc_state(p) == BC_ANALYZING, "C is being analysed");
    ok(bc_open_file(p, B) == 0, "while C is analysed, opening another song is refused (so the UI must abort first)");
    auto t3 = std::chrono::steady_clock::now();
    bc_abort_open(p);
    ok(bc_state(p) == BC_IDLE, "abort_open leaves C: the player is idle");
    ok(bc_open_file(p, B) == 1 && waitReady(p, 30) && bc_from_cache(p) == 1, "B opens from the cache right after the abort");
    printf("  abort + open B took %.1f s\n", secs(t3));
    ok(bc_bg_start(p, C) == 0, "C is continued in the background");
    { auto t = std::chrono::steady_clock::now(); int s2 = 0; while (secs(t) < 300) { s2 = bc_bg_status(p, C, nullptr, nullptr, 0); if (s2 == 3 || s2 == 4) break; sleepMs(250); } ok(s2 == 3, "C gets analysed in the background"); }
    ok(bc_state(p) == BC_READY, "B stays ready meanwhile");

    // closing the player while a background analysis is running must be quick (the analysis is abandoned)
    ok(bc_bg_start(p, D) == 0, "song D is queued");
    sleepMs(1500);
    auto t2 = std::chrono::steady_clock::now();
    bc_destroy(p);
    printf("  closing the player took %.1f s\n", secs(t2));
    ok(secs(t2) < 10, "closing the player does not wait for a whole analysis");
    printf(fails ? "\nFAILURES: %d\n" : "\nALL PASSED\n", fails);
    return fails ? 1 : 0;
}
