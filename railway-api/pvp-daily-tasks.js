import { createHash } from "node:crypto";
import { questWindows } from "./pve-quest-rotation.js";
import { readVipTier, vipReward } from "./vip-status.js";

const TASKS = [
  ["wins", "Win 1 PvP match", 1],
  ["kills_25", "Get 25 kills in one match", 25],
  ["kills_35", "Get 35 kills in one match", 35],
  ["assists", "Get 90 assists today", 90],
  ["combo", "Get 15 kills and 10 assists in one match", 25],
  ["headshots", "Get 20 headshot kills in one match", 20],
  ["automatics", "Get 350 assault rifle kills today", 350],
  ["snipers", "Get 25 sniper rifle kills in one match", 25],
  ["point_wins", "Win 10 Control Points matches", 10],
  ["flag_wins", "Win 15 Capture the Flag matches", 15],
  ["flag_kills", "Get 30 kills in one Capture the Flag match", 30],
  ["point_kills", "Get 25 kills in one Control Points match", 25],
  ["point_daily", "Get 250 Control Points kills today", 250],
];
const VALID_MODES = new Set([1, 2, 4, 8]);
const XP_PER_TASK = 100;
const ID_PATTERN = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const stat = value => Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000 ? value : 0;

export function selectDailyTasks(playerId, day) {
  const rank = key => createHash("sha256").update(`pvp-daily:v1:${playerId}:${day}:${key}`).digest("hex");
  return TASKS.map(([key, title, goal]) => ({ key, title, goal, rank: rank(key) }))
    .sort((a, b) => a.rank.localeCompare(b.rank)).slice(0, 3)
    .map(({ key, title, goal }, index) => ({ key, title, goal, coins: index === 0 ? 10 : 20, xp: XP_PER_TASK }));
}

async function dailyProgress(db, playerId, day) {
  const { rows: [row] } = await db.query(
    `WITH rounds AS (
       SELECT round_key, mode, sum(kills) AS kills, sum(assists) AS assists, sum(headshots) AS headshots,
              sum(automatic_kills) AS automatic_kills, sum(sniper_kills) AS sniper_kills, bool_or(won) AS won
       FROM pvp_daily_task_segments WHERE local_day = $1 AND player_id = $2 GROUP BY round_key, mode
     )
     SELECT count(*) FILTER(WHERE won) AS wins, max(kills) AS kills_25, max(kills) AS kills_35,
            sum(assists) AS assists, max(least(kills,15) + least(assists,10)) AS combo,
            max(headshots) AS headshots, sum(automatic_kills) AS automatics, max(sniper_kills) AS snipers,
            count(*) FILTER(WHERE won AND mode=8) AS point_wins, count(*) FILTER(WHERE won AND mode=4) AS flag_wins,
            max(kills) FILTER(WHERE mode=4) AS flag_kills, max(kills) FILTER(WHERE mode=8) AS point_kills,
            sum(kills) FILTER(WHERE mode=8) AS point_daily
     FROM rounds`,
    [day, playerId]
  );
  return row;
}

export async function readDailyTasks(db, playerId, now = new Date()) {
  const { key, resetAt } = questWindows(now).daily;
  const progress = await dailyProgress(db, playerId, key);
  const { rows } = await db.query(
    "SELECT task_key, coins FROM pvp_daily_task_rewards WHERE local_day=$1 AND player_id=$2", [key, playerId]
  );
  const credited = new Map(rows.map(row => [row.task_key, row.coins]));
  const vip = await readVipTier(db, playerId);
  return { day: key, resetAt, tasks: selectDailyTasks(playerId,key).map(task => ({
    ...task, progress: credited.has(task.key) ? task.goal : Math.min(task.goal, Number(progress[task.key] || 0)),
    credited: credited.has(task.key), coins: credited.get(task.key) ?? vipReward(task.coins, vip), xp: vipReward(task.xp, vip)
  })) };
}

// The caller holds the player lock that is already taken by the battle transaction.
export async function recordDailyTaskSummary(db, playerId, mode, event, details, now = new Date()) {
  const summary = details.pvpDailyTasks;
  const matchId = event.matchInstanceId;
  if (!summary || !VALID_MODES.has(mode) || !ID_PATTERN.test(matchId || "") ||
      !/^[0-9a-f-]{36}:\d+$/i.test(summary.roundKey || "") || !Array.isArray(summary.days)) return null;
  const currentDay = questWindows(now).daily;
  const endedAt = Date.parse(summary.endedAt);
  if (!Number.isFinite(endedAt) || endedAt > now.getTime() + 60000 ||
      endedAt < now.getTime() - 48 * 60 * 60 * 1000) return null;
  const finishDay = questWindows(new Date(endedAt)).daily.key;
  const byDay = new Map();
  const yesterday = questWindows(new Date(now.getTime() - 24 * 60 * 60 * 1000)).daily.key;
  for (const entry of summary.days.slice(0, 2)) {
    if (entry && (entry.day === currentDay.key || entry.day === yesterday)) byDay.set(entry.day, entry);
  }
  if (summary.completed === true && event.won === true &&
      (finishDay === currentDay.key || finishDay === yesterday) && !byDay.has(finishDay)) {
    byDay.set(finishDay, {});
  }
  const awarded = [];
  const vip = byDay.size > 0 && await readVipTier(db, playerId);
  for (const [day, entry] of byDay) {
    const won = day === finishDay && summary.completed === true && event.won === true;
    const inserted = await db.query(
      `INSERT INTO pvp_daily_task_segments
         (local_day, player_id, match_id, round_key, mode, kills, assists, headshots, automatic_kills, sniper_kills, won)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT DO NOTHING RETURNING match_id`,
      [day, playerId, matchId, summary.roundKey, mode, stat(entry.kills), stat(entry.assists),
        stat(entry.headshots), stat(entry.automaticKills), stat(entry.sniperKills), won]
    );
    if (!inserted.rows.length) continue;
    const progress = await dailyProgress(db, playerId, day);
    for (const task of selectDailyTasks(playerId, day)) {
      if (Number(progress[task.key] || 0) < task.goal) continue;
      const coins = vipReward(task.coins, vip);
      const result = await db.query(
        `INSERT INTO pvp_daily_task_rewards (local_day,player_id,task_key,coins) VALUES ($1,$2,$3,$4)
         ON CONFLICT DO NOTHING RETURNING task_key`,
        [day, playerId, task.key, coins]
      );
      if (result.rows.length) awarded.push({ day, ...task, coins });
    }
  }
  return awarded.length ? {
    awarded, coins: awarded.reduce((sum, task) => sum + task.coins, 0), xp: awarded.length * XP_PER_TASK
  } : null;
}
