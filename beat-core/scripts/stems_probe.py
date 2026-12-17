#!/usr/bin/env python3
"""Prototype and measuring tool for the separation of a song into parts (same algorithm as StemSeparator::separate in C++).

  python3 stems_probe.py MODEL.onnx SONG.wav OUT_DIR [--shifts N] [--overlap 0.25]

Writes the parts as float WAV files (no 16-bit rounding) and prints how the parts relate to the song:
the energy of every part per frequency band, and how well the parts add up to the song. Needs numpy and onnxruntime. Not shipped with the program.
"""
import argparse, os, sys, wave
import numpy as np

NAMES = {4: ["drums", "bass", "other", "vocals"], 6: ["drums", "bass", "other", "vocals", "guitar", "piano"]}
BANDS = [0, 150, 500, 2000, 4000, 6000, 8000, 12000, 16000, 22050]

def read_wav(path):
    w = wave.open(path); n, ch, sr, sw = w.getnframes(), w.getnchannels(), w.getframerate(), w.getsampwidth()
    raw = w.readframes(n)
    x = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768 if sw == 2 else np.frombuffer(raw, dtype="<i4").astype(np.float32) / 2**31
    x = x.reshape(-1, ch)
    if ch == 1: x = np.repeat(x, 2, 1)
    return x[:, :2].T.copy(), sr          # [2, T]

def write_wav(path, x, sr):               # x [2, T] float -> 16-bit with clipping (for listening)
    y = np.clip(x.T, -1, 1); w = wave.open(path, "wb"); w.setnchannels(2); w.setsampwidth(2); w.setframerate(sr)
    w.writeframes((y * 32767).astype("<i2").tobytes()); w.close()

def session(model):
    import onnxruntime as ort
    so = ort.SessionOptions(); so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_DISABLE_ALL
    so.enable_cpu_mem_arena = False; so.enable_mem_pattern = False; so.intra_op_num_threads = 4
    return ort.InferenceSession(model, so, providers=["CPUExecutionProvider"])

def run_model(sess, seg):                 # seg [2, L] float32 -> [S, 2, L]
    inp = sess.get_inputs()[0]; dt = np.float16 if "float16" in inp.type else np.float32
    out = sess.run(None, {inp.name: seg[None].astype(dt)})[0].astype(np.float32)[0]
    return out if out.shape[1] == 2 else out.transpose(1, 0, 2)

def separate(sess, x, overlap=0.25, shift=0):
    """Same as the C++ code: normalise by the mono mix, segments with `overlap`, triangular weights. `shift` moves the start (samples)."""
    S2, T = x.shape; shp = sess.get_inputs()[0].shape; L = int(shp[2]) if isinstance(shp[2], int) else 343980
    mono = x.mean(0); mean, sd = mono.mean(), mono.std(ddof=1) or 1.0
    if shift: x = np.concatenate([np.zeros((2, shift), np.float32), x], 1)
    Tt = x.shape[1]; stride = int(L * (1 - overlap))
    a, b = L // 2, L - L // 2
    w = np.concatenate([(np.arange(a) + 1) / max(a, b), (b - np.arange(b)) / max(a, b)]).astype(np.float32)
    acc = None; ws = np.zeros(Tt + L, np.float32); off = 0
    while off < Tt:
        seg = np.zeros((2, L), np.float32); n = min(L, Tt - off); seg[:, :n] = (x[:, off:off + n] - mean) / sd
        o = run_model(sess, seg)
        if acc is None: acc = np.zeros((o.shape[0], 2, Tt + L), np.float32)
        acc[:, :, off:off + L] += o * w; ws[off:off + L] += w; off += stride
    out = acc[:, :, :Tt] / ws[:Tt] * sd
    return out[:, :, shift:]

def band_energy(x, sr):
    m = x.mean(0); S = np.abs(np.fft.rfft(m * np.hanning(len(m)))) ** 2; f = np.fft.rfftfreq(len(m), 1 / sr)
    return np.array([S[(f >= a) & (f < b)].sum() for a, b in zip(BANDS[:-1], BANDS[1:])])

def main():
    ap = argparse.ArgumentParser(); ap.add_argument("model"); ap.add_argument("song"); ap.add_argument("out")
    ap.add_argument("--shifts", type=int, default=1); ap.add_argument("--overlap", type=float, default=0.25)
    a = ap.parse_args(); os.makedirs(a.out, exist_ok=True)
    x, sr = read_wav(a.song); sess = session(a.model)
    res = None
    for k in range(a.shifts):
        r = separate(sess, x, a.overlap, shift=int(k * 44100 * 0.5 / max(1, a.shifts)) if k else 0)
        res = r if res is None else res + r
    res /= a.shifts
    names = NAMES.get(res.shape[0], [f"s{i}" for i in range(res.shape[0])])
    for n, s in zip(names, res): write_wav(os.path.join(a.out, f"{n}.wav"), s, sr)
    np.save(os.path.join(a.out, "stems.npy"), res)
    tot = band_energy(x, sr).sum(); print("band Hz        " + " ".join(f"{n:>8}" for n in names) + "   mix")
    for i in range(len(BANDS) - 1):
        row = " ".join(f"{10*np.log10(band_energy(s, sr)[i] / tot + 1e-18):8.1f}" for s in res)
        print(f"{BANDS[i]:>5}-{BANDS[i+1]:<7} {row} {10*np.log10(band_energy(x, sr)[i] / tot + 1e-18):8.1f}")
    err = x - res.sum(0); print("reconstruction SNR (mix vs sum of parts): %.1f dB" % (10 * np.log10((x ** 2).sum() / ((err ** 2).sum() + 1e-18))))

if __name__ == "__main__": main()
