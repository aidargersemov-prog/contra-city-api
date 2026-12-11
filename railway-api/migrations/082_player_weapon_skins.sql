CREATE TABLE IF NOT EXISTS player_weapon_skins (
  player_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  skin_id TEXT NOT NULL,
  equipped BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY (player_id, skin_id)
);
