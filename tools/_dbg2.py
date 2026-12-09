import base64, json, os, socket, subprocess, sys, tempfile, time, urllib.request, zipfile, io
from pathlib import Path
ROOT = Path(r"D:/WorkBuddy/onlyone"); BACKEND = ROOT/"backend"
dd = Path(tempfile.mkdtemp(prefix="dbg2_")); env = dict(os.environ, ONLYONE_TOKEN="t", ONLYONE_DATA_DIR=str(dd))
s = socket.socket(); s.bind(("127.0.0.1",0)); port = s.getsockname()[1]; s.close()
p = subprocess.Popen([sys.executable, str(BACKEND/"run.py"), "--no-window", "--port", str(port)],
                     cwd=str(BACKEND), env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
base = "http://127.0.0.1:%d" % port
def http(path, method="GET", body=None, raw=False):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(base+path, data=data, method=method,
        headers={"X-OnlyOne-Token":"t","Content-Type":"application/json"})
    with urllib.request.urlopen(req, timeout=60) as r:
        b = r.read()
        return b if raw else json.loads(b.decode())
PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg=="
try:
    for _ in range(100):
        try: urllib.request.urlopen(base+"/api/meta/status", timeout=1); break
        except Exception: time.sleep(0.2)
    up = http("/api/attachments/images","POST",{"data":"data:image/png;base64,"+PNG,"name":"s.png"})
    print("up:", up)
    doc = json.dumps({"type":"doc","content":[
        {"type":"paragraph","content":[{"type":"text","text":"有图"}]},
        {"type":"image","attrs":{"src":up["url"]}}]}, ensure_ascii=False)
    rid = http("/api/biz/incidents","POST",{"data":{"occurred_at":"2026-12-05 09:00","symptom":doc}})["id"]
    body = http("/api/export/incidents.xlsx?ids=%d"%rid, raw=True)
    z = zipfile.ZipFile(io.BytesIO(body))
    print("media:", [n for n in z.namelist() if n.startswith("xl/media/")])
    print("blob dir:", list((dd/"attachments"/"blob").glob("*")))
finally:
    p.terminate(); p.wait(timeout=10)
