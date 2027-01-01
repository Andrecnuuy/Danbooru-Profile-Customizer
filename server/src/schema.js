// Tables added after the first release. They are created on first use (CREATE TABLE IF NOT EXISTS), so an existing
// deployment only needs the new worker.js pasted in: no SQL has to be run by hand.

export const EXTRA_KEYS_TABLES = [
  `CREATE TABLE IF NOT EXISTS passkey_requests (
    user_id       INTEGER PRIMARY KEY,
    user_name     TEXT,
    status        TEXT    NOT NULL,
    issued_by     TEXT,
    member_no     INTEGER,
    requested_at  INTEGER NOT NULL,
    issued_at     INTEGER,
    sent_at       INTEGER,
    last_error    TEXT,
    attempts      INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS grants (
    user_id               INTEGER PRIMARY KEY,
    media                 INTEGER NOT NULL DEFAULT 0,
    source                TEXT    NOT NULL DEFAULT 'agent',
    level                 INTEGER,
    level_string          TEXT,
    name                  TEXT,
    checked_at            INTEGER,
    refresh_requested_at  INTEGER,
    updated_at            INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS settings (
    key    TEXT PRIMARY KEY,
    value  TEXT NOT NULL
  )`,
  // Sessions of the hidden editor entrance (script 1.8.0). Only the hash of the token is stored; gen = the generation of the editor key it was made with.
  `CREATE TABLE IF NOT EXISTS editor_sessions (
    token_hash    TEXT    PRIMARY KEY,
    gen           INTEGER NOT NULL,
    created_at    INTEGER NOT NULL,
    expires_at    INTEGER NOT NULL,
    last_used_at  INTEGER
  )`,
];

import { BUILTIN_MEDALS } from './medals_builtin.js';

// Tables of the profile database that came later (asset tagging 1.5.0; medals, badges and temporary profiles 1.6.0; tag badges and BUR 1.7.0;
// the marker of temporary profile rows 1.8.0; friends, comments, reports and edit pauses 1.9.0).
export const EXTRA_PROFILES_TABLES = [
  `CREATE TABLE IF NOT EXISTS assets (
    asset_id         INTEGER PRIMARY KEY,
    md5              TEXT    NOT NULL,
    rating           TEXT    NOT NULL,
    tags             TEXT    NOT NULL,
    version          INTEGER NOT NULL DEFAULT 1,
    locked           INTEGER NOT NULL DEFAULT 0,
    updated_by       INTEGER,
    updated_by_name  TEXT,
    created_at       INTEGER NOT NULL,
    updated_at       INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS asset_history (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    asset_id       INTEGER NOT NULL,
    version        INTEGER NOT NULL,
    action         TEXT    NOT NULL,
    before_rating  TEXT,
    before_tags    TEXT,
    after_rating   TEXT,
    after_tags     TEXT,
    user_id        INTEGER,
    user_name      TEXT,
    ip_hash        TEXT,
    created_at     INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_asset_history_asset ON asset_history (asset_id, id DESC)',
  `CREATE TABLE IF NOT EXISTS medal_defs (
    id           TEXT    PRIMARY KEY,
    name         TEXT    NOT NULL,
    level_names  TEXT    NOT NULL DEFAULT '',
    kind         TEXT    NOT NULL,
    source       TEXT    NOT NULL,
    req          TEXT    NOT NULL,
    levels       TEXT    NOT NULL,
    icons        TEXT    NOT NULL,
    unit         TEXT    NOT NULL DEFAULT '',
    description  TEXT    NOT NULL DEFAULT '',
    flavor       TEXT    NOT NULL DEFAULT '',
    effect       TEXT    NOT NULL DEFAULT 'tint',
    enabled      INTEGER NOT NULL DEFAULT 1,
    sort         INTEGER NOT NULL DEFAULT 100,
    built_in     INTEGER NOT NULL DEFAULT 0,
    created_at   INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL
  )`,
  // One row per person and kind: 'own' (sent by the person's own script) or 'temp' (a temporary profile made by a visitor's scan).
  `CREATE TABLE IF NOT EXISTS badge_data (
    user_id          INTEGER NOT NULL,
    kind             TEXT    NOT NULL,
    user_name        TEXT,
    stats            TEXT    NOT NULL,
    extra            TEXT    NOT NULL,
    feedback         TEXT    NOT NULL,
    scanned_by       INTEGER,
    scanned_by_name  TEXT,
    created_at       INTEGER NOT NULL,
    updated_at       INTEGER NOT NULL,
    PRIMARY KEY (user_id, kind)
  )`,
  // Tag badges (script 1.7.0): one badge per tag (the name and icon the first holder chose), the people who hold it, and the
  // "badge update requests" (BUR) with their votes.
  `CREATE TABLE IF NOT EXISTS tag_badges (
    tag              TEXT    PRIMARY KEY,
    category         TEXT    NOT NULL,
    name             TEXT    NOT NULL,
    icon             TEXT    NOT NULL,
    flavor           TEXT    NOT NULL DEFAULT '',
    named_by         INTEGER,
    named_by_name    TEXT,
    created_at       INTEGER NOT NULL,
    updated_at       INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS tag_holders (
    user_id      INTEGER NOT NULL,
    tag          TEXT    NOT NULL,
    count        INTEGER NOT NULL,
    total        INTEGER,
    rank         INTEGER,
    tier         TEXT    NOT NULL,
    hidden       INTEGER NOT NULL DEFAULT 0,
    scanned_by   INTEGER,
    honorary     INTEGER NOT NULL DEFAULT 0,
    uploaders    INTEGER,
    created_at   INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL,
    PRIMARY KEY (user_id, tag)
  )`,
  'CREATE INDEX IF NOT EXISTS idx_tag_holders_tag ON tag_holders (tag)',
  // Advanced badges (script 2.5.0): badges for a search of several terms. The badge itself is a row of tag_badges under `key` ('adv:<id>');
  // this holds the search, the minimum, the emoji name and where the count stands (counting | counted | live | rejected).
  `CREATE TABLE IF NOT EXISTS adv_badges (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    key              TEXT,
    terms            TEXT    NOT NULL,
    emoji            TEXT    NOT NULL,
    search           TEXT    NOT NULL,
    need_tags        TEXT    NOT NULL DEFAULT '',
    not_tags         TEXT    NOT NULL DEFAULT '',
    need             INTEGER NOT NULL,
    hon_need         INTEGER NOT NULL,
    state            TEXT    NOT NULL DEFAULT 'counting',
    note             TEXT,
    total            INTEGER,
    created_by       INTEGER NOT NULL,
    created_by_name  TEXT,
    name             TEXT    NOT NULL,
    icon             TEXT    NOT NULL,
    flavor           TEXT,
    created_at       INTEGER NOT NULL,
    updated_at       INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_adv_key ON adv_badges (key)',
  "CREATE INDEX IF NOT EXISTS idx_adv_counted ON adv_badges (id) WHERE state = 'counted'",
  `CREATE TABLE IF NOT EXISTS bur_requests (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    tag                TEXT    NOT NULL,
    new_name           TEXT    NOT NULL,
    new_icon           TEXT    NOT NULL,
    old_name           TEXT    NOT NULL,
    old_icon           TEXT    NOT NULL,
    requested_by       INTEGER NOT NULL,
    requested_by_name  TEXT,
    created_at         INTEGER NOT NULL,
    ends_at            INTEGER NOT NULL,
    status             TEXT    NOT NULL,
    score              INTEGER NOT NULL DEFAULT 0,
    decided_at         INTEGER,
    kind               TEXT    NOT NULL DEFAULT 'rename',
    reason             TEXT,
    category           TEXT,
    old_flavor         TEXT,
    new_flavor         TEXT,
    need               INTEGER,
    total              INTEGER
  )`,
  'CREATE INDEX IF NOT EXISTS idx_bur_requests_tag ON bur_requests (tag, status)',
  // Tags that cannot be badges (script 2.2.0): voted out (or put here by the admin). Nothing is deleted: the badge and its holders stay in
  // the database and show up again when a vote brings the tag back.
  `CREATE TABLE IF NOT EXISTS tag_exclusions (
    tag          TEXT    PRIMARY KEY,
    category     TEXT,
    name         TEXT,
    icon         TEXT,
    reason       TEXT,
    excluded_by  TEXT    NOT NULL,
    request_id   INTEGER,
    created_at   INTEGER NOT NULL
  )`,
  // Badge progress (2.2.0): what the bot saw of a verified person's tags, near misses included (the count, the place among the uploaders, how far the
  // next tiers are), shown in the "Badge progress" window. Replaced as a whole by every verified scan of the person.
  `CREATE TABLE IF NOT EXISTS tag_progress (
    user_id        INTEGER NOT NULL,
    tag            TEXT    NOT NULL,
    category       TEXT    NOT NULL,
    count          INTEGER NOT NULL,
    total          INTEGER,
    need           INTEGER,
    honorary_need  INTEGER,
    rank           INTEGER,
    uploaders      INTEGER,
    tier           TEXT,
    honorary       INTEGER NOT NULL DEFAULT 0,
    leaders        TEXT,
    updated_at     INTEGER NOT NULL,
    PRIMARY KEY (user_id, tag)
  )`,
  // The scan bot (script 2.2.0): jobs, the people still to scan, and the tag badges it found for people (kept for them to take).
  `CREATE TABLE IF NOT EXISTS scan_jobs (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    kind         TEXT    NOT NULL,
    trigger      TEXT    NOT NULL,
    status       TEXT    NOT NULL,
    total        INTEGER NOT NULL DEFAULT 0,
    done         INTEGER NOT NULL DEFAULT 0,
    failed       INTEGER NOT NULL DEFAULT 0,
    progress     TEXT,
    note         TEXT,
    started_at   INTEGER NOT NULL,
    finished_at  INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS scan_queue (
    job_id      INTEGER NOT NULL,
    user_id     INTEGER NOT NULL,
    user_name   TEXT,
    state       TEXT    NOT NULL,
    progress    TEXT,
    tries       INTEGER NOT NULL DEFAULT 0,
    error       TEXT,
    updated_at  INTEGER NOT NULL,
    PRIMARY KEY (job_id, user_id)
  )`,
  'CREATE INDEX IF NOT EXISTS idx_scan_queue_state ON scan_queue (job_id, state)',
  `CREATE TABLE IF NOT EXISTS scan_candidates (
    user_id     INTEGER NOT NULL,
    tag         TEXT    NOT NULL,
    category    TEXT    NOT NULL,
    count       INTEGER NOT NULL,
    total       INTEGER,
    rank        INTEGER,
    uploaders   INTEGER,
    tier        TEXT    NOT NULL,
    honorary    INTEGER NOT NULL DEFAULT 0,
    added       INTEGER NOT NULL DEFAULT 0,
    scanned_at  INTEGER NOT NULL,
    PRIMARY KEY (user_id, tag)
  )`,
  // The tag census (script 2.2.1): the whole ranking of a tag, counted by the bot reading the tag's posts (see census.js). One row per tag (a row per
  // uploader would cost a database write per uploader, far more than the free plan's daily writes):
  //   counts     the working list while the bot reads: JSON [uploader id, posts, uploader id, posts, ...] (dropped when the state is 'big')
  //   hist       the finished ranking as a histogram [[posts, how many uploaders made exactly that many], ...] biggest first: the place of
  //              somebody with N posts is 1 + the uploaders with more, and the sum is the number of uploaders. Kept while the next pass runs.
  //   snap_posts the tag's posts the histogram was made from (the posts read when the pass ended)
  //   top        the report's top 100 uploaders [[id, name, posts], ...] with names, for the public page
  // state: queued | running | done (the newest post was reached) | big (too many uploaders / posts to count fully: ranks come from the report) | failed
  `CREATE TABLE IF NOT EXISTS tag_census (
    tag           TEXT    PRIMARY KEY,
    category      TEXT,
    state         TEXT    NOT NULL,
    total         INTEGER,
    scanned       INTEGER NOT NULL DEFAULT 0,
    last_id       INTEGER NOT NULL DEFAULT 0,
    uploaders     INTEGER NOT NULL DEFAULT 0,
    counts        TEXT,
    hist          TEXT,
    snap_posts    INTEGER,
    top           TEXT,
    top_at        INTEGER,
    requested_by  INTEGER,
    requested_at  INTEGER NOT NULL,
    started_at    INTEGER,
    finished_at   INTEGER,
    next_at       INTEGER NOT NULL DEFAULT 0,
    tries         INTEGER NOT NULL DEFAULT 0,
    error         TEXT,
    updated_at    INTEGER NOT NULL,
    forced        INTEGER NOT NULL DEFAULT 0,
    approval      TEXT,
    win           INTEGER NOT NULL DEFAULT 0
  )`,
  'CREATE INDEX IF NOT EXISTS idx_tag_census_pick ON tag_census (state, next_at, updated_at)',
  // People the badge scan found qualifying by their post count on a tag whose ranking the census has not finished (2.2.2): the census counts that tag
  // first, and when it is done the person is checked again at once (census.js, settleWaiters) instead of waiting for the next 3-week round.
  `CREATE TABLE IF NOT EXISTS census_waiters (
    tag        TEXT    NOT NULL,
    user_id    INTEGER NOT NULL,
    user_name  TEXT,
    category   TEXT    NOT NULL,
    count      INTEGER NOT NULL,
    total      INTEGER,
    at         INTEGER NOT NULL,
    PRIMARY KEY (tag, user_id)
  )`,
  // Names for the places of a leaderboard below the first page (script 2.3.0): the counts only know account ids. `wanted_at` = somebody looked at a page with
  // this id in it; `found_at` is set when the bot asked Danbooru (a null `name` then means Danbooru did not tell); `tries` counts the answers that did not arrive.
  `CREATE TABLE IF NOT EXISTS census_names (
    user_id    INTEGER PRIMARY KEY,
    name       TEXT,
    wanted_at  INTEGER NOT NULL,
    found_at   INTEGER,
    tries      INTEGER NOT NULL DEFAULT 0
  )`,
  // A profile row the admin made for somebody who has not registered yet (script 1.8.0): a temporary profile. Only the admin edits it, and the
  // person's own first save replaces it (the old text stays in the history, it is never shown or merged).
  `CREATE TABLE IF NOT EXISTS profile_temp (
    user_id     INTEGER PRIMARY KEY,
    created_at  INTEGER NOT NULL
  )`,
  // Profile suggestions for people without the script (suggest.js): what is proposed, the votes, and the people the admin switched it off for.
  `CREATE TABLE IF NOT EXISTS profile_suggestions (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    target_id    INTEGER NOT NULL,
    target_name  TEXT,
    author_id    INTEGER NOT NULL,
    author_name  TEXT,
    reason       TEXT    NOT NULL,
    changes      TEXT    NOT NULL,
    before       TEXT    NOT NULL,
    created_at   INTEGER NOT NULL,
    ends_at      INTEGER NOT NULL,
    status       TEXT    NOT NULL DEFAULT 'open',
    score        INTEGER NOT NULL DEFAULT 0,
    note         TEXT,
    decided_at   INTEGER
  )`,
  'CREATE INDEX IF NOT EXISTS idx_suggestions_status ON profile_suggestions (status, ends_at)',
  'CREATE INDEX IF NOT EXISTS idx_suggestions_target ON profile_suggestions (target_id, status)',
  'CREATE INDEX IF NOT EXISTS idx_suggestions_author ON profile_suggestions (author_id, status)',
  `CREATE TABLE IF NOT EXISTS suggestion_votes (
    suggestion_id  INTEGER NOT NULL,
    voter_id       INTEGER NOT NULL,
    voter_name     TEXT,
    vote           INTEGER NOT NULL,
    created_at     INTEGER NOT NULL,
    updated_at     INTEGER NOT NULL,
    PRIMARY KEY (suggestion_id, voter_id)
  )`,
  `CREATE TABLE IF NOT EXISTS suggest_blocked (
    user_id     INTEGER PRIMARY KEY,
    created_at  INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS bur_votes (
    request_id  INTEGER NOT NULL,
    voter_id    INTEGER NOT NULL,
    vote        INTEGER NOT NULL,
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL,
    PRIMARY KEY (request_id, voter_id)
  )`,
  // Social features (script 1.9.0): friends, friend requests, profile comments, reports of pictures and the edit pauses they lead to.
  // Every person's own switches live in social_settings (friend list public? comments on?).
  `CREATE TABLE IF NOT EXISTS social_settings (
    user_id         INTEGER PRIMARY KEY,
    friends_public  INTEGER NOT NULL DEFAULT 0,
    comments_on     INTEGER NOT NULL DEFAULT 1,
    updated_at      INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS friend_requests (
    from_id     INTEGER NOT NULL,
    to_id       INTEGER NOT NULL,
    from_name   TEXT,
    created_at  INTEGER NOT NULL,
    PRIMARY KEY (from_id, to_id)
  )`,
  'CREATE INDEX IF NOT EXISTS idx_friend_requests_to ON friend_requests (to_id)',
  // One row per friendship, a_id < b_id.
  `CREATE TABLE IF NOT EXISTS friends (
    a_id        INTEGER NOT NULL,
    b_id        INTEGER NOT NULL,
    a_name      TEXT,
    b_name      TEXT,
    created_at  INTEGER NOT NULL,
    PRIMARY KEY (a_id, b_id)
  )`,
  'CREATE INDEX IF NOT EXISTS idx_friends_b ON friends (b_id)',
  // Profile likes and visits (2.5.0, visits.js). visitor_id 0 = anonymous.
  `CREATE TABLE IF NOT EXISTS profile_likes (
    profile_id  INTEGER NOT NULL,
    liker_id    INTEGER NOT NULL,
    created_at  INTEGER NOT NULL,
    PRIMARY KEY (profile_id, liker_id)
  )`,
  `CREATE TABLE IF NOT EXISTS profile_visits (
    profile_id    INTEGER NOT NULL,
    visitor_id    INTEGER NOT NULL,
    visitor_name  TEXT,
    visits        INTEGER NOT NULL DEFAULT 0,
    last_at       INTEGER NOT NULL,
    PRIMARY KEY (profile_id, visitor_id)
  )`,
  'CREATE TABLE IF NOT EXISTS profile_counts (user_id INTEGER PRIMARY KEY, visits INTEGER NOT NULL DEFAULT 0)',
  `CREATE TABLE IF NOT EXISTS profile_comments (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    profile_id   INTEGER NOT NULL,
    author_id    INTEGER NOT NULL,
    author_name  TEXT,
    body         TEXT    NOT NULL,
    created_at   INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_profile_comments_profile ON profile_comments (profile_id, id DESC)',
  `CREATE TABLE IF NOT EXISTS profile_reports (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    target_id      INTEGER NOT NULL,
    target_name    TEXT,
    reporter_id    INTEGER NOT NULL,
    reporter_name  TEXT,
    element        TEXT    NOT NULL,
    src            TEXT,
    problem        TEXT    NOT NULL,
    note           TEXT,
    status         TEXT    NOT NULL DEFAULT 'open',
    admin_note     TEXT,
    limit_hours    INTEGER,
    created_at     INTEGER NOT NULL,
    decided_at     INTEGER
  )`,
  'CREATE INDEX IF NOT EXISTS idx_profile_reports_status ON profile_reports (status, id DESC)',
  // Reports about one comment (script 2.2.0): the text is copied into the report, so the admin still sees it when the comment is gone.
  `CREATE TABLE IF NOT EXISTS comment_reports (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    comment_id     INTEGER NOT NULL,
    profile_id     INTEGER NOT NULL,
    profile_name   TEXT,
    author_id      INTEGER NOT NULL,
    author_name    TEXT,
    reporter_id    INTEGER NOT NULL,
    reporter_name  TEXT,
    body           TEXT    NOT NULL,
    reason         TEXT    NOT NULL,
    note           TEXT,
    status         TEXT    NOT NULL DEFAULT 'open',
    admin_note     TEXT,
    created_at     INTEGER NOT NULL,
    decided_at     INTEGER
  )`,
  'CREATE INDEX IF NOT EXISTS idx_comment_reports_status ON comment_reports (status, id DESC)',
  'CREATE INDEX IF NOT EXISTS idx_comment_reports_comment ON comment_reports (comment_id)',
  'CREATE INDEX IF NOT EXISTS idx_profile_comments_author ON profile_comments (author_id, id DESC)',
  // Profile editing paused by the admin after a report (until = unix seconds).
  `CREATE TABLE IF NOT EXISTS profile_limits (
    user_id     INTEGER PRIMARY KEY,
    until       INTEGER NOT NULL,
    reason      TEXT,
    report_id   INTEGER,
    created_at  INTEGER NOT NULL
  )`,
  // The members' forum (2.4.0).
  `CREATE TABLE IF NOT EXISTS forum_topics (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    title           TEXT    NOT NULL,
    category        TEXT    NOT NULL DEFAULT 'general',
    author_id       INTEGER NOT NULL,
    author_name     TEXT,
    sticky          INTEGER NOT NULL DEFAULT 0,
    locked          INTEGER NOT NULL DEFAULT 0,
    posts           INTEGER NOT NULL DEFAULT 0,
    created_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL,
    last_user_id    INTEGER,
    last_user_name  TEXT
  )`,
  'CREATE INDEX IF NOT EXISTS idx_forum_topics_order ON forum_topics (sticky DESC, updated_at DESC)',
  `CREATE TABLE IF NOT EXISTS forum_posts (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    topic_id     INTEGER NOT NULL,
    author_id    INTEGER NOT NULL,
    author_name  TEXT,
    body         TEXT    NOT NULL,
    created_at   INTEGER NOT NULL,
    edited_at    INTEGER
  )`,
  'CREATE INDEX IF NOT EXISTS idx_forum_posts_topic ON forum_posts (topic_id, id)',
  'CREATE INDEX IF NOT EXISTS idx_forum_posts_author ON forum_posts (author_id, id DESC)',
  `CREATE TABLE IF NOT EXISTS forum_mentions (
    post_id   INTEGER NOT NULL,
    topic_id  INTEGER NOT NULL,
    name_key  TEXT    NOT NULL,
    kind      TEXT    NOT NULL,
    PRIMARY KEY (post_id, name_key)
  )`,
  'CREATE INDEX IF NOT EXISTS idx_forum_mentions_name ON forum_mentions (name_key, post_id DESC)',
  'CREATE TABLE IF NOT EXISTS forum_seen (user_id INTEGER PRIMARY KEY, post_id INTEGER NOT NULL)',
  `CREATE TABLE IF NOT EXISTS emojis (
    name        TEXT    PRIMARY KEY,
    owner_id    INTEGER NOT NULL,
    owner_name  TEXT,
    url         TEXT    NOT NULL,
    src         TEXT    NOT NULL,
    animated    INTEGER NOT NULL DEFAULT 0,
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_emojis_owner ON emojis (owner_id)',
];

/** The built-in medals, copied in once. INSERT OR IGNORE, so whatever the admin changed later stays as it is. */
export function builtinMedalStatements(db) {
  const t = Math.floor(Date.now() / 1000);
  return BUILTIN_MEDALS.map((m) =>
    db
      .prepare(
        `INSERT OR IGNORE INTO medal_defs (id, name, kind, source, req, levels, icons, unit, description, effect, enabled, sort, built_in, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?, 1, ?, 1, ?, ?)`
      )
      .bind(m.id, m.name, m.kind, m.source, m.req, JSON.stringify(m.levels), JSON.stringify(m.icons), m.unit, m.effect || 'tint', m.sort, t, t)
  );
}

const done = new WeakSet();
const doneProfiles = new WeakSet();
/**
 * Runs once per worker instance. Failures are logged and retried on the next request.
 * Never share this work between requests: a Worker cannot wait for another request's promise, and one that was
 * abandoned would make every later request of that instance fail.
 */
export async function ensureSchema(env) {
  const db = env.KEYS_DB;
  if (db && !done.has(db)) {
    try {
      await db.batch(EXTRA_KEYS_TABLES.map((sql) => db.prepare(sql)));
      done.add(db);
    } catch (err) {
      console.error('ensureSchema failed', err && err.message ? err.message : err);
    }
  }
  const pdb = env.PROFILES_DB;
  if (pdb && !doneProfiles.has(pdb)) {
    try {
      await pdb.batch(EXTRA_PROFILES_TABLES.map((sql) => pdb.prepare(sql)));
      // Columns added after a table was first made. One look at what is there, so a new worker instance does not send
      // a row of ALTERs that fail one after the other.
      const has = await columnsOf(pdb, ['tag_holders', 'bur_requests', 'tag_census', 'tag_badges', 'medal_defs', 'social_settings']);
      for (const sql of [
        // "Hide this tag badge" (2.0.0): a database that made tag_holders in an earlier test version gets the column too.
        'ALTER TABLE tag_holders ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0',
        // 2.5.0: "browse profiles anonymously".
        'ALTER TABLE social_settings ADD COLUMN visit_private INTEGER NOT NULL DEFAULT 0',
        // "Read by a visitor" (2.1.0): the visitor's id for a badge somebody else read for the person; null = the person claimed it themselves.
        'ALTER TABLE tag_holders ADD COLUMN scanned_by INTEGER',
        // 2.2.0: honorary badges, and the two new kinds of badge request (exclude / restore a tag).
        'ALTER TABLE tag_holders ADD COLUMN honorary INTEGER NOT NULL DEFAULT 0',
        'ALTER TABLE tag_holders ADD COLUMN uploaders INTEGER',
        "ALTER TABLE bur_requests ADD COLUMN kind TEXT NOT NULL DEFAULT 'rename'",
        'ALTER TABLE bur_requests ADD COLUMN reason TEXT',
        'ALTER TABLE bur_requests ADD COLUMN category TEXT',
        // flavor text ("lore text") for tag badges and medals; a request that leaves new_flavor empty (NULL) keeps the badge's flavor as it is
        "ALTER TABLE tag_badges ADD COLUMN flavor TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE medal_defs ADD COLUMN flavor TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE medal_defs ADD COLUMN effect TEXT NOT NULL DEFAULT 'tint'",
        // 2.7.0: an own name for each level of a medal (JSON list; '' = none)
        "ALTER TABLE medal_defs ADD COLUMN level_names TEXT NOT NULL DEFAULT ''",
        'ALTER TABLE bur_requests ADD COLUMN old_flavor TEXT',
        'ALTER TABLE bur_requests ADD COLUMN new_flavor TEXT',
        // 2.2.2: "count anyway" for a tag with more than a million posts
        'ALTER TABLE tag_census ADD COLUMN forced INTEGER NOT NULL DEFAULT 0',
        // 2.3.0: the whitelist (general and meta tags with 20,000+ posts wait for the admin: NULL = never gated / counted already, 'pending', 'approved', 'denied'),
        // and the score a vote needs (an admin-excluded tag needs 10 to come back; a "make it a badge" vote needs 3 or 10 depending on the size of the tag)
        'ALTER TABLE tag_census ADD COLUMN approval TEXT',
        // 2.3.0: the slice of post ids a tag is read with when Danbooru cancels the search over the whole range (0 = no slice, the whole range)
        'ALTER TABLE tag_census ADD COLUMN win INTEGER NOT NULL DEFAULT 0',
        'ALTER TABLE bur_requests ADD COLUMN need INTEGER',
        'ALTER TABLE bur_requests ADD COLUMN total INTEGER',
      ]) {
        const [, table, column] = /^ALTER TABLE (\w+) ADD COLUMN (\w+)/.exec(sql);
        if (has.has(`${table}.${column}`)) continue;
        try { await pdb.prepare(sql).run(); } catch { /* already there */ }
      }
      // 2.4.0: what the bot looks up every minute, so that a minute with nothing to do reads a few rows and not whole tables. After the columns they use.
      await pdb.batch([
        `CREATE INDEX IF NOT EXISTS idx_census_ready ON tag_census (state, COALESCE(started_at, requested_at), tag) WHERE COALESCE(approval, '') NOT IN ('pending', 'denied')`,
        `CREATE INDEX IF NOT EXISTS idx_census_unnamed ON tag_census (updated_at) WHERE hist IS NOT NULL AND counts IS NOT NULL AND (top IS NULL OR instr(top, ',"",') > 0)`,
        'CREATE INDEX IF NOT EXISTS idx_census_names_todo ON census_names (found_at, wanted_at) WHERE name IS NULL',
        "CREATE INDEX IF NOT EXISTS idx_scan_jobs_open ON scan_jobs (id) WHERE status IN ('queued', 'running')",
      ].map((sql) => pdb.prepare(sql)));
      // 2.2.2: the census never gives a tag up (it waits longer and tries again); a tag an older version gave up on simply continues where it was
      try {
        await pdb.prepare("UPDATE tag_census SET state = CASE WHEN counts IS NOT NULL AND scanned > 0 THEN 'running' ELSE 'queued' END, tries = 0, next_at = 0, error = NULL WHERE state = 'failed'").run();
      } catch { /* the table is made above: nothing to do */ }
      // 2.5.2: tags with more than a million posts were left "too big (not read)", where an approval or a winning vote did not reach them. They are queued
      // again: the bot puts them on the approval list, and the ones already approved or voted in are counted.
      try {
        const unread = "state = 'big' AND COALESCE(approval, '') NOT IN ('pending', 'denied') AND error = 'too_many_posts' AND tag NOT LIKE 'adv:%'";
        const requeue = "state = 'queued', started_at = NULL, finished_at = NULL, next_at = 0, tries = 0, error = NULL";
        await pdb.batch([
          pdb.prepare(`UPDATE tag_census SET approval = 'approved', ${requeue} WHERE ${unread} AND (approval = 'approved' OR tag IN (SELECT tag FROM bur_requests WHERE kind = 'badge' AND status = 'applied'))`),
          pdb.prepare(`UPDATE tag_census SET ${requeue} WHERE ${unread}`),
        ]);
      } catch { /* a new database has nothing to move */ }
      await pdb.batch(builtinMedalStatements(pdb));
      doneProfiles.add(pdb);
    } catch (err) {
      console.error('ensureSchema (profiles) failed', err && err.message ? err.message : err);
    }
  }
}

/** "table.column" for every column of these tables; empty when it cannot be read (then every ALTER is tried). */
async function columnsOf(db, tables) {
  try {
    const sql = tables.map((t) => `SELECT '${t}.' || name AS c FROM pragma_table_info('${t}')`).join(' UNION ALL ');
    return new Set((await db.prepare(sql).all()).results.map((r) => r.c));
  } catch {
    return new Set();
  }
}
