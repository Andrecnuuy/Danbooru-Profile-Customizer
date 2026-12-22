#!/usr/bin/env python3
"""
Danbooru Profile Customizer: agent script.

Leave this running (Termux, a PC, a Raspberry Pi...). Every few seconds it asks your server whether somebody
requested a passkey. For each request it sends the dmail from YOUR Danbooru account, and once a day it saves a
backup of the whole database to a text file on this device. While it runs, the site tells people to expect their
passkey in 5-15 minutes; when it is not running, the site says 1-3 business days.

Usage:
    python dpc_agent.py              run forever (Ctrl+C to stop)
    python dpc_agent.py --check      test the settings in .env and exit
    python dpc_agent.py --test-dmail send a test dmail to yourself and exit
    python dpc_agent.py --once       do one round (requests, level checks, backup if due) and exit
    python dpc_agent.py --backup-now save a backup file right now and exit

Settings come from the .env file next to this script (see .env.example).
"""
import argparse
import base64
import os
import random
import re
import signal
import sys
import time
from datetime import datetime
from pathlib import Path

import requests
from dotenv import load_dotenv

SCRIPT_DIR = Path(__file__).resolve().parent
load_dotenv(SCRIPT_DIR / ".env")

# ----------------------------------------------------------------------------- settings


def env(name: str, default: str = "") -> str:
    return os.environ.get(name, default).strip()


USER_ID = env("DANBOORU_USER_ID")
LOGIN = env("DANBOORU_LOGIN")
API_KEY = env("DANBOORU_API_KEY")
SERVER = env("DPC_SERVER").rstrip("/")
ADMIN_SECRET = env("DPC_ADMIN_SECRET")
DANBOORU_BASE = (env("DANBOORU_BASE") or "https://danbooru.donmai.us").rstrip("/")

POLL_SECONDS = max(5, int(env("POLL_SECONDS") or 30))
MAX_DMAILS_PER_HOUR = max(1, int(env("MAX_DMAILS_PER_HOUR") or 20))
BACKUP_EVERY_HOURS = max(1, int(env("BACKUP_EVERY_HOURS") or 24))
BACKUP_KEEP = max(0, int(env("BACKUP_KEEP") or 30))  # 0 = never delete old backup files
RETRY_429_SECONDS = max(1, int(env("RETRY_429_SECONDS") or 60))
BACKUP_DIR = Path(env("BACKUP_DIR") or SCRIPT_DIR / "backups").expanduser()
HISTORY_FILE = Path(env("HISTORY_FILE") or SCRIPT_DIR / "request_history.txt").expanduser()

STOP = False


class Fatal(Exception):
    """Something only the owner can fix (wrong key, wrong secret...). The script stops."""


def log(message: str) -> None:
    print(f"[{datetime.now().strftime('%Y-%m-%d %H:%M:%S')}] {message}", flush=True)


def check_settings() -> None:
    missing = [
        name
        for name, value in [
            ("DANBOORU_USER_ID", USER_ID),
            ("DANBOORU_LOGIN", LOGIN),
            ("DANBOORU_API_KEY", API_KEY),
            ("DPC_SERVER", SERVER),
            ("DPC_ADMIN_SECRET", ADMIN_SECRET),
        ]
        if not value
    ]
    if missing:
        raise Fatal("These settings are missing in your .env file: " + ", ".join(missing))
    if not SERVER.startswith(("http://", "https://")):
        raise Fatal("DPC_SERVER must start with https:// (copy it from your Cloudflare Worker page).")
    if len(ADMIN_SECRET) < 24:
        raise Fatal("DPC_ADMIN_SECRET looks too short. It must be the same ADMIN_SECRET you set on the Worker.")


# ----------------------------------------------------------------------------- the request history file
# One line per event, tab separated, never rewritten (only appended to):
#   time  user_id  event  passkey  name  detail
# events: issued (passkey created) | dmailed (Danbooru accepted the dmail) | confirmed (server marked it sent) | failed
# The file contains live passkeys: keep it private.


def history_append(user_id: int, event: str, passkey: str = "", name: str = "", detail: str = "") -> None:
    HISTORY_FILE.parent.mkdir(parents=True, exist_ok=True)
    new = not HISTORY_FILE.exists()
    clean = lambda v: re.sub(r"[\t\r\n]+", " ", str(v))
    with open(HISTORY_FILE, "a", encoding="utf-8") as f:
        f.write("\t".join([datetime.now().isoformat(timespec="seconds"), str(user_id), event, clean(passkey), clean(name), clean(detail)]) + "\n")
    if new:
        try:
            os.chmod(HISTORY_FILE, 0o600)
        except OSError:
            pass


def history_load() -> list:
    rows = []
    if not HISTORY_FILE.exists():
        return rows
    with open(HISTORY_FILE, "r", encoding="utf-8") as f:
        for line in f:
            parts = line.rstrip("\n").split("\t")
            if len(parts) >= 3 and parts[1].isdigit():
                parts += [""] * (6 - len(parts))
                rows.append({"time": parts[0], "user_id": int(parts[1]), "event": parts[2], "passkey": parts[3], "name": parts[4], "detail": parts[5]})
    return rows


def delivered_but_unconfirmed(user_id: int) -> bool:
    """True when the latest passkey of this user was already dmailed (Danbooru accepted it) but the server was not told."""
    state = None
    for row in history_load():
        if row["user_id"] != user_id:
            continue
        if row["event"] == "issued":
            state = "issued"
        elif row["event"] == "dmailed" and state == "issued":
            state = "dmailed"
        elif row["event"] == "confirmed" and state == "dmailed":
            state = "confirmed"
    return state == "dmailed"


def dmails_sent_last_hour() -> int:
    cutoff = time.time() - 3600
    n = 0
    for row in history_load():
        if row["event"] != "dmailed":
            continue
        try:
            if datetime.fromisoformat(row["time"]).timestamp() >= cutoff:
                n += 1
        except ValueError:
            pass
    return n


# ----------------------------------------------------------------------------- talking to the server


def server_call(method: str, path: str, body: dict = None, raw: bool = False):
    """Calls the Worker. Retries network hiccups and rate limits; a wrong secret is fatal."""
    url = SERVER + path
    headers = {"Authorization": "Bearer " + ADMIN_SECRET, "User-Agent": f"user #{USER_ID} dpc-agent"}
    last_error = None
    for attempt in range(4):
        try:
            r = requests.request(method, url, json=body if method != "GET" else None, headers=headers, timeout=60)
        except requests.exceptions.RequestException as e:
            last_error = e
            if attempt < 3:
                time.sleep(2 + attempt * 3)
                continue
            raise
        if r.status_code == 401:
            raise Fatal("The server refused the secret. DPC_ADMIN_SECRET must be exactly the ADMIN_SECRET of the Worker.")
        if r.status_code == 429 and attempt < 3:
            wait = min(120, int(r.headers.get("retry-after", "10") or 10))
            log(f"Server asked us to slow down, waiting {wait}s...")
            time.sleep(wait)
            continue
        if r.status_code >= 500 and attempt < 3:
            time.sleep(3 + attempt * 5)
            continue
        if raw:
            r.raise_for_status()
            return r
        try:
            data = r.json()
        except ValueError:
            raise RuntimeError(f"Server answered HTTP {r.status_code} with something that is not JSON (is DPC_SERVER the right address?)")
        return {"status": r.status_code, **data} if isinstance(data, dict) else {"status": r.status_code}
    raise RuntimeError(f"Could not reach the server: {last_error}")


# ----------------------------------------------------------------------------- talking to Danbooru (same style as the uploader script)


def danbooru(method: str, path: str, **kwargs) -> requests.Response:
    headers = {"User-Agent": f"user #{USER_ID}"}
    last = None
    for attempt in range(3):
        try:
            r = requests.request(method, DANBOORU_BASE + path, auth=(LOGIN, API_KEY), headers=headers, timeout=60, **kwargs)
        except requests.exceptions.RequestException as e:
            last = e
            if attempt < 2:
                log(f"  -> Network/timeout hiccup ({e}), retrying {attempt + 1}/3 in 5s...")
                time.sleep(5)
                continue
            raise
        if r.status_code == 429 and attempt < 2:
            log(f"  -> Danbooru rate limit (429), waiting {RETRY_429_SECONDS}s before retrying...")
            time.sleep(RETRY_429_SECONDS)
            continue
        return r
    raise RuntimeError(f"Danbooru request failed: {last}")


def summarize(text: str) -> str:
    cleaned = text.strip()
    if not cleaned:
        return "(empty response)"
    if cleaned.startswith("<!DOCTYPE") or cleaned.startswith("<html"):
        m = re.search(r"<title>(.*?)</title>", cleaned, re.IGNORECASE | re.DOTALL)
        return f"HTML page: {m.group(1).strip()}" if m else "HTML error page (proxy or timeout)"
    return cleaned[:300]


def lookup_user(user_id: int):
    """Returns (info, problem). info = {name, level, level_string, banned}; problem = None, 'gone' or a text for retrying later."""
    r = danbooru("GET", f"/users/{user_id}.json")
    if r.status_code == 404:
        return None, "gone"
    if r.status_code in (401, 403):
        raise Fatal(
            f"Danbooru refused the login (HTTP {r.status_code}). Check DANBOORU_LOGIN and DANBOORU_API_KEY. "
            "If the key has limited permissions, it must allow sending dmails and looking up users."
        )
    if r.status_code != 200:
        return None, f"Danbooru answered HTTP {r.status_code}: {summarize(r.text)}"
    try:
        u = r.json()
    except ValueError:
        return None, "Danbooru answered with something that is not JSON"
    return {"name": u.get("name"), "level": u.get("level"), "level_string": u.get("level_string"), "banned": bool(u.get("is_banned"))}, None


def send_dmail(user_id: int, title: str, body: str, name: str = None):
    """Returns (ok, permanent, message). Addresses the dmail by user id; if Danbooru rejects that, tries the name."""
    attempts = [{"dmail[to_id]": str(user_id)}]
    if name:
        attempts.append({"dmail[to_name]": name.replace(" ", "_")})
    msg = ""
    for i, recipient in enumerate(attempts):
        r = danbooru("POST", "/dmails.json", data={**recipient, "dmail[title]": title, "dmail[body]": body})
        if r.status_code in (401, 403):
            raise Fatal(
                f"Danbooru refused to send the dmail (HTTP {r.status_code}). Check that your API key has the permission "
                "that allows sending dmails (Danbooru -> your account -> API keys)."
            )
        if 200 <= r.status_code < 300:
            return True, False, ""
        msg = f"Danbooru answered HTTP {r.status_code}: {summarize(r.text)}"
        if r.status_code == 429 or r.status_code >= 500:
            break  # not about the recipient, do not try another way
    return False, 400 <= r.status_code < 500 and r.status_code != 429, msg


# ----------------------------------------------------------------------------- the work


def handle_pending(item: dict, budget: list) -> None:
    uid = int(item["user_id"])
    if budget[0] <= 0:
        return
    label = f"user #{uid}" + (f" ({item.get('user_name')})" if item.get("user_name") else "")

    info, problem = lookup_user(uid)
    if problem == "gone":
        log(f"{label}: no such Danbooru user, skipping.")
        history_append(uid, "failed", detail="no such Danbooru user")
        server_call("POST", "/api/agent/failed", {"user_id": uid, "error": "No Danbooru user has that ID.", "permanent": True})
        return
    if problem:
        log(f"{label}: could not look the account up ({problem}), will retry.")
        return
    if info["banned"]:
        log(f"{label}: account is banned, skipping.")
        history_append(uid, "failed", name=info["name"] or "", detail="banned")
        server_call("POST", "/api/agent/failed", {"user_id": uid, "error": "That account is banned.", "permanent": True})
        return

    issued = server_call("POST", "/api/agent/issue", {"user_id": uid})
    if not issued.get("ok"):
        log(f"{label}: server would not issue a passkey ({issued.get('message')}).")
        return
    passkey = issued["passkey"]
    history_append(uid, "issued", passkey, info["name"] or "", f"member #{issued.get('member_no')}")

    ok, permanent, msg = send_dmail(uid, issued["subject"], issued["body"], info["name"])
    if not ok:
        log(f"{label}: dmail failed: {msg}")
        history_append(uid, "failed", passkey, info["name"] or "", msg)
        server_call("POST", "/api/agent/failed", {"user_id": uid, "error": msg, "permanent": permanent})
        return
    history_append(uid, "dmailed", passkey, info["name"] or "")
    budget[0] -= 1
    log(f"{label}: passkey dmailed (member #{issued.get('member_no')}).")
    confirm(uid, info)


def confirm(uid: int, info: dict) -> None:
    server_call("POST", "/api/agent/sent", {"user_id": uid, "name": info.get("name"), "level": info.get("level"), "level_string": info.get("level_string")})
    history_append(uid, "confirmed", name=info.get("name") or "")


def handle_issued(item: dict, budget: list) -> None:
    """A passkey the server issued earlier but never heard 'sent' for (the script was stopped half-way)."""
    uid = int(item["user_id"])
    if delivered_but_unconfirmed(uid):
        info, problem = lookup_user(uid)
        log(f"user #{uid}: the dmail had already gone out, confirming to the server.")
        confirm(uid, info or {})
        return
    # Never delivered as far as this device knows: make a fresh passkey and send it.
    handle_pending(item, budget)


def handle_level_check(uid: int) -> None:
    info, problem = lookup_user(uid)
    if problem == "gone":
        server_call("POST", "/api/agent/level", {"user_id": uid})
        return
    if problem:
        return
    server_call("POST", "/api/agent/level", {"user_id": uid, "name": info["name"], "level": info["level"], "level_string": info["level_string"]})
    log(f"user #{uid}: level refreshed ({info['level_string']}).")


def run_round(bye: bool = False) -> dict:
    work = server_call("POST", "/api/agent/poll", {"bye": bye} if bye else {})
    if not work.get("ok"):
        raise RuntimeError(f"Unexpected answer from the server: {work}")
    if bye:
        return work
    budget = [max(0, MAX_DMAILS_PER_HOUR - dmails_sent_last_hour())]
    for item in work.get("issued", []):
        if STOP:
            break
        handle_issued(item, budget)
    for item in work.get("pending", []):
        if STOP:
            break
        if budget[0] <= 0:
            log(f"Hourly dmail limit reached ({MAX_DMAILS_PER_HOUR}), the rest waits for the next hour.")
            break
        handle_pending(item, budget)
    for uid in work.get("level_checks", []):
        if STOP:
            break
        handle_level_check(int(uid))
    return work


# ----------------------------------------------------------------------------- backups


def newest_backup_time() -> float:
    if not BACKUP_DIR.exists():
        return 0.0
    times = [p.stat().st_mtime for p in BACKUP_DIR.glob("dpc-backup-*.txt")]
    return max(times) if times else 0.0


def backup_if_due(force: bool = False) -> None:
    if not force and time.time() - newest_backup_time() < BACKUP_EVERY_HOURS * 3600:
        return
    r = server_call("GET", "/api/agent/backup", raw=True)
    text = r.text
    if not text.startswith("DPC1."):
        raise RuntimeError("The server's backup answer looks wrong, not saving it.")
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    target = BACKUP_DIR / f"dpc-backup-{datetime.now().strftime('%Y-%m-%d')}.txt"
    tmp = target.with_suffix(".tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, target)
    log(f"Backup saved: {target} ({len(text) // 1024 + 1} KB, {r.headers.get('x-dpc-profiles', '?')} profiles)")
    if BACKUP_KEEP:
        for old in sorted(BACKUP_DIR.glob("dpc-backup-*.txt"))[:-BACKUP_KEEP]:
            old.unlink()


# ----------------------------------------------------------------------------- commands


def cmd_check() -> None:
    check_settings()
    r = requests.get(DANBOORU_BASE + "/profile.json", auth=(LOGIN, API_KEY), headers={"User-Agent": f"user #{USER_ID}"}, timeout=60)
    if r.status_code != 200:
        raise Fatal(f"Danbooru refused the login (HTTP {r.status_code}). Check DANBOORU_LOGIN and DANBOORU_API_KEY.")
    me = r.json()
    print(f"Danbooru login works: {me.get('name')} (id {me.get('id')}).")
    if str(me.get("id")) != str(USER_ID):
        print(f"WARNING: DANBOORU_USER_ID is {USER_ID} but this key belongs to user {me.get('id')}.")
    s = requests.get(SERVER + "/api/status", timeout=60).json()
    print(f"Server reachable: mode={s.get('mode')}, passkey verification={s.get('verification')}.")
    server_call("POST", "/api/agent/poll", {"check": True})
    print("Server accepted the admin secret.")
    print(f"History file: {HISTORY_FILE}\nBackup folder: {BACKUP_DIR}\nAll good. Run the script without options to start.")


def cmd_test_dmail() -> None:
    check_settings()
    ok, _, msg = send_dmail(int(USER_ID), "dpc agent test", "This is a test dmail from your Profile Customizer agent script. Dmail sending works.", LOGIN)
    print("Test dmail sent to yourself, check your Danbooru inbox." if ok else f"Failed: {msg}")


def main() -> int:
    global STOP
    ap = argparse.ArgumentParser(description="Profile Customizer agent")
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--test-dmail", action="store_true")
    ap.add_argument("--once", action="store_true")
    ap.add_argument("--backup-now", action="store_true")
    args = ap.parse_args()

    try:
        if args.check:
            cmd_check()
            return 0
        if args.test_dmail:
            cmd_test_dmail()
            return 0
        check_settings()
        if args.backup_now:
            backup_if_due(force=True)
            return 0

        def stop(*_):
            global STOP
            STOP = True

        signal.signal(signal.SIGINT, stop)
        signal.signal(signal.SIGTERM, stop)

        log(f"Agent started. Polling {SERVER} every {POLL_SECONDS}s. Press Ctrl+C to stop.")
        failures = 0
        while not STOP:
            try:
                run_round()
                backup_if_due()
                failures = 0
            except Fatal:
                raise
            except Exception as e:  # network down, server hiccup: keep going
                failures += 1
                log(f"Problem: {e}. Retrying...")
            if args.once:
                break
            wait = POLL_SECONDS if failures == 0 else min(300, POLL_SECONDS * (2 ** min(failures, 4)))
            end = time.time() + wait + random.uniform(0, 3)
            while not STOP and time.time() < end:
                time.sleep(0.5)
        try:
            run_round(bye=True)
            log("Stopped. The site now shows that nobody is sending passkeys right now.")
        except Exception:
            pass
        return 0
    except Fatal as e:
        log(f"STOPPED: {e}")
        return 2
    except requests.exceptions.RequestException as e:
        log(f"STOPPED: network problem: {e}")
        return 3


if __name__ == "__main__":
    sys.exit(main())
