CREATE TABLE shop_season_control (
  singleton BOOLEAN PRIMARY KEY CHECK (singleton),
  enabled_seasons INTEGER[] NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0)
);

INSERT INTO shop_season_control (singleton, enabled_seasons) VALUES (TRUE, ARRAY[1]);
