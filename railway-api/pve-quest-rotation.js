import crypto from 'node:crypto';
import { DAILY_QUEST_TIERS } from './pve-daily-quest-catalog.js';
import { WEEKLY_QUEST_FAMILIES } from './pve-weekly-quest-catalog.js';

const define = (id, title, description, target, reward, metric) => Object.freeze({
  id, title, description, target, reward, metric,
});

export const CLAN_QUESTS = Object.freeze([
  define('clan_operation', 'Клановая операция', 'Завершить 10 совместных вылазок', 10, 5000, 'clan_runs'),
  define('brothers_in_arms', 'Братство оружия', 'Уничтожить 2 500 противников', 2500, 6000, 'kills'),
  define('total_cleanup', 'Полная зачистка', 'Уничтожить 5 000 противников', 5000, 10000, 'kills'),
  define('iron_discipline', 'Железная дисциплина', 'Достигнуть 15-й волны 5 раз', 5, 7000, 'wave_15_runs'),
  define('last_bastion', 'Последний бастион', 'Достигнуть 25-й волны 3 раза', 3, 10000, 'wave_25_runs'),
  define('joint_supply', 'Совместное снабжение', 'Собрать 1 000 единиц сырья', 1000, 5000, 'raw_collected'),
  define('industrial_scale', 'Промышленный масштаб', 'Собрать 2 500 единиц сырья', 2500, 9000, 'raw_collected'),
  define('clan_evacuation', 'Клановая эвакуация', 'Совершить 20 успешных эвакуаций', 20, 7000, 'evacuations'),
  define('indestructible_squad', 'Несокрушимый отряд', 'Пройти 10 волн без смерти участников отряда', 10, 8000, 'squad_deathless_waves'),
  define('promzona_veterans', 'Ветераны Промзоны', 'Пройти суммарно 300 волн', 300, 10000, 'waves_total'),
  define('common_victory', 'Общая победа', 'Эвакуироваться после 20-й волны 5 раз', 5, 10000, 'evacuations_after_20'),
  define('combat_brotherhood', 'Боевое братство', 'Провести суммарно 10 часов в клановых вылазках', 600, 6000, 'clan_run_minutes'),
]);

const DAY_MS = 24 * 60 * 60 * 1000;
const MOSCOW_OFFSET_MS = 3 * 60 * 60 * 1000;
const dateKey = day => new Date(day * DAY_MS).toISOString().slice(0, 10);
const rank = (scope, owner, period, id) => crypto.createHash('sha256')
  .update(`pve-quest:v1:${scope}:${owner}:${period}:${id}`).digest('hex');

function ordered(pool, scope, owner, period) {
  return pool.map(quest => ({ quest, rank: rank(scope, owner, period, quest.id) }))
    .sort((a, b) => a.rank.localeCompare(b.rank)).map(entry => entry.quest);
}

export function questWindows(now = new Date()) {
  const localDay = Math.floor((now.getTime() + MOSCOW_OFFSET_MS) / DAY_MS);
  const dayOfWeek = new Date(localDay * DAY_MS).getUTCDay();
  const monday = localDay - ((dayOfWeek + 6) % 7);
  return {
    daily: { key: dateKey(localDay), resetAt: new Date((localDay + 1) * DAY_MS - MOSCOW_OFFSET_MS).toISOString(), day: localDay },
    weekly: { key: dateKey(monday), resetAt: new Date((monday + 7) * DAY_MS - MOSCOW_OFFSET_MS).toISOString() },
  };
}

export function selectTieredDailyQuests(playerId, now = new Date()) {
  const { daily } = questWindows(now);
  const player = String(playerId);
  const legendaryRoll = Number.parseInt(rank('daily-legendary', player, daily.key, 'slot').slice(0, 8), 16);
  const lastTier = legendaryRoll < 0x100000000 * 0.15 ? 4 : 3;
  const entries = [0, 1, 2, lastTier].flatMap(tier => {
    const split = ordered(DAILY_QUEST_TIERS[tier], `daily-tier-${tier}-partition`, player, 'all');
    const half = Math.ceil(split.length / 2);
    const pool = daily.day % 2 ? split.slice(0, half) : split.slice(half);
    return ordered(pool, `daily-tier-${tier}`, player, daily.key).slice(0, tier === 0 ? 2 : 1);
  });
  return { cycleKey: daily.key, resetAt: daily.resetAt, entries };
}

export function selectTieredWeeklyQuests(playerId, now = new Date()) {
  const { weekly } = questWindows(now);
  const player = String(playerId);
  const roll = Number.parseInt(rank('weekly-all-tier-3', player, weekly.key, 'slot').slice(0, 8), 16);
  const allTierThree = roll < 0x100000000 * 0.01;
  const choices = ordered(WEEKLY_QUEST_FAMILIES, 'weekly-tiers', player, weekly.key);
  const entries = choices.slice(0, 3).map((family, index) => family.variants[allTierThree ? 2 : index]);
  return { cycleKey: weekly.key, resetAt: weekly.resetAt, entries };
}

export function questRotation(playerId, clanId = 0, now = new Date()) {
  const windows = questWindows(now);
  const clan = Number(clanId) > 0
    ? ordered(CLAN_QUESTS, 'clan', String(clanId), windows.weekly.key).slice(0, 1) : [];
  return {
    serverNow: now.toISOString(),
    progressEnabled: true,
    daily: selectTieredDailyQuests(playerId, now),
    weekly: selectTieredWeeklyQuests(playerId, now),
    clan: { cycleKey: windows.weekly.key, resetAt: windows.weekly.resetAt, entries: clan },
  };
}
