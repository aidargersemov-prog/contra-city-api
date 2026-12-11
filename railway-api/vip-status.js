import { writeAuditEvent } from "./admin-logs/audit-store.js";

const tiers = new Set(["none", "titan", "premium"]);

export function vipTierFor(player) {
  if (player?.premium_vip === true) return "premium";
  return player?.titan_vip === true ? "titan" : "none";
}

export function vipReward(amount, tier) {
  const percent = tier === "premium" ? 25 : tier === "titan" ? 10 : 0;
  return amount + Math.round(amount * percent / 100);
}

export async function readVipTier(db, playerId) {
  const { rows: [player] } = await db.query("SELECT titan_vip, premium_vip FROM players WHERE id=$1", [playerId]);
  return vipTierFor(player);
}

export async function administerVipStatus(pool, body, actorId) {
  const { ccid, action } = body;
  const legacy = action.startsWith("titan_vip_");
  const read = action === "vip_read" || action === "titan_vip_read";
  const requested = legacy ? (body.enabled ? "titan" : "none") : body.tier;
  if (!Number.isInteger(ccid) || ccid < 1 || ccid > 2147483647 ||
      (!read && (legacy ? typeof body.enabled !== "boolean" : !tiers.has(requested)))) {
    return [400, { error: legacy ? "invalid_titan_vip" : "invalid_vip_status" }];
  }
  const payload = (name, tier) => ({
    vipStatus: { ccid, name, tier },
    ...(legacy ? { titanVip: { ccid, name, enabled: tier === "titan" } } : {})
  });
  if (read) {
    const { rows: [player] } = await pool.query("SELECT name, titan_vip, premium_vip FROM players WHERE id=$1", [ccid]);
    return player ? [200, payload(player.name, vipTierFor(player))] : [404, { error: "player_not_found" }];
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows: [player] } = await client.query(
      "SELECT name, titan_vip, premium_vip FROM players WHERE id=$1 FOR UPDATE", [ccid]
    );
    if (!player) {
      await client.query("ROLLBACK");
      return [404, { error: "player_not_found" }];
    }
    const previous = vipTierFor(player);
    const tier = legacy && requested === "none" && previous === "premium" ? previous : requested;
    if (previous !== tier) {
      await client.query(
        "UPDATE players SET titan_vip=$2, premium_vip=$3, updated_at=clock_timestamp() WHERE id=$1",
        [ccid, tier === "titan", tier === "premium"]
      );
      await writeAuditEvent(client, {
        playerId: ccid, playerName: player.name, eventType: legacy ? "titan_vip_changed" : "vip_status_changed", category: "admin",
        description: tier === "none" ? "Снят VIP-статус" : `Выдан ${tier === "premium" ? "Premium VIP" : "Titan VIP"}`,
        source: "website_admin", oldValue: { vipTier: previous }, newValue: { vipTier: tier }, metadata: { actorPlayerId: actorId }
      });
    }
    await client.query("COMMIT");
    return [200, payload(player.name, tier)];
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
