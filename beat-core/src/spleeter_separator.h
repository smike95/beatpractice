// The second separation engine: Spleeter (5 parts: drums, bass, other, vocals, piano), from Deezer's official weights
// (scripts/convert_spleeter.py). The STFT is done here; the model works on magnitudes.
#pragma once
#include "stem_separator.h"
#include <functional>
#include <string>

namespace beatcore {

// left / right: 44.1 kHz. progress(0..1) may return false to cancel. An empty StemSet = cancelled or failed (then `error` tells why).
StemSet separateSpleeter(const std::string& modelPath, const float* left, const float* right, long frames, std::string& error,
                         const std::function<bool(float)>& progress = {});

} // namespace beatcore
