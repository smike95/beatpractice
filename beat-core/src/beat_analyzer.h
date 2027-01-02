// beat-core: finds beats and bars (first beat of each bar) in a song.
// Step 1: neural network (Beat This!, ONNX) gives "probability of a beat/downbeat" per 20 ms frame.
// Step 2: decodeBeatMap() turns those probabilities into a clean, steady beat grid + bar structure.
// All tunable numbers live in AnalyzerConfig, so most tuning never touches the algorithm.
#pragma once
#include <string>
#include <vector>
#include <functional>
#include <memory>

namespace beatcore {

constexpr double kFrameRate = 50.0;      // network output frames per second
constexpr int    kSampleRate = 22050;    // audio rate the network expects (mono)

struct AnalyzerConfig {
    // ---- neural network chunking (do not change unless the model changes) ----
    int chunkFrames = 1500;
    int chunkBorder = 6;

    // ---- global tempo search ----
    double minPeriodSec = 0.25;          // fastest beat spacing considered (0.25 s = 240 BPM)
    double maxPeriodSec = 1.2;           // slowest (1.2 s = 50 BPM)
    double fasterPeakRatio = 0.8;        // prefer the fastest autocorrelation peak that scores >= this share of the best one

    // ---- steady beat chain (dynamic programming) ----
    double chainTightness = 60.0;        // higher = beats must be more evenly spaced
    double chainMinRatio  = 0.8;         // a beat may follow the previous one after 0.8 .. 1.25 periods
    double chainMaxRatio  = 1.25;
    // the tempo is followed locally, so a song may speed up or slow down by much more than 25 % overall
    bool   localTempo = true;
    double localWindowSec = 12.0;        // length of the window in which the local beat period is measured
    double localHopSec = 2.0;            // distance between measurements
    // A stretch whose strongest rhythm sits at a simple ratio to the tempo before it (2, 3/2, 4/3, 3/4, 2/3, 1/2, 3, 1/3) is a drum pattern, a
    // syncopation or a fill played against the same beat, not a change of tempo: it keeps the tempo before it. A real change of tempo
    // (a slow-down, a lift by a tone or two) is almost never at such a ratio.
    bool   localFoldRatios = true;
    double localFoldTolerance = 0.05;
    double localFoldKeepShare = 0.25;    // ...and only while the tempo before is still visible in the window (its autocorrelation is at least this share of the best peak); a real step leaves no trace of the old tempo    // how close (natural-log units, ~5 %) to a simple ratio counts as that ratio
    double localSteadyTolerance = 0.06;  // if every window is within this share of the global period, the tempo is treated as steady
    // A window where the network is unsure (its autocorrelation is much weaker than in most of the song, e.g. a drum roll in the
    // intro) is not trusted with a tempo of its own: it takes the period of the nearest trustworthy window, and the beat chain
    // is held to an even spacing there.
    double localWeakShare = 0.9;         // a window whose periodicity is below this share of the median window = unreliable
    double weakTightnessBoost = 8.0;     // chainTightness is multiplied by this in unreliable stretches
    double weakDownbeatTrust = 0.3;      // in unreliable stretches the downbeat evidence is pulled towards "no information" by this share

    // ---- tempo correction ----
    // 0 = automatic (default): a fast grid (>= autoHalveMinBpm) is also tried with every second beat kept, and the reading that
    //     explains the downbeats better (and has the more usual tempo) wins. 2 = always keep every second beat (manual "divide by two").
    int tempoDivide = 0;
    double autoHalveMinBpm = 140.0;      // below this tempo halving is never considered
    double tempoPriorCenterBpm = 115.0;  // the most usual tempo; a log-normal prior around it separates 105 from 210 when the downbeats cannot
    double tempoPriorSigma = 0.45;       // spread of that prior (natural-log units)
    double tempoPriorWeight = 8.0;       // how many log-likelihood units a full prior unit is worth (per song)

    // ---- bar structure ----
    std::vector<int> barLengths = {3, 4, 5, 6, 7};   // allowed bar lengths in beats
    double meterChangePenalty = 5.0;     // cost of switching to a NEW bar length
    double alternationPenalty = 0.7;     // cost of returning to the bar length used two bars ago (4,3,4,3...)
    double costLength2 = 1.5;            // extra cost for bars of 2 beats (rare; avoids splitting 4/4 into 2+2)
    double costLength3 = 0.5;            // small extra cost for bars of 3 beats
    double costLengthOther = 2.0;        // extra cost for any other non-4 length (5, 6, 7 ...)

    // ---- where the metronome should play ----
    double strongBeatThreshold = 0.3;    // a beat is "real music" if network confidence >= this
    int    stableBars = 3;               // metronome starts at the first bar that begins this many equal bars in a row
    int    leadInBars = 2;               // ...but up to this many bars before it join the range (drums often enter with a fill)
    double leadInMinConfidence = 0.15;   // ...as long as they have the same length and the network still sees beats in them (mean)

    // Meter recognition presets: 0 = automatic (the defaults above), 1 = sensitive (follows the network more closely, accepts
    // changes of meter and 5/7-beat bars more readily), 2 = strict (only 3 and 4 beats, changes of meter need strong evidence).
    // `mode` = preset + 10 * halve: 0..2 are the presets above, 10..12 are the same presets with the tempo divided by two (tempoDivide = 2).
    static AnalyzerConfig forMeterMode(int mode) {
        AnalyzerConfig c;
        if (mode >= 10) c.tempoDivide = 2;
        mode = ((mode % 10) + 10) % 10;
        if (mode == 1) { c.meterChangePenalty = 2.5; c.alternationPenalty = 0.5; c.costLengthOther = 1.0; }
        else if (mode == 2) { c.barLengths = {3, 4}; c.meterChangePenalty = 8.0; c.costLengthOther = 1.0; }
        return c;
    }
};

struct Activations {                     // raw network output, 1 value per 20 ms frame (logits)
    std::vector<float> beat, downbeat;
    double durationSec = 0;
    std::vector<float> onsetSec, onsetStrength;   // attacks in the sound itself (findOnsets); empty in caches of older versions
    bool save(const std::string& path) const;
    bool load(const std::string& path);
};

struct BeatMap {
    double durationSec = 0;
    double periodSec = 0;                // global beat period found by autocorrelation (coarse)
    double bpm = 0;                      // from the median spacing of the final beats (precise)
    std::vector<double> beats;           // beat times in seconds
    std::vector<int> barLength;          // length (in beats) of the bar that beat i belongs to
    std::vector<int> posInBar;           // 1 = first beat of the bar
    int playFirstBeat = -1;              // metronome range (inclusive indices); -1 = none
    int playLastBeat = -1;
};

// Fills act.onsetSec / onsetStrength from the sound (mono, any rate).
void findOnsets(Activations& act, const float* mono, size_t n, int sampleRate);

// Pure function: no neural network, no I/O. Fast, so settings can be tuned on saved activations.
BeatMap decodeBeatMap(const Activations& act, const AnalyzerConfig& cfg);

class BeatAnalyzer {
public:
    // melModelPath: mel_spectrogram.onnx ; beatModelPath: beat_this.onnx (large) or beat_this_small.onnx
    BeatAnalyzer(const std::string& melModelPath, const std::string& beatModelPath, const AnalyzerConfig& cfg = {});
    ~BeatAnalyzer();
    // mono audio at kSampleRate
    // progress: called with 0..1 while the network runs (may be empty)
    // `progress` is called after every chunk (and may throw to stop). `cancelled`, when given, is polled every 20 ms from a helper thread while the
    // network runs: when it returns true the running network call is terminated at once (ONNX Runtime terminate flag), and `progress(0)` is
    // called so that the caller's own stop exception is thrown from there. Without `cancelled` a stop waits for the end of the current chunk (seconds).
    Activations computeActivations(const float* mono, size_t numSamples, const std::function<void(float)>& progress = {},
                                   const std::function<bool()>& cancelled = {}) const;
    BeatMap analyze(const float* mono, size_t numSamples) const;
    const AnalyzerConfig& config() const;
private:
    struct Impl;
    std::unique_ptr<Impl> impl_;
};

} // namespace beatcore
