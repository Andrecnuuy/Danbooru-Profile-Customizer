# Danbooru Profile Customizer: setup guide (version 2.3.1)

This guide is **cumulative**: it takes you from what is live now (2.3.0, or anything older) straight to 2.3.1, and keeps everything you need for daily use.
Nothing here needs you to fix things later: the server keeps running on its own. Passkeys can be sent by a small script on your phone,
by you in `/database`, or (new, optional) by the Worker itself.


## Start here: updating to 2.3.1

2.3.1 only fixes problems and adds no features. It goes straight over 2.3.0. (Coming from something older? Do the 2.3.0 steps below as well, with these files.)
There is no new cron trigger, no new setting and no database change.

1. **Backup.** `/database` -> **Backup** -> **Download backup file**.
2. **Worker** (Part 1): paste the whole new `worker.js` and **Deploy**. Open `/database` once and check that you can log in and the tabs have their data.
3. **Script** (Part 10): in your gist select everything and paste the new script (`@version` 2.3.1). People get it by themselves within about a day.

**What 2.3.1 fixes**

* **Pictures and music that cannot be checked** (the post or asset is gone, hidden or does not answer) are now blurred until clicked, or show the music warning. Before, they were shown as if they were safe. This includes posts and assets embedded in bios and comments. Pictures without a source look the same as before.
* **Nobody can lock you or a member out any more.** Failed logins are counted per address only. The limits per address are the same.
* **Reading a profile no longer writes to the database every time.** Those writes could use up the free Cloudflare plan's daily limit and take every profile offline until midnight UTC.
* **A restore that fails** no longer leaves the site partly empty, and `/database` says what was and was not restored.
* **Download full export** on the Backup tab works again.

## Updating to 2.3.0 in one go

2.3.0 goes straight over **2.2.2** (the last version you pushed), and over anything older too (the old steps are kept below, under "Older update notes").
Do these steps in this order, in the same sitting (about 15 minutes). **Worker first, script second.** There is **no new cron trigger**: the two you already have (daily and every minute) are enough. The new tables and the few new columns create themselves on the first request; nothing is deleted or converted.

1. **Backup.** `/database` -> **Backup** -> **Download backup file**. (The census and the approval state of big tags are not part of backups, because the census is derived data: the bot makes it again by itself. Badge requests, votes and the voted-out tags are in the backup.)
2. **Worker** (Part 1): paste the whole new `worker.js` and **Deploy**. Open `/database` once and check the old tabs have their data.
3. **Script** (Part 10): in your gist select everything and paste the new script (`@version` 2.3.0). Install it on your own phone and look at: your profile, somebody else's profile, a profile with tag badges, the navigation bar (version button), **Badge Requests**.
4. **In `/database`**, once, in this order:
   * **Badges -> Tag badge rules**: general now shows **200 / 0.1 % / Added on top** (see "The general-tag rule" below). If you ever changed those numbers yourself, they were left as you saved them: set them by hand if you want the new rule.
   * Switch the **Badge scan** bot on (if it is off). Then press **Re-grade all badges** once (see "Re-grade" below). It tells you how many people it queued for a quick live check.
5. **Dmail everybody** (Part 11): `DPC_UPDATE_VERSION=2.3.0` in the agent's `.env`, then `--dry-run`, `--test`, the real run. The text for the dmail is at the end of Part 13.

**What 2.3.0 adds and fixes** (the details per item are in Part 13 under 2.3.0):

* **Ranks.** A tie no longer pushes somebody down ("top 1 shown as top 3"): the place is 1 + the number of OTHER uploaders with strictly more. A person's own count is left out of the ranking they are compared with. A place in the **top 15** is double-checked against Danbooru's own uploader report in the bot scan. The **leaderboard** on `/uploaders` loads again (it was my 2.2.2 mistake) and has previous / next / jump-to-page.
* **Which tags can be badges.** A **general or meta** tag with **20,000 posts or more** is only counted after you approve it (or after the vote below). Everybody can ask for it: **Request to be made a badge** (a vote runs 7 days; a tag of 20,000 to 99,999 posts needs a score of 3, 100,000 or more needs 10). A tag **you** took out (or said no to) needs a score of 10 within 7 days to come back; one the people voted out needs 2. The badge request list has **vote icons** (up / neutral / down), a **Who voted** window, and the admin list has **groups and filters**.
* **Re-grade** (the admin button) and the **honorary** fix: somebody who has the normal requirement AND more than a third of a tag keeps a normal badge and gets a **purple glow**; an honorary badge is only for people below the normal requirement.
* **The general-tag rule.** A general badge needs **200 uploads plus 0.1% of all the posts of the tag** (before: the bigger of 300 and 0.2%). 2boys (about 500,000 posts) needs 700 uploads instead of 1,000.
* **Names and comments.** Names are in **Danbooru's own colours by default** (the level gradient is an opt-in); rank colours also in the script's windows; **DText in comments** (bold, links, quotes ...) with a **Preview** button.
* **Medals.** A **public medal board** (every medal, how many people reached each level, **Reveal holders** in Badge Requests; people can hide their medals). The medal editor has help text, a **Preview**, a starter description and `{name}` in names and descriptions. Medal and badge icons in `/database` load through the Worker when Danbooru's image host will not show them to the page.
* **Pictures.** Animated **WebP, APNG and GIF** pictures (up to 2 MiB) are kept as profile pictures and icons.
* **Failing tags.** The tags that failed about 50 times in a row ("danbooru_500") are read in **slices** now (reason: see Part 9, it is an inference).
* **Faster look.** The script starts at **document-start** and paints names (and the rank colours) before the page is drawn, with the last known colours (**instant load, phase 1**). Phases 2 to 5 of the idea are not built on purpose: see Part 9.

**Who needs to do anything**

* People on 2.2.2 get 2.3.0 by themselves within about a day. **Old scripts keep working with the new Worker** (they keep the old behaviour: no medal board, no new request button, the old general rule on their side).
* The Worker must be deployed **before** the new script reaches people (the new script asks for things only the new Worker has; it falls back quietly on an old Worker, but then shows nothing new).

**What the update does to your data:** nothing is deleted. One setting is changed once: the general tag rule moves from the old default numbers to the new ones **only if you never changed it** (the admin page shows what is in force).

**Re-grade, what it does and does not do** (for badges that were ranked wrong, or use the old 1% rule)

* In the first 2.3.0 build the button only judged the **saved numbers** again (tier and honorary mark) and left everything else alone: it did **not** fix wrong places, and an old "1% of the posts" badge stayed as it was. That was not what you wanted, so it now has a second step.
* **Step 1 (as before):** every held badge is judged again from its saved count, total, place and uploaders with today's rules. Nothing is ever taken away.
* **Step 2 (new):** for every badge that was last written **before the first Re-grade** of the new Worker, the place is worked out again from the tag's finished ranking (the census), with the same rule as the bot (tie rule, own count left out):
  * a badge **not in the top 15** is corrected on the spot (tier, place, number of uploaders);
  * a place **in the top 15**, an old **1% badge**, and a badge **the ranking no longer supports** are **not changed here**: those people are put into a small **priority scan** that runs before the big 3-week round, and the live numbers decide (the bot corrects the old 1% badge to its real tier, or removes it if it really does not hold; the top 15 are checked against Danbooru's own report);
  * a badge **somebody claimed themselves** that differs is only counted: their own script checks their badges about twice a day and sends the right numbers, and the bot never overwrites a person's own claim;
  * people **without the script** (met only by the bot) are counted; the next temporary scan or their own script corrects those.
* The scan bot must be **on** for the priority scan; if it is off the result line says so, and you press the button again after switching it on. It is safe to press as often as you like.
* Without the button, the bot would still have corrected everything within 3 weeks (its normal round) or when you press **Scan again** for everybody.

## Older update notes: updating to 2.2.2 in one go

Your 15 or so users are on **2.1.0** (round 2). 2.2.2 is built to go straight over it, and over anything older too (the old steps for that are kept in Part 13).
Do these steps in this order, all in the same sitting (about 25 minutes). **Worker first, cron trigger second, script third.** The scan bot (the big new thing) starts **OFF**, so nothing changes for anybody until you switch it on.

**2.2.1 is 2.2.0 plus the uploader census** (a second bot job that counts the uploaders of a tag, so a place beyond 100 can be proven), a **version button** in the navigation bar, and a **read-only switch** for maintenance. If you already installed 2.2.0 yourself to test it, 2.2.1 goes straight over it with the same steps (Worker, then script). Both new bots start **OFF**. Parts 15 (census) and 16 (read-only) explain them; "What is new in 2.2.1" in Part 2 lists everything.

**Already on 2.2.1 (since yesterday)? 2.2.2 is a repair step on top of it: Worker first, script second, no new cron trigger.** It does not touch your data. What it fixes and adds (details in Part 13 under 2.2.2, and in Parts 14 and 15):

* **The badge scan stuck at "0 of 46 people".** I could not look at your live Worker, so this is what the code shows, not something I watched: (1) any "too many requests" answer that the **uploaders scan** got put the **whole** bot to sleep for 30 minutes, and one person needs about 150 to 250 requests, so the badge scan got about 10 requests per half hour and never finished anybody; (2) the uploaders scan took turns between about 40 tags instead of finishing one, so it ran into that wall again and again and a tag was given up after 5 tries; (3) a person who qualified for a tag by number of posts but whose place nobody had counted could never be finished, because the tag was only queued when Danbooru's uploader report could be read, and your Worker probably cannot read it (it is anonymous). All three are changed (below). If the scan is still stuck after the update, the new **What it is doing** card on the Badge scan tab says exactly where.
* **The two scans take turns now**, a whole minute each, never both at once, and each one rests on its own when Danbooru holds it back. The uploaders scan reads **one tag at a time**, slowly if need be, and **never gives up** (it rests 1, 2, 4, 8, 16, 32 minutes, then 1 hour, and continues where it stopped, nothing is counted twice). Tags that 2.2.1 marked **failed** resume by themselves the first time the new Worker runs.
* **The two scans help each other (self-sustaining).** When the badge scan meets a person whose number of posts is enough for a badge but nobody has counted that tag's uploaders yet, it puts the person on a **waiting list**, asks the uploaders scan to count that tag **first**, and the minute the tag is counted the person is checked again from the finished count, with no extra Danbooru requests. No more waiting 3 weeks.
* **The leaderboard.** When a tag finishes, its **top 100 uploaders** are made from the count itself (no uploader report needed), and their names are looked up afterwards (up to 100 names per request). Tags counted by 2.2.1 get theirs filled in from the saved counts. While it is not there, the pages say so in plain words instead of "has not been read yet".
* **Tabs renamed:** **Scan bot** is now **Badge scan**, **Uploaders** is now **Uploaders scan**. The settings have plain-words explanations. New buttons: **Try now** (continue a resting tag at the next minute), **Start over** (throw the count away), **Count anyway** (a tag with more than 1,000,000 posts is not read by itself; this allows it, it can take many hours).
* **More medal data.** In *New medal* the "data from the user's profile" list now has **every number of the statistics table** (deleted posts, favorites, votes, favorite groups, post/note/wiki/artist/commentary/pool changes, forum posts, comments and posts commented on, appeals, flags, positive/neutral/negative feedback), **past names (how many)** and the **user level as a number** (Member 1, Gold 2, Platinum 3, Builder 4, Contributor 5, Approver 6, Moderator 7, Admin 8, Owner 9). Only people on the new script (or scanned by the bot) have these numbers; for them the numbers arrive the next time the script reads their own profile.
* **Order your badges.** *Customize Profile* has a new **Order of the badges** section: inside each type (medals, tag badges, feedback badges) every badge has up and down arrows; **Usual order** puts it back. The types stay separate.

**Before you start**

1. Take a backup. In `/database` -> **Backup** press **Download backup file**, or run `python dpc_agent.py --backup-now`. Keep that file; it is your way back.
2. Do not touch `PASSKEY_PEPPER` or `ADMIN_SECRET`, and do not change the two database bindings. Nothing needs to be run in the D1 console.

**The update**

3. **Worker** (Part 1): paste the whole new `worker.js` into the editor and **Deploy**. The new tables and the few new columns create themselves on the first request; nothing is deleted or converted.
4. **Add the second cron trigger.** The scan bot is woken by a trigger that fires **every minute**, next to the daily one you already have. In Cloudflare: Workers & Pages -> your Worker -> **Settings -> Trigger Events** (the screen is called *Triggers* in some versions) -> **Cron Triggers** -> **Add** -> `* * * * *`. Leave `0 3 * * *` where it is. (I could not open the Cloudflare screens from here, so the names may differ a little. If you skip this step everything keeps working, only the bot never runs. The free plan allows it.)
5. **Look around**: open `https://YOUR-WORKER/database`, log in. The old tabs must have their data. New: a **Badge scan** tab (it says **off**) and an **Uploaders scan** tab, a **Tag badge rules** box and a **Tags that are not badges** box in **Badges**, an **Approve now** button on every open badge request, a **Look** choice in the medal editor, and an **Unc** medal in the medal list. Open a profile in the browser: it still shows (old script, new Worker).
6. **Script** (Part 10): in your gist **select everything and paste the new script**. It already has your `@updateURL` / `@downloadURL` and Worker address in it; `@version` is 2.2.2, higher than the live one. Install it on your own phone and check: your profile, somebody else's profile, the **Profile Customizer** button in the navigation bar (it rolls the other buttons out), *Customize Profile* opens, a save works.
7. **Dmail everybody** (Part 11): `DPC_UPDATE_VERSION=2.2.2` in the agent's `.env`, then `--dry-run`, `--test`, and the real run. A new text for the dmail is at the end of Part 13.
8. **Then, when you are ready, start the scan bot** (Part 14). Everything about it is optional and reversible.

**Who needs to do anything**

* People on **2.1.0** or **2.2.1** get 2.2.2 by themselves within about a day (Tampermonkey checks once a day). The dmail is just to tell them.
* **Old scripts keep working with the new Worker**: they just do not show the new things. There are two honest exceptions. (a) The old "at least 1% of the posts" tag badge rule is gone; an old script that tries to claim a badge with it is told to update the script, and the badges that exist with it stay until their owner's new script re-checks them. (b) An old script has no birthday field, and a profile is saved as a whole, so a save from an old script removes a public birthday that was set with the new one. Tell people to update.
* People on **1.2.0 or older** must install once through the link in the dmail (as before).

**What the update does to your data:** nothing is deleted or converted. Profiles, passkeys, requests, grants, medals, assets, badges and votes stay as they are. New tables are added next to them, and one new column (`medal_defs.effect`, `tag_holders.uploaders`, ...) is added by itself.

**If something is clearly broken**

* *Worker:* Cloudflare keeps the earlier versions of the Worker (Workers & Pages -> your Worker -> **Deployments**), and you can roll back there, or paste the old `worker.js` again. The new tables stay in the database and the old code ignores them; nothing is lost. Remove the minute trigger too if you roll back (the old code would just do a little useless housekeeping every minute).
* *Bot:* switch it off in **Badge scan** (one button). It stops within a minute.
* *Script:* nobody can push a version down. Fix it and release the next number (2.2.3) through the gist.
* *Data:* restore the backup from step 1 (Part 7).

**What I tested here and what I could not**

* Tested: the full Worker (349 tests, including an old database that gets every new table and column by itself, a backup roundtrip with the new tables, the scan bot and the uploader census against a pretend Danbooru, read-only mode, the new-member scan in both passkey modes, votes, comments and birthdays), the Python scan tool against a fake Worker and a fake Danbooru (its numbers are compared with the server's own functions), and every feature of the script on a copy of Danbooru's pages (301 tests across 17 script suites, plus 98 browser layout scenarios on desktop, phone and 50% zoom with window resizes, and a real-browser look at every `/database` tab).
* **Not tested** (I cannot reach these from here): the real Danbooru pages and API (the exact answers, rate limits and bot protection; the scan was built from Danbooru's documented endpoints and has never talked to the real one), Firefox on Android itself, the real Cloudflare deploy and cron trigger, whether Danbooru lets the Worker read its pages at all (see Part 14: the Python tool exists for the day it does not), **the party hat and the unc medal pictures** (Danbooru's picture server is blocked from here, so I positioned the hat with a stand-in image; see the birthday notes in Part 2 for how to tune it), and the confetti on a real phone (I watched it in a real browser and compared it with your reference video, frame by frame, but not on Android). **New in 2.2.1:** whether the free plan's 10 ms of CPU per run and its daily database write limit are enough for a busy census (Part 15), Danbooru's `order:id id:>N`, `only=` and `-user:name` searches on the real site, the Gold-only second report request (places 101 to 150), and whether GitHub honours the `Range` header and what Tampermonkey asks the first time the version button looks at your gist (Part 10). **New in 2.2.2:** the real reason the badge scan stood still (Part 9), whether the Worker can read the uploader report, the name lookup (`/users.json?search[id]=`), the label of the previous-names row on Danbooru's profile page, and how the two scans share a minute under the real Cloudflare limits.

---

## What changed and why

Danbooru has blocked requests that come from Cloudflare Workers, so for a long time the server could not send the passkey dmails by itself. The design since then:

| Who | Does what |
|---|---|
| **Someone who wants a profile** | Presses "Request a passkey" in the userscript. The site tells them how long to expect (a minute or two with automatic passkeys on, 5-15 minutes while your agent script runs, 1-3 business days when nothing runs). |
| **Your agent script** (`dpc_agent.py`, on your phone) | Notices the request within seconds, checks the account exists, dmails the passkey from your real account, records it in a text file, and saves a daily backup. Still works exactly as before. |
| **The Worker itself** (new in 2.0.0, only if you switch it on, Part 12) | Does what the agent does, from the server: makes the passkey, dmails it, marks it sent, reads the person's level. If Danbooru refuses (bot protection, rate limit) it **switches itself back to manual** and the requests wait for you or the agent. |
| **You, in `/database`** | Log in as **The_Chaplain**. You see the request list with "sent" labels, can send a passkey by hand when nothing else is running, edit profiles, undo changes, and turn passkey checking off entirely. |
| **Verified members** (their passkey dmail was sent) | Log in to `/database` with user ID and passkey. They can browse everyone's setup (read-only) and edit **their own** profile fields. |
| **Everybody else** | While verification is off they can log in with just their user ID to browse, read-only. They cannot edit anything, not even their own setup. |

**Do I make a new Worker?** No. Update the one you already have (same URL, same two databases, same secrets). The new
tables are created automatically the first time the new code runs. You do not run any SQL.

---

## Part 1. Update the Worker (5 minutes)

1. Cloudflare dashboard → **Workers & Pages** → `danbooru-profile-customizer` → **Edit code**.
2. Select everything in the editor, delete it, paste the whole content of the new **`worker.js`**, press **Deploy**.
3. Go to **Settings → Variables and Secrets** and add:

   | Name | Type | Value |
   |---|---|---|
   | `ADMIN_SECRET` | **Secret** | 32 random characters (see below). This is your "master passkey". |
   | `CONTACT_DISCORD` | Text (optional) | Your Discord name, shown in the "still no passkey after 3 days" message. |
   | `NOTIFY_URL` | Secret (optional) | A phone notification address (see Part 6). |
   | `ADMIN_NAME` | Text (optional) | Only if you want another name than `The_Chaplain`. |
   | `BOT_USERNAME` | Text (optional) | Only for **automatic passkeys** (Part 12): the Danbooru login name of the account the dmails are sent from. |
   | `BOT_API_KEY` | **Secret** (optional) | Only for automatic passkeys: an API key of that account that may create dmails. |

   Leave **`PASSKEY_PEPPER` exactly as it is.** Changing it makes every existing passkey stop working.
   `BOT_USERNAME` and `BOT_API_KEY` are only needed for **automatic passkeys** (Part 12, optional, off by default). If your Worker
   still has the old ones from the first design, they are simply not used until you switch automatic passkeys on; if that key was ever
   shown in a chat, make a new one then (Part 12) and revoke the old one on Danbooru. Do **not** set `VERIFY_MODE=bot`: that is the
   very first design (the Worker sends everything and nobody can send by hand) and it is still in the code only for old setups.
4. The daily cron trigger (`0 3 * * *`) stays. It does housekeeping, and (only if automatic passkeys are on) gives waiting requests another try. **New in 2.2.0: a second trigger that fires every minute** (`* * * * *`) for the scan bot; add it as described in "Start here" step 4 (it is already in `wrangler.toml` for people who deploy with `wrangler`). The two database bindings and the secrets stay as they are.

**Making the 32-character secret** in Termux:

```
python3 -c "import secrets,string;print(''.join(secrets.choice(string.ascii_letters+string.digits) for _ in range(32)))"
```

Copy the result into `ADMIN_SECRET` **and** into your agent's `.env` (Part 3), and save it in a password manager.
It must be at least 24 characters or the server refuses to use it.

**Check:** open `https://YOUR-WORKER/database`. You should see a login page. Log in with the name `The_Chaplain` and your
secret. The old `/admin` address just redirects there.

## Part 2. The userscript

Open the userscript in Tampermonkey, replace everything with the new **`danbooru-profile-customizer.user.js`**, and set
`CONFIG.SERVER` to your Worker address (it is already set in the copy you get from me; if you ever paste a copy with `YOUR-SUBDOMAIN` in it,
put your address there). Version is now **2.2.2**. For everybody else it arrives through your gist (Part 10).

What each version added is in **Part 13** (so you can answer questions); the single list to send to your users is at the end of Part 13.

**What is new in 2.2.1** (on top of 2.2.0, from your tests of it). In groups:

*Places in a tag (the census)*

* A second bot job, the **census**, reads **all** posts of a tag from the oldest to the newest, takes each post's uploader and builds the full ranking of that tag's uploaders. It is switched on separately in the **Uploaders** tab (Part 15), and the result is public: the page `/uploaders` on your Worker lists every counted tag with its top 100 uploaders and a small "your place" calculator.
* The script and the bots now take a person's **place and the number of uploaders from the census** when a finished one exists (top 1% / 5% is proven against the real number of uploaders). Without a census, the uploader report is read **only down to place 100** (the long report with many exclusions is gone: it cannot work for big tags). A place beyond 100 that the report cannot show is "outside" and is **not** given a top 1% / 5% badge (and nothing is taken away).
* In the **Tag badges** editor every badge you hold has a **Refresh rank** button: it reads Danbooru's report again, right now, in your browser (places 1 to 100, and for Gold+ accounts places 101 to 150 with a second request that leaves the first 50 uploaders out), so you do not have to wait for the bot. If Danbooru refuses the second request the script stops asking for a day.

*The navigation bar*

* A small **version button** ("v2.2.1") next to the Profile Customizer group. When a newer script exists it turns orange ("v2.2.1 → 2.3.0"); its little window shows your version, the newest version, an **Update** link (the plain update address of your gist, so it always installs the newest copy) and **Check again**. The newest version is read from the top of the script in your gist, at most every 6 hours; with the script switched off it asks nothing.

*Maintenance*

* **Read-only mode** (button in the top bar of `/database`, admin only): while it is on, nothing can be changed from the script or from the site, reading keeps working, a banner shows on the site, the bots pause. Part 16.

**What is new in 2.2.0** (round 3: the scan bot, tag badge rules, votes, comments, the birthday). In groups:

*The navigation bar*

* **One button, "Profile Customizer".** The script's buttons (Customize Profile, Profile Script, Badge Requests, Comments, Report, Edit this profile) are now inside one group button that rolls them out to its side when pressed and folds them in again after a pick. Danbooru's own API link stays outside, and so does the music player of a profile (a play button inside a closed menu would be no use).
* **Badge Requests (3)**: the button shows how many votes are open (asked from the server at most every 5 minutes; nothing is asked while the script is switched off). The same number is on the group button and on the "Update requests" tab.

*Tag badge rules* (the same rules in the script, the bot, the Python tool and the Worker; you can change the numbers in `/database` -> Badges -> **Tag badge rules**)

* Badges are in **sections by category** (artist, copyright, character, general, meta); the ones earned by being a big part of a small tag (**honorary**) come first, in front of all the others, then top 1, top 3, top 10, top 1%, top 5%.
* A normal badge needs **uploads of the tag** (per-category minimum: artist 100, copyright 1000, character 150, general 300, meta 500; for **general tags** it is the bigger of 300 and 0.2% of all the posts of the tag, so a huge tag like 1girl drops out on its own) **and** a place in the top 10 / 3 / 1 of the uploaders of the tag, or the **top 1%** or the **top 5%** of them. The top 5% tier is shown in greyscale.
* **Honorary**: more than **33%** of all the posts of a tag **and** at least the honorary minimum (artist 100, copyright 500, character 75, general 250, meta 100). It is a separate yes/no, so a person can have it together with a place.
* Tags with **"commentary" in the name** are never badges; nothing to vote on.
* The old "at least 1% of the posts" tier is **retired** (it was a shortcut; it gave badges for tags where nobody checked the real place). Existing badges with it stay until their owner's script checks them again.
* Every tag badge says **"Contributed x% of the posts"** in its hover box, and badges and medals can have a **flavor text** (a short line of lore). The first person to make a tag badge can write one; later changes go through Badge Requests (the same vote as for the name and picture); achievement medals get theirs from you in `/database` -> Medals. Feedback badges have none.

*A real place check and a faster scan*

* The **top 1%** is only given when it is **proven** by Danbooru's uploader report: for somebody at place 11 to 100 the script asks once more for exactly 100 x place rows to learn how many uploaders the tag has. If the report cannot prove it (a place beyond 100 in a big tag) the badge is **not given and not taken away**, and the window says "could not be verified". A top 5% can be proven from a shorter list. Nothing is ever taken away because something could not be read.
* **Scanning is much faster**, everywhere (script, bot, Python): Danbooru's *related tags* of `user:NAME` say how often each tag is used among the person's posts; frequency x uploads estimates the count, and only the plausible tags are counted exactly. One limit I left alone on purpose, as agreed: Danbooru returns at most 100 related tags per category, so a qualifying tag outside a person's top 100 of a category is found only by the manual **Check this tag** box.

*Votes to take a tag out of the badges*

* In **Badge Requests** there is a **Vote to remove** button next to every badge, an **Excluded tags** tab (the tags that are out, a **Vote to bring back** button on each, and a box to take out any tag, even one with no badge yet), and in the scan window every found tag has **Not a good badge? Vote to exclude this tag**. A vote lasts 3 days and needs a score of at least 2 (upvotes minus downvotes) and mostly upvotes; ties and the admin's powers are as for renaming. A voted-out tag disappears from every profile and from scans (nothing is deleted; the holders come back if a vote restores the tag). You can also put a tag in or out yourself in `/database` -> Badges -> **Tags that are not badges**.
* **Approve now** (`/database` -> Badges -> update requests): when a request is clearly fine you do not have to wait for the 3 days.

*Comments*

* **Pictures in comments**: `!post #123` or `!asset #123` in a comment shows the picture (two per comment at most). Danbooru draws it, under the viewer's blacklist and rating blur. An **asset does not need to be tagged**; one that has no rating yet is blurred with "Not rated yet" until the viewer clicks it.
* **Report** on a comment (not on your own): rude or hateful / spam / a picture that does not belong / something else, plus a note. The admin sees it in `/database` -> Social and can delete the comment (that closes every report about it) or dismiss the report. 10 reports a day per person.
* **Comments** in the group button opens the **comment feed**: the newest comments on every profile, with the profile each was written on, and filters **Everybody / On my profile / Written by me**.

*Badge progress*

* On a profile whose person was scanned by the bot as a **verified** user, a **Badge progress** button under the badges opens a window (public): for each tag how many uploads against what its badge needs, the person's share of the tag, their place among the uploaders (and where the top 5% and top 1% start), and what the people ahead have made. It is the near-misses list ("you are 14 posts short"). It is saved only by verified scans (the bot, the new-member scan, `dpc_scan.py verified`), so the button only appears where there are numbers. The same thing is in `/database` -> Scan bot -> **Badge progress of a person**.

*The birthday* (your request)

* *Customize Profile* has a **Birthday** box (`dd/mm/yyyy`, also accepts `yyyy-mm-dd`) and a **Show it publicly** tick. **Not public** (the default): the date never leaves the person's own browser, so nobody (including you) can see it and no effect shows; it only reminds them. **Public**: it is saved with the profile; the full date (so the age) is then public.
* A public birthday shows **below the join date** in the statistics. It also gives the **Unc** medal (a built-in achievement medal, age 20 / 30 / 40 / 50): level 1 greyscale, level 2 normal, level 3 a white glow (like top 3), level 4 a gold glow (like top 1), no colour tint. The medal is only there for public birthdays (the script works the age out in the viewer's browser).
* A **party hat** sits turned 25 degrees to the right at the top right of the person's profile picture, **everywhere their picture is drawn** (profile, comments, forum posts, Danbooru's hover card, feedback lists), for square and round pictures. You asked for about a fifth of the picture; I made it 30% of the picture's width (44% on the very small ones) because the hat image has empty space around it. That is also a number you can change (`CONFIG.HAT.SIZE`).
* **Confetti** (drawn natively on a canvas, no pictures or videos) shoots from the bottom corners toward the middle and falls slowly, **once**, about 1.5 seconds after a birthday person's profile has loaded. The effect lasts **the whole birthday and the day after** (by the viewer's own date; a 29 February birthday is celebrated on 28 February in other years). If the phone's "reduce motion" / "remove animations" setting is on, the confetti is skipped on purpose (`CONFIG.CONFETTI.RESPECT_REDUCED_MOTION`).
* **Two things to look at**: (1) the Unc medal address you wrote ended in `.jpgb`; I took that as a typo of `.jpg` (you can change it in `/database` -> Medals -> Unc, or tell me if `.jpgb` was real). (2) I could not load Danbooru's picture server from here, so the hat was positioned with a stand-in image. If it sits a little off on the real picture, the numbers are in the script's `CONFIG.HAT` (`X`, `Y` = where its bottom centre sits, `SIZE` / `SMALL_SIZE` in percent of the picture, `ANGLE`, `ROUND_X` / `ROUND_Y` for round pictures): change a number, nothing else.

*Other changes*

* The scan window and editor texts follow the new rules everywhere; with the master switch off the script no longer asks the server for anything (the open-votes count included). Removing a tag badge in the editor while the twice-a-day background re-check is running no longer lets the re-check put it back.

**What is new in 2.1.0** (your feedback on 2.0.0):

* **Pictures on the `/database` site.** I could not see from here why they did not load (Danbooru's picture server is not reachable from my side), so the page now tries three ways in turn and remembers the one that works: the plain address, the same with a different kind of request, and finally **through the Worker itself** (only for pictures from Danbooru's own picture server, and only for somebody logged in to `/database`). New in **Tools -> Pictures**: a **Check pictures** button that tests one real picture from the Worker and tells you what happened. If pictures are still empty, press it and send me what it says.
* **Name styles are only Gradient and Custom.** Gradient (the colour of your level) is what everybody gets without doing anything, so nothing is saved for it. *Settings -> Names* has the gradient as its default; "Danbooru's own colours" is still a choice for viewers who prefer it. (A "Danbooru's own colours" that an older version saved by accident is not counted as a choice.)
* **Medals are read by themselves.** When somebody who runs the script opens a profile that has no medals yet (or only temporary ones older than a day), the script reads the medals and feedback badges from Danbooru and keeps them as temporary ones, until the person opens their own profile and their own numbers replace them. It needs the passkey saved on the viewer's browser, tries each person at most once per 30 minutes, and does nothing when the owner hid both medals and feedback badges. The server keeps its own limits (the same person's medals at most once every 6 hours, one viewer 20 profiles an hour).
* **Buttons on every profile.** On somebody else's profile (also on empty ones and on temporary ones) there is **Fetch medals** (**Fetch again** when there are some) and **Scan tag badges**. The second opens a window that reads *their* uploads, shows the badges they qualify for and adds them to *their* profile with one click (the first one to add a new tag badge names it and picks its picture). A badge the person claimed themselves is never changed from there, and they can hide or remove any badge in *Customize Profile*. Tag badges stay a button on purpose; only the medals are automatic.
* **A profile that never sent its own numbers no longer looks empty:** its temporary medals are shown until its owner's numbers exist (before, any profile hid them).
* **Editor mode (the hidden entrance):** the editor now has a **Medals and tag badges (read from Danbooru)** box with **Fetch medals** and **Scan their uploads**, and **saving reads the medals by itself**. It works through your own passkey (it says so if it is missing).
* **Owner options:** *Customize Profile -> Medals and badges* has two tick boxes, **Do not show my achievement medals** and **Do not show my feedback badges**. (Tag badges are hidden one by one, as before.)
* **The shine is a single sweep** every 3 seconds (the second one is gone).
* **Hover card.** The little window Danbooru shows over a username has a grey placeholder picture; for people who have a profile picture here it is replaced by it (after it has loaded; it follows the blacklist and rating blur; if the picture does not load the grey one stays). I built it from Danbooru's own source code but could not see the real window, so please hover over a few names on a post page and tell me if it looks off.
* **Your real addresses are already in this copy** (`@updateURL`, `@downloadURL`, the Worker). One thing to look at: the update address you sent contains `%2520`. The usual form of a gist address for a file named like this has `%20` (a single encoded space). Open the address in a browser: if it shows the script text, keep it; if it says "404", change `%2520` to `%20` in the header (or use the short form from Part 10) and tell me, so I put the right one in the next copy.

**What is new in 2.0.0** (Batch 8/8):

* **Passkeys can be sent automatically by the Worker** (your decision, with a switch back; Part 12). People then get their dmail within a minute or two, and the
  wait message says so. With it off, everything works as before.
* **Hide / Show for each tag badge.** In *Customize Profile -> Tag badges* every badge has a **Hide** (or **Show**) button. A hidden badge stays yours (it is still re-checked
  and you can show it again whenever you like) but nobody sees it on your profile. It also disappears from visitors' views of other places that list badges.
* The Worker now introduces itself to Danbooru honestly (`DanbooruProfileCustomizer/2.2.2; user #1371593`), and only ever reads public pages anonymously.

## Part 3. The agent script on your phone (Termux)

1. In Termux: `pkg install python tmux termux-api` then `pip install requests python-dotenv`.
2. Make a folder in Termux's own home (not the shared storage): `mkdir ~/dpc-agent && cd ~/dpc-agent`.
   Copy `dpc_agent.py`, `dpc_scan.py` (new in 2.2.0, Part 14), `env.example.txt` and `requirements.txt` into it (run `termux-setup-storage` once, then
   `cp /storage/emulated/0/Download/dpc_agent.py .` and so on).
3. `cp env.example.txt .env` then `nano .env` and fill in:
   * `DANBOORU_USER_ID`, `DANBOORU_LOGIN`, `DANBOORU_API_KEY`: your account, like in your uploader script. Create the key at
     Danbooru → your account → API keys. Leave the permissions at the default; if you limit them, it must be allowed
     to send dmails and look up users.
   * `DPC_SERVER`: your Worker address, no slash at the end.
   * `DPC_ADMIN_SECRET`: the same 32 characters as `ADMIN_SECRET`.
4. `chmod 600 .env`
5. Test it: `python dpc_agent.py --check` (checks Danbooru login, server and secret), then
   `python dpc_agent.py --test-dmail` (sends a dmail to yourself).
6. Start it for real: `tmux new -s dpc`, then `termux-wake-lock`, then `python dpc_agent.py`.
   Detach with Ctrl+b then d. It keeps running; `tmux attach -t dpc` shows it again. Ctrl+C stops it cleanly and
   tells the site it is offline.

In Android settings, turn off battery optimisation for Termux, otherwise the phone may kill it.

**With automatic passkeys on (Part 12)** you can leave the agent running or stop it. If both touch the same request, only one of them wins (the other is told "the server is sending this itself"), so nobody gets two dmails. The agent is also your safety net: when automatic passkeys switch themselves back to manual, the agent simply carries on with whatever is waiting.

**While it runs**, every 30 seconds it asks the server for work. For each request it:
1. looks the user up on Danbooru (a missing or banned account is refused, no dmail),
2. asks the server for a fresh passkey,
3. writes the passkey into `request_history.txt` **before** sending,
4. sends the dmail from your account (with the "you are our #N user" line and the database link),
5. tells the server it was sent (the **sent** label in `/database`), and records the user's Danbooru level so GIF/BGM
   permission is decided automatically (Contributor and above).

It also answers the "Level refresh" button, and downloads a backup into `backups/dpc-backup-YYYY-MM-DD.txt` once a day
(the newest 30 are kept).

**Protection against double dmails:** a user is only ever dmailed once per passkey. If the script is stopped half-way,
the history file tells it on the next start whether the dmail already went out (it then only confirms to the server)
or still has to be sent. There is a limit of 20 dmails per hour (`MAX_DMAILS_PER_HOUR`) so nobody can use the site to
make your account spam people.

**`request_history.txt` contains live passkeys.** Keep it in Termux's private folder and do not share it.

## Part 4. Daily use of `/database`

* **Requests** tab: everything waiting, with status `pending`, `issued` (not verified yet), `sent - verified` (with the date), `failed` or `dismissed`.
  When the script is off, press **Issue by hand**: the page shows the passkey once, with copy buttons and an
  "Open the dmail form on Danbooru" button. Send it, then press **Mark as sent**.
  The **GIF/BGM** checkbox per user is your override; your decision is never changed by the script.
* **Profiles** tab: search, edit the JSON, disable, delete, reset a passkey.
* **History** tab: every change with a diff and **Undo**. Changes made while verification was off are labelled `unverified`.
* **Backup** tab: when the last backup was taken, a download button, and **Restore** (paste or choose a backup file).
* **Tools** tab: the **Automatic passkeys** box (Part 12), the **verification switch** (below), the **editor key** (hidden entrance for editing other people's profiles) and counters.
* **Badges** / **Medals** / **Assets** / **Social** tabs: tag badges and Badge Requests, the medal list, asset tags, and friends / reports / comments (see Part 13 for what each does).

### What "verified" means

When your script (or you, with **Mark as sent**) confirms that a passkey dmail went out, that account is marked
**verified**. From then on nobody can change that profile, or log in as that member, without the passkey. A request whose
dmail was only prepared (status `issued`) is **not** verified yet. Verified accounts stay protected for good: stopping
the passkey dmails never makes the old passkeys obsolete.

### The "verification off" switch (Tools tab)

Use it if you will be away for a while and cannot send passkeys. It only drops the passkey requirement for **new
people, whom nobody has sent a passkey to**:

* They can save their profile without a passkey, and the userscript notices by itself (it asks the server) and skips
  the passkey step.
* **Verified accounts still need their passkey**, in the userscript and on the site. Impersonating them stays impossible.
* A not-yet-verified account can be edited by anyone while the switch is off. That is the trade-off you accepted. Every
  such change is marked `unverified` in the History, where you can undo it in one click.

Turn it back on when you can send passkeys again. People who got in without a passkey then need one for their next change.

### What members and visitors see on the site

| Login | How | Can do |
|---|---|---|
| **The_Chaplain** | name + `ADMIN_SECRET` | Everything in this part. |
| **Verified member** | user ID + passkey | Browse everyone's setup, and the **My profile** tab: bio, picture, banners, 4 highlights and music (music only with the GIF/BGM permission). Only those fields, saved through the same checks as the userscript (Danbooru CDN links only, 4000-character bio, 3 image embeds). Nothing else in the stored profile is touched. Their changes show up in the History as made by the user. |
| **Not verified** | user ID only, and only while verification is off | Browse only, with a "viewer: read-only" badge. No edit view at all. If the ID belongs to a verified account the site asks for the passkey. |

Browsing shows the same things that already show on a profile page for every visitor: avatar, bio text, banners,
highlights and music links. Passkeys, history, IP hashes and disabled profiles are never shown. Only The_Chaplain can
use the admin tabs.

## Part 5. Expected-wait message

The site shows this automatically (nothing to configure except `CONTACT_DISCORD`):

* Automatic passkeys on: "Passkeys are sent automatically. Your dmail arrives within a minute or two of asking."
* Script running (it was seen in the last 3 minutes): "Passkeys are being sent automatically right now. Expect your dmail in about 5-15 minutes."
* Script not running: "Passkeys are sent by hand when the admin is available. Expect your dmail within 1-3 business days."
* Always added: "If you have not received your passkey after 3 days, dmail @andrecnuuy on Danbooru or message them on Discord (...)."

If your phone sleeps or loses connection the message flips to the 1-3 days wording by itself after about 3 minutes.

## Part 6. Optional phone notification

If you set `NOTIFY_URL`, you get a push when someone requests a passkey **while nothing is going to send it by itself**
(no push while your script runs or while automatic passkeys are on, since they handle the request). You also get a push **when automatic passkeys switch themselves back to manual**, with the reason.

* **ntfy** (simplest): install the ntfy app, subscribe to a topic with a long random name, and set `NOTIFY_URL` to
  `https://ntfy.sh/that-long-random-name`. Anyone who knows the name can read the notifications, so make it unguessable.
* **Discord webhook**: create a webhook in a private channel and paste its URL.

## Part 7. Backups and disasters

* Daily files from the agent, plus the **Download backup file** button, plus (full, with history) the JSON export.
* **Restore:** `/database` → Backup → paste the file's text or choose the file → **Merge** (keeps what is there) or
  **Replace** (a full reset). A backup contains profiles, passkey hashes, passkey requests, media permissions, medals and badge data, tag badges, friends, comments and reports. It does **not** contain the automatic-passkeys switch (so a restore never turns it on by surprise) or the editor key.
* **Keep two secrets somewhere safe:** `PASSKEY_PEPPER` and `ADMIN_SECRET`. Without the pepper, restored passkeys cannot
  be verified (everyone would have to request again). Without the admin secret you can set a new one in the dashboard.
* **If the whole database was deleted:** create the two D1 databases again, bind them as `KEYS_DB` and `PROFILES_DB`,
  create the tables (run the two `.sql` files from the project one statement at a time in the D1 console, or just open the
  site once: the newer tables are created by themselves, the original three are in `schema-keys.sql` and
  `schema-profiles.sql`), then restore the newest backup file.
* **A user lost their passkey:** `/database` → Requests → **Reset passkey**, then they request a new one.

## Part 8. First run checklist

1. Worker updated, `ADMIN_SECRET` added. `/database` login works as The_Chaplain, and Tools shows **Automatic passkeys: OFF**.
2. Agent: `--check` and `--test-dmail` both succeed.
3. With a second account (your bot account is handy), open Danbooru → Customize Profile → **Request a passkey**.
   The message should say 1-3 business days. Start the agent: within about 30 seconds the dmail arrives, the Requests
   tab shows **sent**, and a refresh of the window now says 5-15 minutes.
4. Paste the passkey, tick or untick **Remember me**, save a profile, reload the profile page.
5. Tools → switch verification off. Open the customization window with a third account that never got a passkey: no passkey asked.
   With the account from step 4 (verified): the passkey is still asked. On `/database`, the third account can log in with only its
   ID and browse, with no edit tab; the verified account can only log in with its passkey and has **My profile**. Switch verification back on.
6. Run `python dpc_agent.py --backup-now` and check the file in `backups/`.
7. Optional, when you want it: Part 12 (automatic passkeys). Do the **Test** first, then switch on, then request a passkey with a second account and watch it arrive on its own.

## Part 9. Honest limits

**2.3.0 specifically (what I could not check from here):**

* **The ranking drift ("top 1 shown as top 3") is reasoned from the code, not observed.** I found the tie rule and the own-count problem, fixed both and added the top-15 double check, but I could not look at your live data.
* **Whether the anonymous bot can read Danbooru's uploader report** is still unknown. If it cannot, the top-15 double check cannot run, and those places stay as the census says (the bot never takes a badge away because a check failed).
* **The failing tags ("danbooru_500") cause is an inference:** a search with very few matches near the point the census has reached seems to make Danbooru cancel the search. The sliced reading is built on that guess and the slice sizes are guesses too; if tags still fail, the **What it is doing** card shows the real error.
* **Re-grade's census step uses a ranking that can be weeks old.** That is why places in the top 15 are never changed from it. A person whose count has grown since the census can be judged a little too low or too high until the live check runs.
* **Instant load, phase 1, was not tested in a real browser.** It is tested in a simulated page (`document-start`), but I cannot run Tampermonkey on Firefox for Android: the first look at it is on your phone. If names flash wrongly or a page looks odd, tell me which page and I will fall back to `document-end` (one line).
* **Gradient stops** (name colours): your "20% / 80%" is built as 10% / 30% to match how Danbooru's own colours fade; tell me if you meant something else. People who had a gradient chosen silently before go back to Danbooru's colours unless they pick the gradient on purpose.
* **Rank colours** are read from Danbooru's own CSS at run time (and remembered); if the page has none yet, a fallback palette is used.
* **`/users.json?search[id]=` and the `only=id,level,level_string` filter** (names, levels) have never run against the real Danbooru. A user whose level is unknown keeps a blue link.
* **Danbooru's `:emoji:` codes are not supported** in comments (normal unicode emojis are). DText in comments depends on Danbooru's `/dtext_preview` answering.
* **The medal board** lists only people with a switched-on profile who did not hide their medals; counts are computed in the database with the same arithmetic as the script (age in years counts by the UTC date). Voters of a badge request are public to everybody who is logged in.
* **Animated icons are limited to 2 MiB** (my choice); pasted direct links are not size-checked. **MP4 as a "fake GIF" was NOT built** (it needs a video element through the banner, blacklist and failure paths, which I cannot test from here).
* **Medal and badge icons in `/database`** use a fallback through the Worker; it was tested only against pretend routes.
* **Free plan limits** (10 ms CPU, 50 requests a minute, daily writes) were not measured on Cloudflare. A Re-grade chunk reads up to 300 badges and the rankings they need; if a chunk ever fails with "exceeded CPU", tell me and I will make the chunk smaller.
* **Leaderboard**: deeper pages are not available while a tag is being recounted; names beyond place 100 appear within minutes.
* **The census and the approval state of big tags (the `tag_census` table) are not part of backups** (the census is rebuilt by the bot; a tag you approved or denied would have to be approved or denied again after a restore). Badge requests, votes and the voted-out tags are in the backup.
* **The general rule's small side effect:** a general tag with 100,000 to 200,000 posts now needs up to 50 uploads MORE than before (350 at 150,000 posts instead of 300), because 200 + 0.1% is above the old "bigger of" in that band; above 200,000 posts it needs less. A person who held a badge in such a tag can lose it at the next real check. Honorary general badges (250 uploads) can no longer happen, because the normal requirement is lower than 250 now. Both are one number each in **Tag badge rules** if you want them different.
* **Meta tags have no percentage rule** (flat 500 uploads, honorary 100): there was nothing to lower there, so I left them as they were.

**2.2.2 specifically (what I could not check from here):**

* **Why the badge scan sat at "0 of 46" is reasoned from the code, not observed.** I could not open your Worker. The changes remove every cause I could find; the **What it is doing** card will show a real cause if there is another one.
* **Whether the anonymous Worker can read Danbooru's uploader report at all** is unknown. 2.2.2 no longer depends on it (the leaderboard and the waiting list use the Worker's own counts), but if the report is unreadable the tags are counted from the posts only, which is slower for big tags.
* **The name lookup** (`/users.json?search[id]=1,2,3`) has never run against the real Danbooru. If it fails, the leaderboard shows "user #id" instead of names and everything else still works.
* **Past names.** The script reads them from the "previous names" row of the statistics table. I do not know the exact label Danbooru uses (it accepts previous / past / old / former names, name history and name changes), and Danbooru shows that row to members only, so **only people running the script** get a past-names count; the bot cannot see it for others. If the row has another name, the script falls back to the name-change list (`/user_name_change_requests.json`), which I also could not test. **Please test it on a friend's profile, and on a person with several past names.**
* **Free plan limits** (10 ms of CPU, 50 requests per minute, the daily database writes) were not measured on Cloudflare. The new rests and the one-tag-at-a-time reading are the main protection.
* People on an older script do not send the new statistics (so the new medals stay empty for them until they update), and the Worker must be updated together with the script.

* **Spam requests:** anyone can request a passkey for any user ID, and that user gets a dmail from your account saying
  "if you didn't request this, ignore it". It is limited to 5 requests per hour per visitor address, 40 per hour in total,
  one dmail per user until you reset them, only existing and non-banned accounts, and 20 per hour from your script. A
  determined person using many addresses could still send a trickle of dmails. If that happens, stop the script and use the
  Requests tab's **Dismiss**.
* **The passkey is the security.** It proves someone can read that account's dmails. A passkey stored with **Remember me** sits in
  the browser's userscript storage; anyone using that browser profile can use it.
* **Verification off = impersonation possible, but only for accounts that were never sent a passkey.** Verified accounts stay protected.
  If you mark a request as sent by mistake, that account becomes verified; use **Reset passkey** to undo it.
* **GIF/BGM gating** uses the level the script saw when the passkey was sent or when the user pressed "Level refresh"
  (answered within a minute while the script runs, otherwise when you flip the checkbox yourself).
* **Insights calendar integration** was written against a description of that script and not tested against the live one.
* **Whether the Worker can reach Danbooru is Danbooru's decision, not something I can promise.** Automatic passkeys (Part 12) exist for the day it works; the **Test** button tells
  you the truth in one click, and if Danbooru later starts refusing, the Worker switches back to manual by itself. The very first design (`VERIFY_MODE=bot`, where the Worker also sends backups by dmail) is still in the code for old setups, but you do not need it.
* **Automatic passkeys use a Danbooru API key stored as a Worker secret.** Whoever can read your Cloudflare secrets can use that key, so give it **only** the permission to create dmails.
* **The scan bot (2.2.0) has never talked to the real Danbooru.** I built it from Danbooru's documented endpoints and tested it against a pretend Danbooru that I wrote, so the first real run is the real test: start with a handful of people (Part 14) and read the **Badge scan** tab. If Danbooru answers the Worker with its bot protection, the bot pauses itself for 30 minutes and tells you; `dpc_scan.py` does the same job from your own device.
* **What the scans can and cannot prove.** The top 1% / 5% is given only when it is proven: from the census (the full ranking of the tag's uploaders) when the bot has finished one, otherwise from the uploader report's first 100 places; a place the report cannot show stays "could not be verified yet" (neither given nor taken away) until the census has the tag. Tags outside a person's top 100 related tags of a category are not found by the fast scan (the manual **Check this tag** finds them). A badge that needs more than two tags to count (a medal whose search uses three or more tags) is skipped by the bot, because an anonymous search allows two tags; the script in the person's own browser and `dpc_scan.py` (your account) still count it.
* **A birthday is only as private as the tick box.** A public one shows the full date, so the age; a private one lives only in the person's own browser storage (it is lost if they clear it, and it is not shared between their devices).

## Part 10. Releasing updates without telling anybody (auto-update with a GitHub gist)

How it works: Tampermonkey looks at the `@updateURL` address in the script header about once a day. If the `@version` number
over there is higher than the one the person has, it installs the new file by itself. So you only have to change one file
in one place (a gist), and everybody gets it.

### One-time setup (about 5 minutes, from the phone browser)

1. Go to https://gist.github.com (log in with GitHub; make a free account if you have none).
2. File name: `danbooru-profile-customizer.user.js` (exactly this, it is part of the address). Paste the whole script into it.
   Choose **Create public gist** (a "secret" gist also works, but public is simpler; the address cannot be guessed either way).
3. The address bar now shows `https://gist.github.com/YOUR-NAME/LONG-GIST-ID`. Note both parts.
4. Click **Edit** on the gist and change the two header lines to your real address, then **Update public gist**:

       // @updateURL    https://gist.githubusercontent.com/YOUR-NAME/LONG-GIST-ID/raw/danbooru-profile-customizer.user.js
       // @downloadURL  https://gist.githubusercontent.com/YOUR-NAME/LONG-GIST-ID/raw/danbooru-profile-customizer.user.js

   Important: this is the address WITHOUT the long commit code. If you copy it from the "Raw" button, the address contains an extra
   40-character code between `raw/` and the file name; delete that part. With the code in it, the address always shows the OLD
   version and nobody ever updates.
5. Open that address in Firefox. Tampermonkey shows the install page: install it yourself first and check that it works.
   This same address is what you put in `DPC_UPDATE_LINK` (see Part 11).

### Releasing a new version later (every time)

1. Open your gist, click **Edit**, replace the script text with the new version.
   The copies I give you since 2.1.0 already contain your real two address lines and your Worker address, so you can select everything and paste.
   Check that `@version` is HIGHER than before (for this release: higher than 2.1.0, the one that is live now). Without a higher number nobody updates.
2. **Update public gist**. That is the whole release.
3. People get it within about a day (GitHub caches the file for a few minutes first). A person who does not want to wait:
   Tampermonkey -> Utilities -> "Check for userscript updates".

### The version button and the update address (2.2.1)

The button in the navigation bar reads the first 4 KB of your gist's script (`@updateURL`) to see the newest `@version`. That address was stamped into the script by the release step, and the header has `@connect github.com` and `@connect githubusercontent.com` lines so Tampermonkey may fetch it. After the first update Tampermonkey may ask once whether the script may connect to `gist.githubusercontent.com`: choose **Always allow**. If it does not (or the gist is unreachable), the button just says it could not check; nothing else is affected. The **Update** link in its window is the plain update address: opening it in Tampermonkey installs the newest copy.

### Things that can go wrong

* **The first rollout is manual for old copies.** Everyone who installed 1.2.0 or older has no update address inside their copy yet. They must
  install once through the link (Part 11 sends it by dmail). From then on every version arrives by itself.
* **Never change `@name` or `@namespace`.** Tampermonkey would see a different script and install a second copy next to the old one.
* **Do not edit the script inside Tampermonkey on your own phone** if you want it to keep updating: Tampermonkey stops updating
  scripts that were edited by hand. Edit the gist, then update your phone from it.
* **Who controls the gist controls the code that runs on everybody's Danbooru page.** Turn on two-factor login on your GitHub account
  and keep the gist in that account only.
* If a release has a bug, fix it and release the next number (1.3.1). There is no way to push a version "down".

## Part 11. Dmail everybody the link (dpc_announce.py)

`dpc_announce.py` lives next to `dpc_agent.py` and uses the same `.env`. Add two lines to the `.env`:

    DPC_UPDATE_LINK=https://gist.githubusercontent.com/YOUR-NAME/LONG-GIST-ID/raw/danbooru-profile-customizer.user.js
    DPC_UPDATE_VERSION=2.3.0

Then, in this order:

    python dpc_announce.py --dry-run     # shows the list of people and the text of the dmail, sends nothing
    python dpc_announce.py --test        # sends the dmail to YOURSELF, check how it looks in your inbox
    python dpc_announce.py               # sends it to everybody

* The server gives the list: everybody whose passkey was delivered, plus anyone with a saved profile (you are left out; `--test` is for you).
* It remembers who got which version in `announce_history.txt`. Stop it any time (Ctrl+C) and run it again: it continues. Running it twice
  never sends the same version twice to the same person. A new `DPC_UPDATE_VERSION` dmails everybody again.
* It waits 20 seconds between dmails and shares the `MAX_DMAILS_PER_HOUR` limit with the agent (so passkey dmails are never blocked). When the
  limit is reached it waits (or stops, with `--no-wait`; just run it again later).
* `--only 123,456` sends to those people only. `--verified-only` skips people who never had a passkey. `--resend` ignores the history.
* Your own text: create `announce_message.txt` (first line = title, empty line, then the text; words `{name} {user_id} {member_no} {version} {link} {notes}`
  are filled in). `{notes}` comes from `announce_notes.txt`: a few lines of "what is new". The text for this release is at the end of Part 13: save it as `announce_notes.txt` next to the script before the real run.

## Part 12. Automatic passkeys (the Worker sends them)

**What it is.** Normally someone has to send the passkey dmail: your agent script or you by hand. With this switched on, the Worker does it the moment somebody asks: it looks the
account up (anonymously, like a visitor), makes the passkey, dmails it from a sending account, marks the person as verified and reads their level (for the GIF / music permission).
The person gets the dmail within a minute or two and the site says so. **It is optional, it starts OFF, and you can go back to manual with one button at any time.**

**Whether it works at all depends on Danbooru accepting requests from a Worker.** It used to refuse them. The **Test** button (below) tells you. If it fails, nothing is lost: stay on manual.

### Set it up (about 10 minutes)

1. **Choose the sending account.** Use a separate account (your old bot account is fine) rather than your main one, so that the key stored on Cloudflare never touches your main account.
   Dmails look like they come from that account, so people should recognise it.
2. **Make an API key for that account** on Danbooru (account -> API keys). Give it **only** the permission to create dmails (it is shown as `dmails:create`; if the page words it differently, pick the dmail one).
   Leave the IP address field empty (a Worker does not have one fixed address). Copy the key.
3. In Cloudflare -> your Worker -> **Settings -> Variables and Secrets** add `BOT_USERNAME` (the account's login name, Text) and `BOT_API_KEY` (the key, **Secret**), then **Deploy**.
   Reading Danbooru needs no key, so the key never leaves the Worker and is only ever used to create dmails.
4. Open `/database` -> **Tools** -> **Automatic passkeys**. It should now show your sending account and the line the Worker uses to introduce itself (`DanbooruProfileCustomizer/2.2.0; user #1371593`).
5. Press **Test: can the Worker reach Danbooru?** It checks, step by step: a user page, a user search, the dmail permission (an empty dmail that Danbooru refuses on purpose, to see *how* it refuses) and that the answers are not a bot-protection page.
   Every step shows OK or Failed with the reason. Nothing is sent to anybody.
6. Press **Send a test dmail to me**: a harmless dmail arrives in your inbox. This is the real proof.
7. Press **Switch to automatic**. It runs the test again first and **refuses to switch on if the test fails**, showing why.
8. With a second account that has no passkey yet, press "Request a passkey". The dmail should arrive on its own, and in **Requests** the entry says it was sent (issued by the Worker).

### While it is on

* A request is answered **on the spot**. If Danbooru is slow or refuses once, the request stays in the queue and is tried again (when the next person asks, by **Send waiting requests now**, or by the daily run at 03:00 UTC). Nothing is ever lost or sent twice.
* **Safety limits:** at most **10 automatic dmails per hour** for the whole server and 300 Danbooru lookups per hour; over the limit the requests simply wait (there is also the per-person limit from Part 9). The Worker never pretends to be a browser and never tries to get around Danbooru's bot protection.
* **It switches itself back to manual** when Danbooru answers **401, 403 or 429** (login refused, bot protection, "too many requests"), or after **3 failures in a row** for any other reason. The box then says when and why, requests wait for you or the agent script, and (if `NOTIFY_URL` is set) your phone gets a push with the reason. A banned or missing account is just that person's failure; it never switches anything off.
* **The agent script and "Issue by hand" keep working.** If both the Worker and the agent reach for the same request, only one wins; nobody gets two dmails.
* **Your decisions are never overridden:** the GIF / music checkbox you set by hand stays as you set it; the Worker only fills in what you did not decide.

### Going back to manual

Press **Back to manual** in the same box. From then on requests wait for the agent script or for you ("Issue by hand"), exactly as before. Turning it back on later needs a passing test again.
If the Worker switched itself off, just fix the reason (the box shows it), test, and switch on again.

### What it does not do

* It does not send backups by dmail (backups still come from the agent script or the **Download backup file** button).
* It does not change any passkey that already exists, and a backup restore never turns it on or off (the switch is not part of backups).

---

## Part 13. What each version added (reference)

You do not need this to run anything. It is here so you can answer "what does X do?" for any of the eight batches, newest first. The Worker part of each batch is included in the one `worker.js`.

### 2.3.0 (rounds 4 and 5: ranks, big tags need approval, vote buttons, medal board, instant load)

Worker: new columns are added on the first request (`tag_census.approval`, `tag_census.win`, `bur_requests.need` and `.total`, plus the ones 2.2.x added if you skipped them); the medal board only reads `badge_data`, `profiles` and `medal_defs`; nothing is converted. New routes: `GET /api/medals` and `GET /api/medals/<id>/holders?offset=` (public medal board, 50 per page), admin `POST tag-badges/regrade`, and the admin image route `/database/api/img` for icons. New settings: `regrade_230` (the one-time pass of the bot, done once the bot is on) and `rank_fix_230` (the moment of the first Re-grade; badges written later are not looked at again by the census step). The rules of a category can carry `plus` (`min` + pct% of the tag instead of the bigger of the two); rules saved without it keep the old meaning, and an untouched general rule moves to 200 + 0.1%.

Scan bot: the rank rule (1 + others with strictly more, own count left out), the top-15 double check, people who qualify by count in a tag with no ranking yet wait for the census and are settled when it finishes, the census reads in slices after a failure, priority scans for Re-grade (`scan_jobs` kind `new`, trigger `regrade`; newly registered people still go first).

Script: `@run-at document-start`, `early()` at the bottom of the script paints names and rank colours before the page is drawn (names are remembered up to 30 days and refreshed after 3 hours); Medals section with **Reveal holders** in Badge Requests; **Request to be made a badge** and vote icons; DText comments with Preview; medal editor help and Preview; animated icons (GIF, APNG, WebP up to 2 MiB); the general rule shown as "200 plus 0.1% of the tag".

Tests that ran here: Worker 405 tests in 22 suites, script 344 tests in 19 suites, the Python tools (`test_scan.py`, `test_announce.py`), and a browser layout check of about 90 profile layouts; the admin page was also opened in a real Chromium for the medal editor and icons (with pretend data).

### 2.2.2 (round 3c: the scans stop getting stuck, leaderboard, more medal data, badge order)

Server: `tag_census` gets a `forced` column, a new table `census_waiters` (who waits for which tag; not part of backups, it refills by itself) and the settings `census_pause_until`, `census_block_n`, `census_error`, `scan_block_n`, `scan_tick_info`. The scan tick now takes turns between the two scans (`census_share` decides how many of every 100 minutes the uploaders scan gets while people also wait), rests per job (2, 5, 10, 15 minutes for 429; 30 minutes for the bot protection), and the census never fails a tag (backoff 1, 2, 4, 8, 16, 32 minutes, then 1 hour). New admin calls: `census/retry` (Try now) and `census/force` (Count anyway). New profile field: `badge_order`. New stats the script may send: see the medal editor list. Script: badge order editor, the new statistics and past names read from the profile page (with the name-change list as a fallback), the Danbooru-style order helper for medals, tag badges and feedback. Python scan tool: reads the same new numbers as the Worker. Old 2.2.1 scripts keep working with the new Worker (they simply do not send the new numbers or the badge order).

### 2.2.1 (round 3b: the uploader census, version button, read-only mode)

The Worker keeps one new table (`tag_census`, not part of backups: it can be rebuilt by the census) and three new settings (`census_on`, `census_cap`, `census_share`) plus `read_only`, `read_only_note`, `read_only_since`. The script gets the version button, the census lookup (`/api/tag-census`), the **Refresh rank** buttons and a friendlier message while the site is read-only. Old 2.2.0 scripts keep working with the new Worker. See Parts 15 and 16.

### 2.2.0 (round 3: the scan bot, tag badge rules, votes, comments, birthday)

See "What is new in 2.2.0" in Part 2 and "Part 14" for the bot. In one line each: one **Profile Customizer** group button in the navigation bar, the open-votes count on **Badge Requests**, tag badges in sections by category with per-category minimums, honorary badges (over 33% of a tag) in front, top 5% and top 1% tiers proven by the real uploader report, a much faster scan, flavor text and "contributed x%" on badges, votes to take a tag out of the badges (and bring it back), **Approve now** for you, pictures / report / a feed for comments, the **Badge progress** window, a **scan bot** on the Worker plus `dpc_scan.py`, a scan of every new member right after registration, and the **birthday** (field, Unc medal, party hat, confetti).

**Worker first** (new `worker.js`) and add the one-minute trigger (Start here, step 4). New tables and columns are added by themselves (scan jobs and queue, tag progress, tag exclusions, the comment reports, the medal look, `tag_holders.uploaders`, ...); an old script keeps working (it just does not show the new things).

### 2.1.0 (round 2: your feedback on 2.0.0)

See "What is new in 2.1.0" in Part 2. In one line each: pictures on `/database` (three ways to load them, a Worker route and a **Check pictures** button), name styles Gradient (default) / Custom only, medals read by themselves on profiles without them, **Fetch medals** and **Scan tag badges** on every profile, the same in the editor mode (and medals read after saving), two owner tick boxes to keep medals / feedback badges off a profile, one shine sweep, and the person's picture in Danbooru's hover card.

**Worker first** (new `worker.js`): the one new column (`tag_holders.scanned_by`, who read a badge for somebody) is added by itself on the first request; old data is untouched and an old script keeps working (it just does not show the new buttons).

### 2.0.0 (Batch 8/8, passkeys and Hide)

Automatic passkeys by the Worker (off until you switch them on, Part 12), **Hide / Show** for each tag badge, the Worker introducing itself honestly to Danbooru, and a script that can be pasted over any older one. Details: Part 2 and Part 12.

### 1.9.0 (Batch 7/8, names, friends, reports and comments)

* **Name styles.** In *Customize Profile* there is a **Name style** choice: **Default** (Danbooru's own look), **Level gradient** or **Custom CSS** (*changed in 2.1.0: only Gradient, which is the default, and Custom are left*). The look is drawn on your name **everywhere it appears** for everybody who runs the script (posts, comments, forum, history ...), not only on your profile. Level gradient: Member blue, Gold yellow, Platinum grey, Builder blue to purple (first quarter blue, then slowly purple), Contributor purple, Approver a quarter purple then green, Moderator green, Admin and Owner red.
* **Custom CSS.** A text box with a **"How do I write this?"** guide (pops open and shut) and a **"Use this example"** button. You write your own CSS for your own link, for example `a[href="/users/ID"] { color: #ff99cc; }` and `a[href="/users/ID"]::before { content: "✧ "; color: #68b1ff; }` (and `::after`). Your own user number is already filled in the guide. A sample under the box shows the look while you type. **The script never sends or runs raw CSS:** the text is read into a small checked list (colour, font family and weight, gradient background, text shadow, letter spacing, opacity, text before / after of at most 16 characters with a few extras like size and margin). Anything else (other people's links, `url(...)`, `position`, `!important` and so on) is refused with a message before saving, and the Worker checks the list again; every viewer's script checks a third time before drawing. `!important` is not needed (the script adds it).
* **Settings -> Names** (for every viewer): what **names with no look of their own** look like: *Danbooru's own colours* or the *level gradient* (the gradient is the default since 2.1.0). This applies to **everybody**, also to people who do not use the script. There is a switch **"Show the name styles people chose for themselves"** (off = you only see Danbooru's names or your own default). **A warning is shown (no automatic detection):** if you use Danbooru's own *custom CSS* setting to style user names, remove that part, or it can clash with these styles.
* **Forum.** On forum posts a script user's **profile picture sits left of the name** (28 px). It follows your blacklist and rating blur: a hidden picture is not shown there (only the first letter).
* **Friends.** On your own profile, a **Friends** button beside your name opens your friends, the **friend requests** waiting for you (Accept / Decline), the requests you sent (Cancel) and two switches: **"Everybody can see my friend list"** (off by default; only the *number* of friends is shown then) and "People can write comments on my profile". On somebody else's profile the button shows their number of friends (and their list, if public) and **Add friend** sits beside it (Request sent (cancel) / Accept friend request / Friends ✓, click again to remove, after a confirmation). Both sides need to be logged in and to have unlocked their passkey. Limits: 200 friends, 50 waiting requests. Two people who ask each other at the same time become friends at once.
* **Report.** On somebody else's profile a **Report** button appears in the Danbooru menu bar. You pick the picture (profile picture, left / right banner, music, a highlight, a picture in the bio, or "Something else" with a post / asset number), what is wrong (rating, tags, or both) and an optional note. **It is only for pictures with a missing or wrong rating / tags.** Rule-breaking pictures (banned or illegal content) are **not** sent to you: the window says so and tells the reporter to report those to Danbooru's staff. The reporter is told to open the post / asset and fix its rating and tags themselves. 5 reports per person per day; the same open report cannot be sent twice.
* **/database -> Social** (new tab): **Reports of pictures**, newest first, with a link to the post / asset. For each you choose **Pause editing** (hours, 1 to 720, plus a note), **Fixed** or **Dismiss**. A paused person cannot save their profile (the server refuses it, and in *Customize Profile* the script shows a note with the time and the reason and switches Save off); everything else keeps working and their profile stays as it is. **Paused profiles** are listed with **Lift the pause**; a pause also ends by itself. **Latest profile comments** with a Delete button, and totals of friendships / waiting requests / comments.
* **Comments.** At the very bottom of a profile (under the calendar, lined up with the bio and statistics) there is a comment section: write a comment (500 characters, 8 lines at most), a list with the writer's picture and name (linking to their profile, in their own name style), **10 per page with numbered pages** like Danbooru's feedback list. The writer and the profile owner can delete a comment, you can delete any in `/database`. The owner can switch comments off (then visitors see old comments but nobody can add; with no old comments the section is gone). Writing needs a passkey; reading does not. At most 20 comments an hour per person.
* **Backups** include friends, requests, settings, comments, reports and pauses.

**Worker first** (new `worker.js`): it creates the new tables (`social_settings`, `friend_requests`, `friends`, `profile_comments`, `profile_reports`, `profile_limits`) by itself on the first request. Old data is untouched and old scripts keep working (they just do not show name styles, friends, Report or comments). Order: Worker, then publish the script (Part 10), then dmail (Part 11).

**Things to know about 1.9.0:** the real Danbooru markup of user links and forum posts (`a.user[data-user-id]`, the `user-<level>` classes, `.forum-post`) was written from what Danbooru normally uses and could only be tested on a copy of it, so check a forum topic and a comment list on the real site after the update. Name looks are fetched in small groups (80 names) and remembered for 20 minutes, so a changed look reaches other people's screens within that time.

### 1.8.0 (Batch 6/8, the hidden admin entrance and temporary profiles)

* **Editor key** (`/database` -> **Tools** -> "Editor key (hidden entrance)"). Press **Make the key**: a long random key (`dpce-xxxxx-xxxxx-xxxxx-xxxxx-xxxxx-xxxxx`) is shown **once**, with a Copy button. Only its hash is stored on the server, so it can never be shown again. **Make a new key** replaces it and **logs every editor session out**; **Close the entrance** switches the whole thing off.
* **Using it.** Open your own *Customize Profile*, type (or paste) the key into the **bio box** and press **Preview bio**. The script sends only the text that looks like a key (never the rest of your bio) to the server. If the server accepts it, the key is removed from the box again, a note says "Editor mode is on", and this browser keeps a **session token** (not the key). A wrong key just says "That key was not accepted". Typing something that is not shaped like a key does nothing special.
* **Edit this profile.** While the session is valid, **somebody else's profile page** has an "Edit this profile" button in the Danbooru menu bar (next to the other script buttons). Nobody else ever sees it; the script asks the server first, so a dead session never shows the button, and the dead token is thrown away. It opens the same editor you use for your own profile, minus the owner-only parts (flag count, tag badges, remove, passkey), and saves through an admin endpoint that checks your session. GIFs and music are open for anyone you edit, whatever their level. The History tab shows these changes as admin edits.
* **Temporary profiles.** If you edit somebody who has no profile yet, the result is a **temporary profile**: only you can edit it, and it is buried as soon as the person makes a profile of their own (their first save replaces it, and they start from an empty editor; the old data is kept in the database but never shown or merged). Visitors see only a small plain **"Temporary profile"** label in the top left corner of the page, no explanation. `/database` marks these profiles as *temporary*. Scanned tag badges stay visible on a temporary profile, and a visitor can still press "Fetch badges" there.
* **Settings.** *Profile Script settings* gets an **Editor mode** box (only while this browser has a session) with "Turn off editor mode on this browser". A session ends by itself after 30 days.
* **Safety.** The key is long and random and compared in constant time; wrong keys are limited (8 per 15 minutes per address), wrong session tokens and admin saves are limited too; a session only works for the key generation it was made with. A profile can never contain key-shaped text (the script and the server both refuse it), and the key and sessions are **not** part of backups.

**Worker first** (new `worker.js`): it creates the new tables (`editor_sessions`, `profile_temp`) by itself on the first request. Old data is untouched and old scripts keep working. Order: Worker, then publish the script (Part 10), then dmail (Part 11). After the Worker is updated, make your key in `/database` -> Tools.

### 1.7.0 (Batch 5/8, tag badges and Badge Requests)

* **Tag badges.** Under the medals a profile can show small badges for copyright and character tags the person is a top uploader of, in two groups (Copyright / Character). Hover (or tap) a badge: its name and how it was earned (*Top 1%*, *Top 10*, *Top 3*, *Top 1*).
* **Who gets one.** At least **1,000 uploads of that tag** AND in the **top 1% of the people who uploaded it** (from Danbooru's tag report; if the report cannot be read, the fallback is "at least 1% of all posts of the tag"). Example: 1,340 of 100,000 posts is enough, 1,000 of 200,000 is not.
* **Effects.** Top 10 = white shine, Top 3 = shine + silver glow ring, Top 1 = shine + gold glow ring, plain top 1% = no effect. If the phone / browser is set to "reduce motion" the shine is off.
* **Scan.** Profile -> Customize Profile -> **Tag badges** -> "Scan my uploads". The script looks at the copyright / character tags you use most (top 40 of each from Danbooru's related tags), checks the numbers and claims the badges you qualify for. Artist, general and meta tags are **only on request**: type the tag and press "Check this tag". Tags that are not in the top 40 can be added the same way.
* **Naming.** If a badge for the tag already exists, its name and picture are used. If not, the **first person who qualifies names it** and picks the picture (any Danbooru post / asset link, same as profile pictures). Names can be changed later only through a Badge Request.
* **Keeping it honest.** Your own profile re-checks your badges about every 12 hours. A badge is removed only if a **complete** check says you no longer qualify; a failed or partial check (Danbooru down, report cut off) never removes anything.
* **Badge Requests** (new button in the nav bar next to Customize Profile / Profile Script, and in the Tampermonkey menu). Two tabs: **View** (all badges alphabetically with picture, "Request change") and **Update requests** (before -> after, vote **upvote / meh / downvote**).
  * The first request for a badge opens a **3 day** round. Other requests for the same badge during that round join it and end with it. A request only changes what was edited (name, picture, flavor text), and requests compete only when they change the same thing. At the end, the competing request with the highest score (upvotes minus downvotes, must be above 0) is applied; the ones it beat are rejected.
  * **Tie** -> the badge waits for you: pick the winner in `/database` -> **Badges** (or reject all). If nobody picks within one day the tie expires and the badge is open for requests again.
  * Limits: one open request per person per badge, 6 requests per person per day, at most 6 requests in one round, no duplicates of the current name / picture.
  * Anyone with the script can vote (including the person who asked).
* **`/database` -> Badges** (admin): votes waiting for a decision (Pick / Reject), the badge list (Holders / Edit / Delete), a form to create a badge by hand, removing a single holder. Backups include tag badges, holders, requests and votes.
* A **daily job** on the Worker closes finished rounds and expires old ties even if nobody opens the page. Decided requests stay on the list for 7 days; older ones are behind **Show older history** until they are deleted after 90.

**Worker first** (new `worker.js`): it creates the four new tables (`tag_badges`, `tag_holders`, `bur_requests`, `bur_votes`) by itself on the first request; old data is not touched and old scripts keep working (they just do not show tag badges or the Badge Requests button). Order: Worker, then publish the script (Part 10), then dmail (Part 11).

**Things to know about 1.7.0:** the scan sees related tags (Danbooru samples about 1,000 posts for them), so a tag you use only a little may need the manual "Check this tag". Big tags with very many uploaders can only be judged from the report's first 100 rows (top 100): there the *top 1%* tier is decided from the share fallback.

### 1.6.0 (Batch 4/8, medals and feedback badges)

* **Achievement medals** on top of the statistics of a profile. Defaults: Power uploader (uploads 500 / 2,000 / 10,000 / 50,000, a different picture for each level), Approver (approvals, same numbers), Gardener (post changes 1,000 / 5,000 / 25,000 / 100,000), Flagger (flags 50 / 200 / 1,000 / 5,000, only for people who chose "share my flag count"), Translator (posts translated 50 / 200 / 1,000 / 5,000), Fell for it again (ai-generated posts approved 5 / 20 / 50 / 100) and Oldge (account age 1 / 3 / 7 / 12 years). Medals with one picture use the same image in bronze (level 1), silver, gold and purple (levels 2-4).
* Hover (or tap) a medal: its name, and under it for example "5000+ posts (5323)".
* **Shine.** Level 3 and 4 medals have a white diagonal band that sweeps from the bottom right to the top left (about 0.4 s, once every 3 s since 2.1.0; it was twice before). If the phone / browser is set to "reduce motion" the shine is off.
* **Feedback badges.** Everyone who gave the person positive feedback appears as a small round picture: their customizer profile picture, or the default Albert face. People with a customizer picture come first; blacklisted / blurred pictures are covered like everywhere else. Up to 36 are shown, the rest sits behind "+N more".
* **The numbers are collected by the person's own script** (their statistics table, a few searches, the feedback list) and sent when they save their profile, and again by themselves about twice a day when they open their own profile. Profile -> Profile Script -> "Refresh my medals now" does it on the spot. The levels are worked out in the viewer's script from the numbers and the medal list, so changing a threshold changes every profile at once.
* **People who do not use the script:** on their profile a "Fetch badges" button reads their medals and feedback badges from Danbooru and saves them as a **temporary profile** (only you can edit those, in `/database` -> Medals). When the person starts using the script their own data replaces it (the temporary data stays on the server, nobody sees it).
* New viewer setting: "Show achievement medals and feedback badges above the statistics".
* **`/database` -> Medals** (admin): the medal list with thresholds, icons (one picture or four), unit and description. You can edit the built-in medals, switch them off, and add new ones: *progression* medals (4 levels) or *one-time* medals (e.g. a search like `user:{name} id:10000000` for a "GET" medal). The temporary profiles are listed there with a delete button. Backups include medals and badge data.

**Worker too** (new `worker.js`): it stores the medal list and the collected numbers. It creates its tables and the built-in medals by itself on the first request; old data is not touched and old scripts keep working (they just do not show medals). Update the Worker first, then publish the script (Part 10), then dmail (Part 11).

### 1.5.0 (Batch 3, pictures as posts / assets, tagging, your own blacklist)

* **Pictures are linked as a post or an asset.** In Customize Profile the profile picture, both banners and the background music take a link like `https://danbooru.donmai.us/posts/123` or `.../media_assets/456` (or just `post #123` / `asset #456`). The script finds the real picture itself and saves the id with it, so a picture whose address changes later keeps working. An *asset* has to be tagged once (open its page, press "Tag asset") before it can be used, so its rating is known. Old direct links keep working as long as you do not touch them; a *new* direct link without a post / asset is refused ("Update the script to 1.5.0 or newer").
* **Asset tagging.** On every `/media_assets/N` page a "Tag asset" button (top right) opens tags + rating (General / Sensitive / Questionable / Explicit). Anyone with the script can tag or retag an asset (like a wiki); every change is kept with before / after, shown under "History". You (admin) can lock an asset and revert changes in `/database` -> Assets. Tagged assets can be used by anybody.
* **Your own blacklist engine** over every picture on a profile (profile picture, banners, bio embeds, highlights, the uploads / favorites there). It reads the blacklist of your Danbooru account, or the rules you type in Profile Script, and understands `1boy -1girl`, `project_moon rating:e`, `trap ~rating:q ~rating:e`, `male_focus ~rating:q ~rating:e -1girl -2girls ... -6+girls`. A hidden picture shows a cover with the rule and an **Unblacklist** button; a picture you showed has a **Blacklist again** button on hover. Danbooru's own blacklist toggle is moved to the bar at the bottom of the profile and the script follows it (off = everything is shown).
* **Rating blur.** Viewer setting (default: questionable + explicit): those pictures are blurred, click to show. Pictures with no rating (old links) are shown normally.
* **Background music** has a rating too: a warning is shown before an NSFW track plays.
* `/database` shows the banner on the left of each row with the post link and the direct image link.

**Worker too** (new `worker.js`): it stores the post / asset sources, the asset tags and their history. It creates its new tables by itself on the first request; nothing in the old data is converted or removed. Update the Worker first, then publish the script (Part 10), then dmail (Part 11).

### 1.4.0 (Batch 2, layout)

* Two layouts (Customize Profile, "Layout"): **Steam profile** (the usual: banners on both sides, highlights, embeds) and **Simplistic** (your profile fills the left part of the page, only the right banner is shown, no highlights or image embeds; they are kept and come back if you switch).
* The profile always sits in the middle 3/5 of the page. A banner you do not set leaves an empty space on that side instead of stretching the profile.
* "Statistics position": the statistics can be on the left of the bio instead of the right.
* The gap under the bio when the statistics are taller: the recent uploads (and favorites) move up into it, 6 in a row, sized to fit (both rows if there is room, otherwise a switch between uploads and favorites; "Favorited posts are private" if they are). If the statistics are still a little taller they are cut and a "Show all statistics" button shows the rest.
* A very long bio (taller than the statistics) moves the highlights under the whole profile, and uploads / favorites become a switch instead of two rows.
* The Insights calendar is now at the very bottom of the page, under the uploads and favorites.
* New settings (Profile Script window): "Rounded corners" (untick for square edges) and "Also use this profile layout (an empty one) on people who do not use the script".
* People who do not use the script now get the same layout with nothing in it (their statistics, name, an empty bio). Badges and medals for them come in a later version.

### 1.3.0 (Batch 1, fixes; you get it too when updating from an older version)

* Works on every Danbooru address (`*.donmai.us`, so betabooru too), not on `cdn.donmai.us` or `testbooru`.
* Animated WebP and animated PNG are treated like GIFs (Contributor and above).
* The background music button sits in the navigation bar; new optional "API" link there.
* Each embed in the bio can be left / centre / right / full width / half width.
* Highlights stay in one row beside the bio; banners keep their shape when zooming (shape option, default 1:2).
* Compact statistics; Flags row reveal + optional shared flag count; /database pictures have fallback links.

**Worker too** (new `worker.js`): the old one rejects animated WebP/PNG, embed layouts, banner shape and the flag count.
Update the Worker first, then publish the script (Part 10), then dmail (Part 11).

Layout (1.2.0): the banners are exactly as tall as the profile block, so their bottom lines up with the bottom of the Statistics.
Highlights (up to 4) go right under the bio, beside the statistics, when there is room (the cards shrink or grow to the free space);
if there is not, they go in a centred row below the banners. Recent uploads and favorites are shown 6 per row, equally spaced.
**Worker too** (new `worker.js`): the old one refuses a 4th highlight.

What is new for users: "Request a passkey" with the expected wait time, a **Remember me** checkbox when they paste the
passkey (checked by default; the passkey is then filled in automatically next time, stored only in their browser), the
window skips the passkey for people who have not been sent one while you have verification switched off, and a link to the database.

### The short list for 2.3.0 (for `announce_notes.txt` when everybody is already on 2.2.2)

```
What is new in 2.3.0:
* Tag badge places are more exact (a tie no longer pushes you down), big general and meta tags need approval, and you can ask everybody to vote a tag into a badge.
* General tag badges need 200 uploads + 0.1% of the tag, so big tags have a top 5% again.
* A public medal board (Badge Requests -> Medals): see every medal and who reached which level.
* Names are in Danbooru's own colours by default (the gradient is optional), comments understand DText and have a Preview button.
* Animated WebP, APNG and GIF pictures can be used for profile pictures and icons.
* Pages show your colours and names sooner.
If something looks wrong, reload the page once.
```

### The one list to send your users (for `announce_notes.txt`)

Your users did not see the batches one by one, so this is a single combined text:

```
What is new since the last version you had:
* Two profile layouts (Steam profile / Simplistic), statistics on either side, and a better use of the space under the bio.
* Pictures are linked as a post or an asset (Danbooru links), asset tagging on every media asset page, your own blacklist and a rating blur for pictures.
* Achievement medals, feedback badges and tag badges (for tags you are a top uploader of), plus Badge Requests where everybody votes on badge names and pictures.
* Name styles: your name can have a level gradient or your own (checked, safe) CSS look everywhere it appears. Profile pictures on forum posts.
* Friends, comments on profiles, and a Report button for pictures with a wrong rating or tags.
* Passkeys can now arrive within a minute or two instead of waiting for a person, and you can hide single tag badges from your profile.
* Medals appear on other people's profiles by themselves, and there are buttons to fetch medals and scan tag badges for anybody. If you do not want medals or feedback badges on your profile, there are two tick boxes in Customize Profile.
* Names are drawn in the gradient of their level by default (you can switch back to Danbooru's colours in Profile Script), and hovering over a username shows the person's picture in Danbooru's little window.
* Smaller things: animated WebP/PNG, embed layouts, banner shapes, music in the nav bar, an optional API link, a compact statistics table.
Everything is in Profile -> Customize Profile and Profile Script. If something looks wrong, reload the page once.
```

And for people who were already on 2.1.0, the short version of 2.2.1:

```
What is new in 2.2.1:
* One "Profile Customizer" button in the navigation bar that rolls the script's buttons out. "Badge Requests (3)" shows how many votes are open.
* Tag badges got proper rules: sections by category, an honorary badge for owning more than a third of a small tag, a top 5% / top 1% tier checked against the real list of uploaders, flavor text and "Contributed x% of the posts". "Badge progress" under the badges shows how close you are to the next ones.
* You can vote to take a bad tag out of the badges (and to bring it back) in Badge Requests.
* Comments can show pictures (!post #123 or !asset #123), can be reported, and there is a feed of the newest comments on every profile.
* A scan bot on the server fills in medals and tag badges ahead of time, so profiles are full without everybody pressing buttons.
* New: a small version button in the navigation bar shows your version and the newest one, with an Update link when yours is old.
* Your place in a tag now comes from a count of all its uploaders when the bot has one, and "Refresh rank" next to each tag badge re-checks it on the spot.
* New: put your birthday (dd/mm/yyyy) in Customize Profile. Keep it private (it stays in your browser) or show it: then it appears under your join date, you get the Unc medal at 20 / 30 / 40 / 50, a party hat sits on your picture and confetti flies on your profile on your birthday.
Update by reloading Danbooru once; the script updates itself within a day.
```

And if everybody is already on 2.2.1, this is the short version of 2.2.2:

```
What is new in 2.2.2:
* New: you can put your badges in the order you like (Customize Profile -> Order of the badges). Medals, tag badges and feedback badges stay in their own groups.
* Behind the scenes the badge scan and the uploader counting work together much better: a tag badge you qualify for should now appear within hours, not weeks.
* More medals may be created from your profile numbers (comments, favorites, votes, past names and more). They fill in the next time your script reads your own profile.
Update by reloading Danbooru once; the script updates itself within a day.
```

Save that block (without the three backtick lines) as `announce_notes.txt` next to `dpc_announce.py` before the real run.

## Part 14. The scan bot and the scan tool (2.2.0)

**What it is.** A small worker inside your Worker that reads Danbooru slowly, a little every minute, and saves for people ahead of time: their medal numbers, their feedback badges, the tag badges they qualify for, and their **badge progress**. Then a profile is full the first time anybody opens it, and nobody has to press **Fetch medals** or **Scan tag badges** (those buttons stay for when you want them now). It reads only public pages and public searches, anonymously, with the honest name the Worker already uses (`DanbooruProfileCustomizer/2.2.0; user #1371593`).

**Two lists**

| List | Who | How it runs |
|---|---|---|
| **Verified people** | everybody who has a passkey or a saved profile (the script users) | the first run is started **by you**; after it finished it **repeats by itself every 3 weeks** (the next date is shown); anybody can still press the refresh in their own editor |
| **Top 1000 uploaders** | the 1000 biggest uploaders of Danbooru (10 pages of the user list sorted by uploads) who do **not** use the script; they get **temporary profiles** (the same ones **Fetch badges** makes) | **only when you start it**, never by itself. Their temporary profile is shown until they register |

**Starting it (first runs are manual, as you asked)**

1. `/database` -> **Badge scan** -> **Switch on**. Nothing starts yet.
2. Press **Scan again now** / **Start the first scan** for **Verified people** first. Watch the **Recent scans** table: people done, people failed. A person who could not be read is tried again later in the same run; if Danbooru refuses ("429" or its bot protection) the bot rests and sends you a push message (Part 6) once. Since 2.2.2 the rest grows: **2, then 5, 10 and 15 minutes** when Danbooru says "too many requests" (it starts again from 2 after a clean run or after **Resume now**), and **30 minutes** when Danbooru shows its bot protection. The scan continues by itself afterwards (**Resume now** in the tab cancels the wait, for both scans).
3. When you like what you see, start the **top 1000** list.
4. A new member (their passkey dmail is sent, by the agent, by you, or by the Worker) is **scanned right away**, in a small job of their own that goes ahead of a running big scan, so a new profile is full from the first minute. This only happens while the bot is switched on.

**What it saves**

* **Medals and feedback badges** as temporary numbers (`scanned_by 0`). A person's own numbers (from their own browser) always win and are never touched.
* **Tag badges**: only for tags whose badge **already exists**. A qualifying tag that nobody has made a badge for is **not created**: it is saved as a *candidate*, and the person is told in *Customize Profile* that it is available (they name it, as always). A badge the person claimed themselves is left alone; a badge the bot gave is updated or removed when the person no longer qualifies, but **only when the answer was final** (anything that could not be read never removes a badge). Old "1% of the posts" badges are converted to their real tier by the next scan.
* **Badge progress** for **verified** people only (the temporary profiles do not get it).
* The cost: on the free plan one run may make 50 requests (web and database together), so the bot works in slices of 40 per minute, 250 ms apart. That is at most 2400 requests an hour. How many a person takes depends on how many plausible tags they have (the fast scan only counts those); the first real run will tell you, and I could not measure it against the real Danbooru from here. `SCAN_TICK_REQUESTS` in the Worker variables raises the slice on a paid plan (up to 900; the tab shows the limits in force).

**The scan tool on your own device (`dpc_scan.py`)**

The same scan, run from **your** computer or phone with **your** Danbooru login, so it is not held back by the Worker's 50-request limit or by Danbooru's bot protection, and your account level lets it search with more tags. Use it for the first big runs, or when the bot is paused. It sends the raw numbers to the Worker, which decides what they earn with the same rules (so the rules cannot differ).

```
python dpc_scan.py verified                 # everybody who registered
python dpc_scan.py temporary                # the top 1000 uploaders as temporary profiles
python dpc_scan.py verified --only 123,456  # only these ids
python dpc_scan.py temporary --top 300      # only the first 300 of the list
python dpc_scan.py verified --dry-run       # read everything, send nothing
python dpc_scan.py verified --fresh         # forget a stopped run and start over
```

* It uses the **same `.env` and folder as `dpc_agent.py`** (Part 3). Optional lines: `SCAN_PACE_SECONDS=0.4` (pause between two Danbooru requests) and `SCAN_PAUSE_MINUTES=30` (wait when Danbooru rate limits it).
* **Stop it with Ctrl+C any time**; it remembers who it did in `scan_state_<list>.json` and continues where it stopped. When a run finishes it tells the Worker, which starts the 3-week countdown for the next automatic verified round.
* **One difference from the bot:** the bot also re-checks the tags a person already holds a badge for and the tags saved as candidates; the Python tool only looks at the plausible tags from the related-tag list, so it cannot know those. Run the bot for the regular rounds and use the tool to get ahead.
* The tool is `dpc_scan.py`; its numbers are compared with the Worker's own functions in my tests (the rules cannot drift apart silently).

**The Badge scan tab** (called Scan bot before 2.2.2) shows: on / off, a **What it is doing** card (the person being scanned, the step, how many tags are checked, what the last minute did, who waits for the uploaders scan), the two lists with their last and next run, what the bot has saved so far, the recent scans, a **Badge progress of a person** box (type a user id), and any error (paused until ..., the last problem). **Switch off** stops it within a minute and keeps everything it saved.

## Part 15. The uploader census (2.2.1)

**Why it exists.** Danbooru's uploader report shows only the first 100 uploaders of a tag, and the trick of leaving uploaders out of the search to see further does not work for big tags (a logged-out search takes two tags only, and even a logged-in one only fits about 50 exclusions). To tell whether somebody is in the top 1% of a tag we need to know **how many people uploaded the tag**, so the census counts them: it reads every post of the tag, oldest first, and counts posts per uploader.

**What it does, in plain steps**

1. A tag is queued: by you (**Add tags**), by **Queue the tags from the scans** (every tag where a scan saw somebody qualify), or by a person's script asking for it (`Census.want`, limited per person). Commentary tags are never queued.
2. The bot reads the tag 200 posts at a time (`/posts.json?tags=TAG order:id id:>LAST`, only the post id and the uploader id), a few pages every minute, and keeps counting where it stopped. Tags whose report lists fewer than 100 uploaders need no reading at all: the report already is the full list.
3. When it has seen everything it keeps a compact ranking (how many uploaders have how many posts), plus the top 100 uploaders with their names. The state shows as **queued / running / done / too big (report only) / failed**.
4. A finished tag is read again after **21 days**, only the new posts (`id:>last post`), so it stays up to date at a small cost. The old ranking stays usable while a new pass runs.
5. **Over 1,000,000 posts:** such a tag (of any type) waits on the approval list. Once approved it is counted to the end (about 4 hours per million posts), because Danbooru cannot make the uploader report of a tag that big within its time limit.
6. **Too big:** a smaller tag with 15,000 or more different uploaders (the **cap**, 15,000 to 100,000, set in the tab) is not read to the end. Its state is **too big (report only)**: the script then uses the first 100 places of the report, and because such a tag has at least that many uploaders, **every place up to 150 counts as top 1%** there (150 places x 100 = 15,000).

**The Uploaders scan tab** (`/database` -> **Uploaders scan**, called Uploaders before 2.2.2): **Switch on / off**, the **cap**, **census share** (how much of a bot slice the census may use while the scan bot also has people to do: 50% by default), **Add tags** (type tag names), **Queue the tags from the scans**, a table of every counted tag (state, uploaders, posts read, problem, **Again** = start that tag over, delete), and a search over the counted tags. **Everybody** can see the result without logging in on the page `/uploaders` (top 100 uploaders of a tag and a "your place" box).

**Costs and limits (honest)**

* It runs in the same one-minute cron slice as the scan bot (Part 14), so the cron trigger from the update steps is what drives it. Nothing runs while the census is off.
* One tag is **one database row** (about 100 to 250 KB for a mid-size tag at 15,000 uploaders, kept as base64 text). It is **not part of the backups** (a restore just lets the census count again).
* **Not verified here** (I cannot reach Cloudflare or Danbooru from here): that the free plan's 10 ms of CPU per run is enough for the busiest tags (I measured the merge of a 15,000-uploader state at about 3 to 6 ms on a normal computer; if Cloudflare shows "exceeded CPU" for the census, lower the **cap** or the **census share**), the free plan's daily database write limit while many tags are counted, and Danbooru's `order:id id:>N` search and `only=` fields on the real site (they are documented, but the census has never talked to the real Danbooru). Trouble (rate limit, bot protection) makes the census rest on its own, **separately from the badge scan** (2.2.2); a tag that hits a problem is never given up: it waits 1, 2, 4, 8, 16, 32 minutes and then 1 hour between tries and continues where it stopped (**Try now** skips the wait, **Start over** counts the tag again from its first post).
* A census is a **snapshot**: a person's place in it is as old as the last pass (up to about 3 weeks). Scans that run by themselves use the census when it is younger than about 3 weeks, otherwise the report; the manual **Refresh rank** always uses a fresh report.

**What you do:** switch it on, press **Queue the tags from the scans** once after the first verified scan, and let it run for a day or two. A mid-size tag (a few thousand posts) finishes in minutes, a tag with half a million posts takes days at free-plan speed. Everything stays correct while it is running: a tag that is not finished is just "not known yet".

## Part 16. Read-only mode (maintenance, 2.2.1)

**What it is.** One switch for when you update the Worker, restore a backup or fix the database: while it is **on**, nobody can change anything, so nothing can break half-way and no half-saved profile is left behind.

* **Switch:** `/database` -> the top bar -> **Read-only: off / ON** (admin only). It asks you to confirm and lets you type a short note ("Moving the database, back soon"), which people see. Everybody who is logged in to `/database` also sees a red banner while it is on, for as long as it lasts.
* **What is blocked:** every change from the script (saving a profile, claiming or releasing a badge, votes, comments, friends, reports, asset edits, passkey requests) and every change from `/database`. The script shows the message "The site is in read-only mode ...", with your note, and tells people to try again in a few minutes (the answer is HTTP 503 `read_only` with a 2-minute retry hint, and nothing was saved).
* **What still works:** reading everything (profiles, `/uploaders`, badge lists, status), logging in and out of `/database`, the switch itself, sending the backup dmail, and the few "POST" calls that only read (badge request list, friends list, your own tag badges).
* **What pauses:** the scan bot, the census, the cron housekeeping and the resolution of badge requests. Only the daily backup still runs. When you switch it off again they continue by themselves.
* **It switches itself on only when you press it.** If the settings cannot be read at all, the Worker treats that as read-only (it is the safe side).
* A change that reaches the Worker in the second between pressing the button and the Worker noticing (the state is cached for 3 seconds) can still go through; that is fine, it is saved completely.

## Troubleshooting

| Problem | Fix |
|---|---|
| `/database` says "Access denied" for The_Chaplain | The secret must match `ADMIN_SECRET` exactly (no spaces). After 8 wrong tries from one address you are blocked for 15 minutes. |
| Login says "The server has no ADMIN_SECRET (24+ characters)" | Add the secret in Settings → Variables and Secrets, then deploy again. |
| Agent: "The server refused the secret" | `DPC_ADMIN_SECRET` in `.env` differs from `ADMIN_SECRET`. |
| Agent: "Danbooru refused to send the dmail" | The API key lacks dmail permission or is wrong. Make a new key, or leave its permissions at the default. |
| Site says 1-3 business days although the script runs | The script has not polled for 3 minutes: check `tmux attach -t dpc`, the phone's connection, and battery optimisation. |
| A request says **failed** | The account does not exist, is banned, or Danbooru refused the dmail. Read the red text, then **Requeue** or **Dismiss**. |
| A user says the passkey dmail never came | They may have dmail filters. Check the Requests tab for **sent**, or **Reset passkey** and **Issue by hand**. |
| The window says "Could not reach the profile server" | `CONFIG.SERVER` in the userscript is wrong or the Worker is not deployed. |
| Automatic passkeys: the Test fails at "dmail permission" or "login" | `BOT_USERNAME` / `BOT_API_KEY` are wrong, or the key may not create dmails. Make a new key (Part 12), update the secret, deploy, test again. |
| Automatic passkeys: the Test fails with a 403 "bot protection" message | Danbooru is blocking the Worker. Stay on manual (the agent script works as before) and try again another day. |
| It says automatic passkeys "switched itself back to manual" | Read the reason shown in the box. Requests are waiting for you or the agent script. Fix the cause, press **Test**, then **Switch to automatic** again. |
| Pictures on `/database` stay empty | Open **Tools -> Pictures** and press **Check pictures**: it tells you if the Worker can reach Danbooru's picture server and what it answered. |
| A tag badge shows for you but not for visitors | You pressed **Hide** on it (Customize Profile -> Tag badges). Press **Show**. |
| The scan bot does nothing | Is it **on** in `/database` -> Badge scan, and did you add the one-minute cron trigger (Start here, step 4)? Did you start a scan (the bot does not start the first one by itself)? Is it paused (the tab says so)? |
| The bot says "stopped for 30 minutes" (429 / bot protection) | Danbooru is refusing the Worker. It continues by itself afterwards. In the meantime (or instead) run `python dpc_scan.py verified` from your own device. |
| A person has no "Badge progress" button | The button only appears when the bot saved numbers for them in a **verified** scan. Start a verified scan, or scan only them: `python dpc_scan.py verified --only ID`. |
| "could not be verified" in a scan window | The top 1% / 5% could not be proven from Danbooru's list (a place beyond 100 in a big tag, or the list could not be read). Nothing is given or taken away; try again later or ask for a vote. |
| The party hat sits a bit off on a real picture | Change the numbers in `CONFIG.HAT` at the top of the script (`X`, `Y`, `SIZE`, `ROUND_X`, `ROUND_Y`, `ANGLE`). |
| No confetti on a birthday | The confetti plays once per page load, on the person's own profile, on the day of the birthday and the day after, and not when the phone's "reduce motion" / "remove animations" setting is on. |

## Changing the Worker address (the email-based subdomain)

Workers & Pages → **Account details** (right side) → **Subdomain → Edit**. Pick a name that does not reveal your email.
Afterwards update `CONFIG.SERVER` in the userscript and `DPC_SERVER` in the agent's `.env`. Everyone using the script needs the
new userscript version, so do this before you share it widely.
