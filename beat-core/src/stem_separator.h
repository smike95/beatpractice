// Splits a song into parts (drums, bass, vocals, guitar, piano, other) with a Demucs-type ONNX model.
// Supported model layout: ONE input "waveform" [1, 2, N] (stereo, 44.1 kHz) and ONE output [1, S, 2, N]
// (S sources: 4 = drums,bass,other,vocals ; 6 = drums,bass,other,vocals,guitar,piano). float32 or float16.
// The STFT must be inside the model ("single-file" export). Anything else is reported by error().
#pragma once
#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <vector>

namespace beatcore {

// The result: a few tracks that together make up the song.
struct StemSet {
    std::vector<std::string> names;          // e.g. {"drums", "guitar", "rest"}
    long frames = 0;
    int sampleRate = 44100;
    std::vector<std::vector<int16_t>> pcm;   // per track, planar: left channel (frames) then right channel (frames)
    bool save(const std::string& path) const;
    bool load(const std::string& path);
    // Cache files are written to "<path>.tmp" and then moved to <path>. Both use UTF-8 paths that may hold non-ASCII
    // characters (a song name) on Windows. commit() replaces an existing file; returns false when the move failed.
    static bool commit(const std::string& tmpPath, const std::string& path);
    // Recovers a cache that was fully written to "<path>.tmp" but never moved (older versions could not move it on Windows).
    static void adoptTmp(const std::string& path);
};

std::vector<std::string> defaultSourceNames(int count);

class StemSeparator {
public:
    // lowMemory: load the model without graph optimisation (about 1 GB instead of several GB; a bit slower). Needed on small computers and phones.
    explicit StemSeparator(const std::string& modelPath, bool lowMemory = false);
    ~StemSeparator();

    bool ok() const;
    const std::string& error() const;                       // why the model cannot be used (empty if ok)
    const std::vector<std::string>& sourceNames() const;    // every source the model makes, in model order
    int segmentFrames() const;                              // length of one model call, in frames

    // keepMask: bit i set = source i becomes its own track; all other sources are summed into one "rest" track.
    // progress(0..1) may return false to cancel (an empty StemSet is returned then).
    StemSet separate(const float* left, const float* right, long frames, uint32_t keepMask,
                     const std::function<bool(float)>& progress = {}) const;

private:
    struct Impl;
    std::unique_ptr<Impl> impl_;
};


// True when "all selected parts mixed into one file" is just the song itself: every part of the song is selected exactly once and
// none is turned up or down. The parts are only an approximation of the song (the separation leaves errors), so in that case the
// original mix must be exported, not the parts added up again.
inline bool stemsAreWholeMix(const std::vector<int>& idx, const std::vector<float>& gains, size_t partCount) {
    if (partCount == 0 || idx.size() != partCount || gains.size() != idx.size()) return false;
    std::vector<char> seen(partCount, 0);
    for (size_t n = 0; n < idx.size(); ++n) {
        if (idx[n] < 0 || (size_t)idx[n] >= partCount || seen[(size_t)idx[n]]) return false;
        seen[(size_t)idx[n]] = 1;
        if (gains[n] < 0.9999f || gains[n] > 1.0001f) return false;
    }
    return true;
}

} // namespace beatcore
