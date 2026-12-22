"""Runs dpc_announce.py against a fake server (Cloudflare Worker + Danbooru in one).  python3 test/test_announce.py"""
import json, os, shutil, subprocess, sys, tempfile, threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import parse_qs

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.dirname(HERE)
DMAILS = []
USERS = [
    {"user_id": 500, "user_name": "plain member", "member_no": 1, "verified": True, "has_profile": True},
    {"user_id": 600, "user_name": None, "member_no": 2, "verified": True, "has_profile": False},
    {"user_id": 700, "user_name": "walker", "member_no": None, "verified": False, "has_profile": True},
    {"user_id": 1371593, "user_name": "andrecnuuy", "member_no": 0, "verified": True, "has_profile": True},
]
FAIL_IDS = set()   # these recipients get a 422 (permanent)
BUSY = {"on": False}  # 503 for everybody


class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def _send(self, code, obj):
        raw = json.dumps(obj).encode()
        self.send_response(code); self.send_header("content-type", "application/json"); self.send_header("content-length", str(len(raw))); self.end_headers(); self.wfile.write(raw)
    def do_POST(self):
        n = int(self.headers.get("content-length") or 0); body = self.rfile.read(n).decode()
        if self.path == "/api/agent/users":
            if self.headers.get("authorization") != "Bearer " + "s" * 32: return self._send(401, {"ok": False})
            return self._send(200, {"ok": True, "count": len(USERS), "users": USERS})
        if self.path == "/dmails.json":
            f = {k: v[0] for k, v in parse_qs(body).items()}
            uid = int(f.get("dmail[to_id]", 0))
            if BUSY["on"]: return self._send(503, {"error": "busy"})
            if uid in FAIL_IDS: return self._send(422, {"error": "nope"})
            DMAILS.append({"to": uid, "title": f["dmail[title]"], "body": f["dmail[body]"]})
            return self._send(201, {"id": len(DMAILS)})
        self._send(404, {})


srv = HTTPServer(("127.0.0.1", 0), H)
threading.Thread(target=srv.serve_forever, daemon=True).start()
BASE = f"http://127.0.0.1:{srv.server_address[1]}"

work = tempfile.mkdtemp(prefix="dpc-ann-")
for f in ("dpc_agent.py", "dpc_announce.py"):
    shutil.copy(os.path.join(SRC, f), work)
env = {**os.environ, "DANBOORU_USER_ID": "1371593", "DANBOORU_LOGIN": "andrecnuuy", "DANBOORU_API_KEY": "k", "DPC_SERVER": BASE, "DPC_ADMIN_SECRET": "s" * 32,
       "DANBOORU_BASE": BASE, "DPC_UPDATE_LINK": "https://gist.githubusercontent.com/me/abc/raw/dpc.user.js", "DPC_UPDATE_VERSION": "1.3.0", "ANNOUNCE_DELAY_SECONDS": "0", "PYTHONDONTWRITEBYTECODE": "1"}
bad = 0
def check(label, cond, extra=""):
    global bad
    print(("ok   " if cond else "FAIL ") + label + ("  " + str(extra) if extra and not cond else ""))
    if not cond: bad += 1
def run(*args, e=None):
    return subprocess.run([sys.executable, "dpc_announce.py", *args], cwd=work, env={**env, **(e or {})}, capture_output=True, text=True, timeout=60)

# dry run: nobody is dmailed, the text is shown
r = run("--dry-run")
check("dry run exits 0", r.returncode == 0, r.stderr + r.stdout)
check("dry run sends nothing", not DMAILS)
check("dry run lists 3 people (not yourself)", r.stdout.count("would dmail") == 3, r.stdout)
check("dry run shows the link in the text", "https://gist.githubusercontent.com/me/abc/raw/dpc.user.js" in r.stdout)

# test mode: only to yourself
r = run("--test")
check("test dmail goes to yourself only", [d["to"] for d in DMAILS] == [1371593], (r.stdout, DMAILS))
check("test dmail text has the version and link, no leftover {placeholders}", "1.3.0" in DMAILS[0]["body"] and "{" not in DMAILS[0]["body"] and "[https://gist" in DMAILS[0]["body"], DMAILS[0]["body"])
DMAILS.clear()

# real run
r = run()
check("real run exits 0", r.returncode == 0, r.stderr + r.stdout)
check("everybody (except you) got one", sorted(d["to"] for d in DMAILS) == [500, 600, 700], [d["to"] for d in DMAILS])
byid = {d["to"]: d for d in DMAILS}
check("greets by name, 'there' when the name is unknown", "Hi plain member," in byid[500]["body"] and "Hi there," in byid[600]["body"])
check("title carries the version", "1.3.0" in byid[500]["title"])
check("history file written", os.path.exists(os.path.join(work, "announce_history.txt")))

# running again sends nothing
DMAILS.clear()
r = run()
check("second run sends nothing", not DMAILS and "0 to go" in r.stderr + r.stdout, r.stdout + r.stderr)
# --resend sends again
r = run("--resend", "--only", "500")
check("--resend --only 500 sends exactly one", [d["to"] for d in DMAILS] == [500])
DMAILS.clear()

# a new version goes to everybody again
r = run(e={"DPC_UPDATE_VERSION": "1.4.0"})
check("new version: everybody again", sorted(d["to"] for d in DMAILS) == [500, 600, 700])
DMAILS.clear()

# a permanent failure is skipped and the rest still go out
FAIL_IDS.add(600)
r = run(e={"DPC_UPDATE_VERSION": "1.5.0"})
check("permanent failure skipped, others sent", sorted(d["to"] for d in DMAILS) == [500, 700] and "skipping" in r.stdout + r.stderr, r.stdout + r.stderr)
FAIL_IDS.clear(); DMAILS.clear()
r = run(e={"DPC_UPDATE_VERSION": "1.5.0"})
check("failed person is retried on the next run (still the same version)", [d["to"] for d in DMAILS] == [600], [d["to"] for d in DMAILS])
DMAILS.clear()

# Danbooru busy: stops, nothing recorded, continues later
BUSY["on"] = True
r = run(e={"DPC_UPDATE_VERSION": "1.6.0"})
check("busy: stops with exit 1 and a clear message", r.returncode == 1 and "run the script again later" in r.stdout + r.stderr, r.stdout + r.stderr)
BUSY["on"] = False
r = run(e={"DPC_UPDATE_VERSION": "1.6.0"})
check("busy: continues later and sends to all three", sorted(d["to"] for d in DMAILS) == [500, 600, 700])
DMAILS.clear()

# hourly limit (shared): --no-wait stops after the limit
fresh = {"DPC_UPDATE_VERSION": "1.7.0", "MAX_DMAILS_PER_HOUR": "2", "ANNOUNCE_HISTORY_FILE": os.path.join(work, "limit-history.txt")}
r = run("--no-wait", e=fresh)
check("hourly limit: only 2 sent, then stops", len(DMAILS) == 2 and "Hourly dmail limit reached" in r.stdout + r.stderr, (len(DMAILS), r.stdout + r.stderr))
DMAILS.clear()
r = run("--no-wait", e=fresh)
check("hourly limit: still used up a minute later, nothing sent", not DMAILS and "Hourly dmail limit reached" in r.stdout + r.stderr)

# custom template + notes
open(os.path.join(work, "announce_message.txt"), "w").write("Update {version} for {name}\n\nGet it: [{link}]\n{notes}\nbye {member_no}\n")
open(os.path.join(work, "announce_notes.txt"), "w").write("* fixed images on the database site\n* animated webp\n")
r = run("--only", "500", e={"DPC_UPDATE_VERSION": "1.8.0"})
d = DMAILS[0]
check("custom template used", d["title"] == "Update 1.8.0 for plain member" and "animated webp" in d["body"] and d["body"].rstrip().endswith("bye 1"), d)
DMAILS.clear()

# settings problems are explained
r = run(e={"DPC_UPDATE_LINK": ""})
check("missing link explained", r.returncode == 2 and "DPC_UPDATE_LINK" in r.stdout + r.stderr)
r = run(e={"DPC_UPDATE_VERSION": "next"})
check("bad version explained", r.returncode == 2 and "DPC_UPDATE_VERSION" in r.stdout + r.stderr)
r = run(e={"DPC_ADMIN_SECRET": "x" * 32})
check("wrong admin secret stops with a clear message", r.returncode == 2 and "secret" in (r.stdout + r.stderr).lower(), r.stdout + r.stderr)

srv.shutdown(); shutil.rmtree(work, ignore_errors=True)
print("\nAll announcer checks passed." if not bad else f"\n{bad} problem(s)")
sys.exit(1 if bad else 0)
