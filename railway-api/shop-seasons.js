import { writeAuditEvent } from "./admin-logs/audit-store.js";

export function shopSeasonNumber(section) {
  return Number(/^Season ([1-9]\d*)$/.exec(section)?.[1] || 0);
}

export async function readShopSeasonState(db, lock = "") {
  if (!db) return { revision: 0, enabledSeasons: [1] };
  const { rows: [row] } = await db.query(
    `SELECT revision, enabled_seasons FROM shop_season_control WHERE singleton ${lock}`
  );
  return { revision: row.revision, enabledSeasons: row.enabled_seasons };
}

export function isShopSeasonEnabled(state, season) {
  return season === 0 || state.enabledSeasons.includes(season);
}

export async function setShopSeason(pool, { season, enabled, revision }, actorPlayerId, catalog) {
  if (!Number.isInteger(season) || !catalog.some(item => item.season === season) ||
      typeof enabled !== "boolean" || !Number.isInteger(revision)) {
    return { status: 400, error: "invalid_shop_season" };
  }
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const current = await readShopSeasonState(db, "FOR UPDATE");
    if (revision !== current.revision) {
      await db.query("ROLLBACK");
      return { status: 409, error: "shop_season_settings_changed", state: current };
    }
    let state = current;
    if (isShopSeasonEnabled(current, season) !== enabled) {
      const active = new Set(current.enabledSeasons);
      if (enabled) active.add(season);
      else active.delete(season);
      state = { revision: current.revision + 1, enabledSeasons: [...active].sort((a, b) => a - b) };
      await db.query("UPDATE shop_season_control SET enabled_seasons = $1, revision = $2 WHERE singleton",
        [state.enabledSeasons, state.revision]);
      await writeAuditEvent(db, {
        source: "website_admin", eventType: "shop_season_visibility", category: "shop",
        description: enabled ? `На витрине открыли сезон ${season}` : `С витрины сняли сезон ${season}`,
        oldValue: current, newValue: state, metadata: { actorPlayerId, season }
      });
    }
    await db.query("COMMIT");
    return { status: 200, state };
  } catch (error) {
    await db.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    db.release();
  }
}
