import { writeAuditEvent } from "./admin-logs/audit-store.js";
import { experienceForLevel, maximumSeasonLevel } from "./player-levels.js";
import { vipTierFor } from "./vip-status.js";

const BADGE_THRESHOLDS = Object.freeze([15000, 25000, 35000, 45000]);

function settingsFromRow(row) {
  return {
    enabled: row.enabled,
    season: row.season_id,
    maxLevel: row.max_level,
    revision: row.revision
  };
}

export async function readProgressionSettings(db) {
  const { rows } = await db.query(
    `SELECT control.*, season.max_level
     FROM player_progression_control control
     JOIN player_progression_seasons season ON season.id = control.season_id
     WHERE control.singleton`
  );
  return settingsFromRow(rows[0]);
}

export async function readPlayerProgression(db, playerId) {
  const { rows } = await db.query(
    `SELECT control.*, player.level, player.exp, player.exp_min, player.exp_max, player.titan_vip, player.premium_vip,
            season.max_level, history.id AS history_season, history.max_level AS history_max_level,
            COALESCE(experience.surplus_xp, 0)::text AS surplus_xp
     FROM players player
     CROSS JOIN player_progression_control control
     JOIN player_progression_seasons season ON season.id = control.season_id
     JOIN player_progression_seasons history ON history.id <= control.season_id
     LEFT JOIN player_season_experience experience
       ON experience.player_id = player.id AND experience.season_id = history.id
     WHERE player.id = $1 AND control.singleton
     ORDER BY history.id DESC`,
    [playerId]
  );
  if (!rows.length) return null;
  const active = rows[0];
  const settings = settingsFromRow(active);
  return {
    ...settings,
    level: active.level,
    vipTier: vipTierFor(active),
    titanVip: active.titan_vip === true,
    exp: active.exp,
    expMin: active.exp_min,
    expMax: active.exp_max,
    capped: settings.enabled && active.level >= settings.maxLevel,
    thresholds: BADGE_THRESHOLDS,
    seasons: rows.map(row => ({
      season: row.history_season,
      maxLevel: row.history_max_level,
      surplusXp: row.surplus_xp,
      badge: BADGE_THRESHOLDS.filter(threshold => BigInt(row.surplus_xp) >= BigInt(threshold)).length
    }))
  };
}

export async function allocateSeasonExperience(client, playerId, oldLevel, oldExp, amount, levelStep, { allowSurplus = true } = {}) {
  // Hold the active season until the whole award transaction commits.
  const { rows: [control] } = await client.query(
    "SELECT season_id, enabled FROM player_progression_control WHERE singleton FOR SHARE"
  );
  if (!control.enabled) return { regular: amount, surplus: 0, season: null, maxLevel: null };

  const { rows: [season] } = await client.query(
    "SELECT max_level FROM player_progression_seasons WHERE id = $1",
    [control.season_id]
  );
  const remaining = oldLevel >= season.max_level ? 0 : Math.max(0, experienceForLevel(season.max_level, levelStep) - oldExp);
  const regular = Math.min(amount, remaining);
  const surplus = allowSurplus ? amount - regular : 0;
  if (surplus > 0) {
    await client.query(
      `INSERT INTO player_season_experience (player_id, season_id, surplus_xp) VALUES ($1, $2, $3)
       ON CONFLICT (player_id, season_id) DO UPDATE
       SET surplus_xp = player_season_experience.surplus_xp + EXCLUDED.surplus_xp`,
      [playerId, control.season_id, surplus]
    );
  }
  return { regular, surplus, season: control.season_id, maxLevel: season.max_level };
}

export async function changeProgressionSettings(pool, body, actorPlayerId, levelStep) {
  const { revision, action, enabled, maxLevel } = body || {};
  const maxSafeLevel = maximumSeasonLevel(levelStep);
  if (!Number.isInteger(revision) || revision < 1 ||
      (action === "toggle" ? typeof enabled !== "boolean" :
        action !== "advance" || !Number.isInteger(maxLevel) || maxLevel > maxSafeLevel)) {
    return { status: 400, error: "invalid_season_settings" };
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT singleton FROM player_progression_control WHERE singleton FOR UPDATE");
    const previous = await readProgressionSettings(client);
    if (revision !== previous.revision || (action === "advance" && maxLevel <= previous.maxLevel)) {
      await client.query("ROLLBACK");
      return revision !== previous.revision
        ? { status: 409, error: "season_settings_changed" }
        : { status: 400, error: "season_cap_must_increase" };
    }
    if (action === "advance") {
      await client.query("UPDATE player_progression_seasons SET ended_at = now() WHERE id = $1", [previous.season]);
      await client.query("INSERT INTO player_progression_seasons (id, max_level) VALUES ($1, $2)", [previous.season + 1, maxLevel]);
      await client.query("UPDATE player_progression_control SET season_id = $1, revision = revision + 1 WHERE singleton", [previous.season + 1]);
    } else if (enabled !== previous.enabled) {
      await client.query("UPDATE player_progression_control SET enabled = $1, revision = revision + 1 WHERE singleton", [enabled]);
    }
    const settings = await readProgressionSettings(client);
    if (settings.revision !== previous.revision) {
      await writeAuditEvent(client, {
        eventType: "season_progression_settings",
        category: "progress",
        severity: "notice",
        description: action === "advance" ? `Начат сезон ${settings.season}`
          : (settings.enabled ? "Сезонный лимит включён" : "Сезонный лимит отключён"),
        source: "website_admin",
        metadata: { actorPlayerId },
        oldValue: previous,
        newValue: settings
      });
    }
    await client.query("COMMIT");
    return { status: 200, settings };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
