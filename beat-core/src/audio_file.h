// Decodes an audio file (mp3, wav, flac, ogg) to float PCM using miniaudio. What miniaudio cannot read (the sound of video files:
// mp4, m4v, mov) is tried with the codecs of the operating system (os_decoder.h).
#pragma once
#include <string>
#include <vector>
namespace beatcore {
// Returns interleaved float samples at the requested rate/channels; empty on failure.
std::vector<float> decodeAudioFile(const std::string& path, int channels, int sampleRate);

// Decodes the file twice at once: stereo at `stereoRate` and mono at `monoRate`, each on its own thread (the result is the same
// as two calls of decodeAudioFile one after another, only the time is about half on a computer with two or more cores).
void decodeStereoAndMono(const std::string& path, int stereoRate, int monoRate, std::vector<float>& stereo, std::vector<float>& mono);

// true for the extensions of video files that are accepted (only their sound is used)
bool isVideoFilePath(const std::string& path);

// The length of an audio file in seconds without decoding the sound into memory; 0 if miniaudio cannot tell (video files).
double probeAudioDuration(const std::string& path);
}
