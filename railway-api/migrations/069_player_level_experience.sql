-- Preserve the recorded level and the experience already earned within that level.
WITH curve AS (
  SELECT ARRAY[0, 3500, 8500, 15000, 23000, 32500, 43500, 56000, 70000, 85500] AS thresholds,
         COALESCE(NULLIF(current_setting('contra.level_exp_step', true), '')::integer, 1000) AS fallback_step
),
levels AS (
  SELECT id,
         COALESCE(thresholds[level], 85500 + (level - 10) * fallback_step) AS exp_min,
         COALESCE(thresholds[level + 1], 85500 + (level - 9) * fallback_step) AS exp_max
  FROM players CROSS JOIN curve
  WHERE level >= 1
)
UPDATE players AS player
SET exp = levels.exp_min + GREATEST(0, player.exp - player.exp_min),
    exp_min = levels.exp_min,
    exp_max = levels.exp_max,
    updated_at = clock_timestamp()
FROM levels
WHERE player.id = levels.id
  AND (player.exp_min, player.exp_max) IS DISTINCT FROM (levels.exp_min, levels.exp_max);

ALTER TABLE players ALTER COLUMN exp_max SET DEFAULT 3500;
