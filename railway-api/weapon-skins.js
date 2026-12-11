import { writeAuditEvent } from "./admin-logs/audit-store.js";

export const RYK_TEST_SKIN = "ryk_test";
const skins = new Map([
  [RYK_TEST_SKIN, { slot: 3, name: "Рык" }],
  ["winchester_test", { slot: 5, name: "ВыньЧестер" }],
  ["mm16_test", { slot: 3, name: "ММ-16" }],
  ["mini_katyusha_test", { slot: 6, name: "Мини Катюша" }],
  ["kladenets_test", { slot: 3, name: "Кладенец" }],
  ["beria_test", { slot: 4, name: "Берия" }],
  ["serp_test", { slot: 7, name: "Серп" }]
]);

export async function readWeaponSkins(pool, playerId) {
  const { rows } = await pool.query(
    "SELECT skin_id, equipped FROM player_weapon_skins WHERE player_id = $1 ORDER BY skin_id",
    [playerId]
  );
  const items = rows.filter(row => skins.has(row.skin_id))
    .map(row => ({ id: row.skin_id, equipped: row.equipped === true }));
  const ryk = items.find(item => item.id === RYK_TEST_SKIN);
  return { items, rykTestOwned: Boolean(ryk), rykTestEquipped: ryk?.equipped === true };
}

export async function setWeaponSkin(pool, playerId, skinId, equipped) {
  const skin = skins.get(skinId);
  if (!skin || (equipped !== "0" && equipped !== "1")) {
    return { result: false, error: "invalid_weapon_skin" };
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Serialize changes for a player so two requests cannot fill the same slot.
    await client.query("SELECT id FROM players WHERE id = $1 FOR NO KEY UPDATE", [playerId]);
    const { rows } = await client.query(
      "UPDATE player_weapon_skins SET equipped = $3 WHERE player_id = $1 AND skin_id = $2 RETURNING skin_id",
      [playerId, skinId, equipped === "1"]
    );
    if (!rows.length) {
      await client.query("ROLLBACK");
      return { result: false, error: "weapon_skin_not_owned" };
    }
    if (equipped === "1") {
      const alternatives = [...skins].filter(([id, other]) => id !== skinId && other.slot === skin.slot).map(([id]) => id);
      await client.query(
        "UPDATE player_weapon_skins SET equipped = false WHERE player_id = $1 AND skin_id = ANY($2::text[]) AND equipped",
        [playerId, alternatives]
      );
    }
    const weaponSkins = await readWeaponSkins(client, playerId);
    await client.query("COMMIT");
    return { result: true, weaponSkins };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function grantWeaponSkin(pool, ccid, skinId, actorId) {
  const skin = skins.get(skinId);
  if (!skin) return [400, { error: "invalid_weapon_skin" }];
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
      [ccid, skinId]
    );
    const granted = result.rowCount > 0;
    if (granted) {
      await writeAuditEvent(client, {
        playerId: ccid,
        playerName: player.name,
        eventType: "weapon_skin_granted",
        category: "admin",
        description: `Выдан скин оружия «${skin.name}»`,
        source: "website_admin",
        newValue: { skinId },
        metadata: { actorPlayerId: actorId }
      });
    }
    await client.query("COMMIT");
    return [200, { grant: { ccid, name: player.name, skinName: skin.name, granted } }];
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
