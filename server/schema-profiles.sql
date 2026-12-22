-- PROFILES_DB: user id <-> profile customization, plus the change history.

CREATE TABLE IF NOT EXISTS profiles (
  user_id           INTEGER PRIMARY KEY,
  data              TEXT    NOT NULL,            -- profile JSON
  user_name         TEXT,
  level             INTEGER,                     -- Danbooru level at the last check
  level_string      TEXT,
  level_checked_at  INTEGER,
  disabled          INTEGER NOT NULL DEFAULT 0,  -- admin switch: hide this profile from everyone
  version           INTEGER NOT NULL DEFAULT 1,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS history (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      INTEGER NOT NULL,
  action       TEXT    NOT NULL,   -- create | update | delete | admin_edit | admin_delete | revert | disable | enable
  actor        TEXT    NOT NULL,   -- user | admin
  before_data  TEXT,               -- profile JSON before the change (NULL = no profile)
  after_data   TEXT,               -- profile JSON after the change  (NULL = no profile)
  ip_hash      TEXT,
  created_at   INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_history_user ON history (user_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_history_time ON history (id DESC);

-- Small key/value table (last backup time and status).
CREATE TABLE IF NOT EXISTS meta (
  key    TEXT PRIMARY KEY,
  value  TEXT NOT NULL
);
