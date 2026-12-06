CREATE TABLE website_game_shop_tickets (
  token_hash TEXT PRIMARY KEY,
  player_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  game_key_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX website_game_shop_tickets_expiry_idx ON website_game_shop_tickets (expires_at);
