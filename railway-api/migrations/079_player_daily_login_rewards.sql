CREATE TABLE player_daily_login_rewards (
  player_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  local_day DATE NOT NULL,
  cycle_day SMALLINT NOT NULL CHECK (cycle_day BETWEEN 1 AND 5),
  coins INTEGER NOT NULL CHECK (coins > 0),
  PRIMARY KEY (player_id, local_day)
);
