CREATE TABLE pve_daily_quest_state (
    player_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    cycle_day DATE NOT NULL,
    metrics JSONB NOT NULL DEFAULT '{}',
    completed JSONB NOT NULL DEFAULT '{}',
    PRIMARY KEY (player_id, cycle_day)
);

CREATE TABLE pve_daily_quest_batches (
    player_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    batch_id UUID NOT NULL,
    received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (player_id, batch_id)
);
CREATE INDEX pve_daily_quest_batches_received_idx ON pve_daily_quest_batches (received_at);
