ALTER TABLE website_launcher_device_policy
  ADD COLUMN IF NOT EXISTS registration_mode text NOT NULL DEFAULT 'invite' CHECK (registration_mode IN ('invite', 'open')),
  ADD COLUMN IF NOT EXISTS account_creation_locked boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS game_key_issuance_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS device_changes_enabled boolean NOT NULL DEFAULT true;

INSERT INTO website_launcher_device_policy (singleton, updated_by)
VALUES (true, 0) ON CONFLICT (singleton) DO NOTHING;

CREATE TABLE website_registration_invites (
  code_hash text PRIMARY KEY,
  email text,
  created_by bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  used_by bigint
);

ALTER TABLE website_registrations ADD COLUMN IF NOT EXISTS invite_hash text;

CREATE FUNCTION enforce_player_creation_policy() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  settings website_launcher_device_policy%ROWTYPE;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.cckey IS NOT DISTINCT FROM OLD.cckey OR NEW.cckey LIKE '!revoked:%' THEN
      RETURN NULL;
    END IF;
  END IF;
  SELECT * INTO settings FROM website_launcher_device_policy WHERE singleton FOR SHARE;
  IF TG_OP = 'INSERT' AND COALESCE(settings.account_creation_locked, true) THEN
    RAISE EXCEPTION 'account_creation_locked' USING ERRCODE = 'P0001';
  END IF;
  IF NOT COALESCE(settings.game_key_issuance_enabled, false) THEN
    RAISE EXCEPTION 'game_key_issuance_disabled' USING ERRCODE = 'P0001';
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER player_creation_policy
AFTER INSERT OR UPDATE OF cckey ON players
FOR EACH ROW EXECUTE FUNCTION enforce_player_creation_policy();

CREATE FUNCTION enforce_device_changes_policy() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  enabled boolean;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.device_key_id IS NOT DISTINCT FROM OLD.device_key_id
       AND NEW.device_public_key IS NOT DISTINCT FROM OLD.device_public_key THEN
      RETURN NULL;
    END IF;
  END IF;
  SELECT device_changes_enabled INTO enabled FROM website_launcher_device_policy WHERE singleton FOR SHARE;
  IF NOT COALESCE(enabled, false) THEN
    RAISE EXCEPTION 'device_changes_disabled' USING ERRCODE = 'P0001';
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER launcher_device_changes_policy
AFTER INSERT OR DELETE OR UPDATE OF device_key_id, device_public_key ON launcher_devices
FOR EACH ROW EXECUTE FUNCTION enforce_device_changes_policy();
