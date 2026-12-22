#!/usr/bin/env python3
"""
Danbooru Profile Customizer: scan script (version 2.3.0).

The same scan the bot on your Worker runs, but from YOUR device and with YOUR Danbooru login, so it is not held back by the
Worker's request limits or by Danbooru's bot protection, and your account level lets it search with more tags. Use it when the
bot is paused / rate limited / switched off, or just to run a first big scan faster.

    python dpc_scan.py verified            scan everybody who registered with the script (medals, feedback, tag badges, badge progress)
    python dpc_scan.py temporary           scan the top 1000 uploaders of Danbooru as temporary profiles (people who do not use the script)
    python dpc_scan.py verified --only 123,456      only these user ids
    python dpc_scan.py temporary --top 300          only the first 300 of the top list
    python dpc_scan.py verified --dry-run           read everything, but send nothing to the server
    python dpc_scan.py verified --fresh             forget what a previous (stopped) run already did and start over

It remembers who it already scanned in scan_state_<kind>.json next to this script, so you can stop it with Ctrl+C and run it again: it
continues where it stopped. When a run finishes it tells the server ("the verified scan was done now"), which is what starts the
bot's 3-week countdown for the next automatic round of verified people.

How a person is scanned (the same as the bot and the script in the browser):
  1. the statistics of their Danbooru profile page, the "noter:" count, the medal searches of the medal list and their positive feedback
  2. the RELATED TAGS of user:NAME for each tag category: Danbooru says how often every tag is used among the person's posts, so
     frequency x uploads estimates the count and only the plausible tags are counted exactly (that is what makes it fast)
  3. each plausible tag: the exact number of posts by the person and the size of the tag. The place among the uploaders comes from the
     bot's finished uploader count of the tag (the Worker's public /api/tag-census, the same one the script asks) when there is one;
     otherwise from Danbooru's uploader report (top 100 only: it cannot count the uploaders of a big tag, so a place beyond 100 is
     never proven from it; the script in the browser has a manual "Refresh rank" for places 101 to 150)
  4. the raw numbers go to the server (/api/agent/scan/ingest), which decides what they earn with the rules of the site, in the same
     code the bot uses. A badge is never taken away because something could not be read.
Verified people also get their "badge progress" (near misses and the people ahead) saved; the temporary profiles do not.

Settings: the same .env as dpc_agent.py, and optionally SCAN_PACE_SECONDS (pause between two Danbooru requests, default 0.4) and
SCAN_PAUSE_MINUTES (how long to wait when Danbooru rate limits or blocks the script, default 30).
"""
import argparse
import html as htmlmod
import json
import math
import re
import signal
import sys
import time
from datetime import date
from pathlib import Path

import dpc_agent as core
from dpc_agent import Fatal, log

SCRIPT_DIR = core.SCRIPT_DIR
PACE = max(0.0, float(core.env("SCAN_PACE_SECONDS") or 0.4))
PAUSE_MINUTES = max(1, int(core.env("SCAN_PAUSE_MINUTES") or 30))
REPORT_ROWS = 100  # the uploader report is read to place 100 only (the bot's uploader count covers the rest)
TOP_CHECK = 15  # a census place this good or better is looked up again in the uploader report (same as the Worker)
RETRY_SECONDS = max(0.0, float(core.env("SCAN_RETRY_SECONDS") or 5))  # before a person that could not be read is tried again
FEEDBACK_PAGES = 5
MAX_VERIFY = 60  # tags counted exactly per person (temporary profiles)
MAX_VERIFY_PROGRESS = 90  # ... for a verified person (their badge progress covers the near misses too)
PROGRESS_SLACK = 0.4
NEAR_RATIO = 0.4
CATEGORIES = ["artist", "copyright", "character", "general", "meta"]
BLOCKED_NAME_RE = re.compile(r"commentary")

STOP = False


class Blocked(Exception):
    """Danbooru refuses us for a while (rate limit or its bot protection)."""


class Gone(Exception):
    """The account does not exist (any more)."""


class Trouble(Exception):
    """One read failed: this person is tried again later."""


# ----------------------------------------------------------------------------- the rules (a copy of server/src/tagrules.js)


def need_for(rules: dict, category: str, total):
    r = rules[category]
    if not r.get("pct"):
        return r["min"]
    if not isinstance(total, (int, float)) or total <= 0:
        return None
    share = math.ceil((total * r["pct"]) / 100)
    # 2.3.0: "plus" = the minimum plus the percentage (general tags); otherwise the bigger of the two
    return r["min"] + share if r.get("plus") else max(r["min"], share)


def lowest_for(rules: dict, category: str) -> int:
    return min(rules[category]["min"], rules[category]["honorary"])


def is_blocked(tag: str) -> bool:
    return bool(BLOCKED_NAME_RE.search(str(tag or "")))


def uploader_bounds(counts, total) -> dict:
    """{ 'min': listed rows, 'max': at most this many uploaders or None }"""
    lst = [n for n in (counts or []) if isinstance(n, (int, float)) and n >= 0]
    n = len(lst)
    mx = None
    if n < 100:
        mx = n
    elif isinstance(total, (int, float)) and total > 0:
        mx = n + max(0, total - sum(lst))
    return {"min": n, "max": mx}


def census_bounds(c, total_now) -> dict:
    """What the bot's uploader count says about the number of uploaders: { 'min', 'max' } (None = unknown); the same as the script's TagRules.censusBounds."""
    def num(x):
        return isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x)

    if not isinstance(c, dict):
        return {"min": None, "max": None}
    if c.get("usable") and num(c.get("of")):
        grown = max(0, total_now - c["snap_posts"]) if num(total_now) and num(c.get("snap_posts")) else None
        return {"min": c["of"], "max": None if grown is None else c["of"] + grown}
    if not num(c.get("uploaders")) or c["uploaders"] < 1:
        return {"min": None, "max": None}
    if c.get("state") == "big" or not num(c.get("scanned")) or not num(total_now):
        return {"min": c["uploaders"], "max": None}
    return {"min": c["uploaders"], "max": c["uploaders"] + max(0, total_now - c["scanned"])}


def merge_bounds(a, b) -> dict:
    """Two answers about the same number: the bigger lower bound and the smaller upper bound (when they contradict each other only `a` counts)."""
    def num(x):
        return isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x)

    lows = [x for x in ((a or {}).get("min"), (b or {}).get("min")) if num(x)]
    highs = [x for x in ((a or {}).get("max"), (b or {}).get("max")) if num(x)]
    lo = max(lows) if lows else 0
    hi = min(highs) if highs else None
    if hi is not None and lo > hi:
        return {"min": (a or {}).get("min") if num((a or {}).get("min")) else 0, "max": (a or {}).get("max") if num((a or {}).get("max")) else None}
    return {"min": lo, "max": hi}


def pick_candidates(rules: dict, category: str, items: list, uploads, honorary_percent: float, max_n=30, slack=0.5, max_unknown=40, excluded=frozenset()) -> list:
    """From the related tags of one category: the tags that could earn a badge (the fast scan), most likely first."""
    r = rules[category]
    known, unknown, seen = [], [], set()
    for it in items or []:
        tag = it.get("tag") if isinstance(it, dict) else ""
        if not tag or tag in seen or is_blocked(tag) or tag in excluded:
            continue
        seen.add(tag)
        total = it.get("total") if isinstance(it.get("total"), (int, float)) and it.get("total") > 0 else None
        if total is not None and total < lowest_for(rules, category):
            continue
        freq = it.get("frequency")
        if isinstance(freq, (int, float)) and isinstance(uploads, (int, float)) and uploads > 0:
            estimate = int(math.floor(freq * uploads + 0.5))
            need = need_for(rules, category, total)
            regular = estimate >= (r["min"] if need is None else need) * slack
            honorary = estimate >= r["honorary"] * slack and (total is None or estimate >= (total * honorary_percent * slack) / 100)
            if regular or honorary:
                known.append({"tag": tag, "category": category, "total": total, "estimate": estimate})
        else:
            unknown.append({"tag": tag, "category": category, "total": total, "estimate": None})
    known.sort(key=lambda c: -c["estimate"])
    return known[:max_n] + unknown[:max_unknown]


# ----------------------------------------------------------------------------- reading Danbooru's answers (copies of server/src/scanner.js)

_NUM_RE = re.compile(r"\d[\d,]*")


def numbers_in(text) -> list:
    return [int(n.replace(",", "")) for n in _NUM_RE.findall(str(text or ""))]


def name_for_search(name: str) -> str:
    return str(name or "").strip().replace(" ", "_")


def _plain(s: str) -> str:
    return re.sub(r"\s+", " ", htmlmod.unescape(re.sub(r"<[^>]*>", " ", str(s or "")).replace("&nbsp;", " "))).strip()


def parse_stats_html(page: str):
    """The statistics table of a Danbooru profile page: { 'post changes': '1234', ... } (lower-case labels), or None."""
    table = re.search(r"<table[^>]*class\s*=\s*[\"'][^\"']*\buser-statistics\b[^\"']*[\"'][^>]*>([\s\S]*?)</table>", str(page or ""), re.I)
    if not table:
        return None
    rows = {}
    for tr in re.finditer(r"<tr[^>]*>([\s\S]*?)</tr>", table.group(1), re.I):
        cells = re.findall(r"<t([hd])[^>]*>([\s\S]*?)</t\1>", tr.group(1), re.I)
        if len(cells) >= 2:
            label = _plain(cells[0][1]).lower()
            rows[label] = _plain(cells[1][1])
            # the earlier names are links: how many of them is the count (see stats_from)
            if PAST_NAMES_LABEL.match(label):
                rows[label + " [links]"] = str(len(re.findall(r"<a\b", cells[1][1], re.I)))
    return rows or None


LEVEL_ORDER = ["member", "gold", "platinum", "builder", "contributor", "approver", "moderator", "admin", "owner"]
PAST_NAMES_LABEL = re.compile(r"^(previous|past|old|former) (user ?)?names?$|^name (history|changes)$")


def stats_from(rows: dict) -> dict:
    def first(*labels):
        for label in labels:
            nums = numbers_in(rows.get(label))
            if nums:
                return nums[0]
        return None

    note = numbers_in(rows.get("note changes"))
    in_posts = re.search(r"\bin\s+(\d[\d,]*)\s+posts?\b", rows.get("note changes") or "", re.I)
    joined = re.search(r"(\d{4}-\d{2}-\d{2})", rows.get("join date") or "")
    stats = {
        "uploads": first("uploads", "post uploads", "posts"),
        "approvals": first("approvals"),
        "post_changes": first("post changes"),
        "note_changes": note[0] if note else None,
        "translated_posts": int(in_posts.group(1).replace(",", "")) if in_posts else None,
        "flags": None,
    }
    if joined:
        stats["joined"] = joined.group(1)

    # the other numbers of the table (script 2.2.2): only the ones that could be read are added
    def add_num(key, n):
        if n is not None:
            stats[key] = n

    def part(pattern, text):
        m = re.search(pattern, text or "", re.I)
        return int(m.group(1).replace(",", "")) if m else None

    add_num("deleted_posts", first("deleted posts"))
    add_num("favorites", first("favorites"))
    add_num("votes_posts", part(r"(\d[\d,]*)\s+posts?\b", rows.get("votes")))
    add_num("votes_comments", part(r"(\d[\d,]*)\s+comments?\b", rows.get("votes")))
    add_num("votes_forum_posts", part(r"(\d[\d,]*)\s+forum\s+posts?\b", rows.get("votes")))
    add_num("favorite_groups", first("favorite groups"))
    add_num("wiki_changes", first("wiki page changes", "wiki changes"))
    add_num("artist_changes", first("artist changes"))
    add_num("commentary_changes", first("commentary changes", "artist commentary changes"))
    add_num("pool_changes", first("pool changes"))
    add_num("forum_posts", first("forum posts"))
    add_num("comments", first("comments"))
    add_num("commented_posts", part(r"\bin\s+(\d[\d,]*)\s+posts?\b", rows.get("comments")))
    add_num("appeals", first("appeals", "post appeals"))
    add_num("feedback_positive", part(r"positive:\s*(\d[\d,]*)", rows.get("feedback")))
    add_num("feedback_neutral", part(r"neutral:\s*(\d[\d,]*)", rows.get("feedback")))
    add_num("feedback_negative", part(r"negative:\s*(\d[\d,]*)", rows.get("feedback")))
    level = str(rows.get("level") or "").strip().lower()
    if level in LEVEL_ORDER:
        stats["level_rank"] = LEVEL_ORDER.index(level) + 1
    past = next((k for k in rows if PAST_NAMES_LABEL.match(k)), None)
    if past:
        links = int(rows.get(past + " [links]") or 0)
        text = str(rows.get(past) or "").strip()
        if links > 0:
            stats["past_names"] = links
        elif not text or re.match(r"^(none|n/a|-+)$", text, re.I):
            stats["past_names"] = 0
        else:
            stats["past_names"] = len([x for x in re.split(r"\s*,\s*", text) if x])
    return stats


def related_items(j) -> list:
    """Danbooru's related-tag answer as [{tag, total, frequency}] (frequency 0..1 or None; a value over 1 is read as a percentage)."""
    lst = j if isinstance(j, list) else ((j or {}).get("related_tags") or (j or {}).get("tags") or []) if isinstance(j, dict) else []
    out = []
    for it in lst if isinstance(lst, list) else []:
        tag, total, freq = "", None, None
        if isinstance(it, list):
            tag = str(it[0] if it else "")
        elif isinstance(it, dict):
            t = it["tag"] if isinstance(it.get("tag"), dict) else it
            tag = str(t.get("name") or "")
            try:
                posts = float(t.get("post_count"))
                if posts > 0 and math.isfinite(posts):
                    total = int(posts)
            except (TypeError, ValueError):
                pass
            f = it.get("frequency")
            if f is not None and f != "":
                try:
                    fv = float(f)
                    if math.isfinite(fv) and fv >= 0:
                        freq = fv / 100 if fv > 1 else fv
                except (TypeError, ValueError):
                    pass
        tag = re.sub(r"\s+", "_", tag.strip().lower())
        if tag:
            out.append({"tag": tag, "total": total, "frequency": freq})
    return out


def report_row(r):
    """One row of the uploader report, whatever it is called: {id, name, count} or None."""
    if not isinstance(r, dict):
        return None
    u = r["uploader"] if isinstance(r.get("uploader"), dict) else None
    if u:
        name = str(u.get("name") or "")
    elif isinstance(r.get("uploader"), str):
        name = r["uploader"]
    else:
        name = str(r.get("name") or r.get("uploader_name") or r.get("user") or "")
    name = name.strip().replace(" ", "_").lower()
    rid = u.get("id") if u else (r["uploader_id"] if "uploader_id" in r else r.get("user_id"))
    try:
        rid = int(rid) or None
    except (TypeError, ValueError):
        rid = None
    count = None
    for key in ("posts", "count", "post_count", "value"):
        try:
            v = float(r.get(key))
            if math.isfinite(v):
                count = int(v)
                break
        except (TypeError, ValueError):
            continue
    if count is None:
        for k, v in r.items():
            if re.search(r"id$", k, re.I) or isinstance(v, (dict, list)) or v in ("", None):
                continue
            try:
                fv = float(v)
            except (TypeError, ValueError):
                continue
            if math.isfinite(fv):
                count = int(fv)
                break
    return {"id": rid, "name": name, "count": count} if (name or rid) and count is not None else None


def parse_report_json(j):
    lst = j if isinstance(j, list) else (j.get("rows") if isinstance(j, dict) and isinstance(j.get("rows"), list) else (j.get("report") if isinstance(j, dict) and isinstance(j.get("report"), list) else None))
    if lst is None:
        return None
    rows = [x for x in (report_row(r) for r in lst) if x]
    return rows if rows or not lst else None


def parse_report_html(page: str):
    body = re.search(r"<tbody[^>]*>([\s\S]*?)</tbody>", str(page or ""), re.I)
    rows = []
    for tr in re.finditer(r"<tr[^>]*>([\s\S]*?)</tr>", body.group(1) if body else str(page or ""), re.I):
        cells = re.findall(r"<td[^>]*>([\s\S]*?)</td>", tr.group(1), re.I)
        if not cells:
            continue
        link = re.search(r"<a[^>]*href\s*=\s*[\"'][^\"']*/users/(\d+)[^\"']*[\"'][^>]*>([\s\S]*?)</a>", tr.group(1), re.I)
        rid = int(link.group(1)) or None if link else None
        name = (_plain(link.group(2)) if link else _plain(cells[0])).replace(" ", "_").lower()
        nums = [n[0] for n in (numbers_in(_plain(c)) for c in cells[1:]) if n]
        if (name or rid) and nums:
            rows.append({"id": rid, "name": name, "count": nums[0]})
    return rows or None


def place_in(rows: list, user_id: int, nm: str, count: int) -> dict:
    """Where the person stands in a list of uploaders: their place (1 = most uploads) or None; outside = fewer posts than every listed uploader."""
    mine = nm.lower()
    for i, r in enumerate(rows):
        if (r["id"] and r["id"] == user_id) or (r["name"] and r["name"] == mine):
            # ties share the better place (2.3.0): 1 + the OTHER uploaders who made more, not the row number
            return {"rank": 1 + sum(1 for j, o in enumerate(rows) if j != i and o["count"] > r["count"]), "outside": False}
    return {"rank": None, "outside": bool(rows) and count < rows[-1]["count"]}


def leaders_of(rows: list) -> dict:
    out = {}
    for place in (1, 3, 10):
        if len(rows) >= place and isinstance(rows[place - 1].get("count"), int):
            out[str(place)] = rows[place - 1]["count"]
    return out


# ----------------------------------------------------------------------------- talking to Danbooru


class Reader:
    def __init__(self):
        self.last = 0.0
        self.requests = 0

    def get(self, path: str):
        wait = self.last + PACE - time.time()
        if wait > 0:
            time.sleep(wait)
        self.requests += 1
        try:
            r = core.danbooru("GET", path)
        except Exception as e:  # network trouble that survived the retries
            self.last = time.time()
            raise Trouble(f"unreachable: {e}")
        self.last = time.time()
        if r.status_code == 404:
            raise Gone("not found")
        if r.status_code in (429, 403, 503) or (r.status_code == 200 and "cf-challenge" in r.text[:2000].lower()):
            raise Blocked(f"Danbooru answered HTTP {r.status_code}")
        if r.status_code >= 400:
            raise Trouble(f"HTTP {r.status_code}")
        return r

    def json(self, path: str):
        r = self.get(path)
        try:
            return r.json()
        except ValueError:
            raise Trouble("not json")

    def text(self, path: str) -> str:
        return self.get(path).text

    def count_of(self, tags: str):
        try:
            j = self.json("/counts/posts.json?tags=" + quote(tags))
        except Trouble:
            return None
        n = (j.get("counts") or {}).get("posts") if isinstance(j, dict) and isinstance(j.get("counts"), dict) else (j.get("posts") if isinstance(j, dict) else None)
        return int(n) if isinstance(n, (int, float)) else None

    def report_of(self, tag: str, asked: int):
        q = f"search%5Bgroup%5D=uploader&search%5Bgroup_limit%5D={asked}&search%5Btags%5D={quote(tag)}&search%5Bfrom%5D=2005-05-24&search%5Bto%5D={date.today().isoformat()}"
        rows = None
        try:
            rows = parse_report_json(self.json(f"/reports/posts.json?{q}"))
        except Trouble:
            pass
        if rows is None:
            try:
                rows = parse_report_html(self.text(f"/reports/posts?commit=Search&id=posts&{q}"))
            except Trouble:
                pass
        if rows is None:
            return None
        rows.sort(key=lambda r: -r["count"])
        return rows


def quote(text: str) -> str:
    from urllib.parse import quote as q

    return q(text, safe="")


# ----------------------------------------------------------------------------- one tag, one person


def census_lookup(tag: str, count: int, user_id=None):
    """The bot's finished uploader count of a tag, with the place `count` posts have in it (the Worker's public /api/tag-census), or None (an old Worker, no answer)."""
    try:
        j = core.server_call("GET", "/api/tag-census?tags=" + quote(tag) + "&counts=" + quote(f"{tag}:{max(0, int(count))}") + (f"&uid={int(user_id)}" if user_id else ""))
    except Fatal:
        raise
    except Exception:
        return None
    tags = j.get("tags") if isinstance(j, dict) and j.get("ok") else None
    if not isinstance(tags, dict):
        return None
    return tags.get(tag) if isinstance(tags.get(tag), dict) else {"state": "none"}


def evaluate_tag(reader: Reader, rules: dict, user_id: int, nm: str, c: dict, progress: bool = False, census=None) -> dict:
    """Exact numbers for one tag of one person (the same steps as the bot: see server/src/scanner.js evaluateTag). `census(tag, count)` asks the bot's uploader count."""
    tag, category = c["tag"], c["category"]
    count = reader.count_of(f"user:{nm} {tag}")
    if count is None:
        return {"tag": tag, "category": category, "ok": False}
    lowest = lowest_for(rules, category)
    if count < lowest and not (progress and count >= math.ceil(lowest * NEAR_RATIO)):
        return {"tag": tag, "category": category, "ok": True, "count": count, "total": c.get("total"), "rank": None, "uploaders": None, "uploaders_max": None, "outside": False}
    total = c.get("total")
    if total is None:
        total = reader.count_of(tag)
    if total is None:
        return {"tag": tag, "category": category, "ok": False}
    need = need_for(rules, category, total)
    out = {"tag": tag, "category": category, "ok": True, "count": count, "total": total, "rank": None, "uploaders": None, "uploaders_max": None, "outside": False}
    if need is None:
        return out
    near = progress and count < need and count >= math.ceil(need * NEAR_RATIO)
    if count < need and not near:
        return out
    cen = census(tag, count, user_id) if census else None
    if isinstance(cen, dict) and cen.get("usable") and isinstance(cen.get("rank"), int) and isinstance(cen.get("of"), int):
        b = census_bounds(cen, total)
        leaders = cen.get("leaders") if isinstance(cen.get("leaders"), dict) else {}
        rank = cen["rank"]
        # 2.3.0: a place in the top 15 is looked up again in Danbooru's own uploader report (live numbers); the report's place wins when the person is in its rows
        if rank <= TOP_CHECK:
            top_rows = reader.report_of(tag, REPORT_ROWS)
            if top_rows:
                again = place_in(top_rows, user_id, nm, count)
                if again["rank"] is not None:
                    rank = again["rank"]
        return {**out, "rank": rank, "uploaders": cen["of"], "uploaders_max": b["max"], "leaders": {str(k): v for k, v in leaders.items() if isinstance(v, int)}}
    rows = reader.report_of(tag, REPORT_ROWS)
    if not rows:
        return out
    place = place_in(rows, user_id, nm, count)
    b = uploader_bounds([r["count"] for r in rows], total)
    if cen:
        b = merge_bounds(b, census_bounds(cen, total))
    return {**out, "rank": place["rank"], "outside": place["outside"], "uploaders": b["min"], "uploaders_max": b["max"], "leaders": leaders_of(rows)}


# ----------------------------------------------------------------------------- one person


def scan_person(reader: Reader, cfg: dict, person: dict, progress: bool) -> dict:
    """Reads everything about one person and returns the body for /api/agent/scan/ingest."""
    uid = int(person["user_id"])
    name = person.get("user_name")
    if not name:
        rows = reader.json(f"/users.json?search%5Bid%5D={uid}&only=id,name&limit=1")
        u = next((r for r in rows if isinstance(r, dict) and int(r.get("id", 0)) == uid), None) if isinstance(rows, list) else None
        if not u or not u.get("name"):
            raise Gone("no_user")
        name = str(u["name"])
    nm = name_for_search(name)
    rules, defs, excluded = cfg["rules"], cfg["defs"], set(cfg["excluded"])

    rows = parse_stats_html(reader.text(f"/users/{uid}"))
    if not rows:
        raise Trouble("no_stats")
    stats = stats_from(rows)
    if stats["translated_posts"] is None:
        n = reader.count_of(f"noter:{nm}")
        if n is not None:
            stats["translated_posts"] = n
    extra = {}
    for d in defs:
        if d.get("source") == "stat":
            continue
        search = f"user:{nm} {d['req']}" if d.get("source") == "tag" else str(d.get("req") or "").replace("{name}", nm)
        n = reader.count_of(search)
        if n is not None:
            extra[d["id"]] = n

    feedback, page = [], 1
    while page <= FEEDBACK_PAGES:
        try:
            part = reader.json(f"/user_feedbacks.json?search%5Buser_id%5D={uid}&search%5Bcategory%5D=positive&only=creator_id&limit=200&page={page}")
        except Trouble:
            break
        if not isinstance(part, list) or not part:
            break
        for f in part:
            cid = int(f.get("creator_id") or 0) if isinstance(f, dict) else 0
            if cid > 0 and not any(x["id"] == cid for x in feedback):
                feedback.append({"id": cid, "name": ""})
        if len(part) < 200:
            break
        page += 1
    feedback = feedback[:300]
    for i in range(0, len(feedback), 100):
        chunk = feedback[i : i + 100]
        try:
            users = reader.json(f"/users.json?search%5Bid%5D={','.join(str(f['id']) for f in chunk)}&only=id,name&limit=100")
        except Trouble:
            break
        by_id = {int(u["id"]): str(u.get("name") or "").replace("_", " ") for u in users if isinstance(u, dict) and "id" in u} if isinstance(users, list) else {}
        for f in chunk:
            f["name"] = by_id.get(f["id"], "")

    cand = []
    uploads = stats["uploads"]
    failed = 0
    if uploads and uploads > 0:
        for cat in CATEGORIES:
            try:
                j = reader.json(
                    f"/related_tag.json?search%5Bquery%5D={quote('user:' + nm)}&search%5Bcategory%5D={cfg['category_ids'][cat]}&search%5Border%5D=Frequency&limit={cfg['related_limit'][cat]}"
                )
            except Trouble:
                failed += 1
                continue
            items = related_items(j)
            kw = {"slack": PROGRESS_SLACK} if progress else {}
            cand.extend(c for c in pick_candidates(rules, cat, items, uploads, cfg["honorary_percent"], excluded=excluded, **kw) if c["tag"] not in excluded)
        if failed >= len(CATEGORIES):
            raise Trouble("related_failed")
    cand = cand[: (MAX_VERIFY_PROGRESS if progress else MAX_VERIFY)]
    results = [evaluate_tag(reader, rules, uid, nm, c, progress, census_lookup) for c in cand]
    return {"user_id": uid, "user_name": name, "stats": stats, "extra": extra, "feedback": feedback, "tags": results, "progress": progress}


# ----------------------------------------------------------------------------- the run


def state_file(kind: str) -> Path:
    return SCRIPT_DIR / f"scan_state_{kind}.json"


def load_state(kind: str, fresh: bool) -> dict:
    f = state_file(kind)
    if fresh and f.exists():
        f.unlink()
    if f.exists():
        try:
            data = json.loads(f.read_text(encoding="utf-8"))
            if isinstance(data, dict) and isinstance(data.get("done"), list):
                return data
        except (OSError, ValueError):
            pass
    return {"kind": kind, "started": time.strftime("%Y-%m-%dT%H:%M:%S"), "done": [], "gone": [], "failed": {}}


def save_state(kind: str, state: dict) -> None:
    state_file(kind).write_text(json.dumps(state), encoding="utf-8")


def pause_for_block(why: str) -> None:
    log(f"  -> {why}. Pausing {PAUSE_MINUTES} minutes (Ctrl+C stops; run it again later to continue).")
    end = time.time() + PAUSE_MINUTES * 60
    while time.time() < end and not STOP:
        time.sleep(1)


def list_top_users(reader: Reader, cfg: dict, top: int) -> list:
    """The people with the most uploads, 100 per page, as [{user_id, user_name}]."""
    people, page = [], 1
    while len(people) < top and page <= math.ceil(top / 100) + 2 and not STOP:
        while True:
            try:
                rows = reader.json(f"/users.json?search%5Border%5D=post_upload_count&only=id,name&limit=100&page={page}")
                break
            except Blocked as e:
                pause_for_block(str(e))
                if STOP:
                    return people
        if not isinstance(rows, list) or not rows:
            break
        for u in rows:
            if isinstance(u, dict) and u.get("id"):
                people.append({"user_id": int(u["id"]), "user_name": str(u["name"]) if u.get("name") else None})
        page += 1
    return people[:top]


def run(kind: str, only, top: int, dry: bool, fresh: bool) -> int:
    core.check_settings()
    reader = Reader()
    cfg = core.server_call("POST", "/api/agent/scan/targets", {"kind": kind})
    if not cfg.get("ok"):
        raise Fatal(f"The server did not give the scan settings: {cfg.get('error') or cfg}")
    progress = kind == "verified"
    if kind == "verified":
        people = list(cfg.get("users") or [])
    else:
        listed = list_top_users(reader, cfg, top or int(cfg.get("top_users") or 1000))
        ids = [p["user_id"] for p in listed]
        skip = set()
        for i in range(0, len(ids), 500):
            r = core.server_call("POST", "/api/agent/scan/targets", {"kind": kind, "ids": ids[i : i + 500]})
            skip |= set(int(x) for x in (r.get("skip") or []))
        people = [p for p in listed if p["user_id"] not in skip]
        log(f"The top {len(listed)} uploaders: {len(listed) - len(people)} use the script (left out), {len(people)} to scan.")
    if only:
        people = [p for p in people if p["user_id"] in only]
    state = load_state(kind, fresh)
    finished = set(state["done"]) | set(state["gone"])
    todo = [p for p in people if p["user_id"] not in finished]
    log(f"{kind} scan: {len(people)} people, {len(finished & {p['user_id'] for p in people})} already done in a previous run, {len(todo)} to go.")
    done = failed = 0
    for n, person in enumerate(todo, 1):
        if STOP:
            break
        uid = person["user_id"]
        label = person.get("user_name") or f"user #{uid}"
        tries = 0
        while not STOP:
            try:
                body = scan_person(reader, cfg, person, progress)
            except Blocked as e:
                pause_for_block(str(e))
                continue
            except Gone:
                log(f"[{n}/{len(todo)}] {label}: the account does not exist any more, skipped")
                state["gone"].append(uid)
                break
            except Trouble as e:
                tries += 1
                if tries >= 3:
                    log(f"[{n}/{len(todo)}] {label}: could not be read ({e}), skipped for now")
                    state["failed"][str(uid)] = str(e)
                    failed += 1
                    break
                time.sleep(RETRY_SECONDS)
                continue
            if dry:
                held = sum(1 for t in body["tags"] if t.get("ok") and t.get("count", 0) >= lowest_for(cfg["rules"], t["category"]))
                log(f"[{n}/{len(todo)}] {label}: {len(body['tags'])} tags checked, {held} reach a minimum (dry run: nothing sent)")
            else:
                res = core.server_call("POST", "/api/agent/scan/ingest", body)
                if not res.get("ok"):
                    log(f"[{n}/{len(todo)}] {label}: the server refused the result ({res.get('error') or res.get('status')})")
                    failed += 1
                    break
                log(f"[{n}/{len(todo)}] {label}: {len(body['tags'])} tags checked, {res.get('holders', 0)} badge(s) held, {res.get('candidates', 0)} new tag(s) waiting for a badge, {res.get('removed', 0)} removed, {res.get('undecided', 0)} undecided")
                state["done"].append(uid)
            done += 1
            break
        if not dry:
            save_state(kind, state)
    complete = not STOP and not [p for p in people if p["user_id"] not in set(state["done"]) | set(state["gone"]) | {int(k) for k in state["failed"]}]
    if complete and not dry:
        core.server_call("POST", "/api/agent/scan/done", {"kind": kind})
        log(f"The {kind} scan is finished ({done} scanned, {failed} failed). The server was told.")
        state_file(kind).unlink(missing_ok=True)
    else:
        log(f"Stopped: {done} scanned in this run, {failed} failed. Run the same command again to continue.")
    return 0


def main() -> int:
    global STOP
    ap = argparse.ArgumentParser(description="Scan people for medals and tag badges from your own device (see the top of this file).")
    ap.add_argument("kind", choices=["verified", "temporary"])
    ap.add_argument("--only", help="comma separated user ids")
    ap.add_argument("--top", type=int, default=0, help="temporary: how many of the top uploaders (default: what the server says, 1000)")
    ap.add_argument("--dry-run", action="store_true", help="read everything, send nothing")
    ap.add_argument("--fresh", action="store_true", help="forget the state of a stopped run")
    args = ap.parse_args()

    def stop(*_):
        global STOP
        STOP = True
        log("Stopping after this person...")

    signal.signal(signal.SIGINT, stop)
    signal.signal(signal.SIGTERM, stop)
    only = {int(x) for x in re.split(r"[,\s]+", args.only or "") if x.isdigit()} or None
    try:
        return run(args.kind, only, args.top, args.dry_run, args.fresh)
    except Fatal as e:
        log(f"STOPPED: {e}")
        return 1


if __name__ == "__main__":
    sys.exit(main())
