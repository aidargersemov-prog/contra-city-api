CREATE TABLE player_progression_seasons (
  id INTEGER PRIMARY KEY CHECK (id > 0),
  max_level INTEGER NOT NULL CHECK (max_level BETWEEN 1 AND 32766),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at TIMESTAMPTZ
);

CREATE TABLE player_progression_control (
  singleton BOOLEAN PRIMARY KEY CHECK (singleton),
  season_id INTEGER NOT NULL REFERENCES player_progression_seasons(id),
  enabled BOOLEAN NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0)
);

CREATE TABLE player_season_experience (
  player_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  season_id INTEGER NOT NULL REFERENCES player_progression_seasons(id),
  surplus_xp BIGINT NOT NULL CHECK (surplus_xp >= 0),
  PRIMARY KEY (player_id, season_id)
);

INSERT INTO player_progression_seasons (id, max_level) VALUES (1, 10);
INSERT INTO player_progression_control (singleton, season_id, enabled) VALUES (TRUE, 1, TRUE);
