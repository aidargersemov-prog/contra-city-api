CREATE TABLE pvp_daily_task_segments (
  local_day DATE NOT NULL,
  player_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  match_id UUID NOT NULL,
  round_key TEXT NOT NULL,
  mode INTEGER NOT NULL CHECK (mode IN (1, 2, 4, 8)),
  kills INTEGER NOT NULL,
  assists INTEGER NOT NULL,
  headshots INTEGER NOT NULL,
  automatic_kills INTEGER NOT NULL,
  sniper_kills INTEGER NOT NULL,
  won BOOLEAN NOT NULL,
  PRIMARY KEY (local_day, player_id, match_id)
);

CREATE TABLE pvp_daily_task_rewards (
  local_day DATE NOT NULL,
  player_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  task_key TEXT NOT NULL,
  coins INTEGER NOT NULL,
  credited_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (local_day, player_id, task_key)
);
