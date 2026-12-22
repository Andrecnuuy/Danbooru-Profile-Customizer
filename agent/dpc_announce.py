#!/usr/bin/env python3
"""
Danbooru Profile Customizer: update announcer.

Sends ONE dmail per person (from YOUR Danbooru account) with the link to the newest script version, so you do not have to
tell everybody by hand. It uses the same .env file as dpc_agent.py (put it in the same folder) and these extra settings:

    DPC_UPDATE_LINK=https://gist.githubusercontent.com/YOU/GISTID/raw/danbooru-profile-customizer.user.js
    DPC_UPDATE_VERSION=1.3.0

It remembers who already got the dmail for a version (announce_history.txt), so you can stop it any time and run it again:
it continues where it stopped and never sends the same version twice to the same person. It also respects
MAX_DMAILS_PER_HOUR (shared with dpc_agent.py, so the passkey dmails are never starved) and pauses between dmails.

Usage:
    python dpc_announce.py --dry-run      show who would get the dmail, send nothing
    python dpc_announce.py --test         send the dmail to YOURSELF only, to see how it looks
    python dpc_announce.py                send to everybody who did not get this version yet
    python dpc_announce.py --only 123,456 only these user ids (even if they are not on the site's list)
    python dpc_announce.py --verified-only  skip people who never got a passkey
    python dpc_announce.py --resend       send again even if they already got this version's dmail
    python dpc_announce.py --no-wait      when the hourly limit is reached, stop (run it again later) instead of waiting

You can change the text: create a file "announce_message.txt" next to this script. First line = the dmail title, then an
empty line, then the text. These words are replaced: {name} {user_id} {member_no} {version} {link} {notes}.
{notes} is the content of "announce_notes.txt" (optional: a short "what is new" list written as plain text or DText).
"""
import argparse
import os
import re
import signal
import sys
import time
from datetime import datetime

import requests
from pathlib import Path

import dpc_agent as core
from dpc_agent import Fatal, log

SCRIPT_DIR = core.SCRIPT_DIR
UPDATE_LINK = core.env("DPC_UPDATE_LINK")
UPDATE_VERSION = core.env("DPC_UPDATE_VERSION")
DELAY_SECONDS = max(0.0, float(core.env("ANNOUNCE_DELAY_SECONDS") or 20))
HISTORY = Path(core.env("ANNOUNCE_HISTORY_FILE") or SCRIPT_DIR / "announce_history.txt").expanduser()
MESSAGE_FILE = SCRIPT_DIR / "announce_message.txt"
NOTES_FILE = SCRIPT_DIR / "announce_notes.txt"

STOP = False

DEFAULT_TITLE = "Danbooru customized profile: new version {version}"
DEFAULT_BODY = """Hi {name}, a new version of the Danbooru customized profile script is out (version {version}).

"Install or update it here":[{link}]
Tampermonkey will open a page with an Install / Update button. Click it and you are done: your profile and settings stay as they are.
This is the last update you will have to do by hand, the script now updates itself when a new version is released.

{notes}
If something looks wrong after updating, dmail @andrecnuuy.
"""


# ----------------------------------------------------------------------------- history (who already got which version)
# One line per event, tab separated, only ever appended to:  time  version  user_id  event  name  detail
# events: sent | failed


def history_rows() -> list:
    rows = []
    if not HISTORY.exists():
        return rows
    with open(HISTORY, "r", encoding="utf-8") as f:
        for line in f:
            p = line.rstrip("\n").split("\t")
            if len(p) >= 4 and p[2].isdigit():
                p += [""] * (6 - len(p))
                rows.append({"time": p[0], "version": p[1], "user_id": int(p[2]), "event": p[3], "name": p[4], "detail": p[5]})
    return rows


def history_append(version: str, user_id: int, event: str, name: str = "", detail: str = "") -> None:
    HISTORY.parent.mkdir(parents=True, exist_ok=True)
    clean = lambda v: re.sub(r"[\t\r\n]+", " ", str(v))
    with open(HISTORY, "a", encoding="utf-8") as f:
        f.write("\t".join([datetime.now().isoformat(timespec="seconds"), clean(version), str(user_id), event, clean(name), clean(detail)]) + "\n")


def already_got(version: str) -> set:
    return {r["user_id"] for r in history_rows() if r["version"] == version and r["event"] == "sent"}


def sent_last_hour() -> int:
    cutoff = time.time() - 3600
    n = 0
    for r in history_rows():
        if r["event"] != "sent":
            continue
        try:
            if datetime.fromisoformat(r["time"]).timestamp() >= cutoff:
                n += 1
        except ValueError:
            pass
    return n


# ----------------------------------------------------------------------------- the message


def read_template() -> tuple:
    if MESSAGE_FILE.exists():
        text = MESSAGE_FILE.read_text(encoding="utf-8").replace("\r\n", "\n").strip("\n")
        title, _, body = text.partition("\n")
        if title.strip() and body.strip():
            return title.strip(), body.strip("\n") + "\n"
        raise Fatal(f"{MESSAGE_FILE.name} must have the title on the first line, an empty line, then the text.")
    return DEFAULT_TITLE, DEFAULT_BODY


def read_notes() -> str:
    if NOTES_FILE.exists():
        notes = NOTES_FILE.read_text(encoding="utf-8").replace("\r\n", "\n").strip()
        if notes:
            return "What is new:\n" + notes + "\n"
    return ""


def fill(template: str, user: dict, notes: str) -> str:
    values = {
        "{name}": (user.get("user_name") or "there"),
        "{user_id}": str(user["user_id"]),
        "{member_no}": str(user.get("member_no") or ""),
        "{version}": UPDATE_VERSION,
        "{link}": UPDATE_LINK,
        "{notes}": notes,
    }
    out = template
    for k, v in values.items():
        out = out.replace(k, v)
    return re.sub(r"\n{3,}", "\n\n", out)


# ----------------------------------------------------------------------------- the work


def check_announce_settings() -> None:
    core.check_settings()
    if not UPDATE_LINK:
        raise Fatal("DPC_UPDATE_LINK is missing in your .env file (the link people should click to install the newest version).")
    if not UPDATE_LINK.startswith("https://"):
        raise Fatal("DPC_UPDATE_LINK must start with https://")
    if not re.fullmatch(r"\d+(\.\d+){1,3}", UPDATE_VERSION or ""):
        raise Fatal("DPC_UPDATE_VERSION is missing or not a version number like 1.3.0 (put it in your .env file).")


def load_recipients(args) -> list:
    if args.only:
        wanted = [int(x) for x in re.split(r"[,\s]+", args.only.strip()) if x.isdigit()]
        if not wanted:
            raise Fatal("--only needs user ids, for example --only 123,456")
        known = {u["user_id"]: u for u in core.server_call("POST", "/api/agent/users", {}).get("users", [])}
        return [known.get(i, {"user_id": i, "user_name": None, "member_no": None, "verified": False}) for i in wanted]
    r = core.server_call("POST", "/api/agent/users", {})
    if not r.get("ok"):
        raise Fatal(f"The server did not give the user list: {r.get('message') or r}")
    users = r["users"]
    if args.verified_only:
        users = [u for u in users if u.get("verified")]
    return [u for u in users if str(u["user_id"]) != str(core.USER_ID)]  # you do not need to dmail yourself (use --test for that)


def cmd_run(args) -> int:
    check_announce_settings()
    title_t, body_t = read_template()
    notes = read_notes()

    if args.test:
        me = {"user_id": int(core.USER_ID), "user_name": core.LOGIN, "member_no": 0}
        title, body = fill(title_t, me, notes), fill(body_t, me, notes)
        ok, _, msg = core.send_dmail(int(core.USER_ID), title, body, core.LOGIN)
        print("Test dmail sent to yourself. Check your Danbooru inbox." if ok else f"Failed: {msg}")
        return 0 if ok else 1

    recipients = load_recipients(args)
    done = set() if args.resend else already_got(UPDATE_VERSION)
    todo = [u for u in recipients if u["user_id"] not in done]
    log(f"Version {UPDATE_VERSION}: {len(recipients)} people on the list, {len(recipients) - len(todo)} already got this version, {len(todo)} to go.")

    if args.dry_run:
        for u in todo:
            print(f"  would dmail #{u['user_id']:<9} {u.get('user_name') or '(name unknown)':<28} {'verified' if u.get('verified') else 'no passkey'}")
        print("\nThat was a dry run, nothing was sent. First dmail would look like this:\n")
        if todo:
            print("TITLE:", fill(title_t, todo[0], notes))
            print(fill(body_t, todo[0], notes))
        return 0

    sent = failed = 0
    for i, u in enumerate(todo):
        if STOP:
            break
        # share the hourly limit with the agent's passkey dmails
        while not STOP:
            used = core.dmails_sent_last_hour() + sent_last_hour()
            if used < core.MAX_DMAILS_PER_HOUR:
                break
            if args.no_wait:
                log(f"Hourly dmail limit reached ({core.MAX_DMAILS_PER_HOUR}). Run the script again later to continue ({len(todo) - i} left).")
                return 0
            log(f"Hourly dmail limit reached ({core.MAX_DMAILS_PER_HOUR}); waiting 5 minutes (Ctrl+C to stop, run it again later to continue)...")
            end = time.time() + 300
            while not STOP and time.time() < end:
                time.sleep(0.5)
        if STOP:
            break

        label = f"#{u['user_id']}" + (f" ({u['user_name']})" if u.get("user_name") else "")
        title, body = fill(title_t, u, notes), fill(body_t, u, notes)
        ok, permanent, msg = core.send_dmail(u["user_id"], title, body, u.get("user_name"))
        if ok:
            sent += 1
            history_append(UPDATE_VERSION, u["user_id"], "sent", u.get("user_name") or "")
            log(f"{label}: dmailed ({sent} sent, {len(todo) - i - 1} left).")
        elif permanent:
            failed += 1
            history_append(UPDATE_VERSION, u["user_id"], "failed", u.get("user_name") or "", msg)
            log(f"{label}: could not be dmailed, skipping: {msg}")
        else:
            log(f"{label}: Danbooru is busy or down right now ({msg}). Stopping; run the script again later and it continues here.")
            return 1
        if i < len(todo) - 1 and DELAY_SECONDS:
            end = time.time() + DELAY_SECONDS
            while not STOP and time.time() < end:
                time.sleep(0.2)

    log(f"Done: {sent} dmailed, {failed} skipped." + (" Stopped early, run again to continue." if STOP else ""))
    return 0


def main() -> int:
    global STOP
    ap = argparse.ArgumentParser(description="Dmail the newest script version link to everybody")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--test", action="store_true")
    ap.add_argument("--only")
    ap.add_argument("--verified-only", action="store_true")
    ap.add_argument("--resend", action="store_true")
    ap.add_argument("--no-wait", action="store_true")
    args = ap.parse_args()

    def stop(*_):
        global STOP
        STOP = True

    signal.signal(signal.SIGINT, stop)
    signal.signal(signal.SIGTERM, stop)
    try:
        return cmd_run(args)
    except Fatal as e:
        log(f"STOPPED: {e}")
        return 2
    except requests.exceptions.RequestException as e:
        log(f"STOPPED: network problem: {e}")
        return 3


if __name__ == "__main__":
    sys.exit(main())
