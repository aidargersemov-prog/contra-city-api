import { questRotation, questWindows, selectTieredWeeklyQuests } from './pve-quest-rotation.js';
import { WEEKLY_QUEST_FAMILIES } from './pve-weekly-quest-catalog.js';

const questMetrics = {
  worker: 'worker', gas: 'gas', acid: 'acid', hammer: 'hammer', butcher: 'butcher',
  berserk: 'berserk', rifle: 'rifle', shotgun: 'shotgun', bat: 'bat', melee: 'melee',
  pistol: 'pistol', pistol_any: 'pistol', pistol_extract: 'pistol_extract',
  solo_mutant: 'solo_kills', raw_metal: 'raw_metal', gather: 'gather',
  gather_types: 'gather_types', recycle: 'recycle', extract_refined: 'extract_refined',
  extract_material: 'extract_material', extract: 'extract', reach_wave: 'reach_wave',
  solo_reach_wave: 'solo_reach_wave', no_medkit: 'no_medkit', extract_streak: 'extract_streak',
  raid_kills: 'raid_kills', kills: 'kills', solo_extract_after: 'solo_extract_after',
  extract_wave: 'extract_wave_25', raid_kills_450_extract: 'combined_raid'
};
const counters = new Set(['worker','gas','acid','hammer','butcher','berserk','rifle','shotgun','bat','melee','pistol',
  'solo_kills','raw_metal','gather','recycle','extract_refined','extract_material','extract','kills','solo_extract_after','extract_wave_25',
  ...WEEKLY_QUEST_FAMILIES.map(family => family.metric)]);
const maximums = new Set(['reach_wave','solo_reach_wave','no_medkit','raid_kills','pistol_extract','combined_raid']);
const materialTypes = new Set(['MetallDefault','Tkan1','polimer1','mexanika1','electronika1']);
const metricFor = quest => quest.metric ?? questMetrics[quest.id.replace(/_\d+$/, '')];
const periods = [
  { key: 'weekly', table: 'pve_weekly_quest_state', column: 'cycle_week', select: selectTieredWeeklyQuests,
    metrics: new Set(WEEKLY_QUEST_FAMILIES.map(family => family.metric)) }
];
const eventRetention = 2 * 86400000;
let nextReceiptCleanup = 0;

export function applyQuestFacts(state, events, quests) {
  const metrics = { ...state.metrics };
  const completed = { ...state.completed };
  for (const { values } of events) {
    for (const [key, value] of Object.entries(values)) {
      if (counters.has(key)) metrics[key] = Math.min(1000000, (metrics[key] || 0) + value);
      else if (maximums.has(key)) metrics[key] = Math.max(metrics[key] || 0, value);
      else if (key === 'material') {
        metrics.materials = [...new Set([...(metrics.materials || []), value])];
        metrics.gather_types = metrics.materials.length;
      } else if (key === 'streak') {
        metrics.currentStreak = value ? (metrics.currentStreak || 0) + 1 : 0;
        metrics.extract_streak = Math.max(metrics.extract_streak || 0, metrics.currentStreak);
      }
    }
  }
  let reward = 0;
  let rewardXp = 0;
  for (const quest of quests) {
    if (!completed[quest.id] && (metrics[metricFor(quest)] || 0) >= quest.target) {
      completed[quest.id] = true;
      reward += quest.reward;
      rewardXp += quest.rewardXp;
    }
  }
  return { metrics, completed, reward, rewardXp };
}

function validEvent(event, now) {
  if (!Number.isSafeInteger(event?.at) || event.at < 0 || event.at > now + 60000 ||
      !event.values || typeof event.values !== 'object' || Array.isArray(event.values)) return false;
  const fields = Object.entries(event.values);
  return fields.length > 0 && fields.length <= 18 && fields.every(([key, value]) => {
    if (key === 'material') return materialTypes.has(value);
    if (key === 'streak') return value === 0 || value === 1;
    return (counters.has(key) || maximums.has(key)) && Number.isSafeInteger(value) && value > 0 && value <= 100000;
  });
}

export async function storeQuestFacts(pool, { playerId, batchId, events } = {}, { awardExperience, now = new Date() }) {
  if (!/^[1-9]\d{0,9}$/.test(String(playerId)) || Number(playerId) > 2147483647 ||
      typeof batchId !== 'string' || !/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(batchId) ||
      !Array.isArray(events) || events.length < 1 || events.length > 100 ||
      !events.every(event => validEvent(event, +now))) {
    throw Object.assign(new Error('Invalid PvE daily quest batch'), { status: 422 });
  }
  const groups = new Map(periods.map(period => [period.key, new Map()]));
  for (const event of events) {
    if (event.at < +now - eventRetention) continue;
    const date = new Date(event.at);
    const windows = questWindows(date);
    for (const period of periods) {
      const values = Object.entries(event.values).filter(([metric]) => period.metrics.has(metric));
      if (!values.length) continue;
      const cycle = windows[period.key].key;
      const cycles = groups.get(period.key);
      if (!cycles.has(cycle)) cycles.set(cycle, { entries: period.select(playerId, date).entries, events: [] });
      cycles.get(cycle).events.push({ values: Object.fromEntries(values) });
    }
  }
  if (![...groups.values()].some(cycles => cycles.size)) return { reward: 0, money: null };
  const client = await pool.connect();
  let reward = 0;
  let money = null;
  try {
    await client.query('BEGIN');
    const receipt = await client.query(
      'INSERT INTO pve_daily_quest_batches (player_id,batch_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [playerId,batchId]);
    if (receipt.rowCount) {
      let rewardXp = 0;
      for (const { key, table, column } of periods) {
        const cycles = groups.get(key);
        for (const cycle of [...cycles.keys()].sort()) {
          const cycleFacts = cycles.get(cycle);
          const rowKey = [playerId, cycle];
          await client.query(`INSERT INTO ${table} (player_id,${column}) VALUES ($1,$2) ON CONFLICT DO NOTHING`, rowKey);
          const { rows: [state] } = await client.query(
            `SELECT metrics,completed FROM ${table} WHERE player_id=$1 AND ${column}=$2 FOR UPDATE`, rowKey);
          const result = applyQuestFacts(state, cycleFacts.events, cycleFacts.entries);
          await client.query(`UPDATE ${table} SET metrics=$3,completed=$4 WHERE player_id=$1 AND ${column}=$2`,
            [...rowKey, result.metrics, result.completed]);
          reward += result.reward;
          rewardXp += result.rewardXp;
        }
      }
      if (rewardXp) await awardExperience(client, playerId, rewardXp);
      if (reward) {
        const result = await client.query('UPDATE players SET money=money+$2,updated_at=now() WHERE id=$1 RETURNING money', [playerId,reward]);
        money = Number(result.rows[0].money);
      }
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  if (+now >= nextReceiptCleanup) {
    nextReceiptCleanup = +now + 3600000;
    pool.query("DELETE FROM pve_daily_quest_batches WHERE received_at < now() - interval '3 days'")
      .catch(error => console.warn('[pve-daily-quests] batch cleanup:', error.message));
  }
  return { reward, money };
}

export async function readQuestState(pool, playerId, clanId, now = new Date()) {
  const rotation = questRotation(playerId, clanId, now);
  await Promise.all(periods.map(async ({ key, table, column }) => {
    const selection = rotation[key];
    const { rows: [state] } = await pool.query(
      `SELECT metrics,completed FROM ${table} WHERE player_id=$1 AND ${column}=$2`, [playerId, selection.cycleKey]);
    selection.entries = selection.entries.map(quest => {
      const { id, title, description, target, reward, rewardXp } = quest;
      const completed = state?.completed[id] === true;
      const metric = metricFor(quest);
      const value = state?.metrics[metric === 'extract_streak' ? 'currentStreak' : metric] || 0;
      return { id, title, description, target, reward, rewardXp, progress: completed ? target : Math.min(target, value), completed };
    });
  }));
  return rotation;
}
