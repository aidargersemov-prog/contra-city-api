DROP TRIGGER IF EXISTS players_audit_state_change ON players;
DROP TRIGGER IF EXISTS player_inventory_audit_change ON player_inventory;
DROP TRIGGER IF EXISTS clans_audit_state_change ON clans;

DELETE FROM audit_events
WHERE source NOT IN ('admin_panel', 'telegram_admin', 'legacy_admin_token')
  AND category NOT IN ('security', 'moderation')
  AND event_type NOT IN (
    'player_login', 'player_logout', 'account_auth', 'game_account_created', 'game_link_created'
  );
