ALTER TABLE players
  ADD COLUMN premium_vip BOOLEAN NOT NULL DEFAULT FALSE,
  ADD CONSTRAINT players_single_vip_tier CHECK (NOT (titan_vip AND premium_vip));
