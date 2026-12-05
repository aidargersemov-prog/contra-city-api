import crypto from "node:crypto";

export const ADMIN_ROLES = Object.freeze(["owner", "head_admin", "admin", "moderator", "viewer"]);

const SUSPICION_RULES = Object.freeze({
  balance_change: { minutes: 10, count: 6 },
  inventory_change: { minutes: 10, count: 10 },
  admin_action: { minutes: 10, count: 10 }
});

const ADMIN_AUDIT_SOURCES = new Set(["admin_panel", "telegram_admin", "legacy_admin_token", "website_admin"]);
const ACCOUNT_AUDIT_TYPES = new Set([
  "player_login", "player_logout", "account_auth", "game_account_created", "game_link_created"
]);

function shouldWriteAuditEvent({ source, category, eventType }) {
  return ADMIN_AUDIT_SOURCES.has(source) ||
    category === "security" || category === "moderation" ||
    ACCOUNT_AUDIT_TYPES.has(eventType);
}

function asJson(value) {
  if (value === undefined) return null;
  return value;
}

function cleanText(value, maxLength = 500) {
  return String(value ?? "").trim().slice(0, maxLength);
}

function cleanId(value) {
  const id = Number(value || 0);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function cleanSeverity(value) {
  return ["info", "notice", "warning", "critical"].includes(value) ? value : "info";
}

function cleanGeo(value) {
  const geo = value && typeof value === "object" ? value : {};
  const cleaned = {
    source: cleanText(geo.source, 32),
    countryCode: cleanText(geo.countryCode, 8),
    country: cleanText(geo.country, 120),
    regionCode: cleanText(geo.regionCode, 32),
    region: cleanText(geo.region, 120),
    city: cleanText(geo.city, 120),
    postalCode: cleanText(geo.postalCode, 32),
    timeZone: cleanText(geo.timeZone, 80),
    asn: Math.max(0, Number(geo.asn || 0) || 0),
  };
  return Object.values(cleaned).some((item) => item !== "" && item !== 0) ? cleaned : {};
}

async function automaticSuspicion(db, event) {
  const rule = SUSPICION_RULES[event.eventType];
  const playerId = cleanId(event.playerId);
  if (!rule || !playerId) return false;

  const recent = await db.query(
    `SELECT count(*)::int AS count
     FROM audit_events
     WHERE player_id = $1
       AND event_type = $2
       AND created_at >= now() - ($3::int * interval '1 minute')`,
    [playerId, event.eventType, rule.minutes]
  );
  return Number(recent.rows[0]?.count || 0) + 1 >= rule.count;
}

export async function writeAuditEvent(db, rawEvent = {}) {
  if (!db?.query) return null;
  const event = {
    eventType: cleanText(rawEvent.eventType || "unknown", 80),
    category: cleanText(rawEvent.category || "system", 50),
    description: cleanText(rawEvent.description || rawEvent.eventType || "Событие", 1000),
    playerId: cleanId(rawEvent.playerId),
    playerName: cleanText(rawEvent.playerName, 80),
    clanId: cleanId(rawEvent.clanId),
    clanName: cleanText(rawEvent.clanName, 120),
    severity: cleanSeverity(rawEvent.severity),
    suspicious: Boolean(rawEvent.suspicious),
    oldValue: asJson(rawEvent.oldValue),
    newValue: asJson(rawEvent.newValue),
    source: cleanText(rawEvent.source || "game_api", 80),
    ipAddress: cleanText(rawEvent.ipAddress, 128),
    device: cleanText(rawEvent.device, 300),
    adminUserId: cleanId(rawEvent.adminUserId),
    geo: cleanGeo(rawEvent.geo),
    metadata: rawEvent.metadata && typeof rawEvent.metadata === "object" ? rawEvent.metadata : {}
  };

  if (!shouldWriteAuditEvent(event)) return null;

  if (!event.suspicious) event.suspicious = await automaticSuspicion(db, event);
  if (event.eventType === "balance_change") {
    const before = Number(event.oldValue?.balance ?? event.oldValue ?? 0);
    const after = Number(event.newValue?.balance ?? event.newValue ?? 0);
    if (Number.isFinite(before) && Number.isFinite(after) && Math.abs(after - before) >= 10000) {
      event.suspicious = true;
      event.severity = event.severity === "critical" ? "critical" : "warning";
    }
  }

  if (event.playerId && event.category !== "session" && event.category !== "account" &&
      !ADMIN_AUDIT_SOURCES.has(event.source) && event.source !== "history_backfill") {
    await touchPlayerActivity(db, {
      playerId: event.playerId,
      kind: "seen",
      ipAddress: event.ipAddress,
      device: event.device,
      geo: event.geo,
      source: event.source
    });
  }

  const result = await db.query(
    `WITH resolved_clan AS (
       SELECT COALESCE(
         $3::bigint,
         (SELECT cm.clan_id
          FROM clan_members cm
          JOIN clans c ON c.id = cm.clan_id AND c.deleted_at IS NULL
          WHERE cm.player_id = $1
          ORDER BY cm.joined_at DESC, cm.clan_id DESC
          LIMIT 1)
       ) AS clan_id
     )
     INSERT INTO audit_events (
       player_id, player_name, clan_id, clan_name, event_type, category, severity,
       suspicious, description, old_value, new_value, source, ip_address, device,
       admin_user_id, geo, metadata
     )
     SELECT
       $1,
       COALESCE(NULLIF($2, ''), (SELECT name FROM players WHERE id = $1), ''),
       resolved_clan.clan_id,
       COALESCE(NULLIF($4, ''), (SELECT name FROM clans WHERE id = resolved_clan.clan_id), ''),
       $5, $6, $7, $8, $9, $10::jsonb, $11::jsonb, $12, $13, $14, $15, $16::jsonb, $17::jsonb
     FROM resolved_clan
     RETURNING id, created_at, suspicious, severity`,
    [
      event.playerId,
      event.playerName,
      event.clanId,
      event.clanName,
      event.eventType,
      event.category,
      event.severity,
      event.suspicious,
      event.description,
      JSON.stringify(event.oldValue),
      JSON.stringify(event.newValue),
      event.source,
      event.ipAddress,
      event.device,
      event.adminUserId,
      JSON.stringify(event.geo),
      JSON.stringify(event.metadata)
    ]
  );
  return result.rows[0] || null;
}

export async function touchPlayerActivity(db, rawActivity = {}) {
  if (!db?.query) return;
  const playerId = cleanId(rawActivity.playerId);
  if (!playerId) return;
  const kind = ["login", "logout", "seen"].includes(rawActivity.kind) ? rawActivity.kind : "seen";
  await db.query(
    `INSERT INTO player_activity (
       player_id, last_seen_at, last_login_at, last_logout_at,
       last_ip_address, last_device, last_source, last_geo, updated_at
     )
     VALUES (
       $1, now(),
       CASE WHEN $2 = 'login' THEN now() ELSE NULL END,
       CASE WHEN $2 = 'logout' THEN now() ELSE NULL END,
       $3, $4, $5, $6::jsonb, now()
     )
     ON CONFLICT (player_id) DO UPDATE SET
       last_seen_at = now(),
       last_login_at = CASE WHEN $2 = 'login' THEN now() ELSE player_activity.last_login_at END,
       last_logout_at = CASE WHEN $2 = 'logout' THEN now() ELSE player_activity.last_logout_at END,
       last_ip_address = CASE WHEN $3 <> '' THEN $3 ELSE player_activity.last_ip_address END,
       last_device = CASE WHEN $4 <> '' THEN $4 ELSE player_activity.last_device END,
       last_source = CASE WHEN $5 <> '' THEN $5 ELSE player_activity.last_source END,
       last_geo = CASE WHEN $6::jsonb <> '{}'::jsonb THEN $6::jsonb ELSE player_activity.last_geo END,
       updated_at = now()
     WHERE $2 <> 'seen'
        OR player_activity.last_seen_at IS NULL
        OR player_activity.last_seen_at <= now() - interval '1 minute'
        OR ($3 <> '' AND player_activity.last_ip_address IS DISTINCT FROM $3)
        OR ($4 <> '' AND player_activity.last_device IS DISTINCT FROM $4)`,
    [
      playerId,
      kind,
      cleanText(rawActivity.ipAddress, 128),
      cleanText(rawActivity.device, 300),
      cleanText(rawActivity.source, 80),
      JSON.stringify(cleanGeo(rawActivity.geo))
    ]
  );
}

export function hashAdminPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const normalized = String(password || "");
  if (normalized.length < 12 || normalized.length > 200) {
    throw new Error("admin_password_length");
  }
  const hash = crypto.scryptSync(normalized, salt, 64, { N: 16384, r: 8, p: 1 }).toString("hex");
  return { salt, hash };
}

export function verifyAdminPassword(password, salt, expectedHash) {
  try {
    const actual = Buffer.from(hashAdminPassword(password, salt).hash, "hex");
    const expected = Buffer.from(String(expectedHash || ""), "hex");
    return actual.length === expected.length && actual.length > 0 && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export async function ensureOwnerAccount(pool, env = process.env) {
  if (!pool?.query) return { configured: false, reason: "postgres_disabled" };
  const login = cleanText(env.LOG_PANEL_OWNER_LOGIN, 64).toLowerCase();
  const password = String(env.LOG_PANEL_OWNER_PASSWORD || "");
  const displayName = cleanText(env.LOG_PANEL_OWNER_NAME || "Владелец", 80);
  if (!login || !password) return { configured: false, reason: "owner_env_missing" };

  const existing = await pool.query("SELECT id, login FROM admin_users WHERE role = 'owner' AND active = TRUE LIMIT 1");
  const passwordData = hashAdminPassword(password);
  if (existing.rowCount) {
    const owner = existing.rows[0];
    if (String(owner.login).toLowerCase() !== login) {
      return { configured: true, ownerId: Number(owner.id), preservedExistingOwner: true };
    }
    if (env.LOG_PANEL_SYNC_OWNER_PASSWORD === "1") {
      await pool.query(
        `UPDATE admin_users SET display_name = $2, password_salt = $3, password_hash = $4, updated_at = now() WHERE id = $1`,
        [Number(owner.id), displayName, passwordData.salt, passwordData.hash]
      );
    }
    return { configured: true, ownerId: Number(owner.id) };
  }

  const inserted = await pool.query(
    `INSERT INTO admin_users (login, display_name, password_salt, password_hash, role)
     VALUES ($1, $2, $3, $4, 'owner') RETURNING id`,
    [login, displayName, passwordData.salt, passwordData.hash]
  );
  return { configured: true, ownerId: Number(inserted.rows[0].id), created: true };
}
