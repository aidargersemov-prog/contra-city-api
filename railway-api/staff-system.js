import { writeAuditEvent } from "./admin-logs/audit-store.js";

export const STAFF_ROLE_RANK = Object.freeze({
  none: 0,
  helper: 1,
  moderator: 2,
  admin: 3,
  owner: 4,
  developer: 4,
});

const STAFF_ROLE_META = Object.freeze({
  none: Object.freeze({ prefix: "", color: "", panelEnabled: false }),
  helper: Object.freeze({ prefix: "[HELPER]", color: "#3BA7FF", panelEnabled: true }),
  moderator: Object.freeze({ prefix: "[MODER]", color: "#2ECC71", panelEnabled: true }),
  admin: Object.freeze({ prefix: "[ADMIN]", color: "#F5A623", panelEnabled: true }),
  owner: Object.freeze({ prefix: "[OWNER]", color: "#E53935", panelEnabled: true }),
  developer: Object.freeze({ prefix: "[DEVELOPER]", color: "#8E44FF", panelEnabled: true }),
});

const MAX_BAN_MINUTES = 5_256_000;
const MAX_REASON_LENGTH = 300;
const MAX_STAFF_CHAT_LENGTH = 500;

export function normalizeStaffRole(value) {
  const role = String(value || "").trim().toLowerCase();
  if (role === "moder") return "moderator";
  if (role === "administrator") return "admin";
  if (role === "dev") return "developer";
  return Object.hasOwn(STAFF_ROLE_RANK, role) ? role : "none";
}

export function staffRoleRank(value) {
  return Number(STAFF_ROLE_RANK[normalizeStaffRole(value)] || 0);
}

function cleanText(value, maxLength) {
  return String(value ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .trim()
    .slice(0, maxLength);
}

function safeRichText(value, maxLength) {
  return cleanText(value, maxLength)
    .replace(/</g, "＜")
    .replace(/>/g, "＞");
}

function positivePlayerId(value) {
  const id = Number(value || 0);
  return Number.isInteger(id) && id > 0 ? id : 0;
}

export function staffProfilePayload(roleValue, displayName = "", rainbowName = false) {
  const role = normalizeStaffRole(roleValue);
  const rank = staffRoleRank(role);
  const meta = STAFF_ROLE_META[role];
  const plainName = safeRichText(displayName, 80);
  const decoratedName = rainbowName && role !== "developer" && plainName
    ? `<color=#8E45FF>${plainName}</color>` : plainName;
  const battleName = role === "none" || !plainName
    ? decoratedName
    : `<color=${meta.color}>${meta.prefix}</color> ${rainbowName ? decoratedName : `<color=${meta.color}>${plainName}</color>`}`;
  return {
    role,
    rank,
    prefix: meta.prefix,
    color: meta.color,
    displayName: plainName,
    battleName,
    panelEnabled: meta.panelEnabled,
    canKick: rank >= STAFF_ROLE_RANK.helper,
    canFly: rank >= STAFF_ROLE_RANK.helper,
    canCreatePrivateRooms: rank >= STAFF_ROLE_RANK.moderator,
    canBan: rank >= STAFF_ROLE_RANK.admin,
    canSpectate: rank >= STAFF_ROLE_RANK.moderator,
  };
}

export function legacyPermissionPayload(roleValue) {
  const rank = staffRoleRank(roleValue);
  return {
    a: 0,
    p: rank >= STAFF_ROLE_RANK.moderator ? 1 : 0,
    k: rank >= STAFF_ROLE_RANK.helper ? 1 : 0,
    g: rank >= STAFF_ROLE_RANK.moderator ? 1 : 0,
  };
}

export async function loadActiveStaffRole(db, playerId, executor = db) {
  const id = positivePlayerId(playerId);
  if (!executor?.query || !id) return "none";
  const result = await executor.query(
    `SELECT role
     FROM player_staff_roles
     WHERE player_id = $1
       AND active = true
       AND (expires_at IS NULL OR expires_at > now())
     LIMIT 1`,
    [id]
  );
  return normalizeStaffRole(result.rows[0]?.role);
}

function staffFailure(error, status = 403) {
  return { result: false, ok: false, status, error };
}

function developerEffectsPayload(row = null) {
  return {
    ok: true,
    result: true,
    spawnEffect: Number(row?.spawn_effect || 0),
    deathEffect: Number(row?.death_effect || 0),
    spawnLevel: Number(row?.spawn_level || 1),
    deathLevel: Number(row?.death_level || 1),
  };
}

function validDeveloperEffect(value) {
  return typeof value === "string" && /^(?:[0-8])$/.test(value);
}

function validDeveloperEffectsParams(params, save) {
  // These keys are the authenticated Ajax envelope and the existing panel nonce.
  // No caller-supplied player ID or unrelated setting is accepted.
  const allowed = new Set(["ccid", "cckey", "ccsession", "page", "act", "action", "_"]);
  if (save) {
    allowed.add("spawnEffect");
    allowed.add("deathEffect");
    allowed.add("spawnLevel");
    allowed.add("deathLevel");
  }
  if (!params || [...params.keys()].some((key) => !allowed.has(key))) return false;
  if ([...params.keys()].some((key) => params.getAll(key).length !== 1)) return false;
  return !save || (validDeveloperEffect(params.get("spawnEffect")) && validDeveloperEffect(params.get("deathEffect")) &&
    ["spawnLevel", "deathLevel"].every((key) => !params.has(key) || /^[1-3]$/.test(params.get(key))));
}

export async function loadBattleDeveloperEffects(db, playerId) {
  const id = positivePlayerId(playerId);
  if (!db?.query || !id) return staffFailure("invalid_player_id", 400);
  if (await loadActiveStaffRole(db, id) !== "developer") return developerEffectsPayload();
  const result = await db.query(
    `SELECT spawn_effect, death_effect, spawn_level, death_level
     FROM player_developer_effects
     WHERE player_id = $1`,
    [id]
  );
  return developerEffectsPayload(result.rows[0]);
}

async function requirePanelStaff(db, account) {
  const role = await loadActiveStaffRole(db, account?.id);
  const profile = staffProfilePayload(role, account?.name);
  return profile.panelEnabled ? profile : null;
}

function staffChatRow(row) {
  return {
    id: Number(row.id),
    playerId: Number(row.player_id),
    displayName: String(row.player_name || ""),
    role: normalizeStaffRole(row.role),
    message: String(row.message || ""),
    createdAt: row.created_at?.toISOString?.() || row.created_at,
  };
}

function staffActionRow(row) {
  return {
    id: Number(row.id),
    actorPlayerId: Number(row.actor_player_id),
    actorName: String(row.actor_name || ""),
    actorRole: normalizeStaffRole(row.actor_role),
    targetPlayerId: Number(row.target_player_id),
    targetName: String(row.target_name || ""),
    targetRole: normalizeStaffRole(row.target_role),
    action: String(row.action || ""),
    reason: String(row.reason || ""),
    durationMinutes: Number(row.duration_minutes || 0),
    source: String(row.source || ""),
    roomName: String(row.room_name || ""),
    mapName: String(row.map_name || ""),
    createdAt: row.created_at?.toISOString?.() || row.created_at,
  };
}

function staffReportRow(row) {
  return {
    id: Number(row.id),
    reporterPlayerId: Number(row.reporter_player_id),
    reporterName: String(row.reporter_name || ""),
    targetPlayerId: Number(row.target_player_id),
    targetName: String(row.target_name || ""),
    roomName: String(row.room_name || ""),
    mapName: String(row.map_name || ""),
    mode: Number(row.mode || 0),
    reason: String(row.reason || ""),
    details: String(row.details || ""),
    status: String(row.status || "open"),
    staffNote: String(row.staff_note || ""),
    handledByPlayerId: Number(row.handled_by_player_id || 0),
    handledByName: String(row.handled_by_name || ""),
    createdAt: row.created_at?.toISOString?.() || row.created_at,
    reviewedAt: row.reviewed_at?.toISOString?.() || row.reviewed_at || "",
  };
}

export async function staffAjaxPayload(db, account, act, searchParams) {
  if (!db?.query) return staffFailure("postgres_required", 503);
  const normalizedAct = String(act || "").trim().toLowerCase();
  const role = await loadActiveStaffRole(db, account?.id);
  const profile = staffProfilePayload(role, account?.name);

  if (normalizedAct === "me") {
    return { result: true, ok: true, staff: profile };
  }

  if (normalizedAct === "rainbow_name_get" || normalizedAct === "rainbow_name_save") {
    if (role !== "developer") return staffFailure("developer_role_required");
    const targetId = positivePlayerId(searchParams.get("targetId"));
    if (!targetId || targetId > 2147483647) return staffFailure("invalid_player_id", 400);
    const target = await db.query("SELECT id, name FROM players WHERE id = $1", [targetId]);
    if (!target.rows[0]) return staffFailure("player_not_found", 404);
    if (normalizedAct === "rainbow_name_save") {
      const enabled = searchParams.get("enabled");
      if (enabled !== "0" && enabled !== "1") return staffFailure("invalid_enabled", 400);
      await db.query(`INSERT INTO player_nickname_effects (player_id, rainbow, granted_by_player_id, updated_at)
        VALUES ($1, $2, $3, now()) ON CONFLICT (player_id) DO UPDATE SET
        rainbow = EXCLUDED.rainbow, granted_by_player_id = EXCLUDED.granted_by_player_id, updated_at = now()`,
        [targetId, enabled === "1", Number(account.id)]);
      await writeAuditEvent(db, { playerId: targetId, playerName: target.rows[0].name,
        eventType: "rainbow_nickname_change", category: "moderation", severity: "info",
        description: `Rainbow nickname ${enabled === "1" ? "enabled" : "disabled"} by ${account.name}`,
        source: "staff_panel", metadata: { actorPlayerId: Number(account.id), enabled: enabled === "1" } });
    }
    const effect = await db.query("SELECT rainbow FROM player_nickname_effects WHERE player_id = $1", [targetId]);
    return { result: true, ok: true, targetId, targetName: target.rows[0].name,
      enabled: effect.rows[0]?.rainbow === true };
  }

  if (normalizedAct === "developer_effects_get" || normalizedAct === "developer_effects_save") {
    if (role !== "developer") return staffFailure("developer_role_required");
    const playerId = positivePlayerId(account?.id);
    if (!playerId) return staffFailure("invalid_player_id", 400);
    if (!validDeveloperEffectsParams(searchParams, normalizedAct === "developer_effects_save")) {
      return staffFailure("invalid_developer_effects", 400);
    }
    if (normalizedAct === "developer_effects_save") {
      const spawnEffect = Number(searchParams.get("spawnEffect"));
      const deathEffect = Number(searchParams.get("deathEffect"));
      const spawnLevel = searchParams.has("spawnLevel") ? Number(searchParams.get("spawnLevel")) : null;
      const deathLevel = searchParams.has("deathLevel") ? Number(searchParams.get("deathLevel")) : null;
      const saved = await db.query(
        `INSERT INTO player_developer_effects (player_id, spawn_effect, death_effect, spawn_level, death_level, updated_at)
         VALUES ($1, $2, $3, COALESCE($4::smallint, 1), COALESCE($5::smallint, 1), now())
         ON CONFLICT (player_id) DO UPDATE SET
           spawn_effect = EXCLUDED.spawn_effect,
           death_effect = EXCLUDED.death_effect,
           spawn_level = COALESCE($4::smallint, player_developer_effects.spawn_level),
           death_level = COALESCE($5::smallint, player_developer_effects.death_level),
           updated_at = now()
         RETURNING spawn_effect, death_effect, spawn_level, death_level`,
        [playerId, spawnEffect, deathEffect, spawnLevel, deathLevel]
      );
      return developerEffectsPayload(saved.rows[0]);
    }
    const result = await db.query(
      `SELECT spawn_effect, death_effect, spawn_level, death_level
       FROM player_developer_effects
       WHERE player_id = $1`,
      [playerId]
    );
    return developerEffectsPayload(result.rows[0]);
  }

  if (!profile.panelEnabled) return staffFailure("staff_role_required");

  if (normalizedAct === "chat_list" || normalizedAct === "list") {
    const requestedAfter = Number(searchParams.get("after_id") || searchParams.get("after") || 0);
    const afterId = Number.isSafeInteger(requestedAfter) && requestedAfter > 0 ? requestedAfter : 0;
    const result = afterId > 0
      ? await db.query(
        `SELECT id, player_id, player_name, role, message, created_at
         FROM player_staff_chat_messages
         WHERE id > $1
         ORDER BY id ASC
         LIMIT 100`,
        [afterId]
      )
      : await db.query(
        `SELECT *
         FROM (
           SELECT id, player_id, player_name, role, message, created_at
           FROM player_staff_chat_messages
           ORDER BY id DESC
           LIMIT 100
         ) recent
         ORDER BY id ASC`
      );
    return { result: true, ok: true, messages: result.rows.map(staffChatRow) };
  }

  if (normalizedAct === "chat_send" || normalizedAct === "send") {
    const message = safeRichText(
      searchParams.get("message") || searchParams.get("text"),
      MAX_STAFF_CHAT_LENGTH
    );
    if (!message) return staffFailure("message_required", 400);
    const inserted = await db.query(
      `INSERT INTO player_staff_chat_messages (player_id, player_name, role, message)
       VALUES ($1, $2, $3, $4)
       RETURNING id, player_id, player_name, role, message, created_at`,
      [Number(account.id), cleanText(account.name, 80), profile.role, message]
    );
    return { result: true, ok: true, messages: inserted.rows.map(staffChatRow) };
  }

  if (normalizedAct === "action_list" || normalizedAct === "logs") {
    const result = await db.query(
      `SELECT
         action_log.*,
         actor.name AS actor_name,
         target.name AS target_name
       FROM player_staff_actions action_log
       JOIN players actor ON actor.id = action_log.actor_player_id
       JOIN players target ON target.id = action_log.target_player_id
       WHERE action_log.action IN ('kick', 'ban', 'mute')
       ORDER BY action_log.id DESC
       LIMIT 100`
    );
    return { result: true, ok: true, actions: result.rows.map(staffActionRow) };
  }

  if (normalizedAct === "report_list" || normalizedAct === "reports") {
    const requestedStatus = String(searchParams.get("status") || "open").trim().toLowerCase();
    const status = ["open", "reviewed", "dismissed", "actioned", "all"].includes(requestedStatus)
      ? requestedStatus
      : "open";
    const result = await db.query(
      `SELECT
         report.*,
         reporter.name AS reporter_name,
         target.name AS target_name,
         handler.name AS handled_by_name
       FROM player_reports report
       JOIN players reporter ON reporter.id = report.reporter_player_id
       JOIN players target ON target.id = report.target_player_id
       LEFT JOIN players handler ON handler.id = report.handled_by_player_id
       WHERE ($1 = 'all' OR report.status = $1)
       ORDER BY CASE WHEN report.status = 'open' THEN 0 ELSE 1 END, report.created_at DESC
       LIMIT 100`,
      [status]
    );
    return { result: true, ok: true, reports: result.rows.map(staffReportRow) };
  }

  if (normalizedAct === "report_update" || normalizedAct === "report_review") {
    const reportId = Number(searchParams.get("report_id") || searchParams.get("id") || 0);
    const status = String(searchParams.get("status") || "reviewed").trim().toLowerCase();
    const staffNote = cleanText(searchParams.get("note"), 700);
    if (!Number.isSafeInteger(reportId) || reportId <= 0) return staffFailure("invalid_report_id", 400);
    if (!["reviewed", "dismissed", "actioned"].includes(status)) return staffFailure("invalid_report_status", 400);
    const updated = await db.query(
      `UPDATE player_reports
       SET status = $2,
           staff_note = $3,
           handled_by_player_id = $4,
           reviewed_at = now()
       WHERE id = $1
       RETURNING *`,
      [reportId, status, staffNote, Number(account.id)]
    );
    if (!updated.rows[0]) return staffFailure("report_not_found", 404);
    const report = updated.rows[0];
    await writeAuditEvent(db, {
      playerId: Number(report.target_player_id),
      eventType: "player_report_review",
      category: "moderation",
      severity: status === "actioned" ? "warning" : "info",
      description: `Player report #${reportId} ${status}`,
      source: "staff_panel",
      metadata: {
        reportId,
        reporterPlayerId: Number(report.reporter_player_id),
        targetPlayerId: Number(report.target_player_id),
        reason: String(report.reason || ""),
        status,
        staffNote,
        handledByPlayerId: Number(account.id),
      },
    });
    return { result: true, ok: true, reports: [staffReportRow(updated.rows[0])] };
  }

  return staffFailure("unknown_staff_action", 404);
}

function battleActionContract(body) {
  const action = String(body?.action || "").trim().toLowerCase();
  const source = String(body?.source || "").trim().toLowerCase();
  if (action === "kick" && source === "event70") {
    return { action, source, minimumRole: "helper" };
  }
  if (action === "kick" && source === "panel") {
    return { action, source, minimumRole: "moderator" };
  }
  if (["ban", "mute"].includes(action) && source === "panel") {
    return { action, source, minimumRole: "admin" };
  }
  return null;
}

export async function executeBattleStaffAction(db, body) {
  if (!db?.connect) return staffFailure("postgres_required", 503);
  const contract = battleActionContract(body);
  if (!contract) return staffFailure("invalid_staff_action", 400);
  const authorizeOnly = body?.authorizeOnly === true;
  if (authorizeOnly && (contract.action !== "kick" || contract.source !== "event70")) {
    return staffFailure("invalid_staff_authorization", 400);
  }

  const actorPlayerId = positivePlayerId(body?.actorPlayerId);
  const targetPlayerId = positivePlayerId(body?.targetPlayerId);
  const reason = cleanText(body?.reason, MAX_REASON_LENGTH);
  const durationMinutes = Number(body?.durationMinutes || 0);
  const roomName = cleanText(body?.roomName, 120);
  const mapName = cleanText(body?.mapName, 120);
  if (!actorPlayerId || !targetPlayerId || actorPlayerId === targetPlayerId) {
    return staffFailure("invalid_staff_target", 400);
  }
  if (!reason) return staffFailure("reason_required", 400);
  if (
    contract.action === "ban" &&
    (!Number.isInteger(durationMinutes) || durationMinutes < 0 || durationMinutes > MAX_BAN_MINUTES)
  ) {
    return staffFailure("invalid_ban_duration", 400);
  }

  if (contract.action === "mute" &&
      (!Number.isInteger(durationMinutes) || durationMinutes < 1 || durationMinutes > MAX_BAN_MINUTES)) {
    return staffFailure("invalid_mute_duration", 400);
  }
  if (contract.action === "mute" && (!roomName || !mapName)) {
    return staffFailure("staff_room_required", 400);
  }

  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const players = await client.query(
      `SELECT
         p.id,
         p.name,
         COALESCE(
           CASE
             WHEN sr.active = true AND (sr.expires_at IS NULL OR sr.expires_at > now())
             THEN sr.role
             ELSE 'none'
           END,
           'none'
         ) AS role
       FROM players p
       LEFT JOIN player_staff_roles sr ON sr.player_id = p.id
       WHERE p.id = ANY($1::int[])
       ORDER BY p.id
       FOR ${contract.action === "mute" ? "NO KEY UPDATE" : "SHARE"} OF p`,
      [[actorPlayerId, targetPlayerId]]
    );
    const actor = players.rows.find((row) => Number(row.id) === actorPlayerId);
    const target = players.rows.find((row) => Number(row.id) === targetPlayerId);
    if (!actor || !target) {
      await client.query("ROLLBACK");
      return staffFailure("player_not_found", 404);
    }

    const actorRole = normalizeStaffRole(actor.role);
    const targetRole = normalizeStaffRole(target.role);
    if (staffRoleRank(actorRole) < staffRoleRank(contract.minimumRole)) {
      await client.query("ROLLBACK");
      return staffFailure("staff_role_required");
    }
    if (staffRoleRank(actorRole) <= staffRoleRank(targetRole)) {
      await client.query("ROLLBACK");
      return staffFailure("staff_target_protected");
    }
    if (authorizeOnly) {
      await client.query("ROLLBACK");
      return {
        result: true,
        ok: true,
        action: contract.action,
        authorizedOnly: true,
        actor: { playerId: actorPlayerId, role: actorRole },
        target: { playerId: targetPlayerId, role: targetRole },
      };
    }

    if (contract.action === "ban") {
      await client.query(
        `INSERT INTO admin_punishments (
           player_id, punishment_type, reason, issued_by, issued_by_player_id, expires_at
         )
         VALUES (
           $1, 'ban', $2, NULL, $3,
           CASE WHEN $4::int = 0 THEN NULL ELSE now() + ($4::int * interval '1 minute') END
         )`,
        [targetPlayerId, reason, actorPlayerId, durationMinutes]
      );
    }

    let mute = null;
    if (contract.action === "mute") {
      await client.query(
        `UPDATE admin_punishments SET revoked_at = now()
         WHERE player_id = $1 AND punishment_type = 'mute'
           AND issued_by_player_id IS NOT NULL AND revoked_at IS NULL AND expires_at > now()`,
        [targetPlayerId]
      );
      const inserted = await client.query(
        `INSERT INTO admin_punishments (player_id, punishment_type, reason, issued_by_player_id, expires_at)
         VALUES ($1, 'mute', $2, $3, now() + ($4::int * interval '1 minute'))
         RETURNING id, expires_at`,
        [targetPlayerId, reason, actorPlayerId, durationMinutes]
      );
      mute = { id: String(inserted.rows[0].id), expiresAt: inserted.rows[0].expires_at, reason };
    }

    await client.query(
      `INSERT INTO player_staff_actions (
         actor_player_id, actor_role, target_player_id, target_role,
         action, reason, duration_minutes, source, room_name, map_name
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        actorPlayerId,
        actorRole,
        targetPlayerId,
        targetRole,
        contract.action,
        reason,
        contract.action === "kick" ? 0 : durationMinutes,
        contract.source,
        roomName,
        mapName,
      ]
    );
    await writeAuditEvent(client, {
      playerId: targetPlayerId,
      playerName: target.name,
      eventType: `staff_${contract.action}`,
      category: "moderation",
      severity: contract.action === "ban" ? "critical" : "warning",
      description: `${{ ban: "Бан", kick: "Кик", mute: "Мут" }[contract.action]} от ${actor.name}`,
      source: "battle_staff",
      metadata: {
        actorPlayerId,
        actorName: String(actor.name || ""),
        actorRole,
        targetRole,
        reason,
        durationMinutes: contract.action === "kick" ? 0 : durationMinutes,
        permanent: contract.action === "ban" && durationMinutes === 0,
        roomName,
        mapName,
        commandSource: contract.source,
      },
    });
    await client.query("COMMIT");
    return {
      result: true,
      ok: true,
      action: contract.action,
      actor: { playerId: actorPlayerId, role: actorRole },
      target: { playerId: targetPlayerId, role: targetRole },
      invalidateBanPlayerId: contract.action === "ban" ? targetPlayerId : 0,
      ...(mute ? { mute } : {}),
    };
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Preserve the original database error.
    }
    console.error("[staff] battle action failed", error);
    return staffFailure("staff_action_failed", 503);
  } finally {
    client.release();
  }
}
