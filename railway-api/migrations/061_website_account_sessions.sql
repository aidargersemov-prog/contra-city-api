CREATE TABLE IF NOT EXISTS website_account_sessions (
  token_hash TEXT PRIMARY KEY,
  player_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS website_account_sessions_expiry_idx
  ON website_account_sessions (expires_at);
