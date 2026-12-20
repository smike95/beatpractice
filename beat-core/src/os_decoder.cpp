#include "os_decoder.h"
#include "portable_path.h"
#include <cstring>

#if defined(_WIN32)
// ---- Windows: Media Foundation (part of Windows; a "N" edition without the Media Feature Pack has no codecs, then this returns false) ----
#include <windows.h>
#include <mfapi.h>
#include <mfidl.h>
#include <mfreadwrite.h>
#include <mferror.h>

namespace beatcore {
namespace {
template <class T> void rel(T*& p) { if (p) { p->Release(); p = nullptr; } }

bool readNativeFormat(IMFSourceReader* rd, int& channels, int& rate) {
    IMFMediaType* cur = nullptr;
    if (FAILED(rd->GetCurrentMediaType((DWORD)MF_SOURCE_READER_FIRST_AUDIO_STREAM, &cur)) || !cur) return false;
    UINT32 ch = 0, sr = 0;
    cur->GetUINT32(MF_MT_AUDIO_NUM_CHANNELS, &ch);
    cur->GetUINT32(MF_MT_AUDIO_SAMPLES_PER_SECOND, &sr);
    rel(cur);
    if (ch == 0 || ch > 8 || sr == 0) return false;
    channels = (int)ch; rate = (int)sr;
    return true;
}

bool readAll(const std::wstring& wpath, std::vector<float>& pcm, int& channels, int& rate) {
    IMFSourceReader* rd = nullptr;
    if (FAILED(MFCreateSourceReaderFromURL(wpath.c_str(), nullptr, &rd)) || !rd) return false;
    bool ok = false;
    IMFMediaType* want = nullptr;
    do {
        rd->SetStreamSelection((DWORD)MF_SOURCE_READER_ALL_STREAMS, FALSE);        // the picture is not decoded at all
        if (FAILED(rd->SetStreamSelection((DWORD)MF_SOURCE_READER_FIRST_AUDIO_STREAM, TRUE))) break;
        if (FAILED(MFCreateMediaType(&want))) break;
        want->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Audio);
        want->SetGUID(MF_MT_SUBTYPE, MFAudioFormat_Float);                          // the reader adds the decoder; channels and rate stay native
        if (FAILED(rd->SetCurrentMediaType((DWORD)MF_SOURCE_READER_FIRST_AUDIO_STREAM, nullptr, want))) break;
        if (!readNativeFormat(rd, channels, rate)) break;
        for (;;) {
            DWORD actual = 0, flags = 0; LONGLONG ts = 0; IMFSample* sample = nullptr;
            HRESULT hr = rd->ReadSample((DWORD)MF_SOURCE_READER_FIRST_AUDIO_STREAM, 0, &actual, &flags, &ts, &sample);
            if (FAILED(hr)) { rel(sample); break; }
            if (flags & MF_SOURCE_READERF_CURRENTMEDIATYPECHANGED) {                // the stream changed its format: keep what is read
                int c2 = 0, r2 = 0;
                if (!readNativeFormat(rd, c2, r2) || c2 != channels || r2 != rate) { rel(sample); break; }
            }
            if (sample) {
                IMFMediaBuffer* buf = nullptr;
                if (SUCCEEDED(sample->ConvertToContiguousBuffer(&buf)) && buf) {
                    BYTE* data = nullptr; DWORD maxLen = 0, curLen = 0;
                    if (SUCCEEDED(buf->Lock(&data, &maxLen, &curLen))) {
                        const size_t n = curLen / sizeof(float);
                        const size_t old = pcm.size();
                        pcm.resize(old + n);
                        std::memcpy(pcm.data() + old, data, n * sizeof(float));
                        buf->Unlock();
                    }
                }
                rel(buf);
                rel(sample);
            }
            if (flags & (MF_SOURCE_READERF_ENDOFSTREAM | MF_SOURCE_READERF_ERROR)) break;
        }
        ok = !pcm.empty();
    } while (false);
    rel(want);
    rel(rd);
    return ok;
}
}  // namespace

bool systemDecoderAvailable() { return true; }

bool decodeWithSystem(const std::string& path, std::vector<float>& pcm, int& channels, int& rate) {
    pcm.clear();
    const HRESULT co = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    const bool coOwned = SUCCEEDED(co);                                              // RPC_E_CHANGED_MODE: COM is already set up by someone else, leave it
    bool ok = false;
    if (SUCCEEDED(MFStartup(MF_VERSION, MFSTARTUP_LITE))) {
        ok = readAll(bcpath::make(path).wstring(), pcm, channels, rate);
        MFShutdown();
    }
    if (coOwned) CoUninitialize();
    if (!ok) pcm.clear();
    return ok;
}
}  // namespace beatcore

#elif defined(__APPLE__)
// ---- macOS: AudioToolbox (ExtAudioFile reads the sound of mp4, m4v, mov, m4a ...) ----
#include <AudioToolbox/AudioToolbox.h>
#include <CoreFoundation/CoreFoundation.h>

namespace beatcore {
bool systemDecoderAvailable() { return true; }

bool decodeWithSystem(const std::string& path, std::vector<float>& pcm, int& channels, int& rate) {
    pcm.clear();
    CFURLRef url = CFURLCreateFromFileSystemRepresentation(nullptr, (const UInt8*)path.c_str(), (CFIndex)path.size(), false);
    if (!url) return false;
    ExtAudioFileRef f = nullptr;
    const OSStatus st = ExtAudioFileOpenURL(url, &f);
    CFRelease(url);
    if (st != noErr || !f) return false;
    bool ok = false;
    do {
        AudioStreamBasicDescription fileFmt; std::memset(&fileFmt, 0, sizeof(fileFmt));
        UInt32 sz = sizeof(fileFmt);
        if (ExtAudioFileGetProperty(f, kExtAudioFileProperty_FileDataFormat, &sz, &fileFmt) != noErr) break;
        if (fileFmt.mChannelsPerFrame == 0 || fileFmt.mChannelsPerFrame > 8 || fileFmt.mSampleRate < 8000.0) break;
        channels = (int)fileFmt.mChannelsPerFrame; rate = (int)(fileFmt.mSampleRate + 0.5);
        AudioStreamBasicDescription cf; std::memset(&cf, 0, sizeof(cf));
        cf.mSampleRate = (Float64)rate; cf.mFormatID = kAudioFormatLinearPCM;
        cf.mFormatFlags = kAudioFormatFlagIsFloat | kAudioFormatFlagsNativeEndian | kAudioFormatFlagIsPacked;
        cf.mBitsPerChannel = 32; cf.mChannelsPerFrame = (UInt32)channels; cf.mFramesPerPacket = 1;
        cf.mBytesPerFrame = 4 * (UInt32)channels; cf.mBytesPerPacket = cf.mBytesPerFrame;
        if (ExtAudioFileSetProperty(f, kExtAudioFileProperty_ClientDataFormat, sizeof(cf), &cf) != noErr) break;
        const UInt32 chunk = 32768;
        std::vector<float> buf((size_t)chunk * channels);
        for (;;) {
            AudioBufferList abl; abl.mNumberBuffers = 1;
            abl.mBuffers[0].mNumberChannels = (UInt32)channels;
            abl.mBuffers[0].mDataByteSize = chunk * 4 * (UInt32)channels;
            abl.mBuffers[0].mData = buf.data();
            UInt32 frames = chunk;
            if (ExtAudioFileRead(f, &frames, &abl) != noErr || frames == 0) break;
            pcm.insert(pcm.end(), buf.begin(), buf.begin() + (size_t)frames * channels);
        }
        ok = !pcm.empty();
    } while (false);
    ExtAudioFileDispose(f);
    if (!ok) pcm.clear();
    return ok;
}
}  // namespace beatcore

#else
// ---- other systems (Linux, Android): no system codecs are used ----
namespace beatcore {
bool systemDecoderAvailable() { return false; }
bool decodeWithSystem(const std::string&, std::vector<float>&, int&, int&) { return false; }
}  // namespace beatcore
#endif
