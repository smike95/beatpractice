#include "audio_writer.h"
#include "portable_path.h"
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <vector>
#ifdef BEATCORE_PACK_WRITER
#include <FLAC/stream_encoder.h>
#endif
#ifdef BEATCORE_VORBIS
#include <ogg/ogg.h>
#include <vorbis/vorbisenc.h>
#endif

namespace beatcore {
namespace {

inline int16_t toS16(float v) { v = v > 1.f ? 1.f : (v < -1.f ? -1.f : v); return (int16_t)std::lrintf(v * 32767.f); }

// ---------------------------------------------------------------- WAV (16-bit stereo; the sizes are patched at the end)
class WavWriter : public AudioWriter {
public:
    WavWriter(FILE* f, int rate) : f_(f) {
        std::fwrite("RIFF", 1, 4, f_); u32(0); std::fwrite("WAVEfmt ", 1, 8, f_);
        u32(16); u16(1); u16(2); u32((uint32_t)rate); u32((uint32_t)rate * 4); u16(4); u16(16);
        std::fwrite("data", 1, 4, f_); u32(0);
    }
    ~WavWriter() override { if (f_) std::fclose(f_); }
    bool write(const float* in, size_t frames) override {
        buf_.resize(2 * frames);
        for (size_t i = 0; i < 2 * frames; ++i) buf_[i] = toS16(in[i]);
        if (std::fwrite(buf_.data(), 2, 2 * frames, f_) != 2 * frames) return false;
        bytes_ += (uint64_t)frames * 4; return true;
    }
    bool finish() override {
        const uint32_t data = (uint32_t)std::min<uint64_t>(bytes_, 0xFFFFFFFFu - 36);
        std::fseek(f_, 4, SEEK_SET); u32(36 + data);
        std::fseek(f_, 40, SEEK_SET); u32(data);
        const bool ok = std::fclose(f_) == 0; f_ = nullptr; return ok;
    }
    void abort() override { if (f_) { std::fclose(f_); f_ = nullptr; } }
private:
    void u32(uint32_t v) { std::fwrite(&v, 4, 1, f_); }
    void u16(uint16_t v) { std::fwrite(&v, 2, 1, f_); }
    FILE* f_; uint64_t bytes_ = 0; std::vector<int16_t> buf_;
};

#ifdef BEATCORE_PACK_WRITER
// ---------------------------------------------------------------- FLAC (lossless)
class FlacWriter : public AudioWriter {
public:
    bool open(FILE* f, int rate, std::string& err) {
        enc_ = FLAC__stream_encoder_new();
        if (!enc_) { std::fclose(f); err = "Cannot start the FLAC encoder."; return false; }
        FLAC__stream_encoder_set_channels(enc_, 2); FLAC__stream_encoder_set_bits_per_sample(enc_, 16);
        FLAC__stream_encoder_set_sample_rate(enc_, (uint32_t)rate); FLAC__stream_encoder_set_compression_level(enc_, 5);
        FLAC__stream_encoder_set_verify(enc_, false);
        // the encoder takes over the file and closes it in finish()
        if (FLAC__stream_encoder_init_FILE(enc_, f, nullptr, nullptr) != FLAC__STREAM_ENCODER_INIT_STATUS_OK) {
            err = "Cannot start the FLAC encoder."; std::fclose(f); FLAC__stream_encoder_delete(enc_); enc_ = nullptr; return false;
        }
        return true;
    }
    ~FlacWriter() override { if (enc_) { FLAC__stream_encoder_finish(enc_); FLAC__stream_encoder_delete(enc_); } }
    bool write(const float* in, size_t frames) override {
        blk_.resize(2 * frames);
        for (size_t i = 0; i < 2 * frames; ++i) blk_[i] = toS16(in[i]);
        return FLAC__stream_encoder_process_interleaved(enc_, blk_.data(), (uint32_t)frames) != 0;
    }
    bool finish() override { const bool ok = FLAC__stream_encoder_finish(enc_) != 0; FLAC__stream_encoder_delete(enc_); enc_ = nullptr; return ok; }
    void abort() override { FLAC__stream_encoder_finish(enc_); FLAC__stream_encoder_delete(enc_); enc_ = nullptr; }
private:
    FLAC__StreamEncoder* enc_ = nullptr; std::vector<FLAC__int32> blk_;
};
#endif

#ifdef BEATCORE_VORBIS
// ---------------------------------------------------------------- Ogg Vorbis (lossy, free)
class VorbisWriter : public AudioWriter {
public:
    bool open(FILE* f, int rate, int quality, std::string& err) {
        f_ = f;
        vorbis_info_init(&vi_);
        const float q = std::max(0, std::min(10, quality)) / 10.f;
        if (vorbis_encode_init_vbr(&vi_, 2, rate, q) != 0) { err = "Cannot start the Ogg Vorbis encoder."; vorbis_info_clear(&vi_); std::fclose(f_); f_ = nullptr; return false; }
        vorbis_comment_init(&vc_); vorbis_comment_add_tag(&vc_, "ENCODER", "BeatPractice");
        vorbis_analysis_init(&vd_, &vi_); vorbis_block_init(&vd_, &vb_);
        ogg_stream_init(&os_, 0x42505243);
        ogg_packet h0, h1, h2; vorbis_analysis_headerout(&vd_, &vc_, &h0, &h1, &h2);
        ogg_stream_packetin(&os_, &h0); ogg_stream_packetin(&os_, &h1); ogg_stream_packetin(&os_, &h2);
        init_ = true;
        return flushPages(true);
    }
    ~VorbisWriter() override { release(); }
    bool write(const float* in, size_t frames) override {
        size_t done = 0;
        while (done < frames) {
            const int n = (int)std::min<size_t>(frames - done, 4096);
            float** b = vorbis_analysis_buffer(&vd_, n);
            for (int i = 0; i < n; ++i) { b[0][i] = in[2 * (done + i)]; b[1][i] = in[2 * (done + i) + 1]; }
            vorbis_analysis_wrote(&vd_, n); done += (size_t)n;
            if (!drain()) return false;
        }
        return true;
    }
    bool finish() override {
        vorbis_analysis_wrote(&vd_, 0);
        bool ok = drain();
        ok = (std::fclose(f_) == 0) && ok; f_ = nullptr; release(); return ok;
    }
    void abort() override { if (f_) { std::fclose(f_); f_ = nullptr; } release(); }
private:
    bool drain() {
        while (vorbis_analysis_blockout(&vd_, &vb_) == 1) {
            vorbis_analysis(&vb_, nullptr); vorbis_bitrate_addblock(&vb_);
            ogg_packet op;
            while (vorbis_bitrate_flushpacket(&vd_, &op)) { ogg_stream_packetin(&os_, &op); if (!flushPages(false)) return false; }
        }
        return true;
    }
    bool flushPages(bool force) {
        ogg_page og;
        for (;;) {
            const int r = force ? ogg_stream_flush(&os_, &og) : ogg_stream_pageout(&os_, &og);
            if (r == 0) break;
            if (std::fwrite(og.header, 1, (size_t)og.header_len, f_) != (size_t)og.header_len || std::fwrite(og.body, 1, (size_t)og.body_len, f_) != (size_t)og.body_len) return false;
        }
        return true;
    }
    void release() {
        if (!init_) return; init_ = false;
        ogg_stream_clear(&os_); vorbis_block_clear(&vb_); vorbis_dsp_clear(&vd_); vorbis_comment_clear(&vc_); vorbis_info_clear(&vi_);
        if (f_) { std::fclose(f_); f_ = nullptr; }
    }
    FILE* f_ = nullptr; bool init_ = false;
    ogg_stream_state os_{}; vorbis_info vi_{}; vorbis_comment vc_{}; vorbis_dsp_state vd_{}; vorbis_block vb_{};
};
#endif

} // namespace

const char* audioFormatExt(AudioFormat f) { switch (f) { case AudioFormat::Flac: return ".flac"; case AudioFormat::OggVorbis: return ".ogg"; default: return ".wav"; } }
AudioFormat audioFormatFromInt(int v) { return v == 1 ? AudioFormat::Flac : v == 2 ? AudioFormat::OggVorbis : AudioFormat::Wav; }
bool audioFormatAvailable(AudioFormat f) {
    switch (f) {
        case AudioFormat::Wav: return true;
#ifdef BEATCORE_PACK_WRITER
        case AudioFormat::Flac: return true;
#endif
#ifdef BEATCORE_VORBIS
        case AudioFormat::OggVorbis: return true;
#endif
        default: return false;
    }
}
std::string stripAudioExt(const std::string& p) {
    for (const char* e : {".wav", ".flac", ".ogg"}) {
        const size_t n = std::strlen(e);
        if (p.size() > n) {
            bool same = true;
            for (size_t i = 0; i < n; ++i) if (std::tolower((unsigned char)p[p.size() - n + i]) != e[i]) { same = false; break; }
            if (same) return p.substr(0, p.size() - n);
        }
    }
    return p;
}

std::unique_ptr<AudioWriter> AudioWriter::create(AudioFormat fmt, const std::string& path, int rate, int quality, std::string& err) {
    if (!audioFormatAvailable(fmt)) { err = "This build of the program cannot write this audio format."; return nullptr; }
    FILE* f = bcpath::open(path, "wb");
    if (!f) { err = "Cannot create the output file."; return nullptr; }
    switch (fmt) {
#ifdef BEATCORE_PACK_WRITER
        case AudioFormat::Flac: { auto w = std::make_unique<FlacWriter>(); if (!w->open(f, rate, err)) return nullptr; return w; }
#endif
#ifdef BEATCORE_VORBIS
        case AudioFormat::OggVorbis: { auto w = std::make_unique<VorbisWriter>(); if (!w->open(f, rate, quality, err)) return nullptr; return w; }
#endif
        default: return std::make_unique<WavWriter>(f, rate);
    }
}

} // namespace beatcore
