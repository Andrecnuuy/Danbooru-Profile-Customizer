"""Tests dpc_scan.py: (1) its readers and rules give the same answers as the server's own code (fixtures made by make_fixtures.mjs),
(2) a whole run against a fake Worker + fake Danbooru in one.      python3 test/test_scan.py"""
import json, os, re, shutil, subprocess, sys, tempfile, threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import parse_qs, urlparse, unquote

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.dirname(HERE)
bad = 0


def check(label, cond, extra=""):
    global bad
    print(("ok   " if cond else "FAIL ") + label + ("  " + str(extra)[:600] if extra and not cond else ""))
    if not cond:
        bad += 1


# ------------------------------------------------------------------ 1. parity with the server's functions
os.environ.update({"DANBOORU_USER_ID": "1", "DANBOORU_LOGIN": "x", "DANBOORU_API_KEY": "k", "DPC_SERVER": "http://127.0.0.1:1", "DPC_ADMIN_SECRET": "s" * 32})
sys.path.insert(0, SRC)
import dpc_scan as S  # noqa: E402

fx = json.loads(subprocess.run(["node", os.path.join(HERE, "make_fixtures.mjs")], capture_output=True, text=True, check=True).stdout)
rules, hp = fx["rules"], fx["honorary_percent"]
cats = ["artist", "copyright", "character", "general", "meta"]
check("need_for / lowest_for", [S.need_for(rules, "general", 100000), S.need_for(rules, "general", 10), S.need_for(rules, "artist", None), S.need_for(rules, "copyright", 5)] == fx["need"] and [S.lowest_for(rules, c) for c in cats] == fx["lowest"], (fx["need"],))
check("related_items (copyright, with a percentage-style frequency)", S.related_items({"related_tags": [
    {"frequency": 0.5, "tag": {"name": "blue_archive", "post_count": 100000}}, {"frequency": 0.001, "tag": {"name": "mostly_other", "post_count": 90000}},
    {"frequency": 0.2, "tag": {"name": "tiny_series", "post_count": 400}}, {"frequency": 0.5, "tag": {"name": "rare_commentary_x", "post_count": 5000}},
    {"frequency": 30, "tag": {"name": "percent_style", "post_count": 7000}}, {"tag": {"name": "no_frequency", "post_count": 50000}},
    {"frequency": 0.15, "tag": {"name": "small_total", "post_count": 800}}]}) == fx["related"])
check("related_items (pairs and objects)", S.related_items([["1girl", 0.9], {"frequency": 0.8, "tag": {"name": "solo", "post_count": 9000000}}, {"frequency": 0.12, "tag": {"name": "bunny_ears", "post_count": 40000}}]) == fx["related_general"], fx["related_general"])
check("pick_candidates", S.pick_candidates(rules, "copyright", fx["related"], 12345, hp) == fx["pick"]["copyright"], fx["pick"]["copyright"])
check("pick_candidates with the slack of the verified scan", S.pick_candidates(rules, "copyright", fx["related"], 12345, hp, slack=0.4) == fx["pick"]["copyright_slack"])
check("pick_candidates (general)", S.pick_candidates(rules, "general", fx["related_general"], 12345, hp) == fx["pick"]["general"])
check("pick_candidates without uploads", S.pick_candidates(rules, "copyright", fx["related"], 0, hp) == fx["pick"]["nouploads"])
stats_html = """<html><table class="user-statistics"><tr><th>Join Date</th><td>2014-03-02 (12 years ago)</td></tr><tr><th>Uploads</th><td><a href="#">12,345</a></td></tr>
<tr><th>Post Changes</th><td>2,100</td></tr><tr><th>Note Changes</th><td>40 in 12 posts</td></tr><tr><th>Approvals</th><td>9</td></tr>
<tr><th>Level</th><td>Contributor</td></tr><tr><th>Deleted Posts</th><td>25 (0.79% of all uploads)</td></tr><tr><th>Favorites</th><td>65928</td></tr>
<tr><th>Votes</th><td><a>65961</a> posts, <a>75</a> comments, <a>38</a> forum posts</td></tr><tr><th>Favorite Groups</th><td>13</td></tr><tr><th>Wiki Page Changes</th><td>57</td></tr>
<tr><th>Artist Changes</th><td>554</td></tr><tr><th>Commentary Changes</th><td>2963</td></tr><tr><th>Pool Changes</th><td>45</td></tr><tr><th>Forum Posts</th><td>44</td></tr>
<tr><th>Comments</th><td>198 in 176 posts</td></tr><tr><th>Appeals</th><td>309</td></tr><tr><th>Feedback</th><td>positive:1 neutral:1 negative:0</td></tr>
<tr><th>Previous Names</th><td><a href="/a">old_one</a>, <a href="/b">older</a></td></tr></table></html>"""
check("statistics table", S.stats_from(S.parse_stats_html(stats_html)) == fx["stats"], S.stats_from(S.parse_stats_html(stats_html)))
report_json = [{"uploader": {"id": 5, "name": "First One"}, "posts": 900}, {"uploader": {"id": 6, "name": "second"}, "posts": 700}, {"uploader_id": 7, "name": "third", "count": 650}] + [
    {"uploader": {"id": 100 + i, "name": "u%d" % i}, "posts": 600 - i * 10} for i in range(12)]
check("report rows (json)", S.parse_report_json(report_json) == fx["report_json"], S.parse_report_json(report_json))
report_html = '<table><tbody><tr><td><a href="/users/5">First One</a></td><td>900</td></tr><tr><td><a href="/users/6">second</a></td><td>1,700</td></tr><tr><td>plain</td><td>40</td></tr></tbody></table>'
check("report rows (html)", S.parse_report_html(report_html) == fx["report_html"], S.parse_report_html(report_html))
check("report rows nobody can read", [S.parse_report_json({"nope": 1}), S.parse_report_json([]), S.parse_report_html("<p>nothing</p>")] == fx["report_bad"], fx["report_bad"])
check("uploader_bounds", [S.uploader_bounds([5, 4, 3], 100), S.uploader_bounds([10] * 100, 5000), S.uploader_bounds([10] * 100, None), S.uploader_bounds([], 10)] == fx["bounds"], fx["bounds"])
check("census_bounds (the same as the server's)", [S.census_bounds(c["py"], c["total"]) for c in fx["census_cases"]] == [c["bounds"] for c in fx["census_cases"]], ([S.census_bounds(c["py"], c["total"]) for c in fx["census_cases"]], [c["bounds"] for c in fx["census_cases"]]))
check("merge_bounds (the same as the server's)", [S.merge_bounds(m["a"], m["b"]) for m in fx["merge_cases"]] == [m["merged"] for m in fx["merge_cases"]], ([S.merge_bounds(m["a"], m["b"]) for m in fx["merge_cases"]], [m["merged"] for m in fx["merge_cases"]]))
rows = sorted(S.parse_report_json(report_json), key=lambda r: -r["count"])
check("place_in", [S.place_in(rows, 7, "nobody", 650), S.place_in(rows, 1, "SECOND", 700), S.place_in(rows, 1, "x", 10), S.place_in(rows, 1, "x", 5000)] == fx["place"], fx["place"])
tie_rows = [{"id": 1, "name": "a", "count": 900}, {"id": 2, "name": "b", "count": 700}, {"id": 3, "name": "c", "count": 700}, {"id": 4, "name": "d", "count": 700}, {"id": 5, "name": "e", "count": 100}]
check("place_in: ties share the better place (the same as the Worker and the script)", [S.place_in(tie_rows, 4, "d", 700), S.place_in(tie_rows, 2, "b", 700), S.place_in(tie_rows, 1, "a", 900), S.place_in(tie_rows, 5, "e", 100), S.place_in(tie_rows, 0, "e", 100), S.place_in(tie_rows, 0, "zz", 50)] == fx["place_ties"], fx["place_ties"])
check("place_in: the last of three equal rows is place 2, not place 4", S.place_in(tie_rows, 4, "d", 700)["rank"] == 2 and S.place_in(tie_rows, 3, "c", 700)["rank"] == 2)

# 2.3.0: a census place in the top 15 is looked up again in the uploader report; the report's place (live numbers) wins when the person is in its rows
class FakeReader:
    def __init__(self, report): self.report = report; self.asked = 0
    def count_of(self, tags): return 2000 if tags.startswith("user:") else 100000
    def report_of(self, tag, asked): self.asked += 1; return self.report
live = [{"id": 700, "name": "top_one", "count": 2000}, {"id": 8, "name": "x", "count": 1900}]
cen3 = lambda tag, count, uid=None: {"usable": True, "rank": 3, "of": 4000, "snap_posts": 100000, "leaders": {}}
cand = {"tag": "blue_archive", "category": "copyright", "total": 100000}
fr = FakeReader(live)
ev = S.evaluate_tag(fr, rules, 700, "top_one", cand, False, cen3)
check("a census place 3 is looked up again: the report says place 1, the report wins", ev.get("rank") == 1 and fr.asked == 1, ev)
fr = FakeReader(None)
ev = S.evaluate_tag(fr, rules, 700, "top_one", cand, False, cen3)
check("a report that cannot be read leaves the census place", ev.get("rank") == 3 and fr.asked == 1, ev)
fr = FakeReader([{"id": 8, "name": "x", "count": 2500}, {"id": 9, "name": "y", "count": 2400}, {"id": 700, "name": "top_one", "count": 2000}])
ev = S.evaluate_tag(fr, rules, 700, "top_one", cand, False, lambda t, c, u=None: {"usable": True, "rank": 1, "of": 4000, "snap_posts": 100000, "leaders": {}})
check("a census place 1 that the report does not confirm becomes the report's place 3", ev.get("rank") == 3, ev)
fr = FakeReader(live)
ev = S.evaluate_tag(fr, rules, 700, "top_one", cand, False, lambda t, c, u=None: {"usable": True, "rank": 40, "of": 4000, "snap_posts": 100000, "leaders": {}})
check("a census place 40 is not looked up again", ev.get("rank") == 40 and fr.asked == 0, ev)
check("leaders_of", [S.leaders_of(rows), S.leaders_of(rows[:2])] == [{k: v for k, v in x.items()} for x in fx["leaders"]], fx["leaders"])

# ------------------------------------------------------------------ 2. a whole run against a fake Worker + Danbooru
INGEST, DONE, TARGET_CALLS, LOG = [], [], [], []
RULES = fx["rules"]
USERS = {500: "plain member", 600: None}
STATS = lambda uploads: f'<table class="user-statistics"><tr><th>Join Date</th><td>2014-03-02</td></tr><tr><th>Uploads</th><td>{uploads:,}</td></tr><tr><th>Post Changes</th><td>10</td></tr><tr><th>Approvals</th><td>2</td></tr><tr><th>Note Changes</th><td>5 in 3 posts</td></tr></table>'
TOP = [{"id": 700, "name": "top_one"}, {"id": 701, "name": "scripty"}, {"id": 702, "name": "top_two"}]


def counts(q):
    q = unquote(q)
    table = {
        "user:plain_member blue_archive": 1300, "blue_archive": 100000, "user:plain_member cat_ears": 5,
        "user:plain_member rating:g": 77, "user:top_one blue_archive": 2000, "user:top_two blue_archive": 10,
        "user:top_one tiny_series": 600, "tiny_series": 700,
    }
    return table.get(q, 0 if q.startswith("user:") else 50000)


class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass

    def _send(self, code, obj, ctype="application/json"):
        raw = (obj if isinstance(obj, str) else json.dumps(obj)).encode()
        self.send_response(code); self.send_header("content-type", ctype); self.send_header("content-length", str(len(raw))); self.end_headers(); self.wfile.write(raw)

    def do_POST(self):
        n = int(self.headers.get("content-length") or 0); body = json.loads(self.rfile.read(n).decode() or "{}")
        if self.headers.get("authorization") != "Bearer " + "s" * 32:
            return self._send(401, {"ok": False})
        if self.path == "/api/agent/scan/targets":
            TARGET_CALLS.append(body)
            base = {"ok": True, "kind": body["kind"], "rules": RULES, "defs": [{"id": "uploads", "source": "stat", "req": "uploads"}, {"id": "cat", "source": "tag", "req": "cat_ears"}, {"id": "safe", "source": "search", "req": "user:{name} rating:g"}],
                    "excluded": ["excluded_tag"], "category_ids": {"artist": 1, "copyright": 3, "character": 4, "general": 0, "meta": 5}, "related_limit": {c: 100 for c in cats}, "honorary_percent": 33, "top_users": 1000}
            if body["kind"] == "verified":
                base["users"] = [{"user_id": k, "user_name": v} for k, v in USERS.items()]
            else:
                base["skip"] = [i for i in body.get("ids", []) if i == 701]
            return self._send(200, base)
        if self.path == "/api/agent/scan/ingest":
            INGEST.append(body)
            return self._send(200, {"ok": True, "medals": True, "holders": 1, "candidates": 0, "removed": 0, "undecided": 0})
        if self.path == "/api/agent/scan/done":
            DONE.append(body["kind"])
            return self._send(200, {"ok": True})
        self._send(404, {})

    def do_GET(self):
        u = urlparse(self.path); q = parse_qs(u.query)
        LOG.append(self.path)
        if u.path == "/api/tag-census":
            CENSUS_ASKS.append(self.path)
            tag = q["tags"][0]
            if CENSUS["on"] and tag == "blue_archive":
                return self._send(200, {"ok": True, "tags": {tag: {"tag": tag, "state": "done", "usable": True, "uploaders": 4000, "snap_posts": 100000, "scanned": 100000, "rank": 40, "of": 4000,
                                                                      "leaders": {"1": 5000, "3": 4998, "10": 4991}}}})
            return self._send(200, {"ok": True, "tags": {}})
        if u.path == "/users/500":
            return self._send(200, STATS(12000), "text/html")
        if u.path == "/users/600":
            return self._send(200, "<html>no table</html>", "text/html")
        if u.path in ("/users/700", "/users/702"):
            return self._send(200, STATS(9000), "text/html")
        if u.path == "/counts/posts.json":
            return self._send(200, {"counts": {"posts": counts(q["tags"][0])}})
        if u.path == "/related_tag.json":
            query = q["search[query]"][0]; cat = q["search[category]"][0]
            if cat == "3":
                who = query.split(":")[1]
                items = [{"frequency": 0.2, "tag": {"name": "blue_archive", "post_count": 100000}}, {"frequency": 0.4, "tag": {"name": "excluded_tag", "post_count": 9000}}]
                if who == "top_one":
                    items.append({"frequency": 0.08, "tag": {"name": "tiny_series", "post_count": 700}})
                return self._send(200, {"related_tags": items})
            return self._send(200, {"related_tags": []})
        if u.path == "/reports/posts.json":
            asked = int(q["search[group_limit]"][0])
            me = "plain_member" if q["search[tags]"][0] == "blue_archive" else "top_one"
            # the person is at place 40; the list is as long as asked (a tag with plenty of uploaders)
            rows = [{"uploader": {"id": 9000 + i, "name": f"other{i}"}, "posts": 5000 - i if i < 39 else max(1, 1200 - i)} for i in range(asked)]
            if asked >= 40:
                rows[39] = {"uploader": {"id": 500 if me == "plain_member" else 700, "name": me}, "posts": 1300 if me == "plain_member" else 2000}
            REPORT_ASKS.append((q["search[tags]"][0], asked))
            return self._send(200, rows)
        if u.path == "/user_feedbacks.json":
            return self._send(200, [{"creator_id": 42}, {"creator_id": 43}] if q["page"][0] == "1" else [])
        if u.path == "/users.json":
            if "search[order]" in q:
                return self._send(200, TOP if q["page"][0] == "1" else [])
            ids = [int(x) for x in q["search[id]"][0].split(",")]
            names = {42: "kind_one", 43: "kind_two", 600: "member_six_hundred"}
            return self._send(200, [{"id": i, "name": names[i]} for i in ids if i in names])
        self._send(404, {})


REPORT_ASKS = []
CENSUS_ASKS = []
CENSUS = {"on": False}
srv = HTTPServer(("127.0.0.1", 0), H)
threading.Thread(target=srv.serve_forever, daemon=True).start()
BASE = f"http://127.0.0.1:{srv.server_address[1]}"
work = tempfile.mkdtemp(prefix="dpc-scan-")
for f in ("dpc_agent.py", "dpc_scan.py"):
    shutil.copy(os.path.join(SRC, f), work)
env = {**os.environ, "DANBOORU_USER_ID": "1371593", "DANBOORU_LOGIN": "andrecnuuy", "DANBOORU_API_KEY": "k", "DPC_SERVER": BASE, "DPC_ADMIN_SECRET": "s" * 32,
       "DANBOORU_BASE": BASE, "SCAN_PACE_SECONDS": "0", "SCAN_RETRY_SECONDS": "0", "PYTHONDONTWRITEBYTECODE": "1"}


def run(*args):
    return subprocess.run([sys.executable, "dpc_scan.py", *args], cwd=work, env=env, capture_output=True, text=True, timeout=120)


r = run("verified", "--dry-run")
check("dry run exits 0 and sends nothing", r.returncode == 0 and not INGEST and not DONE, r.stdout + r.stderr)
check("dry run says what it found", "plain member" in r.stdout and "dry run: nothing sent" in r.stdout, r.stdout)

r = run("verified")
check("verified run exits 0", r.returncode == 0, r.stdout + r.stderr)
by = {b["user_id"]: b for b in INGEST}
check("the person who can be read was sent, the one without a statistics table was skipped", sorted(by) == [500] and "600" not in "".join(str(k) for k in by), (r.stdout, list(by)))
b = by.get(500, {})
check("uses the name from the server list and the statistics page", b.get("user_name") == "plain member" and b.get("stats", {}).get("uploads") == 12000 and b["stats"].get("joined") == "2014-03-02", b)
check("translated posts from the note changes, medal searches filled in, positive feedback with names",
      b.get("stats", {}).get("translated_posts") == 3 and b.get("extra") == {"cat": 5, "safe": 77} and [f["name"] for f in b.get("feedback", [])] == ["kind one", "kind two"], (b.get("stats"), b.get("extra"), b.get("feedback")))
tags = {t["tag"]: t for t in b.get("tags", [])}
check("the voted-out tag is never looked at", "excluded_tag" not in tags and not any("excluded_tag" in x and "user:" in x for x in LOG), list(tags))
t = tags.get("blue_archive", {})
check("blue_archive without a bot count: exact count, total, place 40 from the report's first 100 rows (the number of uploaders is only the 100 rows seen: nothing beyond is proven)",
      t.get("count") == 1300 and t.get("total") == 100000 and t.get("rank") == 40 and t.get("outside") is False and t.get("uploaders") == 100 and t.get("uploaders_max") == 100, t)
check("the report was asked for 100 rows and never for a longer one", ("blue_archive", 100) in REPORT_ASKS and not any(a > 100 for _, a in REPORT_ASKS), REPORT_ASKS)
check("the bot's uploader count was asked (with the person's number of posts)", any("tags=blue_archive" in a and "counts=blue_archive%3A1300" in a for a in CENSUS_ASKS), CENSUS_ASKS)
check("... and with whose number it is (uid), so their own stored entry is not counted as somebody ahead", any("uid=500" in a for a in CENSUS_ASKS), CENSUS_ASKS)
check("leaders of the list are sent", t.get("leaders") == {"1": 5000, "3": 4998, "10": 4991}, t.get("leaders"))
check("a verified person's scan asks for their badge progress", b.get("progress") is True)
check("the server was told the scan is finished, and the state file is gone", DONE == ["verified"] and not os.path.exists(os.path.join(work, "scan_state_verified.json")), (DONE, os.listdir(work)))

# the bot has counted the uploaders of blue_archive: the place and the number of uploaders come from that, the report is not read for it
INGEST.clear(); DONE.clear(); REPORT_ASKS.clear(); CENSUS_ASKS.clear(); CENSUS["on"] = True
r = run("verified", "--only", "500", "--fresh")
check("run with a finished bot count exits 0", r.returncode == 0 and len(INGEST) == 1, r.stdout + r.stderr)
tc = {x["tag"]: x for x in INGEST[0]["tags"]}.get("blue_archive", {}) if INGEST else {}
check("blue_archive with the bot's count: place 40 of 4000 uploaders (the count is as old as the tag: no growth), leaders from the count",
      tc.get("rank") == 40 and tc.get("uploaders") == 4000 and tc.get("uploaders_max") == 4000 and tc.get("outside") is False and tc.get("leaders") == {"1": 5000, "3": 4998, "10": 4991}, tc)
check("... and no uploader report was read for it", not any(tag == "blue_archive" for tag, _ in REPORT_ASKS), REPORT_ASKS)
CENSUS["on"] = False

# stopped runs continue: pretend only 500 was done earlier
INGEST.clear(); DONE.clear()
json.dump({"kind": "verified", "started": "x", "done": [500], "gone": [], "failed": {}}, open(os.path.join(work, "scan_state_verified.json"), "w"))
USERS[600] = "six hundred"
LOG.clear()
r = run("verified", "--only", "600,500")
check("a run that continues skips who was done", "1 already done" in r.stdout and not any(x.startswith("/users/500") for x in LOG), r.stdout + r.stderr)

# temporary: lists the top users, leaves out the script people, no progress
INGEST.clear(); DONE.clear(); TARGET_CALLS.clear()
r = run("temporary")
check("temporary run exits 0", r.returncode == 0, r.stdout + r.stderr)
check("script people are left out (the server says who)", sorted(b["user_id"] for b in INGEST) == [700, 702] and any(c.get("ids") == [700, 701, 702] for c in TARGET_CALLS), ([b["user_id"] for b in INGEST], TARGET_CALLS))
check("temporary scans do not ask for progress", all(b["progress"] is False for b in INGEST))
tt = {t["tag"]: t for t in next(b for b in INGEST if b["user_id"] == 700)["tags"]}
check("top_one: the big tag with their count, and a small tag they made most of (below the normal minimum: no report is read for it)", tt["blue_archive"]["count"] == 2000 and tt["tiny_series"]["count"] == 600 and tt["tiny_series"]["total"] == 700 and tt["tiny_series"]["rank"] is None, tt)
check("temporary: the server was told", DONE == ["temporary"], DONE)
r = run("temporary", "--top", "1", "--dry-run")
check("--top limits the list", r.returncode == 0 and "to scan" in r.stdout, r.stdout)

shutil.rmtree(work, ignore_errors=True)
print("\n%s" % ("ALL OK" if not bad else f"{bad} FAILED"))
sys.exit(1 if bad else 0)
