const LEVEL_THRESHOLDS = [0, 3500, 8500, 15000, 23000, 32500, 43500, 56000, 70000, 85500];
const LEVEL_UP_COINS = [100, 125, 150, 175, 200, 225, 250, 275, 300];
const LAST_CUSTOM_LEVEL = LEVEL_THRESHOLDS.length;
const LAST_CUSTOM_THRESHOLD = LEVEL_THRESHOLDS[LAST_CUSTOM_LEVEL - 1];

export function experienceForLevel(level, fallbackStep) {
  return LEVEL_THRESHOLDS[level - 1] ?? LAST_CUSTOM_THRESHOLD + (level - LAST_CUSTOM_LEVEL) * fallbackStep;
}

export function levelForExperience(exp, fallbackStep) {
  if (exp >= LAST_CUSTOM_THRESHOLD) {
    return LAST_CUSTOM_LEVEL + Math.floor((exp - LAST_CUSTOM_THRESHOLD) / fallbackStep);
  }
  return LEVEL_THRESHOLDS.findIndex(threshold => threshold > exp);
}

export function coinsForLevelUps(oldLevel, newLevel) {
  return LEVEL_UP_COINS.slice(oldLevel - 1, newLevel - 1).reduce((total, coins) => total + coins, 0);
}

export function maximumSeasonLevel(fallbackStep) {
  // Also leave room for the next level threshold in players.exp_max.
  return Math.min(32766, LAST_CUSTOM_LEVEL - 1 + Math.floor((2147483647 - LAST_CUSTOM_THRESHOLD) / fallbackStep));
}
