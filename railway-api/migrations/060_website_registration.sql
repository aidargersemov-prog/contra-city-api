CREATE TABLE IF NOT EXISTS website_registrations (
  email TEXT PRIMARY KEY,
  challenge_id UUID NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  failures INTEGER NOT NULL DEFAULT 0,
  player_id INTEGER UNIQUE REFERENCES players(id),
  verified_at TIMESTAMPTZ
);
