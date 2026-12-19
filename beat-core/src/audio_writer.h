// Writing of the exported sound into a file: WAV, FLAC (libFLAC, BSD) and Ogg Vorbis (libvorbis / libogg, BSD). Free formats only.
#pragma once
#include <cstddef>
#include <memory>
#include <string>

namespace beatcore {

enum class AudioFormat { Wav = 0, Flac = 1, OggVorbis = 2 };

const char* audioFormatExt(AudioFormat f);                 // ".wav", ".flac", ".ogg"
AudioFormat audioFormatFromInt(int v);                     // anything unknown is WAV
bool audioFormatAvailable(AudioFormat f);                  // is it built into this core?
std::string stripAudioExt(const std::string& path);        // takes ".wav" / ".flac" / ".ogg" (any case) off the end

class AudioWriter {
public:
    virtual ~AudioWriter() = default;
    // `frames` frames of interleaved stereo float, nominally -1..1 (clipped)
    virtual bool write(const float* interleaved, size_t frames) = 0;
    virtual bool finish() = 0;                             // completes and closes the file; false if anything failed
    virtual void abort() = 0;                              // closes at once (the caller removes the file)
    // quality: 0..10, used by Ogg Vorbis only (6 is about 192 kbit/s). On failure returns null and fills `err`.
    static std::unique_ptr<AudioWriter> create(AudioFormat f, const std::string& path, int rate, int quality, std::string& err);
};

} // namespace beatcore
