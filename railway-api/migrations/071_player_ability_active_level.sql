ALTER TABLE player_abilities
  ADD COLUMN active_level INTEGER,
  ADD CONSTRAINT player_abilities_active_level_check
    CHECK (active_level IS NULL OR (active_level BETWEEN 0 AND 5 AND active_level <= ability_level));
