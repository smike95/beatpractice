// Player: everything the app needs behind one object.
//   open a file -> decode + analyze in the background (cached) -> play through the sound device.
// Thread rules: all public functions may be called from the UI thread. The sound device has its own thread.
#pragma once
#include "playback_engine.h"
#include <atomic>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>
#include "package.h"

namespace beatcore {

enum class PlayerState { Idle = 0, Decoding = 1, Analyzing = 2, Ready = 3, Error = 4, Listening = 5 };   // Listening: the sound plays, the song is not analysed
enum class StemState { None = 0, Running = 1, Ready = 2, Error = 3 };

struct BeatInfo { int beatIndex = -1; int posInBar = 0; int barLength = 0; bool countingIn = false; };

// What to export. path: the WAV file (when `separate`, the base name: files are "<base> - <part>.wav" and "<base> - click.wav").
struct ExportRequest {
    std::string path;
    bool withMetronome = false;
    int countInBars = 0;              // 0 = none; a count-in is only made together with the metronome
    double rangeA = -1, rangeB = -1;  // original-song seconds; rangeB > rangeA >= 0 exports only this part (e.g. the loop)
    bool separate = false;            // one file per part instead of one mix
    std::vector<int> stems;           // parts to include (indices of stemNames()); empty = the song without separation
    std::vector<float> stemGains;     // their levels (0..1.5); used for the mix, parts exported separately keep their original level
    double speedRatio = 0;            // tempo of the export as target_bpm / song_bpm (0.25..2); <= 0 = the current tempo of the player
    int accent = -1;                  // accent on the first beat of the clicks: -1 as in the player, 0 off, 1 on
    int quiet = -1;                   // quiet bars (as set in the player): -1 as in the player, 0 off, 1 on
    int format = 0;                   // file format: 0 WAV, 1 FLAC, 2 Ogg Vorbis
    int quality = 6;                  // Ogg Vorbis only, 0..10 (6 is about 192 kbit/s)
    int clickIntoStem = -1;           // separate files: index of the part that also gets the clicks; -1 = the clicks go to their own file
};

// What to put into a .beatpack (see package.h). Parts are listed by index of stemNames(); every part ends up in exactly one track:
// a group with one part keeps that part's name, a group with several parts is summed, parts in no group go together into "rest".
struct PackRequest {
    std::string path;
    std::string title, artist, ownerId, createdBy;
    std::vector<std::vector<int>> groups;       // empty = no parts, only the song (then includeMix must be true)
    std::vector<std::string> groupNames;        // names for merged groups (empty / missing = the part names joined with "+")
    bool includeMix = true;                     // the original song (bigger file, exact original sound)
    bool includeActs = true;                    // raw network output: lets another device change the metre mode
    std::vector<PackLoop> loops;
    int flacLevel = 5;
};

class Player {
public:
    // modelDir contains mel_spectrogram.onnx and beat_this.onnx ; cacheDir stores analysis results (created if missing)
    Player(const std::string& modelDir, const std::string& cacheDir);
    ~Player();

    bool openFile(const std::string& path, bool analyse = true);   // analyse=false: a song without a cached analysis is only opened for listening      // false if a file is still being processed
    // Leaves the song that is being decoded / analysed (the player becomes Idle; whatever was done is thrown away). Used to open another
    // song at once; the abandoned one can be continued with bgAnalyzeStart(). No effect in any other state.
    void abortOpen();
    // Background analysis: the rhythm of ANOTHER song is analysed (and stored in the cache) while the current song keeps playing.
    // Returns 1 when nothing has to be done (cached, or a .beatpack), 0 when queued / running, -1 when not supported
    // (no analysis in this build, or low-memory mode). Afterwards openFile() of that song takes about a second.
    int bgAnalyzeStart(const std::string& path);
    // Deletes everything that was computed for this song (analysis, separated parts). The audio file itself is never touched.
    void forgetSong(const std::string& path);
    // Takes a song out of the background analyses: a waiting one leaves the queue, a running one is stopped.
    void bgAnalyzeCancel(const std::string& path);
    // The beat map of a song that is already analysed, read from the cache by its path (the song is not opened):
    // {"found":true,"duration":s,"bpm":x,"times":[],"posInBar":[],"barLength":[]} or {"found":false}.
    std::string analysisInfoJson(const std::string& path, int meterMode) const;
    // 0 unknown, 1 queued, 2 running (progress 0..1), 3 done, 4 failed (err = the reason). progress / err may be null.
    int bgAnalyzeStatus(const std::string& path, float* progress, std::string* err) const;
    void unload();                               // drop the current song (stops sound); ignored while a file is being processed
    PlayerState state() const;
    float progress() const;                      // 0..1 while Decoding/Analyzing
    std::string error() const;
    bool fromCache() const;                      // last analysis came from the cache

    std::shared_ptr<const BeatMap> beatMap() const;
    // How eagerly the bar structure follows the network: see AnalyzerConfig::forMeterMode (0 auto, 1 sensitive, 2 strict).
    // Add 10 to also divide the tempo by two (the network found twice the real tempo): 10, 11, 12.
    // Re-reads the saved network output of the current song, so it is instant. Returns true if applied to a loaded song.
    bool setMeterMode(int mode);
    int meterMode() const;
    double songBpm() const;                      // average tempo of the original song
    double durationSeconds() const;

    // playback (no-ops until Ready)
    void play(); void pause(); bool isPlaying() const;
    void seekSeconds(double s); double positionSeconds() const;
    void setSpeed(double ratio); double speed() const;
    void setMetronome(const MetronomeSettings& s);
    MetronomeSettings metronomeSettings() const;
    long loopWraps() const;
    void setSongVolume(float v);
    void setCountIn(const CountInSettings& s); bool isCountingIn() const;
    bool countInBeat(int* beat, int* total) const;   // see PlaybackEngine::countInBeat
    void setClickSound(int id);                       // see PlaybackEngine::kClickSounds
    void setClickSubdivision(int mode);               // 0 off, 1 half-beat clicks (see PlaybackEngine::setClickSubdivision)
    bool setLoop(double a, double b); void clearLoop(); bool loopEnabled() const;
    double snapToBar(double s) const; double snapToBeat(double s) const;
    BeatInfo currentBeat() const;
    std::vector<std::vector<float>> stemPeaks() const;   // overview of every separated part (empty when not separated)
    std::vector<float> peaks() const;
    std::vector<float> waveBands() const;            // waveform overview, PlaybackEngine::kPeaksPerSecond per second

    // ---- stems: the song split into parts (4, or 6 with guitar and piano) by a Demucs ONNX model ----
    // A model file must be in modelDir: htdemucs_6s_fp16weights.onnx / htdemucs_6s.onnx (preferred), otherwise
    // htdemucs_fp16weights.onnx / htdemucs.onnx. If the preferred model cannot be loaded, the next one is used. Separation runs in the background and
    // is cached on disk per song, so the next time the parts are ready in about a second. When Ready, the parts are loaded
    // into the engine; setStemsEnabled(true) plays them instead of the original mix, each with its own level.
    bool stemsAvailable() const;                 // a song is ready and the model file exists
    bool stemsCached() const;                    // the parts of the current song are already on disk
    // Which engine separates: 0 = HT-Demucs, 1 = Spleeter. Each keeps its own result on disk, so switching compares them.
    void setStemEngine(int engine);
    int stemEngine() const;
    void setStemDir(int engine, const std::string& dir);   // the plugin folder of an engine, "" = not installed
    bool stemsCachedFor(int engine) const;       // the parts of the current song made by that engine are on disk
    bool stemsStart();                           // false if no song is ready, no model, or already running
    void stemsCancel();
    StemState stemsState() const;
    float stemsProgress() const;                 // 0..1
    std::string stemsError() const;
    std::vector<std::string> stemNames() const;  // valid when state is Ready
    void setStemsEnabled(bool on);
    bool stemsEnabled() const;
    void setStemGain(int index, float gain);     // 0..1.5

    // ---- export: renders the whole song as it sounds now (tempo, volume, parts on/off and levels) to a 16-bit WAV file ----
    // Runs in the background (does not disturb playback). State: 0 none, 1 running, 2 done, 3 error. The metronome is
    // included only if withMetronome is true.
    bool exportStart(const std::string& wavPath, bool withMetronome);   // false if no song is ready or an export is running
    // ---- .beatpack: openFile() accepts such a file too (no analysis, no models needed) ----
    // metronome with no song (see PlaybackEngine::setStandaloneClick). Works also when no song is open.
    void setStandaloneClick(bool on, double bpm, int beatsPerBar, bool accent, float volume, int sound);
    int standaloneClickBeat() const;             // position in the bar of the last click, -1 when it is off
    void setLowMemory(bool on);                  // before openFile(): keep the song as 16-bit samples (half the memory; for phones)
    bool isPack() const;                         // the current song was opened from a pack
    std::string packInfoJson() const;            // {"isPack":..,"title","artist","owner","createdBy","model","hasMix","tracks":[..],"loops":[{name,start,end}]}
    bool packSave(const PackRequest& r);         // runs in the background; progress and result come through exportState()/exportProgress()/exportError()
    bool exportStart(const ExportRequest& r);   // tempo is the current one; the song volume applies to the mix only
    int exportState() const; float exportProgress() const; std::string exportError() const;
    void exportCancel();

    bool deviceRunning() const;

private:
    struct Impl;
    std::unique_ptr<Impl> impl_;
};

} // namespace beatcore
