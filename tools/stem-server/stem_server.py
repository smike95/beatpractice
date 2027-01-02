#!/usr/bin/env python3
"""BeatPractice stem separation service (protocol 1). The same service runs on this computer or on a rented machine.

    stem_server.py --key SECRET [--engine stub|stemfission] [--host 127.0.0.1] [--port 8765]

Endpoints (every one needs "Authorization: Bearer <key>"):
    GET    /v1/info                    {"protocol":1,"engine":...}
    POST   /v1/jobs                    body = the audio file, header X-File-Name -> 202 {"id":...}
    GET    /v1/jobs/<id>               {"state":"queued|running|done|error","error":"","stems":[...]}
    GET    /v1/jobs/<id>/stems/<name>  a WAV file
    DELETE /v1/jobs/<id>               forgets the job and deletes its files
"""
import argparse, hmac, json, os, queue, shlex, shutil, subprocess, sys, tempfile, threading, time, uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

PROTOCOL = 1
TYPES = {".wav", ".mp3", ".flac", ".ogg", ".m4a"}
STEMS = ("drums", "bass", "vocals", "other")
MAX_UPLOAD = 300 * 1024 * 1024
KEEP_SECONDS = 3600          # a finished job that nobody deleted is removed after this


def to_wav(src: Path, dst: Path):
    if src.suffix == ".wav":
        shutil.copyfile(src, dst)
        return
    try:
        import soundfile
    except ImportError:
        raise RuntimeError("this format needs the soundfile package (pip install soundfile)")
    data, rate = soundfile.read(str(src))
    soundfile.write(str(dst), data, rate, subtype="PCM_16")


def run_stub(wav: Path, out: Path):
    """No model: every part is the song itself. For testing the connection."""
    for name in STEMS:
        shutil.copyfile(wav, out / f"{name}.wav")


def run_stemfission(wav: Path, out: Path):
    command = shlex.split(os.environ.get("STEM_FISSION_CMD", "stem-fission"), posix=os.name != "nt")
    work = out / "work"
    r = subprocess.run(command + [str(wav), "--model", "v1-Small", "--output-dir", str(work)],
                       capture_output=True, text=True, encoding="utf-8", errors="replace")
    if r.returncode:
        raise RuntimeError("stem-fission failed: " + r.stderr.strip()[-500:])
    for name in STEMS:
        found = next(work.rglob(f"{name}.wav"), None)
        if not found:
            raise RuntimeError(f"stem-fission gave no {name}.wav")
        shutil.move(str(found), out / f"{name}.wav")
    shutil.rmtree(work, ignore_errors=True)


ENGINES = {"stub": run_stub, "stemfission": run_stemfission}


class Jobs:
    def __init__(self, engine: str, root: Path):
        self.engine, self.root = engine, root
        self.jobs, self.lock, self.todo = {}, threading.Lock(), queue.Queue()
        threading.Thread(target=self.work, daemon=True).start()      # one job at a time: a model takes all the memory

    def add(self, suffix: str, stream, size: int) -> str:
        self.clean()
        job_id = uuid.uuid4().hex
        folder = self.root / job_id
        folder.mkdir()
        left = size
        with (folder / f"input{suffix}").open("wb") as f:
            while left:
                part = stream.read(min(left, 1 << 20))
                if not part:
                    shutil.rmtree(folder, ignore_errors=True)
                    raise ValueError("the upload is incomplete")
                f.write(part)
                left -= len(part)
        with self.lock:
            self.jobs[job_id] = {"state": "queued", "error": "", "stems": [], "suffix": suffix, "ended": 0}
        self.todo.put(job_id)
        return job_id

    def work(self):
        while True:
            job_id = self.todo.get()
            with self.lock:
                job = self.jobs.get(job_id)
                if not job:
                    continue
                job["state"] = "running"
            folder = self.root / job_id
            try:
                wav = folder / "song.wav"
                to_wav(folder / f"input{job['suffix']}", wav)
                ENGINES[self.engine](wav, folder)
                wav.unlink()
                result = {"state": "done", "stems": list(STEMS)}
            except Exception as e:                                    # told to the client, the service goes on
                result = {"state": "error", "error": str(e)}
            (folder / f"input{job['suffix']}").unlink(missing_ok=True)   # the song is not kept
            with self.lock:
                if job_id in self.jobs:
                    job.update(result, ended=time.time())
                else:                                                 # deleted while it was running
                    shutil.rmtree(folder, ignore_errors=True)

    def get(self, job_id):
        with self.lock:
            job = self.jobs.get(job_id)
            return dict(job) if job else None

    def remove(self, job_id) -> bool:
        with self.lock:
            job = self.jobs.pop(job_id, None)
        if job and job["state"] != "running":
            shutil.rmtree(self.root / job_id, ignore_errors=True)
        return bool(job)

    def clean(self):
        with self.lock:
            old = [k for k, j in self.jobs.items() if j["ended"] and time.time() - j["ended"] > KEEP_SECONDS]
        for k in old:
            self.remove(k)


def make_server(host: str, port: int, key: str, engine: str, root: Path) -> ThreadingHTTPServer:
    jobs = Jobs(engine, root)

    class Handler(BaseHTTPRequestHandler):
        def reply(self, code, body=None):
            data = json.dumps(body or {}).encode()
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def parts(self):
            given = self.headers.get("Authorization", "").encode("utf-8", "replace")
            if not hmac.compare_digest(given, f"Bearer {key}".encode()):
                self.close_connection = True
                self.reply(401, {"error": "wrong key"})
                return None
            return self.path.strip("/").split("/")

        def do_GET(self):
            p = self.parts()
            if p is None:
                return
            if p == ["v1", "info"]:
                return self.reply(200, {"protocol": PROTOCOL, "engine": engine})
            job = jobs.get(p[2]) if len(p) >= 3 and p[:2] == ["v1", "jobs"] else None
            if not job:
                return self.reply(404, {"error": "no such job"})
            if len(p) == 3:
                return self.reply(200, {k: job[k] for k in ("state", "error", "stems")})
            if len(p) == 5 and p[3] == "stems" and p[4] in job["stems"]:
                path = root / p[2] / f"{p[4]}.wav"
                self.send_response(200)
                self.send_header("Content-Type", "audio/wav")
                self.send_header("Content-Length", str(path.stat().st_size))
                self.end_headers()
                with path.open("rb") as f:
                    return shutil.copyfileobj(f, self.wfile)
            self.reply(404, {"error": "no such part"})

        def do_POST(self):
            p = self.parts()
            if p is None:
                return
            self.close_connection = True
            if p != ["v1", "jobs"]:
                return self.reply(404)
            suffix = Path(self.headers.get("X-File-Name", "")).suffix.lower()
            try:
                size = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                size = 0
            if suffix not in TYPES:
                return self.reply(415, {"error": "unknown file type"})
            if not 0 < size <= MAX_UPLOAD:
                return self.reply(413, {"error": "empty or too large"})
            try:
                self.reply(202, {"id": jobs.add(suffix, self.rfile, size)})
            except ValueError as e:
                self.reply(400, {"error": str(e)})

        def do_DELETE(self):
            p = self.parts()
            if p is None:
                return
            ok = len(p) == 3 and p[:2] == ["v1", "jobs"] and jobs.remove(p[2])
            self.reply(200 if ok else 404)

    return ThreadingHTTPServer((host, port), Handler)


def main():
    a = argparse.ArgumentParser()
    a.add_argument("--key", default=os.environ.get("STEM_KEY", ""))
    a.add_argument("--engine", choices=ENGINES, default="stub")
    a.add_argument("--host", default="127.0.0.1")
    a.add_argument("--port", type=int, default=8765)
    o = a.parse_args()
    if len(o.key) < 8:
        sys.exit("give a key of at least 8 characters: --key or the STEM_KEY variable")
    if o.host != "127.0.0.1":
        print("WARNING: the service is open to the network and speaks plain HTTP. Put it behind HTTPS.")
    with tempfile.TemporaryDirectory(prefix="bp-stems-") as tmp:
        server = make_server(o.host, o.port, o.key, o.engine, Path(tmp))
        print(f"stem service ({o.engine}) on http://{o.host}:{o.port}")
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
