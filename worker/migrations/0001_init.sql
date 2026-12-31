-- D1 SQLite schema for X_filter_for_SBBlueV community voting pool

CREATE TABLE IF NOT EXISTS votes (
  github_user_id TEXT NOT NULL,
  github_created_at TEXT NOT NULL,
  target_user_id TEXT NOT NULL,
  target_handle TEXT NOT NULL,
  target_is_blue INTEGER NOT NULL CHECK (target_is_blue IN (0, 1)),
  action TEXT NOT NULL CHECK (action IN ('report', 'vouch')),
  source TEXT NOT NULL CHECK (source IN ('human', 'ai')),
  tag TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (github_user_id, target_user_id)
);

CREATE INDEX IF NOT EXISTS idx_votes_target ON votes (target_user_id);
CREATE INDEX IF NOT EXISTS idx_votes_updated ON votes (updated_at);

CREATE TABLE IF NOT EXISTS sync_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

INSERT OR IGNORE INTO sync_meta (key, value) VALUES ('dirty', '0');
