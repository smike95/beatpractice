// Turns network probabilities into a steady beat grid and bar structure. No neural network here.
#include "portable_path.h"
#include "beat_analyzer.h"
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <limits>

namespace beatcore {
namespace {

inline double sigmoid(double x) { return 1.0 / (1.0 + std::exp(-x)); }

// same as scipy.ndimage.gaussian_filter1d(sigma=1.0, mode='reflect', truncate=4)
std::vector<double> gaussianSmooth(const std::vector<double>& x, double sigma = 1.0) {
    const int r = (int)(4.0 * sigma + 0.5);
    std::vector<double> k(2 * r + 1);
    double sum = 0;
    for (int i = -r; i <= r; ++i) { k[i + r] = std::exp(-0.5 * i * i / (sigma * sigma)); sum += k[i + r]; }
    for (auto& v : k) v /= sum;
    const int n = (int)x.size();
    std::vector<double> y(n, 0.0);
    for (int i = 0; i < n; ++i) {
        double s = 0;
        for (int j = -r; j <= r; ++j) {
            int idx = i + j;
            if (idx < 0) idx = -idx - 1;
            if (idx >= n) idx = 2 * n - idx - 1;
            idx = std::max(0, std::min(n - 1, idx));
            s += k[j + r] * x[idx];
        }
        y[i] = s;
    }
    return y;
}

// coarse global beat period (seconds) from autocorrelation of the beat probability
double globalPeriod(const std::vector<float>& beatLogit, const AnalyzerConfig& cfg) {
    const int n = (int)beatLogit.size();
    std::vector<double> p(n);
    for (int i = 0; i < n; ++i) p[i] = sigmoid(beatLogit[i]);
    std::vector<double> x = gaussianSmooth(p);
    double mean = 0; for (double v : x) mean += v; mean /= std::max(1, n);
    for (double& v : x) v -= mean;
    const int lagLo = (int)std::ceil(cfg.minPeriodSec * kFrameRate - 1e-9);
    const int lagHi = std::min((int)std::floor(cfg.maxPeriodSec * kFrameRate + 1e-9), n - 1);
    std::vector<double> ac(lagHi + 2, 0.0);
    double best = -std::numeric_limits<double>::infinity();
    for (int lag = lagLo; lag <= lagHi; ++lag) {
        double s = 0;
        for (int i = 0; i + lag < n; ++i) s += x[i] * x[i + lag];
        ac[lag] = s; best = std::max(best, s);
    }
    // multiples of the true beat period (2x, 3x ...) score almost as high as the beat itself,
    // so take the FASTEST clear peak, not simply the highest one
    int bestLag = lagLo;
    for (int lag = lagLo; lag <= lagHi; ++lag) {
        bool peak = (lag == lagLo || ac[lag] >= ac[lag - 1]) && (lag == lagHi || ac[lag] >= ac[lag + 1]);
        if (peak && ac[lag] >= cfg.fasterPeakRatio * best) { bestLag = lag; break; }
    }
    return bestLag / kFrameRate;
}

// Local beat period (seconds) for every frame: the autocorrelation is measured in a sliding window and the
// result follows the previous window, so a tempo change is tracked instead of being forced to the global tempo.
// is r = new period / previous period (almost) one of the simple rhythmic ratios, other than 1?
bool simpleRhythmRatio(double r, double tol) {
    static const double k[] = {2.0, 1.5, 4.0 / 3.0, 0.75, 2.0 / 3.0, 0.5, 3.0, 1.0 / 3.0};
    for (double v : k) if (std::fabs(std::log(r / v)) < tol) return true;
    return false;
}

struct LocalTempo { std::vector<double> period; std::vector<char> weak; };

// Local beat period (seconds) for every frame: the autocorrelation is measured in a sliding window and the
// result follows the previous reliable window, so a tempo change is tracked instead of being forced to the global tempo.
// A window where the network is unsure (the autocorrelation is much weaker than in most of the song, e.g. a drum roll in the
// intro) does not get a tempo of its own: it takes the period of the nearest reliable window, and the chain is held tighter there.
LocalTempo localPeriods(const std::vector<float>& beatLogit, double globalP, const AnalyzerConfig& cfg) {
    const int n = (int)beatLogit.size();
    LocalTempo flat{std::vector<double>(n, globalP), std::vector<char>(n, 0)};
    if (!cfg.localTempo) return flat;
    std::vector<double> p(n);
    for (int i = 0; i < n; ++i) p[i] = sigmoid(beatLogit[i]);
    std::vector<double> x = gaussianSmooth(p);
    double mean = 0; for (double v : x) mean += v; mean /= std::max(1, n);
    for (double& v : x) v -= mean;
    const int W = std::max(100, (int)(cfg.localWindowSec * kFrameRate)), H = std::max(10, (int)(cfg.localHopSec * kFrameRate));
    const int lagLo = (int)std::ceil(cfg.minPeriodSec * kFrameRate - 1e-9);
    const int lagHi = std::min((int)std::floor(cfg.maxPeriodSec * kFrameRate + 1e-9), W / 2);
    if (n < W || lagHi <= lagLo) return flat;

    // pass 1: for every window its strength (the normalized autocorrelation peak: 1 = perfectly periodic) and its clear peaks (periods in frames)
    std::vector<double> centers, strength;
    std::vector<std::vector<double>> cands;
    std::vector<std::vector<double>> acs; std::vector<double> bests;   // the autocorrelation of every window (to see whether the old tempo is still there)
    for (int c0 = W / 2; ; c0 += H) {
        int c = std::min(c0, n - W / 2);
        const int a = c - W / 2, b = c + W / 2;
        std::vector<double> ac(lagHi + 2, 0.0);
        double best = -std::numeric_limits<double>::infinity();
        for (int lag = lagLo; lag <= lagHi; ++lag) {
            double s = 0; for (int i = a; i + lag < b; ++i) s += x[i] * x[i + lag];
            ac[lag] = s; best = std::max(best, s);
        }
        double e0 = 0; for (int i = a; i < b; ++i) e0 += x[i] * x[i];
        std::vector<double> pk;
        for (int lag = lagLo; lag <= lagHi; ++lag) {
            bool peak = (lag == lagLo || ac[lag] >= ac[lag - 1]) && (lag == lagHi || ac[lag] >= ac[lag + 1]);
            if (!peak || ac[lag] < 0.55 * best || best <= 0) continue;
            double l = lag;     // parabolic refinement of the peak position
            if (lag > lagLo && lag < lagHi) { double d = ac[lag-1] - 2 * ac[lag] + ac[lag+1]; if (d < 0) l += 0.5 * (ac[lag-1] - ac[lag+1]) / d; }
            pk.push_back(l);
        }
        centers.push_back(c); strength.push_back(e0 > 0 ? best / e0 : 0.0); cands.push_back(std::move(pk)); acs.push_back(ac); bests.push_back(best);   // normalized: does not depend on how many beats fit in the window
        if (c >= n - W / 2) break;
    }
    const size_t nw = centers.size();

    // which windows are unreliable
    std::vector<char> weakW(nw, 0);
    {
        std::vector<double> sorted(strength); std::sort(sorted.begin(), sorted.end());
        const double med = sorted[nw / 2];
        size_t nStrong = 0;
        for (size_t i = 0; i < nw; ++i) { weakW[i] = strength[i] < cfg.localWeakShare * med; if (!weakW[i]) ++nStrong; }
        if (nStrong == 0) std::fill(weakW.begin(), weakW.end(), 0);
    }

    // pass 2: reliable windows choose the peak nearest (log scale) to the previous RELIABLE window's tempo
    std::vector<double> pers(nw, 0.0);
    double prev = globalP * kFrameRate;
    for (size_t i = 0; i < nw; ++i) {
        if (weakW[i]) continue;
        double pick = -1, bestDist = 1e9;
        for (double l : cands[i]) { double d = std::fabs(std::log(l / prev)); if (d < bestDist) { bestDist = d; pick = l; } }
        if (pick < 0) pick = prev;
        if (cfg.localFoldRatios && simpleRhythmRatio(pick / prev, cfg.localFoldTolerance) && bests[i] > 0) {
            // is the tempo before still in this window (weaker, but there)? Then the new rhythm is a pattern against the same beat, not a new tempo
            double old = 0; const int lo = std::max(lagLo, (int)std::floor(prev * 0.96)), hi = std::min(lagHi, (int)std::ceil(prev * 1.04));
            for (int l = lo; l <= hi; ++l) old = std::max(old, acs[i][l]);
            if (old >= cfg.localFoldKeepShare * bests[i]) pick = prev;
        }
        prev = pick; pers[i] = pick / kFrameRate;
    }
    // unreliable windows take the nearest reliable window's tempo
    for (size_t i = 0; i < nw; ++i) {
        if (!weakW[i]) continue;
        size_t best = i, bestD = nw + 1;
        for (size_t j = 0; j < nw; ++j) if (!weakW[j]) { size_t d = i > j ? i - j : j - i; if (d < bestD) { bestD = d; best = j; } }
        pers[i] = weakW[best] ? globalP : pers[best];
    }
    // frame mask of the unreliable stretches (the nearest window decides)
    std::vector<char> weakMask(n, 0);
    { size_t k = 0;
      for (int t = 0; t < n; ++t) {
          while (k + 1 < nw && std::fabs(centers[k + 1] - t) <= std::fabs(centers[k] - t)) ++k;
          weakMask[t] = weakW[k];
      } }

    // steady songs keep the single global period, exactly as before
    bool steady = true;
    for (double v : pers) if (std::fabs(v / globalP - 1.0) > cfg.localSteadyTolerance) steady = false;
    if (steady) return LocalTempo{flat.period, weakMask};
    // median of 3 against single outliers, then interpolate between window centres (log scale)
    std::vector<double> sm(pers);
    for (size_t i = 1; i + 1 < pers.size(); ++i) { double a = pers[i-1], b = pers[i], d = pers[i+1]; sm[i] = std::max(std::min(a, b), std::min(std::max(a, b), d)); }
    std::vector<double> out(n);
    size_t k = 0;
    for (int t = 0; t < n; ++t) {
        while (k + 1 < centers.size() && centers[k + 1] <= t) ++k;
        if (t <= centers.front()) out[t] = sm.front();
        else if (k + 1 >= centers.size()) out[t] = sm.back();
        else { double f = (t - centers[k]) / (centers[k+1] - centers[k]); out[t] = std::exp((1 - f) * std::log(sm[k]) + f * std::log(sm[k+1])); }
    }
    return LocalTempo{out, weakMask};
}

// chain of beats that keeps an even spacing (dynamic programming); fills gaps with a steady ruler
std::vector<int> beatChain(const std::vector<float>& beatLogit, const LocalTempo& lt, const AnalyzerConfig& cfg) {
    const std::vector<double>& periodSec = lt.period;
    const int n = (int)beatLogit.size();
    std::vector<double> p(n);
    for (int i = 0; i < n; ++i) p[i] = sigmoid(beatLogit[i]);
    std::vector<double> act = gaussianSmooth(p);
    std::vector<double> score(act);
    std::vector<int> prev(n, -1);
    int hiMax = 0;
    for (int t = 0; t < n; ++t) {
        const double P = periodSec[t] * kFrameRate;
        const int lo = std::max(1, (int)(cfg.chainMinRatio * P)), hi = (int)(cfg.chainMaxRatio * P) + 1;
        hiMax = std::max(hiMax, hi);
        double bestV = -std::numeric_limits<double>::infinity(); int bestC = -1;
        for (int k = lo; k <= hi; ++k) {
            int c = t - k; if (c < 0) continue;
            double l = std::log(k / P);
            const double tight = cfg.chainTightness * (lt.weak[t] ? cfg.weakTightnessBoost : 1.0);
            double v = score[c] - tight * l * l / P;
            if (v > bestV) { bestV = v; bestC = c; }
        }
        if (bestC >= 0 && bestV > 0) { score[t] = act[t] + bestV; prev[t] = bestC; }
    }
    if (n < hiMax) return {};
    int t = n - hiMax; double bs = score[t];
    for (int i = n - hiMax; i < n; ++i) if (score[i] > bs) { bs = score[i]; t = i; }
    std::vector<int> path{t};
    while (prev[t] >= 0) { t = prev[t]; path.push_back(t); }
    std::reverse(path.begin(), path.end());
    return path;
}

// The network sometimes follows the half-beats, so the tempo comes out twice too fast. Keep every second beat.
// Which half to keep (even or odd beats) is decided by the downbeat evidence: the bar starts must stay among the kept beats.
std::vector<int> thinBeats(const std::vector<int>& frames, const std::vector<float>& downLogit) {
    const int nF = (int)downLogit.size();
    double score[2] = {0.0, 0.0};
    for (size_t i = 0; i < frames.size(); ++i) {
        int f0 = std::max(0, frames[i] - 2), f1 = std::min(nF, frames[i] + 3);
        float m = -1e30f; for (int f = f0; f < f1; ++f) m = std::max(m, downLogit[f]);
        score[i & 1] += sigmoid(m);
    }
    const size_t phase = score[1] > score[0] ? 1 : 0;
    std::vector<int> out;
    for (size_t i = phase; i < frames.size(); i += 2) out.push_back(frames[i]);
    return out;
}

struct BarState { int a, b, p; };   // a = previous bar length, b = current bar length, p = position in current bar

// most likely bar structure: alternating bar lengths (4,3,4,3) are cheap, isolated changes are expensive
struct BarResult { std::vector<std::pair<int,int>> seq; double score = 0; };   // score = log-likelihood of the best structure
BarResult barStructure(const std::vector<int>& frames, const std::vector<float>& downLogit,
                                             const AnalyzerConfig& cfg, const std::vector<char>& weak) {
    const int nB = (int)frames.size(), nF = (int)downLogit.size();
    std::vector<double> ld(nB), lnd(nB);
    for (int i = 0; i < nB; ++i) {
        int f0 = std::max(0, frames[i] - 2), f1 = std::min(nF, frames[i] + 3);
        float m = -1e30f; for (int f = f0; f < f1; ++f) m = std::max(m, downLogit[f]);
        double pr = sigmoid(m);
        // where the network is unsure the downbeat evidence is not reliable either: pull it towards the usual share of downbeats (1 in 4)
        if (frames[i] < (int)weak.size() && weak[frames[i]]) pr = 0.25 + (pr - 0.25) * cfg.weakDownbeatTrust;
        ld[i] = std::log(pr + 1e-6); lnd[i] = std::log(1.0 - pr + 1e-6);
    }
    const auto& Ns = cfg.barLengths;
    auto lenCost = [&](int N) { return N == 4 ? 0.0 : (N == 3 ? cfg.costLength3 : (N == 2 ? cfg.costLength2 : cfg.costLengthOther)); };
    std::vector<BarState> S;
    for (int a : Ns) for (int b : Ns) for (int p = 1; p <= b; ++p) S.push_back({a, b, p});
    auto idx = [&](int a, int b, int p) {
        for (size_t i = 0; i < S.size(); ++i) if (S[i].a == a && S[i].b == b && S[i].p == p) return (int)i;
        return -1;
    };
    const int ns = (int)S.size();
    const double NEG = -1e9;
    std::vector<std::vector<double>> V(nB, std::vector<double>(ns, NEG));
    std::vector<std::vector<int>> bp(nB, std::vector<int>(ns, 0));
    for (int i = 0; i < ns; ++i)
        if (S[i].a == S[i].b) V[0][i] = (S[i].p == 1 ? ld[0] : lnd[0]) - lenCost(S[i].b);
    for (int t = 1; t < nB; ++t) {
        for (int i = 0; i < ns; ++i) {
            const auto& s = S[i];
            double em = (s.p == 1) ? ld[t] : lnd[t];
            if (s.p > 1) { int j = idx(s.a, s.b, s.p - 1); V[t][i] = V[t-1][j] + em; bp[t][i] = j; }
            else {
                double best = NEG; int bj = 0;
                for (int a2 : Ns) {
                    int j = idx(a2, s.a, s.a);                 // previous bar (length s.a) just finished
                    double c = (s.b == s.a) ? 0.0 : (s.b == a2 ? cfg.alternationPenalty
                                                              : cfg.meterChangePenalty + lenCost(s.b));
                    double v = V[t-1][j] - c;
                    if (v > best) { best = v; bj = j; }
                }
                V[t][i] = best + em; bp[t][i] = bj;
            }
        }
    }
    int cur = 0; for (int i = 1; i < ns; ++i) if (V[nB-1][i] > V[nB-1][cur]) cur = i;
    const int endState = cur;
    std::vector<int> seq{cur};
    for (int t = nB - 1; t > 0; --t) { cur = bp[t][cur]; seq.push_back(cur); }
    std::reverse(seq.begin(), seq.end());
    BarResult out; out.score = V[nB-1][endState];
    for (int i : seq) out.seq.push_back({S[i].b, S[i].p});
    return out;
}

double tempoPrior(double bpm, const AnalyzerConfig& cfg) {
    const double z = std::log(std::max(1.0, bpm) / cfg.tempoPriorCenterBpm) / cfg.tempoPriorSigma;
    return -0.5 * z * z;
}

// A bar is "heard" when most of its beats are real beats to the network. The quiet bars before the first heard bar and
// after the last one take the length of that bar, in phase with it.
void keepMeterInQuietEnds(BeatMap& m, const std::vector<int>& frames, const std::vector<float>& beatLogit, const AnalyzerConfig& cfg) {
    const int n = (int)frames.size();
    std::vector<int> starts;
    for (int i = 0; i < n; ++i) if (m.posInBar[i] == 1) starts.push_back(i);
    const int nb = (int)starts.size();
    std::vector<char> heard(nb, 0);
    for (int k = 0; k < nb; ++k) {
        const int end = k + 1 < nb ? starts[k + 1] : n;
        int sure = 0;
        for (int i = starts[k]; i < end; ++i)
            if (sigmoid(beatLogit[std::min(frames[i], (int)beatLogit.size() - 1)]) >= cfg.strongBeatThreshold) ++sure;
        heard[k] = 4 * sure >= 3 * (end - starts[k]);
    }
    int first = 0, last = nb - 1;
    while (first < nb && !heard[first]) ++first;
    while (last >= 0 && !heard[last]) --last;
    if (first >= nb || last < first) return;                  // nothing is heard: leave the reading as it is

    if (first > 0) {                                          // count back from the first heard bar
        const int s = starts[first], len = m.barLength[s];
        for (int i = 0; i < s; ++i) { m.barLength[i] = len; m.posInBar[i] = len - (s - i - 1) % len; }
    }
    if (last < nb - 1) {                                      // and on from the last one
        const int s = starts[last], len = m.barLength[s];
        for (int i = starts[last + 1]; i < n; ++i) { m.barLength[i] = len; m.posInBar[i] = (i - s) % len + 1; }
    }
}

// The network places beats on a 20 ms raster and on average a little late. Each beat is pulled onto the attack that is
// really in the sound near it. Every beat moves from ITS OWN place by at most 45 ms, so the tempo cannot drift.
void snapToOnsets(std::vector<double>& beats, const Activations& a) {
    const int n = (int)beats.size(), no = (int)std::min(a.onsetSec.size(), a.onsetStrength.size());
    if (n < 8 || no == 0) return;
    const double W = 0.045, kNone = 1e9;
    auto best = [&](double t, float minStrength, float* strength) {
        double d = kNone, score = 0;
        int i = (int)(std::lower_bound(a.onsetSec.begin(), a.onsetSec.end(), (float)(t - W)) - a.onsetSec.begin());
        for (; i < no && a.onsetSec[i] <= t + W; ++i) {
            const double s = a.onsetStrength[i] * (1.0 - std::fabs(a.onsetSec[i] - t) / (2 * W));
            if (a.onsetStrength[i] >= minStrength && s > score) { score = s; d = a.onsetSec[i] - t; if (strength) *strength = a.onsetStrength[i]; }
        }
        return d;
    };
    std::vector<float> found;                                  // how strong the attacks on the beats of this song are
    for (double t : beats) { float s = 0; if (best(t, 0.f, &s) < kNone) found.push_back(s); }
    if (found.empty()) return;
    std::nth_element(found.begin(), found.begin() + found.size() / 2, found.end());
    const float minStrength = 0.25f * found[found.size() / 2];
    std::vector<double> off(n);
    for (int i = 0; i < n; ++i) off[i] = best(beats[i], minStrength, nullptr);
    for (int i = 0; i < n; ++i) {
        std::vector<double> near;                              // what the neighbours say
        for (int j = std::max(0, i - 4); j <= std::min(n - 1, i + 4); ++j) if (off[j] < kNone) near.push_back(off[j]);
        double med = 0;
        if (near.size() >= 3) { std::nth_element(near.begin(), near.begin() + near.size() / 2, near.end()); med = near[near.size() / 2]; }
        // an attack far from where the neighbours' are is a flam or a syncopation, not this beat
        const bool own = off[i] < kNone && (near.size() < 3 || std::fabs(off[i] - med) <= 0.02);
        beats[i] = std::max(0.0, beats[i] + (own ? off[i] : med));
    }
}

} // namespace

// An attack = a steep rise of the loudness (of the sound and of its high part, where drums are sharp). 1 ms steps.
void findOnsets(Activations& act, const float* mono, size_t n, int sampleRate) {
    act.onsetSec.clear(); act.onsetStrength.clear();
    const size_t hop = (size_t)std::max(1, sampleRate / 1000);
    const int m = (int)(n / hop);
    if (m < 100) return;
    const double hopSec = (double)hop / sampleRate;
    std::vector<double> e(m, 0.0), h(m, 0.0);
    float prev = 0.f;
    for (int k = 0; k < m; ++k)
        for (size_t i = (size_t)k * hop; i < (size_t)(k + 1) * hop; ++i) {
            const float x = mono[i], d = x - prev; prev = x;
            e[k] += (double)x * x / hop; h[k] += (double)d * d / hop;
        }
    auto amp = [&](int from) {                                 // 3 ms from `from`
        double a = 0, b = 0;
        for (int k = from; k < from + 3; ++k) if (k >= 0 && k < m) { a += e[k] / 3; b += h[k] / 3; }
        return std::sqrt(a) + std::sqrt(b);
    };
    std::vector<float> rise(m, 0.f);
    for (int k = 0; k < m; ++k) rise[k] = (float)std::max(0.0, amp(k) - amp(k - 3));
    for (int k = 0; k < m; ++k) {
        if (rise[k] < 0.01f) continue;
        bool peak = true;
        for (int j = std::max(0, k - 25); j <= std::min(m - 1, k + 25) && peak; ++j)
            if (rise[j] > rise[k] || (rise[j] == rise[k] && j < k)) peak = false;
        if (!peak) continue;
        act.onsetSec.push_back((float)((k + 1) * hopSec));     // the rise is seen one step before the attack is at k + 1
        act.onsetStrength.push_back(rise[k]);
    }
}

BeatMap decodeBeatMap(const Activations& a, const AnalyzerConfig& cfg) {
    BeatMap m; m.durationSec = a.durationSec;
    if (a.beat.size() < 200 || a.beat.size() != a.downbeat.size()) return m;
    m.periodSec = globalPeriod(a.beat, cfg);
    const LocalTempo lt = localPeriods(a.beat, m.periodSec, cfg);
    std::vector<int> fr = beatChain(a.beat, lt, cfg);
    if (fr.size() < 8) return m;
    BarResult st;
    if (cfg.tempoDivide == 2) {
        fr = thinBeats(fr, a.downbeat); m.periodSec *= 2.0; if (fr.size() < 8) return m;
        st = barStructure(fr, a.downbeat, cfg, lt.weak);
    } else {
        st = barStructure(fr, a.downbeat, cfg, lt.weak);
        // automatic octave check: is this grid twice as fast as the music? Compare it with the same grid keeping every second beat.
        const double span = (fr.back() - fr.front()) / kFrameRate;
        const double bpm0 = span > 0 ? 60.0 * (fr.size() - 1) / span : 0.0;
        if (cfg.tempoDivide == 0 && fr.size() >= 16 && bpm0 >= cfg.autoHalveMinBpm) {
            std::vector<int> fh = thinBeats(fr, a.downbeat);
            if (fh.size() >= 8) {
                BarResult sh = barStructure(fh, a.downbeat, cfg, lt.weak);
                if (sh.score + cfg.tempoPriorWeight * tempoPrior(bpm0 / 2, cfg) > st.score + cfg.tempoPriorWeight * tempoPrior(bpm0, cfg)) {
                    fr = std::move(fh); st = std::move(sh); m.periodSec *= 2.0;
                }
            }
        }
    }
    for (size_t i = 0; i < fr.size(); ++i) {
        m.beats.push_back(fr[i] / kFrameRate);
        m.barLength.push_back(st.seq[i].first); m.posInBar.push_back(st.seq[i].second);
    }
    // Quiet ends (a fade without drums, silence) tell nothing about the bars: what the network "hears" there is noise, and
    // it can glue beats into bars of 7. There the bars of the nearest heard music are simply counted on.
    keepMeterInQuietEnds(m, fr, a.beat, cfg);

    snapToOnsets(m.beats, a);
    // metronome range: from the first bar that opens a run of equal strong bars, to the last strong bar
    std::vector<int> starts;
    for (size_t i = 0; i < fr.size(); ++i) if (m.posInBar[i] == 1) starts.push_back((int)i);
    starts.push_back((int)fr.size());
    const int nb = (int)starts.size() - 1;
    std::vector<char> strong(nb, 0);
    std::vector<double> meanP(nb, 0.0);
    for (int k = 0; k < nb; ++k) {
        double sum = 0; int cnt = 0;
        for (int i = starts[k]; i < starts[k+1]; ++i) {
            int f = std::min(fr[i], (int)a.beat.size() - 1);
            sum += sigmoid(a.beat[f]); ++cnt;
        }
        meanP[k] = cnt > 0 ? sum / cnt : 0.0;
        strong[k] = cnt > 0 && meanP[k] >= cfg.strongBeatThreshold;
    }
    int first = -1, last = -1;
    for (int k = 0; k + cfg.stableBars <= nb && first < 0; ++k) {
        bool ok = true;
        for (int j = 0; j < cfg.stableBars; ++j)
            if (!strong[k+j] || m.barLength[starts[k+j]] != m.barLength[starts[k]]) ok = false;
        if (ok) first = k;
    }
    // the bars just before the first stable run (a drum fill, an entrance) belong to the range too when the grid simply goes on there
    if (first >= 0) {
        for (int j = 0; j < cfg.leadInBars && first > 0; ++j) {
            const int k = first - 1;
            if (m.barLength[starts[k]] != m.barLength[starts[first]] || meanP[k] < cfg.leadInMinConfidence) break;
            first = k;
        }
    }
    for (int k = nb - 1; k >= 0; --k) if (strong[k]) { last = k; break; }
    if (first >= 0 && last >= first) { m.playFirstBeat = starts[first]; m.playLastBeat = starts[last+1] - 1; }

    // precise average tempo: beats are 20 ms apart in time resolution, so use the whole playing range, not one spacing
    int i0 = m.playFirstBeat >= 0 ? m.playFirstBeat : 0;
    int i1 = m.playLastBeat  >= 0 ? m.playLastBeat  : (int)m.beats.size() - 1;
    if (i1 > i0) m.bpm = 60.0 * (i1 - i0) / (m.beats[i1] - m.beats[i0]);
    return m;
}

bool Activations::save(const std::string& path) const {
    FILE* f = bcpath::open(path, "wb"); if (!f) return false;
    int n = (int)beat.size();
    std::fwrite(&durationSec, sizeof durationSec, 1, f); std::fwrite(&n, sizeof n, 1, f);
    std::fwrite(beat.data(), sizeof(float), n, f); std::fwrite(downbeat.data(), sizeof(float), n, f);
    // added later, after the old content so that older versions still read the file: the attacks
    const int no = (int)std::min(onsetSec.size(), onsetStrength.size());
    std::fwrite(&no, sizeof no, 1, f);
    std::fwrite(onsetSec.data(), sizeof(float), no, f); std::fwrite(onsetStrength.data(), sizeof(float), no, f);
    std::fclose(f); return true;
}
bool Activations::load(const std::string& path) {
    FILE* f = bcpath::open(path, "rb"); if (!f) return false;
    int n = 0;
    bool ok = std::fread(&durationSec, sizeof durationSec, 1, f) == 1 && std::fread(&n, sizeof n, 1, f) == 1 && n > 0 && n < 10000000;
    if (ok) { beat.resize(n); downbeat.resize(n);
        ok = std::fread(beat.data(), sizeof(float), n, f) == (size_t)n && std::fread(downbeat.data(), sizeof(float), n, f) == (size_t)n; }
    onsetSec.clear(); onsetStrength.clear();
    int no = 0;
    if (ok && std::fread(&no, sizeof no, 1, f) == 1 && no > 0 && no < 10000000) {
        onsetSec.resize(no); onsetStrength.resize(no);
        if (std::fread(onsetSec.data(), sizeof(float), no, f) != (size_t)no || std::fread(onsetStrength.data(), sizeof(float), no, f) != (size_t)no) { onsetSec.clear(); onsetStrength.clear(); }
    }
    std::fclose(f); return ok;
}

} // namespace beatcore
