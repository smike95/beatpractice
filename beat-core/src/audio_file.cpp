// Decodes audio files with miniaudio (implementation lives in miniaudio_impl.cpp).
#include "portable_path.h"
#include "../third_party/miniaudio.h"
#include "audio_file.h"
#include "os_decoder.h"
#include <algorithm>
#include <cctype>
#include <future>

namespace beatcore {
namespace {
// interleaved float -> the requested channels and rate (the same converter that miniaudio uses for its own decoding)
std::vector<float> convertPcm(const std::vector<float>& in, int inCh, int inRate, int outCh, int outRate) {
    if (in.empty() || inCh <= 0) return {};
    if (inCh == outCh && inRate == outRate) return in;
    ma_data_converter_config cfg = ma_data_converter_config_init(ma_format_f32, ma_format_f32, (ma_uint32)inCh, (ma_uint32)outCh, (ma_uint32)inRate, (ma_uint32)outRate);
    ma_data_converter conv;
    if (ma_data_converter_init(&cfg, nullptr, &conv) != MA_SUCCESS) return {};
    const ma_uint64 inFrames = (ma_uint64)(in.size() / (size_t)inCh);
    ma_uint64 outFrames = 0;
    if (ma_data_converter_get_expected_output_frame_count(&conv, inFrames, &outFrames) != MA_SUCCESS) { ma_data_converter_uninit(&conv, nullptr); return {}; }
    std::vector<float> out((size_t)(outFrames + 16) * (size_t)outCh);
    ma_uint64 inUsed = inFrames, outGot = outFrames + 16;
    const ma_result r = ma_data_converter_process_pcm_frames(&conv, in.data(), &inUsed, out.data(), &outGot);
    ma_data_converter_uninit(&conv, nullptr);
    if (r != MA_SUCCESS) return {};
    out.resize((size_t)outGot * (size_t)outCh);
    return out;
}
}  // namespace

bool isVideoFilePath(const std::string& path) {
    const size_t dot = path.find_last_of('.');
    if (dot == std::string::npos) return false;
    std::string ext = path.substr(dot + 1);
    std::transform(ext.begin(), ext.end(), ext.begin(), [](unsigned char c) { return (char)std::tolower(c); });
    return ext == "mp4" || ext == "m4v" || ext == "mov";
}

double probeAudioDuration(const std::string& path) {
    ma_decoder dec;
#ifdef _WIN32
    const bool opened = ma_decoder_init_file_w(bcpath::make(path).c_str(), nullptr, &dec) == MA_SUCCESS;
#else
    const bool opened = ma_decoder_init_file(path.c_str(), nullptr, &dec) == MA_SUCCESS;
#endif
    if (!opened) return 0.0;
    ma_uint64 frames = 0;
    const bool ok = ma_decoder_get_length_in_pcm_frames(&dec, &frames) == MA_SUCCESS && dec.outputSampleRate > 0;
    const double seconds = ok ? (double)frames / (double)dec.outputSampleRate : 0.0;
    ma_decoder_uninit(&dec);
    return seconds;
}

std::vector<float> decodeAudioFile(const std::string& path, int channels, int sampleRate) {
    ma_decoder_config dc = ma_decoder_config_init(ma_format_f32, (ma_uint32)channels, (ma_uint32)sampleRate);
    ma_decoder dec;
#ifdef _WIN32
    const bool opened = ma_decoder_init_file_w(bcpath::make(path).c_str(), &dc, &dec) == MA_SUCCESS;
#else
    const bool opened = ma_decoder_init_file(path.c_str(), &dc, &dec) == MA_SUCCESS;
#endif
    if (!opened) {
        // not an audio format of miniaudio (a video file, for example): the codecs of the system, if there are any
        std::vector<float> native; int ch = 0, rate = 0;
        if (decodeWithSystem(path, native, ch, rate)) return convertPcm(native, ch, rate, channels, sampleRate);
        return {};
    }
    std::vector<float> out, buf(65536 * channels);
    for (;;) {
        ma_uint64 got = 0;
        ma_decoder_read_pcm_frames(&dec, buf.data(), 65536, &got);
        if (got == 0) break;
        out.insert(out.end(), buf.begin(), buf.begin() + (size_t)got * channels);
    }
    ma_decoder_uninit(&dec);
    return out;
}

void decodeStereoAndMono(const std::string& path, int stereoRate, int monoRate, std::vector<float>& stereo, std::vector<float>& mono) {
    std::future<std::vector<float>> m = std::async(std::launch::async, [&path, monoRate]() { return decodeAudioFile(path, 1, monoRate); });
    stereo = decodeAudioFile(path, 2, stereoRate);
    mono = m.get();
}
}
