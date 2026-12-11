CREATE TABLE pve_map_timers (
  map_key TEXT PRIMARY KEY CHECK (map_key IN ('collector', 'research')),
  opens_at TIMESTAMPTZ
);

INSERT INTO pve_map_timers (map_key) VALUES ('collector'), ('research');
