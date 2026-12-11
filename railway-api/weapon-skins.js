import { writeAuditEvent } from "./admin-logs/audit-store.js";

export const RYK_TEST_SKIN = "ryk_test";

function state(row) {
  return {
    rykTestOwned: Boolean(row),
    rykTestEquipped: row?.equipped === true
  };
}

export async function readWeaponSkins(pool, playerId) {
  const { rows: [skin] } = await pool.query(
    "SELECT equipped FROM player_weapon_skins WHERE player_id = $1 AND skin_id = $2",
    [playerId, RYK_TEST_SKIN]
  );
  return state(skin);
}

export async function setWeaponSkin(pool, playerId, skinId, equipped) {
  if (skinId !== RYK_TEST_SKIN || (equipped !== "0" && equipped !== "1")) {
    return { result: false, error: "invalid_weapon_skin" };
  }
  const { rows: [skin] } = await pool.query(
    "UPDATE player_weapon_skins SET equipped = $3 WHERE player_id = $1 AND skin_id = $2 RETURNING equipped",
    [playerId, skinId, equipped === "1"]
  );
  return skin
    ? { result: true, weaponSkins: state(skin) }
    : { result: false, error: "weapon_skin_not_owned" };
}

export async function grantRykSkin(pool, ccid, actorId) {
  if (!Number.isInteger(ccid) || ccid < 1 || ccid > 2147483647) {
    return [400, { error: "invalid_ccid" }];
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows: [player] } = await client.query("SELECT name FROM players WHERE id = $1 FOR KEY SHARE", [ccid]);
    if (!player) {
      await client.query("ROLLBACK");
      return [404, { error: "player_not_found" }];
    }
    const result = await client.query(
      `INSERT INTO player_weapon_skins (player_id, skin_id) VALUES ($1, $2)
       ON CONFLICT (player_id, skin_id) DO NOTHING RETURNING skin_id`,
      [ccid, RYK_TEST_SKIN]
    );
    const granted = result.rowCount > 0;
    if (granted) {
      await writeAuditEvent(client, {
        playerId: ccid,
        playerName: player.name,
        eventType: "weapon_skin_granted",
        category: "admin",
        description: "Выдан тестовый скин «Рыка»",
        source: "website_admin",
        newValue: { skinId: RYK_TEST_SKIN },
        metadata: { actorPlayerId: actorId }
      });
    }
    await client.query("COMMIT");
    return [200, { grant: { ccid, name: player.name, granted } }];
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
