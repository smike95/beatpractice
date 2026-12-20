// Decoding with the codecs that the operating system already has. Used for what miniaudio cannot read: the sound of video files
// (mp4, m4v, mov with AAC). Nothing is bundled: Windows uses Media Foundation, macOS uses AudioToolbox; other systems do not have it.
#pragma once
#include <string>
#include <vector>
namespace beatcore {
// Reads the first audio stream as interleaved float samples in the NATIVE channel count and rate of the stream.
// Returns false when the system cannot read the file (no such codec, no audio track, not supported on this system).
bool decodeWithSystem(const std::string& path, std::vector<float>& pcm, int& channels, int& rate);
// true when this build can try the system codecs at all (Windows, macOS)
bool systemDecoderAvailable();
}
