CREATE TABLE IF NOT EXISTS website_launcher_device_policy (
  singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
  required BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by BIGINT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
