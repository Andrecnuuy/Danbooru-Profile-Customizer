-- KEYS_DB: user id <-> passkey, plus rate limits and admin sessions.

CREATE TABLE IF NOT EXISTS passkeys (
  user_id       INTEGER PRIMARY KEY,
  passkey_hash  TEXT    NOT NULL,       -- HMAC-SHA256(pepper, passkey); the passkey itself is never stored
  created_at    INTEGER NOT NULL,
  last_used_at  INTEGER
);

CREATE TABLE IF NOT EXISTS admin_sessions (
  token_hash  TEXT    PRIMARY KEY,
  user_id     INTEGER NOT NULL,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS rate_limits (
  key           TEXT    PRIMARY KEY,
  count         INTEGER NOT NULL,
  window_start  INTEGER NOT NULL
);

-- Added in the manual-verification release (also created automatically on first use).
CREATE TABLE IF NOT EXISTS passkey_requests (
  user_id       INTEGER PRIMARY KEY,
  user_name     TEXT,
  status        TEXT    NOT NULL,       -- pending | issued | sent | failed | dismissed
  issued_by     TEXT,                   -- agent | admin
  member_no     INTEGER,
  requested_at  INTEGER NOT NULL,
  issued_at     INTEGER,
  sent_at       INTEGER,
  last_error    TEXT,
  attempts      INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS grants (
  user_id               INTEGER PRIMARY KEY,
  media                 INTEGER NOT NULL DEFAULT 0,
  source                TEXT    NOT NULL DEFAULT 'agent',
  level                 INTEGER,
  level_string          TEXT,
  name                  TEXT,
  checked_at            INTEGER,
  refresh_requested_at  INTEGER,
  updated_at            INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key    TEXT PRIMARY KEY,
  value  TEXT NOT NULL
);
