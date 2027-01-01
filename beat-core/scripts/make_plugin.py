#!/usr/bin/env python3
"""Packs the model of a stem engine into a .bpplugin file.   make_plugin.py spleeter|demucs <models dir> <output dir>"""
import json, shutil, struct, sys
from pathlib import Path

ENGINES = {
    "demucs": ("HT-Demucs", ["htdemucs_6s_fp16weights.onnx", "htdemucs_fp16weights.onnx"]),
    "spleeter": ("Spleeter", ["spleeter_5stems_fp16.onnx"]),
}

if len(sys.argv) != 4 or sys.argv[1] not in ENGINES:
    sys.exit(__doc__)
engine, models, out = sys.argv[1], Path(sys.argv[2]), Path(sys.argv[3])
name, wanted = ENGINES[engine]
files = [models / f for f in wanted if (models / f).is_file()]
if not files:
    sys.exit(f"no model of {engine} in {models}")
manifest = json.dumps({"id": engine, "name": name, "version": "1",
                       "files": [{"name": f.name, "size": f.stat().st_size} for f in files]}).encode()
out.mkdir(parents=True, exist_ok=True)
target = out / f"{engine}.bpplugin"
with target.open("wb") as o:
    o.write(b"BPPLUG1\n" + struct.pack("<I", len(manifest)) + manifest)
    for f in files:
        with f.open("rb") as i:
            shutil.copyfileobj(i, o)
print(target, target.stat().st_size)
