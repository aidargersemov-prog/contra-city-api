ALTER TABLE player_staff_actions
  DROP CONSTRAINT player_staff_actions_action_check,
  ADD CONSTRAINT player_staff_actions_action_check CHECK (action IN ('kick', 'ban', 'mute'));
