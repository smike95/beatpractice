#include "spleeter_separator.h"
#include "portable_path.h"
#include <onnxruntime_cxx_api.h>
#include <algorithm>
#include <cmath>
#include <complex>
#include <memory>

namespace beatcore {
namespace {

constexpr int kN = 4096, kHop = 1024;   // STFT of Spleeter
constexpr int kBins = kN / 2 + 1;
constexpr int kF = 1536;                // the model looks at the lowest 1536 bins (up to 16.5 kHz)
constexpr int kT = 512;                 // frames in one model call (about 12 s)
constexpr int kS = 5;
constexpr double kPi = 3.14159265358979323846;

// radix-2 FFT of kN points
struct Fft {
    std::vector<int> rev; std::vector<std::complex<float>> tw;
    Fft() : rev(kN), tw(kN / 2) {
        for (int i = 0, j = 0; i < kN; ++i) { rev[i] = j; int bit = kN >> 1; for (; j & bit; bit >>= 1) j ^= bit; j |= bit; }
        for (int i = 0; i < kN / 2; ++i) tw[i] = std::complex<float>((float)std::cos(-2 * kPi * i / kN), (float)std::sin(-2 * kPi * i / kN));
    }
    void run(std::complex<float>* a, bool inverse) const {
        for (int i = 0; i < kN; ++i) if (i < rev[i]) std::swap(a[i], a[rev[i]]);
        for (int len = 2; len <= kN; len <<= 1)
            for (int i = 0; i < kN; i += len)
                for (int k = 0; k < len / 2; ++k) {
                    const std::complex<float> w = inverse ? std::conj(tw[k * (kN / len)]) : tw[k * (kN / len)];
                    const std::complex<float> u = a[i + k], v = a[i + k + len / 2] * w;
                    a[i + k] = u + v; a[i + k + len / 2] = u - v;
                }
    }
};

} // namespace

StemSet separateSpleeter(const std::string& modelPath, const float* L, const float* R, long n, std::string& error,
                         const std::function<bool(float)>& progress) {
    StemSet set;
    if (n <= 0) return set;
    try {
        Ort::Env env(ORT_LOGGING_LEVEL_WARNING, "spleeter");
        Ort::SessionOptions opts;
        opts.SetIntraOpNumThreads(4);
        opts.DisableCpuMemArena();                       // memory is given back between the calls
        Ort::Session session(env, bcpath::make(modelPath).c_str(), opts);

        // the parts of the model (vocals, piano, drums, bass, other) in the order the program shows them
        const int from[kS] = {2, 3, 4, 0, 1};
        set.names = {"drums", "bass", "other", "vocals", "piano"};
        set.frames = n; set.sampleRate = 44100;
        set.pcm.assign(kS, std::vector<int16_t>((size_t)2 * n, 0));

        const Fft fft;
        std::vector<float> window(kN);
        for (int i = 0; i < kN; ++i) window[i] = (float)(0.5 - 0.5 * std::cos(2 * kPi * i / kN));   // periodic Hann

        // as in Spleeter: a frame of silence before the song, frames until the end of it (padded with silence)
        const long padded = n + kN;
        const long nFrames = (padded + kHop - 1) / kHop;
        const long nChunks = (nFrames + kT - 1) / kT;
        const size_t span = (size_t)kT * kHop + kN;                        // samples touched by the frames of one chunk
        std::vector<float> acc((size_t)kS * 2 * span, 0.f);                // overlap-add, per part and channel
        std::vector<std::complex<float>> spec((size_t)kT * 2 * kBins), buf(kN);
        std::vector<float> mag((size_t)kT * kF * 2);

        for (long c = 0; c < nChunks; ++c) {
            std::fill(spec.begin(), spec.end(), std::complex<float>(0.f, 0.f));
            std::fill(mag.begin(), mag.end(), 0.f);
            const long first = c * kT, count = std::min<long>(kT, nFrames - first);
            for (long t = 0; t < count; ++t) {
                const long start = (first + t) * kHop - kN;                // in the song
                for (int ch = 0; ch < 2; ++ch) {
                    const float* x = ch ? R : L;
                    for (int i = 0; i < kN; ++i) { const long s = start + i; buf[i] = (s >= 0 && s < n) ? x[s] * window[i] : 0.f; }
                    fft.run(buf.data(), false);
                    std::complex<float>* out = spec.data() + ((size_t)t * 2 + ch) * kBins;
                    std::copy(buf.begin(), buf.begin() + kBins, out);
                    for (int f = 0; f < kF; ++f) mag[((size_t)t * kF + f) * 2 + ch] = std::abs(out[f]);
                }
            }
            Ort::MemoryInfo mi = Ort::MemoryInfo::CreateCpu(OrtArenaAllocator, OrtMemTypeDefault);
            const std::vector<int64_t> shape{1, kT, kF, 2};
            Ort::Value input = Ort::Value::CreateTensor<float>(mi, mag.data(), mag.size(), shape.data(), shape.size());
            const char* inName[] = {"magnitude"};
            const char* outName[] = {"stems"};
            auto result = session.Run(Ort::RunOptions{nullptr}, inName, &input, 1, outName, 1);
            const auto got = result[0].GetTensorTypeAndShapeInfo().GetShape();
            if (got != std::vector<int64_t>{kS, 1, kT, kF, 2}) { error = "unexpected model output shape"; return StemSet{}; }
            const float* est = result[0].GetTensorData<float>();           // [5, 1, T, F, 2]
            const size_t plane = (size_t)kT * kF * 2;

            // ratio masks (exponent 2); above the model's band each part gets its average share, so the parts add up to the song
            const float eps = 1e-10f;
            std::vector<float> mask((size_t)kS * kBins);
            for (long t = 0; t < count; ++t) for (int ch = 0; ch < 2; ++ch) {
                float average[kS] = {};
                for (int f = 0; f < kF; ++f) {
                    const size_t at = ((size_t)t * kF + f) * 2 + ch;
                    float e[kS], sum = eps;
                    for (int s = 0; s < kS; ++s) { const float v = est[s * plane + at]; e[s] = v * v; sum += e[s]; }
                    for (int s = 0; s < kS; ++s) { const float m = (e[s] + eps / kS) / sum; mask[(size_t)s * kBins + f] = m; average[s] += m; }
                }
                for (int s = 0; s < kS; ++s) std::fill(mask.begin() + (size_t)s * kBins + kF, mask.begin() + (size_t)(s + 1) * kBins, average[s] / kF);

                const std::complex<float>* x = spec.data() + ((size_t)t * 2 + ch) * kBins;
                for (int s = 0; s < kS; ++s) {
                    const float* m = mask.data() + (size_t)from[s] * kBins;
                    for (int f = 0; f < kBins; ++f) buf[f] = x[f] * m[f];
                    for (int f = 1; f < kN / 2; ++f) buf[kN - f] = std::conj(buf[f]);
                    fft.run(buf.data(), true);
                    float* a = acc.data() + ((size_t)s * 2 + ch) * span + (size_t)t * kHop;
                    // Hann twice with a quarter step adds up to 1.5: 2/3 brings it back to 1
                    for (int i = 0; i < kN; ++i) a[i] += buf[i].real() * window[i] * (2.f / 3.f / kN);
                }
            }

            // what no later frame will touch goes out; the rest is carried to the next chunk
            const long base = first * kHop - kN;                           // song position of acc[0]
            const size_t done = c == nChunks - 1 ? span : (size_t)kT * kHop;
            for (int s = 0; s < kS; ++s) for (int ch = 0; ch < 2; ++ch) {
                float* a = acc.data() + ((size_t)s * 2 + ch) * span;
                int16_t* dst = set.pcm[s].data() + (size_t)ch * n;
                for (size_t i = 0; i < done; ++i) {
                    const long p = base + (long)i;
                    if (p >= 0 && p < n) dst[p] = (int16_t)std::lrintf(std::max(-32768.f, std::min(32767.f, a[i] * 32767.f)));
                }
                if (c != nChunks - 1) { std::copy(a + done, a + span, a); std::fill(a + (span - done), a + span, 0.f); }
            }
            if (progress && !progress((float)(c + 1) / (float)nChunks)) return StemSet{};
        }
        return set;
    } catch (const std::exception& e) { error = e.what(); return StemSet{}; }
}

} // namespace beatcore
