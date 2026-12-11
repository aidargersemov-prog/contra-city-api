ALTER TABLE players ADD COLUMN titan_vip BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE battle_summary_receipts (
  player_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  match_instance_id UUID NOT NULL,
  PRIMARY KEY (player_id, match_instance_id)
);
