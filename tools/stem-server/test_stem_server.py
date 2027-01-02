#!/usr/bin/env python3
"""python test_stem_server.py  (no model needed)"""
import json, os, sys, tempfile, threading, time, unittest, urllib.error, urllib.request, wave
from pathlib import Path
import stem_server

FAKE = '''import sys, shutil
from pathlib import Path
a = sys.argv[1:]; out = Path(a[a.index("--output-dir") + 1]) / "song"; out.mkdir(parents=True)
for n in ("drums", "bass", "vocals", "other"): shutil.copyfile(a[0], out / (n + ".wav"))
'''


class Service(unittest.TestCase):
    def start(self, engine):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name) / "jobs"; root.mkdir()
        self.server = stem_server.make_server("127.0.0.1", 0, "test-key-1", engine, root)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"
        path = Path(self.tmp.name) / "a.wav"
        with wave.open(str(path), "wb") as w:
            w.setnchannels(1); w.setsampwidth(2); w.setframerate(8000); w.writeframes(b"\x01\x00" * 800)
        self.song = path.read_bytes()

    def tearDown(self):
        self.server.shutdown(); self.server.server_close(); self.tmp.cleanup()

    def call(self, method, path, body=None, key="test-key-1", name="a.wav"):
        r = urllib.request.Request(self.url + path, data=body, method=method,
                                   headers={"Authorization": f"Bearer {key}", "X-File-Name": name})
        try:
            with urllib.request.urlopen(r, timeout=20) as x:
                return x.status, x.read()
        except urllib.error.HTTPError as e:
            return e.code, e.read()

    def run_job(self):
        code, body = self.call("POST", "/v1/jobs", self.song)
        self.assertEqual(code, 202)
        job = json.loads(body)["id"]
        for _ in range(200):
            state = json.loads(self.call("GET", f"/v1/jobs/{job}")[1])
            if state["state"] in ("done", "error"):
                return job, state
            time.sleep(0.05)
        self.fail("the job did not end")

    def test_whole_way_and_refusals(self):
        self.start("stub")
        self.assertEqual(self.call("GET", "/v1/info", key="wrong")[0], 401)
        self.assertEqual(json.loads(self.call("GET", "/v1/info")[1])["protocol"], 1)
        self.assertEqual(self.call("POST", "/v1/jobs", self.song, name="a.exe")[0], 415)
        job, state = self.run_job()
        self.assertEqual(state["stems"], ["drums", "bass", "vocals", "other"])
        self.assertEqual(self.call("GET", f"/v1/jobs/{job}/stems/drums")[1], self.song)
        self.assertEqual(self.call("GET", f"/v1/jobs/{job}/stems/..%2Fsong")[0], 404)
        self.assertEqual(self.call("DELETE", f"/v1/jobs/{job}")[0], 200)
        self.assertEqual(self.call("GET", f"/v1/jobs/{job}")[0], 404)

    def test_stemfission_engine_with_a_stand_in_program(self):
        fake = Path(tempfile.mkdtemp()) / "fake.py"; fake.write_text(FAKE)
        os.environ["STEM_FISSION_CMD"] = f'"{sys.executable}" "{fake}"' if os.name != "nt" else f"{sys.executable} {fake}"
        self.start("stemfission")
        self.assertEqual(self.run_job()[1]["state"], "done")
        os.environ["STEM_FISSION_CMD"] = "no-such-program-here"
        self.assertEqual(self.run_job()[1]["state"], "error")


if __name__ == "__main__":
    unittest.main()
