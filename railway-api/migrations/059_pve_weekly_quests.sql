CREATE TABLE pve_weekly_quest_state (
    player_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    cycle_week DATE NOT NULL,
    metrics JSONB NOT NULL DEFAULT '{}',
    completed JSONB NOT NULL DEFAULT '{}',
    PRIMARY KEY (player_id, cycle_week)
);
